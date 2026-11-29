import { z } from "zod";
import {
  CLIENT_CAPABILITIES_META_KEY,
  createMcpHandler,
  createRequestStateCodec,
  inputRequired,
  inputResponse,
  isLegacyRequest,
  PROTOCOL_VERSION_META_KEY,
  ProtocolError,
  ProtocolErrorCode,
  Server,
  WebStandardStreamableHTTPServerTransport,
  type AuthInfo,
  type CallToolResult,
  type InputRequiredResult,
  type ListToolsResult,
  type RequestStateCodec,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { EducateOsError, type DistrictId, type VerifiedPrincipal } from "@educateos/contracts";
import { ATTEST_MANDATES_META_KEY, type SchoolToolOutcome, type SchoolToolRunner, type VerifiedClientGrant } from "@educateos/policy";
import { DPOP_AUTH_SCHEME, DPOP_HEADER, DPOP_NONCE_HEADER, DPOP_SIGNING_ALGORITHMS, DpopNonceError, DpopProofError } from "./dpop.ts";
export * from "./auth.ts";
export * from "./dpop.ts";
export * from "./tool-scopes.ts";

/** The protocol revisions served: 2026-07-28 (modern, stateless), and 2025-11-25 as the legacy profile. */
export const MCP_PROTOCOL_VERSIONS = ["2026-07-28", "2025-11-25"] as const;
const MAX_BODY_BYTES = 65536;
const Call = z.strictObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  _meta: z.record(z.string(), z.unknown()).optional(),
});
const Exchange = z.strictObject({
  grant_type: z.literal("urn:ietf:params:oauth:grant-type:token-exchange"),
  subject_token_type: z.literal("urn:ietf:params:oauth:token-type:jwt"),
  subject_token: z.string().min(1).max(16384),
});
/** How long an approval prompt's `requestState` stays valid: long enough for a person to decide. */
const APPROVAL_STATE_TTL_SECONDS = 30 * 60;

/**
 * What an approval prompt's `requestState` carries: the queued action, and the call it was minted
 * for. It is HMAC-sealed and bound to the method, principal and delegation, so it cannot be replayed
 * by anyone else or on another request.
 */
interface ApprovalState {
  approvalId: string;
  tool: string;
  argumentsDigest: string;
}

async function digestOf(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value ?? {}));
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * How an access token reached `/mcp`: its `Authorization` scheme, and for `DPoP` (RFC 9449) the
 * request's proof and the method and URL the proof must name. An authenticator that does not
 * check DPoP proofs must refuse a `DPoP` presentation.
 */
export interface McpTokenPresentation {
  /** `Bearer`, or `DPoP` for a sender-constrained token. */
  scheme: "Bearer" | "DPoP";
  /** The `DPoP` header's proof, when one was sent. */
  proof?: string;
  /** The request method. */
  method: string;
  /** The request URL, at the resource's public origin. */
  url: string;
}

/**
 * What the transport needs to know who a bearer token acts for: `SchoolTokenAuthority`, or a
 * protected-resource authority such as `DelegatedResourceAuthority`. `authenticate` throws to
 * refuse: an `EducateOsError` with code `forbidden` is answered 403, anything else 401.
 */
export interface McpAuthenticator {
  /** The verified subject a bearer token acts for, delegation included. */
  authenticate(token: string): Promise<VerifiedPrincipal>;
  /**
   * As `authenticate`, for a token presented as `presentation` (`Bearer` when absent), also
   * returning what was verified about the token's OAuth client, which binds an Attest agent mandate
   * chain to the caller (ADR-0017). Absent, or without a `grant` (a personal token), a call that
   * carries a mandate chain is refused; absent, a `DPoP` presentation is refused. `dpopNonce`, when
   * returned, is sent back as `DPoP-Nonce` (RFC 9449 §8.2); a proof refused only for its nonce throws
   * `DpopNonceError`, answered `use_dpop_nonce` with that error's nonce.
   */
  authenticateWithGrant?(token: string, presentation?: McpTokenPresentation): Promise<{ principal: VerifiedPrincipal; grant?: VerifiedClientGrant; dpopNonce?: string }>;
  /** The narrow JSON token exchange behind POST `/token`; absent, `/token` is not served. */
  exchange?(assertion: string): Promise<unknown>;
}

/**
 * Standalone Fetch/Worker API. Supply the same district runner and durable approval queue as the
 * HTTP/LTI application. There is no MCP approval endpoint, and every write requires a person.
 *
 * Serves MCP 2026-07-28 statelessly (`server/discover`, the `Mcp-Method`/`Mcp-Name` headers and
 * the per-request `_meta` envelope) and 2025-11-25 as the legacy stateless profile, through the
 * pinned official SDK. The bearer token is authenticated before the SDK reads the body, on every
 * request, listings included: a listing's cache hint is `ttlMs: 0` and `cacheScope: private`, and
 * no cached listing stands in for authorization.
 */
export function createSchoolMcpApi(options: {
  districtId: DistrictId;
  runner: SchoolToolRunner;
  tokens: McpAuthenticator;
  /** Exact browser origins allowed; absent Origin permits non-browser clients. */
  allowedOrigins: readonly string[];
  /** When true, tools marked `effect: "draft"` execute immediately while consequential writes still queue for human approval. */
  allowDrafts?: boolean;
  /**
   * Canonical public origin and trusted authorization servers for RFC 9728 discovery. `dpop`, when
   * the authorization server issues DPoP-bound tokens (RFC 9449), is advertised as
   * `dpop_signing_alg_values_supported` and `dpop_bound_access_tokens_required`, and names the
   * algorithms a `DPoP` 401 challenge offers.
   */
  resource?: {
    origin: string;
    authorizationServers: readonly string[];
    scopes: readonly string[];
    dpop?: { algorithms: readonly string[]; required: boolean };
  };
  /**
   * The page where a person decides a queued call, by approval ID. Given with `requestStateKey`, a
   * 2026-07-28 client that declares URL-mode elicitation is sent there as a multi-round-trip
   * `input_required` result, and its retry reports what the person decided. Every queued outcome
   * also names it as `decideAt`, so any client can show the link.
   */
  approvalUrl?: (approvalId: string) => string;
  /** At least 32 bytes of secret for sealing `requestState`; absent, no approval prompt is sent. */
  requestStateKey?: () => Promise<Uint8Array>;
  /**
   * Per-tool scopes (scopes.md), such as `toolScopeCheck`: whether a token with `scopes` may call
   * `tool`. Given, a call whose verified OAuth grant fails it gets a `forbidden` outcome and never
   * reaches the runner. A call with no grant (a personal token) is not checked.
   */
  toolScopes?: (tool: string, scopes: readonly string[]) => boolean;
}) {
  let codec: Promise<RequestStateCodec<ApprovalState>> | undefined;
  /** The `requestState` codec, bound to the method and to who the bearer token acts for. */
  const stateCodec = () => {
    if (options.requestStateKey === undefined) throw new Error("No requestState key");
    codec ??= options.requestStateKey().then((key) => createRequestStateCodec<ApprovalState>({
      key,
      ttlSeconds: APPROVAL_STATE_TTL_SECONDS,
      bind: (ctx) => {
        const principal = (ctx.http?.authInfo?.extra as { principal?: VerifiedPrincipal } | undefined)?.principal;
        if (principal === undefined) throw new Error("Unauthenticated MCP request");
        return [ctx.mcpReq.method, principal.districtId, principal.principalId, principal.delegationId ?? ""].join("\0");
      },
    })).catch((error: unknown) => {
      codec = undefined;
      throw error;
    });
    return codec;
  };
  const prompts = options.approvalUrl !== undefined && options.requestStateKey !== undefined;

  /** The tool result for an outcome: its JSON as text, and as structured content. */
  const toolResult = (outcome: SchoolToolOutcome | Record<string, unknown>): CallToolResult => ({
    content: [{ type: "text", text: JSON.stringify(outcome) }],
    structuredContent: outcome as Record<string, unknown>,
    isError: outcome.status === "error",
  });
  /** A queued outcome, naming where a person decides it. */
  const withDecideAt = (outcome: SchoolToolOutcome): SchoolToolOutcome | Record<string, unknown> =>
    outcome.status === "approval-required" && outcome.approvalId !== undefined && options.approvalUrl !== undefined
      ? { ...outcome, decideAt: options.approvalUrl(outcome.approvalId) }
      : outcome;
  /** Whether this request may carry a URL-mode elicitation: 2026-07-28, and the client declared it. */
  const mayPrompt = (ctx: ServerContext): boolean => {
    const envelope = (ctx.mcpReq.envelope ?? {}) as Record<string, unknown>;
    const capabilities = envelope[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: { url?: unknown } } | undefined;
    return prompts && envelope[PROTOCOL_VERSION_META_KEY] === "2026-07-28" && capabilities?.elicitation?.url !== undefined;
  };
  /** Sends the person to decide the queued action; the retry carries the sealed state back. */
  const approvalPrompt = async (ctx: ServerContext, state: ApprovalState, needs: string | undefined): Promise<InputRequiredResult> =>
    inputRequired({
      inputRequests: {
        [`decide-${state.approvalId}`]: inputRequired.elicitUrl({
          message: needs === "approval"
            ? `This change needs approval in EducateOS before it runs. Open the page to review it (${state.tool}).`
            : `Confirm this change in EducateOS before it runs. Open the page to review it (${state.tool}).`,
          url: options.approvalUrl!(state.approvalId),
        }),
      },
      requestState: await (await stateCodec()).mint(state, ctx),
    });

  /** One request's server, acting for the subject the bearer token was verified as. */
  function serverFor(principal: VerifiedPrincipal, bearerToken?: string, grant?: VerifiedClientGrant): Server {
    const server = new Server(
      { name: "educateos-school-tools", version: "0.3.0" },
      {
        capabilities: { tools: {} },
        supportedProtocolVersions: [...MCP_PROTOCOL_VERSIONS],
        // A listing is private to its caller and never cached: each request is authorized again.
        cacheHints: { "tools/list": { ttlMs: 0, cacheScope: "private" } },
        ...(prompts ? { requestState: { verify: async (wire: string, ctx: ServerContext) => (await stateCodec()).verify(wire, ctx) } } : {}),
      },
    );
    server.setRequestHandler("tools/list", () => ({ tools: options.runner.list() }) as ListToolsResult);
    server.setRequestHandler("tools/call", async (request, ctx) => {
      const call = Call.safeParse(request.params);
      if (!call.success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid parameters");
      if (grant !== undefined && options.toolScopes !== undefined && !options.toolScopes(call.data.name, grant.scopes)) {
        return toolResult({ status: "error", error: { code: "forbidden", message: "The access token's scopes do not include this tool.", correlationId: crypto.randomUUID() } });
      }
      const argumentsDigest = await digestOf(call.data.arguments);
      const state = ctx.mcpReq.requestState<ApprovalState | string>();
      if (state !== undefined) {
        // Only state this server sealed reaches here (the codec verified it); anything else is refused.
        if (typeof state === "string" || state.tool !== call.data.name || state.argumentsDigest !== argumentsDigest) {
          throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid or expired requestState");
        }
        return await followUp(ctx, state);
      }
      const rawPresentations = call.data._meta?.["attest.presentations"];
      const attestPresentations = Array.isArray(rawPresentations)
        ? rawPresentations.filter(
          (item): item is { requestId: string; result: string } =>
            item !== null &&
            typeof item === "object" &&
            typeof (item as { requestId?: unknown }).requestId === "string" &&
            typeof (item as { result?: unknown }).result === "string",
        )
        : undefined;
      // An Attest agent mandate chain (compact JWS, root first) is passed on as sent, never
      // filtered: the runner verifies it, and anything present that does not verify refuses.
      const attestMandates = call.data._meta?.[ATTEST_MANDATES_META_KEY];
      let outcome: SchoolToolOutcome;
      try {
        outcome = await options.runner.invoke(
          { principal, channel: "mcp-tool" },
          call.data.name,
          call.data.arguments,
          {
            confirmWrites: true,
            ...(options.allowDrafts === true ? { allowDrafts: true } : {}),
            ...(attestPresentations !== undefined && attestPresentations.length > 0 ? { attestPresentations } : {}),
            ...(bearerToken === undefined ? {} : { bearerToken }),
            ...(attestMandates === undefined ? {} : { attestMandates }),
            ...(grant === undefined ? {} : { clientGrant: grant }),
          },
        );
      } catch {
        throw new ProtocolError(ProtocolErrorCode.InternalError, "Tool service unavailable");
      }
      if (outcome.status === "approval-required" && outcome.approvalId !== undefined && mayPrompt(ctx)) {
        return await approvalPrompt(ctx, { approvalId: outcome.approvalId, tool: call.data.name, argumentsDigest }, outcome.needs);
      }
      return toolResult(withDecideAt(outcome));
    });
    /**
     * The retry of a prompted call: reports what the person decided. It never runs the tool; an
     * approval over http already did. Still waiting after the person dismissed or finished with the
     * page, it answers that the call is queued rather than prompting again.
     */
    async function followUp(ctx: ServerContext, state: ApprovalState): Promise<CallToolResult | InputRequiredResult> {
      let status;
      try {
        status = await options.runner.requestStatus(principal, state.approvalId);
      } catch {
        throw new ProtocolError(ProtocolErrorCode.InternalError, "Tool service unavailable");
      }
      const correlationId = crypto.randomUUID();
      if (status === undefined || status.tool !== state.tool) {
        return toolResult({ status: "error", error: { code: "not-found", message: "There is no such request.", correlationId } });
      }
      switch (status.state) {
        case "applied":
          return toolResult({ status: "applied", approvalId: status.approvalId, correlationId });
        case "declined":
          return toolResult({
            status: "declined",
            approvalId: status.approvalId,
            correlationId,
            ...(status.declineReason === undefined ? {} : { reason: status.declineReason }),
          });
        case "expired":
          return toolResult({ status: "error", error: { code: "conflict", message: "This request has expired.", correlationId } });
        case "pending":
        case "claimed": {
          const answered = inputResponse(ctx.mcpReq.inputResponses, `decide-${state.approvalId}`);
          if (answered.kind === "missing" && mayPrompt(ctx)) return await approvalPrompt(ctx, state, status.needs);
          return toolResult(withDecideAt({ status: "approval-required", correlationId, approvalId: status.approvalId, needs: status.needs }));
        }
      }
    }
    return server;
  }
  const principalOf = (authInfo: AuthInfo | undefined): { principal: VerifiedPrincipal; bearerToken?: string; grant?: VerifiedClientGrant } => {
    const extra = authInfo?.extra as { principal?: VerifiedPrincipal; bearerToken?: string; grant?: VerifiedClientGrant } | undefined;
    if (extra?.principal === undefined) throw new Error("Unauthenticated MCP request");
    return {
      principal: extra.principal,
      ...(extra.bearerToken === undefined ? {} : { bearerToken: extra.bearerToken }),
      ...(extra.grant === undefined ? {} : { grant: extra.grant }),
    };
  };
  const modern = createMcpHandler(({ authInfo }) => {
    const { principal, bearerToken, grant } = principalOf(authInfo);
    return serverFor(principal, bearerToken, grant);
  }, {
    legacy: "reject",
    responseMode: "json",
    maxRequestBodySize: MAX_BODY_BYTES,
  });
  /** The 2025-11-25 profile: one stateless exchange per request, answered as JSON rather than SSE. */
  async function legacy(request: Request, authInfo: AuthInfo): Promise<Response> {
    const { principal, bearerToken, grant } = principalOf(authInfo);
    const server = serverFor(principal, bearerToken, grant);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: MAX_BODY_BYTES,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(request, { authInfo });
    } finally {
      await server.close();
    }
  }
  return {
    async fetch(request: Request): Promise<Response> {
      const response = await serve(request);
      const headers = new Headers(response.headers);
      headers.set("cache-control", "no-store");
      headers.set("x-content-type-options", "nosniff");
      headers.set("vary", "Origin");
      const origin = request.headers.get("origin");
      if (origin && options.allowedOrigins.includes(origin)) {
        headers.set("access-control-allow-origin", origin);
        headers.set("access-control-expose-headers", `WWW-Authenticate, MCP-Protocol-Version, ${DPOP_NONCE_HEADER}`);
      }
      return new Response(response.body, { status: response.status, headers });
    },
  };
  async function serve(request: Request): Promise<Response> {
      const path = new URL(request.url).pathname;
      if (options.resource && new URL(request.url).origin !== options.resource.origin)
        return json({ error: "forbidden" }, 403);
      const origin = request.headers.get("origin");
      if (origin !== null && !options.allowedOrigins.includes(origin))
        return json({ error: "forbidden" }, 403);
      if (options.resource && (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp")) {
        if (request.method !== "GET") return new Response(null, { status: 405, headers: { allow: "GET" } });
        const dpop = options.resource.dpop;
        return json({ resource: `${options.resource.origin}/mcp`, authorization_servers: options.resource.authorizationServers,
          scopes_supported: options.resource.scopes, bearer_methods_supported: ["header"],
          ...(dpop === undefined ? {} : { dpop_signing_alg_values_supported: dpop.algorithms, dpop_bound_access_tokens_required: dpop.required }) });
      }
      if (path !== "/mcp" && (path !== "/token" || options.tokens.exchange === undefined)) return json({ error: "not_found" }, 404);
      if (request.method === "OPTIONS" && origin !== null) {
        const requested = (request.headers.get("access-control-request-headers") ?? "").toLowerCase().split(",").map((v) => v.trim()).filter(Boolean);
        const allowed = ["authorization", "content-type", "dpop", "mcp-protocol-version", "mcp-method", "mcp-name"];
        if (request.headers.get("access-control-request-method") !== "POST" || requested.some((h) => !allowed.includes(h)))
          return json({ error: "forbidden" }, 403);
        return new Response(null, { status: 204, headers: {
          "access-control-allow-methods": "POST", "access-control-allow-headers": allowed.join(", "),
        } });
      }
      if (request.method !== "POST")
        return new Response(null, { status: 405, headers: { allow: "POST" } });
      if (request.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "application/json")
        return json({ error: "unsupported_media_type" }, 415);
      if (path === "/token") {
        // Bounded streaming read: Content-Length is untrusted and may be absent.
        let body: unknown;
        try {
          body = JSON.parse(await limitedBody(request));
        } catch {
          return json({ error: "invalid_request" }, 400);
        }
        const parsed = Exchange.safeParse(body);
        if (!parsed.success) return json({ error: "invalid_request" }, 400);
        try {
          return json(await options.tokens.exchange!(parsed.data.subject_token));
        } catch {
          return json({ error: "invalid_grant" }, 400);
        }
      }
      let principal: VerifiedPrincipal;
      let grant: VerifiedClientGrant | undefined;
      let dpopNonce: string | undefined;
      // `Bearer <token>`, or `DPoP <token>` with its proof in the `DPoP` header (RFC 9449 §7.1).
      const credential = /^(Bearer|DPoP) ([^\s]+)$/i.exec(request.headers.get("authorization") ?? "");
      const scheme: McpTokenPresentation["scheme"] = credential?.[1]?.toLowerCase() === "dpop" ? DPOP_AUTH_SCHEME : "Bearer";
      const bearer = credential?.[2];
      const proof = request.headers.get(DPOP_HEADER);
      try {
        if (!bearer || bearer.length > 16384) throw new Error("Missing bearer");
        const presentation: McpTokenPresentation = { scheme, method: request.method, url: request.url, ...(proof === null ? {} : { proof }) };
        if (options.tokens.authenticateWithGrant !== undefined) {
          ({ principal, grant, dpopNonce } = await options.tokens.authenticateWithGrant(bearer, presentation));
        } else {
          if (scheme === DPOP_AUTH_SCHEME) throw new Error("DPoP is not supported by this authenticator");
          principal = await options.tokens.authenticate(bearer);
        }
        if (principal.districtId !== options.districtId) throw new Error("Wrong district");
      } catch (error) {
        // When an external authorization server (e.g. Nathan) or its JWKS is temporarily unreachable,
        // fail closed with 503 so clients retry instead of discarding a valid token.
        if (error instanceof EducateOsError && error.code === "unavailable") {
          return Response.json(
            { error: "temporarily_unavailable" },
            { status: 503, headers: { "cache-control": "no-store", "retry-after": "5" } },
          );
        }
        // A good token whose client may not act here: 403, so the client does not loop on sign-in.
        if (error instanceof EducateOsError && error.code === "forbidden") return json({ error: "forbidden" }, 403);
        if (scheme === DPOP_AUTH_SCHEME || error instanceof DpopProofError) {
          // RFC 9449 §7.1: a DPoP challenge, naming the proof as the fault when it was, and §9:
          // `use_dpop_nonce` with the nonce to retry with when only the nonce was missing or stale.
          const algs = (options.resource?.dpop?.algorithms ?? DPOP_SIGNING_ALGORITHMS).join(" ");
          const metadata = options.resource
            ? `, resource_metadata="${options.resource.origin}/.well-known/oauth-protected-resource/mcp", scope="${options.resource.scopes.join(" ")}"`
            : "";
          const code = error instanceof DpopNonceError ? "use_dpop_nonce" : error instanceof DpopProofError ? "invalid_dpop_proof" : "invalid_token";
          return new Response(null, {
            status: 401,
            headers: {
              "www-authenticate": `DPoP error="${code}", algs="${algs}"${metadata}`,
              "cache-control": "no-store",
              ...(error instanceof DpopNonceError ? { [DPOP_NONCE_HEADER]: error.nonce } : {}),
            },
          });
        }
        return new Response(null, {
          status: 401,
          headers: { "www-authenticate": options.resource
            ? `Bearer ${bearer === undefined ? "" : 'error="invalid_token", '}resource_metadata="${options.resource.origin}/.well-known/oauth-protected-resource/mcp", scope="${options.resource.scopes.join(" ")}"`
            : bearer === undefined ? "Bearer" : 'Bearer error="invalid_token"', "cache-control": "no-store" },
        });
      }
      // The SDK never derives authInfo from headers: it carries only the subject verified above.
      const authInfo: AuthInfo = { token: "", clientId: "", scopes: [], extra: { principal, bearerToken: bearer, ...(grant === undefined ? {} : { grant }) } };
      const response = (await isLegacyRequest(request, undefined, { maxRequestBodySize: MAX_BODY_BYTES }))
        ? await legacy(request, authInfo)
        : await modern.fetch(request, { authInfo });
      if (dpopNonce === undefined) return response;
      const headers = new Headers(response.headers);
      headers.set(DPOP_NONCE_HEADER, dpopNonce);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}

async function limitedBody(request: Request): Promise<string> {
  if (!request.body) throw new Error("Missing body");
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let length = 0;
  let result = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return result + decoder.decode();
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) throw new Error("Body too large");
      result += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}
export * from "./token-store.ts";
export * from "./oauth-server.ts";
export * from "./lms-tools.ts";
export * from "./nathan-auth.ts";
