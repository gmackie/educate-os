// Drives a district's organization MCP endpoint in production the way an outside AI client does
// (docs/educateos/mcp-validation): the built-in OAuth 2.1 flow (discovery, dynamic client
// registration, Access-gated consent, PKCE S256), then MCP calls, Management UI approvals, refresh
// rotation and refresh-replay revocation. It acts as a real staff member, so use the agents.gmac.io
// test identities (agent-inbox's access-sign-in.ts prints their CF_Authorization cookie).
//
// It speaks MCP 2026-07-28 by default: no initialize, the per-request `_meta` envelope and the
// Mcp-Method/Mcp-Name headers, `server/discover`, and URL-mode elicitation. A queued write comes back
// as `input_required` naming the approval page; `resume` retries it with the sealed requestState once
// the person has decided (approve/decline below, as the page does). PROTOCOL=2025-11-25 runs the
// legacy profile instead.
//
//   ORIGIN=https://northfield.educateos.io CF_COOKIE=<cookie> OUT_DIR=/tmp/mcp-run \
//     node scripts/demo/mcp-production-demo.ts connect "<class label substring>" [read-write|read-only]
//   node scripts/demo/mcp-production-demo.ts list [tool ...] | call <tool> '<json>' | resume [accept|cancel]
//     | approve <id> <digest> | decline <id> | overview | approvals | refresh | replay | conformance
//
// Session tokens live in $OUT_DIR/state-<host>.json (mode 0600); delete it after the run. Evidence
// lines append to $OUT_DIR/evidence-<host>.jsonl with every token redacted. `replay` revokes the
// connection's delegation by design, so run it last.
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const ORIGIN = process.env.ORIGIN!;
const COOKIE = process.env.CF_COOKIE ?? "";
const host = new URL(ORIGIN).host;
const OUT_DIR = process.env.OUT_DIR ?? ".";
const STATE = `${OUT_DIR}/state-${host}.json`;
const EVIDENCE = `${OUT_DIR}/evidence-${host}.jsonl`;
const REDIRECT = "http://127.0.0.1:8765/callback";

const PROTOCOL = process.env.PROTOCOL ?? "2026-07-28";
const MODERN = PROTOCOL === "2026-07-28";
const CLIENT_INFO = { name: "educateos-production-demo", version: "2" };
/** The pending approval prompt a `call` got back, which `resume` answers. */
type Prompt = { name: string; arguments: unknown; requestState: string; key: string; url: string };
type State = { clientId?: string; access?: string; refresh?: string; oldRefresh?: string; prompt?: Prompt };
const load = (): State => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {});
const save = (s: State) => { writeFileSync(STATE, JSON.stringify(s)); chmodSync(STATE, 0o600); };
const redact = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "string" ? x.replace(/\b(edu[amr]_[0-9a-f]{8})[0-9a-f]+/g, "$1…").replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "<jwt>") : x)));
function record(step: string, data: unknown) {
  const line = { at: new Date().toISOString(), origin: ORIGIN, step, data: redact(data) };
  appendFileSync(EVIDENCE, JSON.stringify(line) + "\n");
  console.log(JSON.stringify(line, null, 2));
}
const b64url = (b: Buffer) => b.toString("base64url");
const withCookie = (h: Record<string, string> = {}) => (COOKIE ? { ...h, cookie: `CF_Authorization=${COOKIE}` } : h);

/** One MCP request. On 2026-07-28 it carries the `_meta` envelope and the mirrored headers. */
async function rpc(method: string, params: Record<string, unknown>, token = load().access!, extraHeaders: Record<string, string> = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${token}`,
    "mcp-protocol-version": PROTOCOL,
    ...(MODERN ? { "mcp-method": method } : {}),
    ...(MODERN && typeof params.name === "string" ? { "mcp-name": params.name } : {}),
    ...extraHeaders,
  };
  const body = MODERN
    ? { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": PROTOCOL, "io.modelcontextprotocol/clientInfo": CLIENT_INFO, "io.modelcontextprotocol/clientCapabilities": { elicitation: { url: {} } } } }
    : params;
  const res = await fetch(`${ORIGIN}/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params: body }) });
  const text = await res.text();
  let parsed: unknown = text;
  try { parsed = JSON.parse(text); } catch { /* SSE or empty */ }
  return { status: res.status, wwwAuthenticate: res.headers.get("www-authenticate"), sessionId: res.headers.get("mcp-session-id"), body: parsed };
}

type CallResult = { resultType?: string; content?: { text: string }[]; structuredContent?: unknown; isError?: boolean; inputRequests?: Record<string, { method: string; params: { mode?: string; url?: string; message?: string } }>; requestState?: string; _meta?: unknown };
/** Records a tools/call answer; an approval prompt is saved for `resume`. */
function recordCall(step: string, name: string, toolArgs: unknown, r: Awaited<ReturnType<typeof rpc>>) {
  const result = (r.body as { result?: CallResult; error?: unknown }).result;
  if (result?.resultType === "input_required") {
    const [key, request] = Object.entries(result.inputRequests ?? {})[0] ?? [];
    record(step, { args: toolArgs, httpStatus: r.status, resultType: "input_required", inputRequest: request, requestState: `${result.requestState?.slice(0, 12)}…` });
    if (key !== undefined && request !== undefined && result.requestState !== undefined) {
      save({ ...load(), prompt: { name, arguments: toolArgs, requestState: result.requestState, key, url: request.params.url ?? "" } });
    }
    return;
  }
  let parsed: unknown = result?.structuredContent;
  if (parsed === undefined) {
    try { parsed = JSON.parse(result!.content![0]!.text); } catch { parsed = r.body; }
  }
  record(step, { args: toolArgs, httpStatus: r.status, resultType: result?.resultType, isError: result?.isError, result: parsed, serverInfo: (result?._meta as Record<string, unknown> | undefined)?.["io.modelcontextprotocol/serverInfo"] });
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "connect") {
  const [scopeMatch = "", access = "read-write"] = args;
  const prm = await (await fetch(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`)).json();
  const asm = await (await fetch(`${ORIGIN}/.well-known/oauth-authorization-server`)).json() as Record<string, string>;
  const unauth = await fetch(`${ORIGIN}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
  record("discovery", { protectedResource: prm, authorizationServer: asm, unauthenticatedMcp: { status: unauth.status, wwwAuthenticate: unauth.headers.get("www-authenticate") } });
  const reg = await (await fetch(asm.registration_endpoint!, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "EducateOS production demo (Claude Code)", redirect_uris: [REDIRECT], application_type: "native" }) })).json() as { client_id: string };
  record("dynamic-client-registration", reg);
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(12));
  const auth = new URL(asm.authorization_endpoint!);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: reg.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", resource: `${ORIGIN}/mcp`, scope: "mcp:tools", state })) auth.searchParams.set(k, v);
  const noCookie = await fetch(auth, { redirect: "manual" });
  record("authorize-without-access-session", { status: noCookie.status, location: noCookie.headers.get("location")?.replace(/\?.*/, "?…") });
  const consent = await fetch(auth, { headers: withCookie(), redirect: "manual" });
  const html = await consent.text();
  const nonce = /name="nonce" value="([^"]+)"/.exec(html)?.[1];
  const options = [...html.matchAll(/<option value="([^"]+)"[^>]*>([^<]+)<\/option>/g)].map((m) => ({ id: m[1]!, label: m[2]! })).filter((o) => /:/.test(o.id));
  record("consent-screen", { status: consent.status, heading: /<h1>([^<]+)/.exec(html)?.[1], shows: [...html.matchAll(/<strong>([^<]+):<\/strong>\s*(?:<span[^>]*>)?([^<]+)/g)].map((m) => `${m[1]}: ${m[2]}`), scopeOptions: options });
  if (!nonce) throw new Error(`no consent nonce (status ${consent.status})`);
  const chosen = options.find((o) => o.label.toLowerCase().includes(scopeMatch.toLowerCase())) ?? options[0]!;
  const approve = await fetch(`${ORIGIN}/oauth/authorize`, { method: "POST", redirect: "manual", headers: withCookie({ "content-type": "application/x-www-form-urlencoded" }), body: new URLSearchParams({ nonce, scopeId: chosen.id, access, durationHours: "24", decision: "approve" }) });
  const location = new URL(approve.headers.get("location")!);
  record("consent-approved", { status: approve.status, scope: chosen, access, redirectedTo: `${location.origin}${location.pathname}`, stateMatches: location.searchParams.get("state") === state, iss: location.searchParams.get("iss") });
  const tok = await (await fetch(asm.token_endpoint!, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: location.searchParams.get("code")!, client_id: reg.client_id, redirect_uri: REDIRECT, code_verifier: verifier, resource: `${ORIGIN}/mcp` }) })).json() as { access_token: string; refresh_token: string; expires_in: number; scope: string };
  const claims = JSON.parse(Buffer.from(tok.access_token.split(".")[1]!, "base64url").toString());
  record("token-exchange", { token_type: "Bearer", expires_in: tok.expires_in, scope: tok.scope, refresh: tok.refresh_token, accessClaims: claims });
  save({ clientId: reg.client_id, access: tok.access_token, refresh: tok.refresh_token });
  if (MODERN) record("mcp-server-discover", await rpc("server/discover", {}));
  else record("mcp-initialize", await rpc("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT_INFO }));
} else if (cmd === "list") {
  const r = await rpc("tools/list", {});
  const result = (r.body as { result: { tools: { name: string; annotations?: unknown; inputSchema?: unknown }[]; ttlMs?: number; cacheScope?: string; resultType?: string } }).result;
  const tools = result.tools;
  record("tools-list", { status: r.status, resultType: result.resultType, ttlMs: result.ttlMs, cacheScope: result.cacheScope, count: tools.length, names: tools.map((t) => t.name) });
  if (args[0]) console.log(JSON.stringify(tools.filter((t) => args.includes(t.name)), null, 2));
} else if (cmd === "call") {
  const toolArgs = JSON.parse(args[1] ?? "{}");
  recordCall(`tool:${args[0]}`, args[0]!, toolArgs, await rpc("tools/call", { name: args[0], arguments: toolArgs }));
} else if (cmd === "resume") {
  // The retry of a prompted call: same arguments, the elicitation's answer and the sealed state.
  const s = load();
  if (s.prompt === undefined) throw new Error("no approval prompt to resume");
  const action = args[0] ?? "accept";
  const r = await rpc("tools/call", { name: s.prompt.name, arguments: s.prompt.arguments, inputResponses: { [s.prompt.key]: { action } }, requestState: s.prompt.requestState });
  recordCall(`resume:${s.prompt.name}`, s.prompt.name, s.prompt.arguments, r);
  const { prompt: _done, ...rest } = load();
  save(rest);
} else if (cmd === "conformance") {
  // What 2026-07-28 says a server rejects, against the live endpoint.
  const token = load().access!;
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
  const raw = async (body: unknown, headers: Record<string, string>, method = "POST") => {
    const res = await fetch(`${ORIGIN}/mcp`, { method, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`, ...headers }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    let parsed: unknown = text;
    try { parsed = JSON.parse(text); } catch { /* empty */ }
    return { status: res.status, error: (parsed as { error?: unknown }).error, sessionId: res.headers.get("mcp-session-id") };
  };
  record("conformance", {
    unsupportedVersion: await raw({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { ...meta, "io.modelcontextprotocol/protocolVersion": "2099-01-01" } } }, { "mcp-protocol-version": "2099-01-01", "mcp-method": "tools/list" }),
    missingCapabilities: await raw({ jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" }),
    headerMismatch: await raw({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_my_profile", arguments: {}, _meta: meta } }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "create_announcement" }),
    unknownMethod: await raw({ jsonrpc: "2.0", id: 4, method: "nope/x", params: { _meta: meta } }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "nope/x" }),
    get: await raw(undefined, {}, "GET"),
    delete: await raw(undefined, {}, "DELETE"),
    staleSession: await raw({ jsonrpc: "2.0", id: 5, method: "tools/list", params: { _meta: meta } }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list", "mcp-session-id": "stale" }),
    forgedRequestState: await raw({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "get_my_profile", arguments: {}, requestState: "v1.e30.AAAA", inputResponses: {}, _meta: meta } }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "get_my_profile" }),
  });
} else if (cmd === "approve" || cmd === "decline") {
  const [id, digest] = args;
  const res = await fetch(`${ORIGIN}/api/teacher/tool-approvals/${id}/${cmd}`, { method: "POST", headers: withCookie({ "content-type": "application/json" }), body: JSON.stringify(cmd === "approve" ? { digest } : { reason: "not-needed" }) });
  record(`management-ui-${cmd}`, { approvalId: id, status: res.status, body: await res.json().catch(() => null) });
} else if (cmd === "overview" || cmd === "approvals") {
  const path = cmd === "overview" ? "/api/teacher/mcp" : "/api/teacher/tool-approvals";
  const res = await fetch(`${ORIGIN}${path}`, { headers: withCookie() });
  record(`management-ui-${cmd}`, { status: res.status, body: await res.json().catch(() => null) });
} else if (cmd === "refresh") {
  const s = load();
  const res = await fetch(`${ORIGIN}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: s.refresh!, client_id: s.clientId! }) });
  const tok = await res.json() as { access_token: string; refresh_token: string };
  record("refresh-rotation", { status: res.status, rotated: tok.refresh_token !== s.refresh });
  save({ ...s, access: tok.access_token, refresh: tok.refresh_token, oldRefresh: s.refresh });
} else if (cmd === "replay") {
  const s = load();
  const res = await fetch(`${ORIGIN}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: s.oldRefresh!, client_id: s.clientId! }) });
  const after = await rpc("tools/list", {});
  record("refresh-replay-detected", { replayStatus: res.status, replayBody: await res.json(), mcpAfterReplay: { status: after.status, wwwAuthenticate: after.wwwAuthenticate } });
} else {
  console.error("unknown command");
  process.exit(2);
}
