// Attest agent mandate chains on school tool calls (ADR-0017): an opt-in that can only narrow.
//
// An MCP client acting for a person may send a root-to-leaf `attest.agent-mandate/v1` chain with a
// tool call. The chain is verified against the district's trusted issuer keys, then checked with
// `assertOAuthMandateIntersection` (`@attest/mandates/oauth`) against what the transport verified
// about the caller's OAuth token: the same subject, district, resource audience and client, every
// required OAuth scope, and the chain's own actions, resources, purposes and terms. A chain never
// grants anything: it runs after the local policy floor has already allowed the call, and every
// failure refuses the call.
import type { Action, OperationEffect, ResourceRef, Scope, VerifiedPrincipal } from "@educateos/contracts";
import {
  AttestMandateError,
  assertOAuthMandateIntersection,
  verifyMandateChain,
  type AttestJwk,
  type MandateOperationContext,
  type MandateVerificationPorts,
} from "./attest-mandates.ts";

/**
 * The MCP `tools/call` `_meta` key a client sends its mandate chain under: compact JWS strings,
 * root first, the same list `@attest/mandates` `verifyPresentation` and Gatekeeper's operations
 * confirm body (`attest.mandates`) carry.
 */
export const ATTEST_MANDATES_META_KEY = "attest.mandates";
/** Prefix of the mandate action a tool call is checked as: `educateos.mcp.<tool name>`. */
export const ATTEST_MANDATE_ACTION_PREFIX = "educateos.mcp.";
/** The one purpose a school tool call is made for. A mandate must list it in `constraints.purposes`. */
export const ATTEST_MANDATE_PURPOSE = "educateos.tool-call";

/**
 * What the transport verified about the OAuth access token a call arrived with. It comes from a
 * verified token only, never from anything the client sends.
 */
export interface VerifiedClientGrant {
  /** The token's issuer. */
  issuer: string;
  /** The token's `client_id`. A mandate's leaf delegate must name exactly this client. */
  clientId: string;
  /** The token's verified audience: the district's `<origin>/mcp` resource. */
  audience: string;
  /** The token's scopes. */
  scopes: readonly string[];
  /** When the token expires, in Unix milliseconds. */
  expiresAt: number;
  /**
   * The RFC 7638 thumbprint of the proof-of-possession key the transport verified: the token's
   * `cnf.jkt`, proven by an RFC 9449 DPoP proof on this very request. Given, the chain's leaf
   * delegate must name exactly this key. Absent for bearer tokens: the holder key is then not
   * independently proven, so the delegate is bound by `client_id` alone.
   */
  keyThumbprint?: string;
}

/** The mandate `resource` a target is checked as: the class, school or district it belongs to. */
export function mandateResourceOf(scope: Scope): string {
  switch (scope.level) {
    case "offering":
    // An activity belongs to its class; a mandate rules on the class.
    case "activity":
      return `offering:${scope.offeringId}`;
    case "school":
      return `school:${scope.schoolId}`;
    case "district":
      return `district:${scope.districtId}`;
  }
}

/** One tool call, as the runner resolved it after the policy floor allowed it. */
export interface MandateGateCall {
  /** The verified principal the call acts for: the mandate's subject. */
  principal: VerifiedPrincipal;
  /** The tool name. */
  tool: string;
  /** The tool's effect, the one business term (`effect`) a mandate rules on. */
  effect: OperationEffect;
  /** The policy action the tool is authorized as. */
  action: Action;
  /** The resolved target. */
  resource: ResourceRef;
  /** The client's raw `_meta["attest.mandates"]` value; `undefined` when absent. */
  mandates: unknown;
  /** What the transport verified about the call's token, if anything. */
  grant?: VerifiedClientGrant;
}

/** A gate's verdict. A refusal names a closed `@attest/mandates`-style code, never token contents. */
export type MandateGateVerdict = { ok: true; mandateDigests?: readonly string[] } | { ok: false; code: string };

/** Configuration for {@link AttestMandateGate}. */
export interface AttestMandateGateOptions {
  /** The district's MCP resource, `<origin>/mcp`: every mandate's and token's audience. */
  audience: string;
  /** Trusted issuer keys, issuer authority and status: see {@link staticMandateTrust}. */
  ports: MandateVerificationPorts;
  /** When true, a call without a chain is refused. Either way, a chain that is sent is enforced. */
  require?: boolean;
  /** The OAuth scopes a call with this effect needs, all of them (conjunctive; at least one). */
  requiredScopes(effect: OperationEffect): readonly string[];
}

/** Verifies and enforces Attest mandate chains on tool calls. It only ever refuses. */
export class AttestMandateGate {
  readonly #options: AttestMandateGateOptions;
  constructor(options: AttestMandateGateOptions) {
    this.#options = options;
  }

  /** Whether a call without a chain is refused. */
  get required(): boolean {
    return this.#options.require === true;
  }

  /** Checks one call. Never throws: anything unexpected refuses as `mandate_verification_unavailable`. */
  async check(call: MandateGateCall): Promise<MandateGateVerdict> {
    if (call.mandates === undefined) return this.required ? { ok: false, code: "mandate_required" } : { ok: true };
    // Mandates bind an OAuth client. Without a verified client (a personal token) there is none to bind.
    if (call.grant === undefined) return { ok: false, code: "mandate_client_unbound" };
    try {
      const ports = this.#options.ports;
      const chain = await verifyMandateChain(call.mandates as readonly string[], ports);
      const leaf = chain.mandates[chain.mandates.length - 1]!;
      // A DPoP-bound token proves its holder key, which the leaf delegate must then name. A bearer
      // token proves none, so the leaf's own key stands in and only `client_id` binds the delegate.
      const actor = { clientId: call.grant.clientId, keyThumbprint: call.grant.keyThumbprint ?? leaf.delegate.keyThumbprint };
      const operation: MandateOperationContext = {
        subject: call.principal.principalId,
        tenant: call.principal.districtId,
        actor,
        audience: this.#options.audience,
        action: `${ATTEST_MANDATE_ACTION_PREFIX}${call.tool}`,
        resource: mandateResourceOf(call.resource.scope),
        purpose: ATTEST_MANDATE_PURPOSE,
        terms: { effect: call.effect },
      };
      assertOAuthMandateIntersection(
        {
          subject: call.principal.principalId,
          tenant: call.principal.districtId,
          audience: call.grant.audience,
          clientId: call.grant.clientId,
          keyThumbprint: actor.keyThumbprint,
          scopes: call.grant.scopes,
          expiresAt: call.grant.expiresAt,
        },
        chain,
        operation,
        this.#options.requiredScopes(call.effect),
        ports.now(),
      );
      return { ok: true, mandateDigests: chain.digests };
    } catch (error) {
      return { ok: false, code: error instanceof AttestMandateError ? error.code : "mandate_verification_unavailable" };
    }
  }
}

/** One issuer key a district trusts to sign mandates. */
export interface TrustedMandateIssuer {
  /** The mandate `issuer` (for a delegate, its HTTPS client ID). */
  issuer: string;
  /** The JWS `kid` the key signs under. */
  kid: string;
  /** The public EC P-256 key. */
  jwk: AttestJwk;
  /**
   * `root` (default): may issue a chain's first mandate for any subject in the district. `delegate`:
   * an agent's key, accepted only to verify a child mandate whose parent named that key's thumbprint.
   */
  role?: "root" | "delegate";
}

/**
 * The district's live mandate revocations, consulted on every status check. A lookup that fails
 * refuses the call (`status_unavailable`): an unreadable revocation list never reads as "active".
 */
export interface MandateRevocationLookup {
  /** Whether the mandate with this payload digest (lowercase SHA-256 hex) has been revoked. */
  isRevoked(digest: string): Promise<boolean>;
}

/**
 * Verification ports over a deployment-configured key list. A mandate is active from issue to
 * `validUntil` unless its payload digest is revoked: listed in `revokedDigests` (a configuration
 * seed) or in the live `revocations`, which is read on every check, so a revocation takes effect
 * on the next call. Districts should still issue short-lived mandates.
 */
export function staticMandateTrust(options: {
  trustedIssuers: readonly TrustedMandateIssuer[];
  revokedDigests?: readonly string[];
  revocations?: MandateRevocationLookup;
  now?: () => number;
}): MandateVerificationPorts {
  const now = options.now ?? Date.now;
  const revoked = new Set(options.revokedDigests ?? []);
  const maxStatusAgeMs = 30_000;
  return {
    now,
    maxStatusAgeMs,
    async resolveKey(issuer, kid) {
      const entry = options.trustedIssuers.find((t) => t.issuer === issuer && t.kid === kid);
      if (entry === undefined) return null;
      // Never pass a private key component into verification.
      const { d: _private, ...publicJwk } = entry.jwk;
      return publicJwk;
    },
    async authorizedIssuer(issuer, _subject, kind) {
      return kind === "mandate" && options.trustedIssuers.some((t) => t.issuer === issuer && (t.role ?? "root") === "root");
    },
    async status(_statusRef, digest) {
      let isRevoked = revoked.has(digest);
      if (!isRevoked && options.revocations !== undefined) {
        try {
          isRevoked = await options.revocations.isRevoked(digest);
        } catch {
          return null;
        }
      }
      const at = now();
      return { digest, status: isRevoked ? "revoked" : "active", observedAt: at, validUntil: at + maxStatusAgeMs };
    },
  };
}
