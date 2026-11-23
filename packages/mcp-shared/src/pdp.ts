// Optional, administrator-configured outbound policy for MCP tool calls: before a tool call runs, a
// Gatekeeper policy decision point (PDP) may narrow what `tools.ts` decided. It can refuse a call or
// force one into the approval queue; it can never widen access, skip an approval, or turn a queued
// write into an auto-applied one. Every failure to get a clear answer refuses the call.
//
// Absent configuration means no check at all, which is exactly the behaviour without this module.
// A connector never configures it for itself: it reads deployment variables (and an optional
// service binding) that only the administrator sets. See the README.
//
// The wire protocols are Gatekeeper's own (`POST /api/tenants/:tenant/authorize`) and OpenID AuthZEN
// 1.0 (`POST /api/access/v1/evaluation`). A narrow client is kept here rather than reusing
// `@educateos/policy`'s inbound overlay, which is typed against EducateOS district contracts and
// would make this generic Workshop library depend on them.

/** Deployment variables that configure the outbound policy. Each Worker's `Env` satisfies it. */
export type OutboundPolicyEnv = {
  /** Bare `https://` origin of the Gatekeeper Worker. Setting any `MCP_PDP_*` var turns the check on. */
  MCP_PDP_ORIGIN?: string;
  /** Gatekeeper tenant the deployment's calls are evaluated in. */
  MCP_PDP_TENANT?: string;
  /** `"tenant-authorize"` (default) or `"authzen"`. */
  MCP_PDP_PROTOCOL?: string;
  /** Bearer credential of this deployment's own PEP principal at Gatekeeper (a secret). */
  MCP_PDP_TOKEN?: string;
  /** Prefix of the canonical action key; default `workshop.mcp`. */
  MCP_PDP_ACTION_PREFIX?: string;
  /** AuthZEN only: the verified subject id the PEP credential represents. */
  MCP_PDP_AUTHZEN_SUBJECT?: string;
  /** Optional service binding to the Gatekeeper Worker, used instead of the public internet. */
  MCP_PDP?: Fetcher;
};

/** What the policy is asked about one tool call. Never the call's arguments. */
export type ToolPolicyRequest = {
  /** The tool's wire name. */
  toolName: string;
  /** The endpoint, of which only host and path are sent. */
  endpoint: string;
  /** How `tools.ts` classified the call: `read` runs as an observation, `write` is queued. */
  classification: "read" | "write";
  /**
   * The Workshop's user assertion for the call (`ApprovalQueue.getUserAssertion()`), when the
   * deployment issues one to this connector. It is sent in {@link USER_ASSERTION_HEADER} and, for
   * AuthZEN, names the subject. Never logged.
   */
  userAssertion?: string;
};

/**
 * The request header carrying the Workshop's user assertion to the PDP. The PEP credential still
 * authenticates the Worker; the assertion only names the user, and the PDP verifies it against
 * the Workshop's published keys.
 */
export const USER_ASSERTION_HEADER = "workshop-user-assertion";

/** A narrowing verdict. Only `allow` and `require-approval` let a call proceed. */
export type ToolPolicyVerdict =
  | { outcome: "allow"; decisionId?: string }
  | { outcome: "deny"; reason: string; decisionId?: string }
  | { outcome: "require-approval"; reason: string; decisionId?: string }
  // A challenge the connector cannot answer, an outage, a redirect, a malformed reply, or a
  // misconfiguration. Always refuses.
  | { outcome: "indeterminate"; reason: string; decisionId?: string };

/** Asks the configured PDP about one tool call. */
export type ToolPolicy = {
  evaluate(request: ToolPolicyRequest): Promise<ToolPolicyVerdict>;
};

/** Options for {@link createGatekeeperToolPolicy}; the env reader fills them from `MCP_PDP_*`. */
export type GatekeeperToolPolicyOptions = {
  origin: string;
  tenant: string;
  protocol?: "tenant-authorize" | "authzen";
  token: string;
  actionPrefix?: string;
  authzenSubject?: string;
  timeoutMs?: number;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
};

const DEFAULT_ACTION_PREFIX = "workshop.mcp";
const DEFAULT_TIMEOUT_MS = 2_500;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_REASON_CHARS = 128;
// Gatekeeper's `validActionKey`: `/api/tenants/:tenant/authorize` rejects anything else.
const ACTION_KEY = /^[a-zA-Z][a-zA-Z0-9._-]{0,127}$/;
const TENANT = /^[a-z0-9._-]{1,64}$/;
const MAX_RESOURCE_CHARS = 256;
// Gatekeeper evaluates `allow` with these obligations as complete: it writes the durable audit
// record itself before releasing the decision. Any other obligation is one this connector cannot
// fulfil, so the allow is not acted on.
const FULFILLED_OBLIGATIONS = new Set(["durableAudit"]);

/** The canonical action key for one tool, or undefined when the name cannot form one. */
export function toolActionKey(toolName: string, prefix = DEFAULT_ACTION_PREFIX): string | undefined {
  const key = `${prefix}.${toolName}`;
  return ACTION_KEY.test(key) ? key : undefined;
}

/** The resource id sent for an endpoint: host and path, never the query or fragment. */
export function toolResourceId(endpoint: string): string | undefined {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return undefined;
  }
  const id = `mcp:${url.host}${url.pathname}`;
  return id.length <= MAX_RESOURCE_CHARS ? id : undefined;
}

// The `sub` of a user assertion, read without verifying it: it came from the Workshop over RPC, and
// the PDP verifies the signature. Undefined unless it is a well-formed compact JWS naming someone.
function assertionSubject(assertion: string): string | undefined {
  const parts = assertion.split(".");
  if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))
      || assertion.length > 4096) {
    return undefined;
  }
  try {
    const claims: unknown = JSON.parse(atob(parts[1]!.replaceAll("-", "+").replaceAll("_", "/")));
    const sub = (claims as { sub?: unknown } | null)?.sub;
    return typeof sub === "string" && /^[\x21-\x7e]{1,256}$/.test(sub) ? sub : undefined;
  } catch {
    return undefined;
  }
}

function refuseAll(reason: string): ToolPolicy {
  return { evaluate: async () => ({ outcome: "indeterminate", reason }) };
}

function bounded(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0
    ? value.slice(0, MAX_REASON_CHARS)
    : undefined;
}

async function readBoundedJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("empty");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new Error("too large");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/**
 * A {@link ToolPolicy} backed by a Gatekeeper Worker. The request carries the canonical action, the
 * endpoint as the resource, and the classification as the purpose; identity is the PEP credential,
 * which Gatekeeper verifies (its decision bodies never accept a subject asserted in JSON). A user
 * assertion, when the request has one, travels beside it in {@link USER_ASSERTION_HEADER} for the
 * PDP to verify, and becomes the AuthZEN subject; a malformed one refuses the call. Redirects
 * are refused, the reply is bounded, and every outcome other than a well-formed `allow`, `deny`, or
 * approval challenge is `indeterminate`.
 */
export function createGatekeeperToolPolicy(options: GatekeeperToolPolicyOptions): ToolPolicy {
  let origin: string;
  try {
    const url = new URL(options.origin);
    if (url.protocol !== "https:" || url.origin !== options.origin || url.username || url.password) {
      return refuseAll("pdp_misconfigured");
    }
    origin = url.origin;
  } catch {
    return refuseAll("pdp_misconfigured");
  }
  const protocol = options.protocol ?? "tenant-authorize";
  const prefix = options.actionPrefix ?? DEFAULT_ACTION_PREFIX;
  if (!TENANT.test(options.tenant) || !options.token || !ACTION_KEY.test(`${prefix}.x`)
      || (protocol === "authzen" && !options.authzenSubject)) {
    return refuseAll("pdp_misconfigured");
  }
  const timeoutMs = Math.min(Math.max(100, options.timeoutMs ?? DEFAULT_TIMEOUT_MS), 10_000);
  const fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));

  return {
    async evaluate(request) {
      const action = toolActionKey(request.toolName, prefix);
      const resourceId = toolResourceId(request.endpoint);
      if (action === undefined) {
        return { outcome: "indeterminate", reason: "tool_name_unrepresentable" };
      }
      if (resourceId === undefined) {
        return { outcome: "indeterminate", reason: "endpoint_unrepresentable" };
      }
      const purpose = `mcp.tool.${request.classification}`;
      const assertion = request.userAssertion;
      const user = assertion === undefined ? undefined : assertionSubject(assertion);
      if (assertion !== undefined && user === undefined) {
        return { outcome: "indeterminate", reason: "user_assertion_malformed" };
      }

      const url = protocol === "authzen"
        ? `${origin}/api/access/v1/evaluation`
        : `${origin}/api/tenants/${encodeURIComponent(options.tenant)}/authorize`;
      const body = protocol === "authzen"
        ? {
            subject: user === undefined
              ? { type: "service", id: options.authzenSubject }
              : { type: "user", id: user },
            action: { name: action },
            resource: { type: "mcp-server", id: resourceId },
            context: { purpose },
          }
        : { action, resourceId, purpose };

      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          redirect: "manual",
          headers: {
            authorization: `Bearer ${options.token}`,
            "content-type": "application/json",
            accept: "application/json",
            ...(assertion === undefined ? {} : { [USER_ASSERTION_HEADER]: assertion }),
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        return { outcome: "indeterminate", reason: "pdp_unreachable" };
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        return {
          outcome: "indeterminate",
          reason: response.status >= 300 && response.status < 400
            ? "pdp_redirect_refused"
            : `pdp_http_${response.status}`,
        };
      }

      let raw: unknown;
      try {
        raw = await readBoundedJson(response);
      } catch {
        return { outcome: "indeterminate", reason: "pdp_malformed_response" };
      }
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        return { outcome: "indeterminate", reason: "pdp_malformed_response" };
      }
      const data = raw as Record<string, unknown>;

      if (protocol === "authzen") {
        // AuthZEN 1.0 has no approval outcome: a challenge or indeterminate state is `false`.
        if (data.decision === true) return { outcome: "allow" };
        if (data.decision === false) return { outcome: "deny", reason: "authzen_denied" };
        return { outcome: "indeterminate", reason: "pdp_malformed_response" };
      }

      const decisionId = bounded(data.decisionId);
      const withId = decisionId === undefined ? {} : { decisionId };
      const reason = bounded(data.reason) ?? "gatekeeper_policy";
      switch (data.outcome) {
        case "allow": {
          const obligations = data.obligations ?? [];
          if (!Array.isArray(obligations)
              || obligations.some(item => !FULFILLED_OBLIGATIONS.has(item as string))) {
            return { outcome: "indeterminate", reason: "unfulfillable_obligation", ...withId };
          }
          return { outcome: "allow", ...withId };
        }
        case "deny":
          return { outcome: "deny", reason, ...withId };
        case "challenge":
          // A second-party approval is the one challenge this connector can meet: by queueing the
          // call for a person. MFA and Attest presentations have no channel here.
          return reason === "approval_required"
            ? { outcome: "require-approval", reason, ...withId }
            : {
                outcome: "indeterminate",
                reason: `unanswerable_challenge:${reason}`.slice(0, MAX_REASON_CHARS),
                ...withId,
              };
        case "indeterminate":
          return { outcome: "indeterminate", reason, ...withId };
        default:
          return { outcome: "indeterminate", reason: "pdp_unknown_outcome", ...withId };
      }
    },
  };
}

/**
 * The deployment's outbound policy, or undefined when none is configured. Read it at each point of
 * use, so a change of configuration applies without reconnecting. A partial or invalid
 * configuration does not fall back to no check: it refuses every call, since an administrator who
 * set any of these variables meant calls to be checked.
 */
export function readToolPolicy(env: OutboundPolicyEnv): ToolPolicy | undefined {
  const origin = env.MCP_PDP_ORIGIN?.trim();
  const tenant = env.MCP_PDP_TENANT?.trim();
  const protocol = env.MCP_PDP_PROTOCOL?.trim().toLowerCase();
  const token = env.MCP_PDP_TOKEN;
  const actionPrefix = env.MCP_PDP_ACTION_PREFIX?.trim();
  const authzenSubject = env.MCP_PDP_AUTHZEN_SUBJECT?.trim();
  if (!origin && !tenant && !protocol && !token && !actionPrefix && !authzenSubject && !env.MCP_PDP) {
    return undefined;
  }
  if (!origin || !tenant || !token
      || (protocol && protocol !== "tenant-authorize" && protocol !== "authzen")) {
    return refuseAll("pdp_misconfigured");
  }
  const binding = env.MCP_PDP;
  return createGatekeeperToolPolicy({
    origin,
    tenant,
    token,
    protocol: protocol === "authzen" ? "authzen" : "tenant-authorize",
    ...(actionPrefix ? { actionPrefix } : {}),
    ...(authzenSubject ? { authzenSubject } : {}),
    ...(binding ? { fetch: (url, init) => binding.fetch(url, init) } : {}),
  });
}

/** The user-facing refusal for a verdict that does not let a call proceed. */
export function toolPolicyRefusal(
  verdict: Extract<ToolPolicyVerdict, { outcome: "deny" | "indeterminate" }>,
  toolName: string,
  serverName: string,
): string {
  const ref = verdict.decisionId === undefined ? "" : ` (decision ${verdict.decisionId})`;
  return verdict.outcome === "deny"
    ? `This deployment's access policy does not allow calling "${toolName}" on ${serverName}${ref}.`
    : `Calling "${toolName}" on ${serverName} was refused because this deployment's access policy ` +
      `could not confirm it is allowed${ref}. Try again later, or ask an administrator.`;
}
