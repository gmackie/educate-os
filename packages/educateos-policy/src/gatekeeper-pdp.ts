// Gatekeeper Policy Decision Point (PDP) strictly-narrowing overlay seam (ADR-0017).
//
// EducateOS's in-process `PolicyEngine` remains the non-bypassable FERPA, academic-roster,
// classification, and IF-06 delegation floor. An optional `ExternalPolicyOverlay` (backed by an
// embedded `@gatekeeper/pdp` evaluator or a district-owned Gatekeeper Worker over HTTP/AuthZEN)
// runs AFTER the local floor allows a call and can only narrow it: `allow`, `deny`,
// `require-approval`, `challenge` (MFA or Attest `attest_presentation`), or `indeterminate`
// (which always fails closed).
import type { Action, DistrictId, PrincipalId, ResourceRef } from "@educateos/contracts";
import type { ToolChannel } from "./tools.ts";

/** Signed `attest.proof-request/v1` challenge entry returned by Gatekeeper (GATE-11). */
export interface AttestProofChallenge {
  readonly requestId: string;
  readonly request: string;
  readonly verifier: string;
  readonly requirement: { readonly id: string; readonly digest: string };
  readonly credentialSubject: string;
  readonly expiresAt: number;
}

/** What an external policy overlay sees for one school tool invocation. */
export interface ExternalPolicyInput {
  readonly districtId: DistrictId;
  readonly principalId: PrincipalId;
  readonly delegationId?: string;
  readonly channel: ToolChannel;
  readonly tool: string;
  readonly action: Action;
  readonly resource: ResourceRef;
  readonly correlationId: string;
  /** Optional signed `attest.verification-result/v1` presentations supplied on retry (GATE-11). */
  readonly attestPresentations?: readonly { readonly requestId: string; readonly result: string }[];
  /** Optional caller bearer token forwarded when the PDP performs self-evaluation (AuthZEN / tenant authorize). */
  readonly bearerToken?: string;
}

/** Narrowing verdict returned by an external PDP. `indeterminate` always fails closed. */
export type ExternalPolicyVerdict =
  | { readonly outcome: "allow"; readonly decisionId?: string; readonly policyRevision?: string }
  | { readonly outcome: "deny"; readonly reason: string; readonly decisionId?: string }
  | { readonly outcome: "require-approval"; readonly reason?: string; readonly decisionId?: string }
  | {
    readonly outcome: "challenge";
    readonly reason: "mfa_required" | "approval_required" | "attest_presentation_required";
    readonly decisionId?: string;
    readonly attest?: { readonly requests: readonly AttestProofChallenge[] };
  }
  | { readonly outcome: "indeterminate"; readonly reason: string; readonly decisionId?: string };

/**
 * Optional strictly-narrowing external policy decision point (e.g. embedded `@gatekeeper/pdp` or a
 * district-local `gmackie/gatekeeper` Worker).
 */
export interface ExternalPolicyOverlay {
  evaluate(input: ExternalPolicyInput): Promise<ExternalPolicyVerdict>;
}

/** Configuration for talking to a district-owned `gmackie/gatekeeper` HTTP PDP or AuthZEN endpoint. */
export interface GatekeeperHttpOverlayOptions {
  /** Base HTTPS origin of the district's Gatekeeper Worker, e.g. `https://gatekeeper.northfield.example`. */
  origin: string;
  /** Gatekeeper tenant ID mapped to this district (explicit configuration; never inferred). */
  tenant: string;
  /**
   * Protocol profile:
   * - `"tenant-authorize"` (default): `POST /api/tenants/:tenant/authorize` (supports `allow`, `deny`, `challenge` incl. `attest_presentation`, `indeterminate`).
   * - `"authzen"`: OpenID AuthZEN 1.0 `POST /api/access/v1/evaluation` (`{"decision": true|false}`).
   */
  protocol?: "tenant-authorize" | "authzen";
  /** Optional prefix for canonical action keys sent to Gatekeeper (default `"educateos.mcp"`). */
  actionPrefix?: string;
  /** Static bearer token or per-request token provider (e.g. Nathan client-credentials or caller token). */
  authorizationHeader?: (input: ExternalPolicyInput) => Promise<string | undefined>;
  /** Per-call timeout in milliseconds (default 2500, capped at 10000). */
  timeoutMs?: number;
  /** Fetch implementation (e.g. a Cloudflare service binding's `fetch` or `globalThis.fetch`). */
  fetch?: typeof fetch;
}

const MAX_RESPONSE_BYTES = 128 * 1024;

function assertHttpsOrigin(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.origin !== raw || url.username || url.password) {
    throw new Error("Gatekeeper PDP origin must be a bare https:// origin");
  }
  return url.origin;
}

async function readBoundedJson(response: Response): Promise<unknown> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new Error("Gatekeeper response exceeded budget");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/**
 * Builds an {@link ExternalPolicyOverlay} backed by a district-owned `gmackie/gatekeeper` Worker
 * (same-account service binding or HTTPS origin). Refuses redirects, enforces bounded reads and
 * timeouts, and maps every outage, unexpected status, or malformed payload to `indeterminate`
 * (fail closed).
 */
export function createGatekeeperHttpOverlay(options: GatekeeperHttpOverlayOptions): ExternalPolicyOverlay {
  const origin = assertHttpsOrigin(options.origin);
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(options.tenant)) {
    throw new Error("Gatekeeper tenant ID is invalid");
  }
  const protocol = options.protocol ?? "tenant-authorize";
  const prefix = options.actionPrefix ?? "educateos.mcp";
  const timeoutMs = Math.min(Math.max(100, options.timeoutMs ?? 2_500), 10_000);
  const fetchImpl = options.fetch ?? fetch.bind(globalThis);

  return {
    async evaluate(input: ExternalPolicyInput): Promise<ExternalPolicyVerdict> {
      const auth = options.authorizationHeader
        ? await options.authorizationHeader(input)
        : input.bearerToken !== undefined
          ? `Bearer ${input.bearerToken}`
          : undefined;
      if (auth === undefined) {
        return { outcome: "indeterminate", reason: "gatekeeper_credentials_unavailable" };
      }
      const actionKey = `${prefix}.${input.tool}`;
      const resourceId = input.resource.id ?? `${input.resource.kind}:${input.resource.scope.level}`;
      const url = protocol === "authzen"
        ? `${origin}/api/access/v1/evaluation`
        : `${origin}/api/tenants/${encodeURIComponent(options.tenant)}/authorize`;
      const body = protocol === "authzen"
        ? {
          subject: { type: input.delegationId !== undefined ? "agent" : "user", id: input.principalId },
          action: { name: actionKey },
          resource: { type: "gatekeeper-resource", id: resourceId },
          context: { purpose: input.channel },
        }
        : {
          action: actionKey,
          resourceId,
          channel: input.channel,
          correlationId: input.correlationId,
          ...(input.attestPresentations !== undefined && input.attestPresentations.length > 0
            ? { attest: input.attestPresentations.length === 1 ? input.attestPresentations[0] : [...input.attestPresentations] }
            : {}),
        };

      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          redirect: "manual",
          headers: {
            authorization: auth,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        return { outcome: "indeterminate", reason: "gatekeeper_unreachable" };
      }

      if (response.status >= 300 && response.status < 400) {
        return { outcome: "indeterminate", reason: "gatekeeper_redirect_refused" };
      }
      if (response.status === 401 || response.status === 403) {
        return { outcome: "deny", reason: `gatekeeper_http_${response.status}` };
      }
      if (!response.ok) {
        return { outcome: "indeterminate", reason: `gatekeeper_http_${response.status}` };
      }

      let raw: unknown;
      try {
        raw = await readBoundedJson(response);
      } catch {
        return { outcome: "indeterminate", reason: "gatekeeper_malformed_response" };
      }
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        return { outcome: "indeterminate", reason: "gatekeeper_malformed_response" };
      }
      const data = raw as Record<string, unknown>;

      if (protocol === "authzen") {
        if (typeof data.decision !== "boolean") {
          return { outcome: "indeterminate", reason: "authzen_malformed_decision" };
        }
        return data.decision ? { outcome: "allow" } : { outcome: "deny", reason: "authzen_denied" };
      }

      const decisionId = typeof data.decisionId === "string" ? data.decisionId : undefined;
      const reason = typeof data.reason === "string" ? data.reason : "gatekeeper_policy";
      switch (data.outcome) {
        case "allow":
          return {
            outcome: "allow",
            ...(decisionId === undefined ? {} : { decisionId }),
            ...(typeof data.policyRevision === "string" ? { policyRevision: data.policyRevision } : {}),
          };
        case "deny":
          return { outcome: "deny", reason, ...(decisionId === undefined ? {} : { decisionId }) };
        case "challenge": {
          if (reason === "approval_required") {
            return { outcome: "require-approval", reason, ...(decisionId === undefined ? {} : { decisionId }) };
          }
          if (reason === "attest_presentation_required") {
            const requests = Array.isArray((data.attest as { requests?: unknown } | undefined)?.requests)
              ? ((data.attest as { requests: AttestProofChallenge[] }).requests)
              : [];
            return {
              outcome: "challenge",
              reason: "attest_presentation_required",
              ...(decisionId === undefined ? {} : { decisionId }),
              attest: { requests },
            };
          }
          return {
            outcome: "challenge",
            reason: "mfa_required",
            ...(decisionId === undefined ? {} : { decisionId }),
          };
        }
        case "indeterminate":
          return { outcome: "indeterminate", reason, ...(decisionId === undefined ? {} : { decisionId }) };
        default:
          return { outcome: "indeterminate", reason: "gatekeeper_unknown_outcome" };
      }
    },
  };
}
