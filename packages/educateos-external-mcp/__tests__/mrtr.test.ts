import { describe, expect, it, vi } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createRequestStateCodec, type ServerContext } from "@modelcontextprotocol/server";
import { NORTHFIELD } from "@educateos/fixtures";
import { authorityFor, createDistrictApp, inMemoryDistrictStores } from "@educateos/district-app";
import { AcademicDirectory } from "@educateos/academics";
import { SchoolToolRunner } from "@educateos/policy";
import { createSchoolMcpApi } from "../src/index.ts";
import { createBuiltInMcpOAuth, InMemoryMcpOAuthStorage } from "../src/oauth-server.ts";
import { lmsSchoolTools } from "../src/lms-tools.ts";

const ORIGIN = "https://school.northfield.example";
const RESOURCE = `${ORIGIN}/mcp`;
const MORGAN = NORTHFIELD.principals.find((p) => p.id === "prn_nf-morgan-lee")!;
const BIO = NORTHFIELD.offerings.find((o) => o.id === "off_nf-bio-fall-p2")!;
const MODERN = "2026-07-28";
const asMorgan = (correlationId: string) => ({
  principal: { districtId: MORGAN.districtId, principalId: MORGAN.id },
  channel: "http" as const,
  correlationId,
  origin: ORIGIN,
});
const approvalPage = (id: string) => `${ORIGIN}/teach/#/mcp/${id}`;

/** A district with built-in OAuth, the LMS-lite tools and approval prompts turned on. */
async function district(prompts = true) {
  const stores = inMemoryDistrictStores(NORTHFIELD);
  const app = await createDistrictApp({
    stores,
    authority: "local",
    verifyRequest: async () => undefined,
    importFetch: async () => { throw new Error("not used"); },
  });
  const directory = new AcademicDirectory({ store: stores.directory, authority: authorityFor("local"), authorizer: app.engine });
  const oauth = createBuiltInMcpOAuth({
    origin: ORIGIN,
    districtId: app.districtId,
    allowedOrigins: [],
    storage: new InMemoryMcpOAuthStorage(),
    directory: async () => (await stores.directory.load()).snapshot,
    delegations: stores.delegations,
    policy: app.engine,
    mcpTokens: stores.mcpTokens,
    authenticateBrowser: async () => ({ principalId: MORGAN.id, districtId: MORGAN.districtId }),
  });
  const runner = new SchoolToolRunner({ engine: app.engine, tools: lmsSchoolTools(app, stores.directory, directory), approvals: { store: stores.toolApprovals } });
  // The teacher decides queued calls through the district app, as the approval page does.
  app.configureMcp({
    status: { enabled: true, endpoint: RESOURCE, authMode: "builtin", issuer: ORIGIN, allowDrafts: true, allowedOrigins: [], toolCount: 0 },
    tools: () => [],
    runner: () => runner,
  });
  const mcp = createSchoolMcpApi({
    districtId: app.districtId,
    runner,
    tokens: oauth,
    allowedOrigins: [],
    allowDrafts: true,
    resource: { origin: ORIGIN, authorizationServers: [ORIGIN], scopes: ["mcp:tools"] },
    ...(prompts ? { approvalUrl: approvalPage, requestStateKey: () => oauth.requestStateKey() } : {}),
  });
  let n = 0;
  /** A personal read-write token for Morgan's class, as the Management UI mints it. */
  const token = async () => (await app.callForTool(
    "teacher.createMcpToken",
    { body: { label: `CLI ${++n}`, scope: { level: "offering", districtId: BIO.districtId, schoolId: BIO.schoolId, offeringId: BIO.id }, access: "read-write", durationHours: 24 } },
    asMorgan(`cor-mint-${n}`),
  )).token as string;
  const approve = (approvalId: string) => app.callForTool("teacher.approveToolAction", { params: { approvalId } }, asMorgan("cor-approve"));
  const decline = (approvalId: string, reason: string) => app.callForTool("teacher.declineToolAction", { params: { approvalId }, body: { reason } }, asMorgan("cor-decline"));
  return { app, mcp, oauth, token, approve, decline };
}

/** The official SDK client over the API, recording each POST body and raw response. */
async function connect(
  api: { fetch(request: Request): Promise<Response> },
  bearer: string,
  options: { elicitation?: boolean; mode?: "auto" | "legacy"; onElicit?: (url: string) => Promise<{ action: "accept" | "decline" | "cancel" }> } = {},
) {
  const wire: { body: Record<string, unknown>; status: number; response: unknown }[] = [];
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    requestInit: { headers: { authorization: `Bearer ${bearer}` } },
    fetch: async (url, init) => {
      const request = new Request(url, init);
      const body = request.method === "POST" ? await request.clone().json() as Record<string, unknown> : {};
      const response = await api.fetch(request);
      const text = await response.clone().text();
      wire.push({ body, status: response.status, response: text ? JSON.parse(text) : undefined });
      return response;
    },
  });
  const client = new Client(
    { name: "mrtr-conformance", version: "1" },
    { capabilities: options.elicitation === false ? {} : { elicitation: { url: {} } }, versionNegotiation: { mode: options.mode ?? "auto" } },
  );
  const elicited: { mode?: string; url?: string; message?: string }[] = [];
  if (options.elicitation !== false) {
    client.setRequestHandler("elicitation/create", async (request) => {
      const params = request.params as { mode?: string; url?: string; message?: string };
      elicited.push(params);
      return options.onElicit ? await options.onElicit(params.url!) : { action: "accept" as const };
    });
  }
  await client.connect(transport);
  return { client, wire, elicited };
}
const structured = (result: unknown) => (result as { structuredContent: Record<string, unknown> }).structuredContent;
const approvalIdIn = (url: string) => url.slice(url.lastIndexOf("/") + 1);
/**
 * `state` with its MAC tampered: always a different string, and always different MAC bytes. The
 * MAC's first base64url character carries 6 whole bits (the last carries 4 plus padding), so
 * swapping it always changes the decoded MAC.
 */
const tamperMac = (state: string) => {
  const mac = state.lastIndexOf(".") + 1;
  return `${state.slice(0, mac)}${state[mac] === "A" ? "B" : "A"}${state.slice(mac + 1)}`;
};

describe("tamperMac", () => {
  // #553: a 32-byte HMAC is 43 base64url characters, the last carrying 4 bits. Overwriting the
  // last two with "AA" left about 1 MAC in 1024 unchanged, so the "forged" state was the genuine
  // one and the server rightly accepted it.
  it("changes the MAC even when it already ends in the tamper's characters", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
      const codec = createRequestStateCodec<{ n: number }>({ key: new Uint8Array(32).fill(7), ttlSeconds: 60 });
      let state: string | undefined;
      for (let n = 0; state === undefined && n < 50_000; n++) {
        const minted = await codec.mint({ n });
        if (minted.endsWith("AA")) state = minted;
      }
      expect(state).toBeDefined();
      expect(tamperMac(state!)).not.toBe(state);
      // No `bind`, so verification never reads the context.
      await expect(codec.verify(tamperMac(state!), {} as ServerContext)).rejects.toThrow("mac");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("2026-07-28 multi-round-trip approval prompts", () => {
  it("sends the teacher to the approval page and reports the applied change on the retry", async () => {
    const d = await district();
    const { client, wire, elicited } = await connect(d.mcp, await d.token(), {
      // The person opens the page and approves there, over http, before the client retries.
      onElicit: async (url) => {
        expect((await d.approve(approvalIdIn(url))).status).toBe("applied");
        return { action: "accept" };
      },
    });
    expect(client.getNegotiatedProtocolVersion()).toBe(MODERN);
    const result = await client.callTool({ name: "create_announcement", arguments: { offeringId: BIO.id, title: "Lab tomorrow", body: "Bring goggles." } });
    expect(elicited).toHaveLength(1);
    expect(elicited[0]).toMatchObject({ mode: "url", url: expect.stringMatching(/^https:\/\/school\.northfield\.example\/teach\/#\/mcp\/apr_/) });
    expect(structured(result)).toMatchObject({ status: "applied", approvalId: approvalIdIn(elicited[0]!.url!) });
    expect(result.isError).toBe(false);

    // On the wire: an input_required result with sealed state, then a retry under a new ID carrying it back.
    const [first, retry] = wire.filter((e) => e.body.method === "tools/call");
    expect(first!.response).toMatchObject({ result: { resultType: "input_required", requestState: expect.stringMatching(/^v1\./) } });
    expect(retry!.body.id).not.toBe(first!.body.id);
    expect(retry!.body).toMatchObject({ params: { requestState: (first!.response as { result: { requestState: string } }).result.requestState } });
    expect(retry!.response).toMatchObject({ result: { resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": { name: "educateos-school-tools" } } } });

    // The change ran once, through the approval; the retry only reported it.
    const listed = await client.callTool({ name: "list_announcements", arguments: { offeringId: BIO.id } });
    expect(JSON.stringify(structured(listed))).toContain("Lab tomorrow");
    await client.close();
  });

  it("reports a decline with the teacher's reason", async () => {
    const d = await district();
    const { client } = await connect(d.mcp, await d.token(), {
      onElicit: async (url) => {
        await d.decline(approvalIdIn(url), "Not before the lab is booked.");
        return { action: "accept" };
      },
    });
    const result = await client.callTool({ name: "create_announcement", arguments: { offeringId: BIO.id, title: "Field trip", body: "Friday." } });
    expect(structured(result)).toMatchObject({ status: "declined", reason: "Not before the lab is booked." });
    await client.close();
  });

  it("leaves the change queued, with its link, when the person dismisses the page, and does not prompt again", async () => {
    const d = await district();
    const { client, elicited } = await connect(d.mcp, await d.token(), { onElicit: async () => ({ action: "cancel" }) });
    const result = await client.callTool({ name: "create_announcement", arguments: { offeringId: BIO.id, title: "Quiz moved", body: "To Thursday." } });
    expect(elicited).toHaveLength(1);
    const outcome = structured(result);
    expect(outcome).toMatchObject({ status: "approval-required", needs: "confirmation", decideAt: approvalPage(String(outcome.approvalId)) });
    // Approving later still works: the queue holds it.
    expect((await d.approve(String(outcome.approvalId))).status).toBe("applied");
    await client.close();
  });

  it("never prompts a client that did not declare URL elicitation, or a 2025-11-25 client, and still names the page", async () => {
    const d = await district();
    for (const options of [{ elicitation: false }, { mode: "legacy" as const }]) {
      const { client, wire } = await connect(d.mcp, await d.token(), options);
      const result = await client.callTool({ name: "create_announcement", arguments: { offeringId: BIO.id, title: `Note ${options.mode ?? "plain"}`, body: "Hi." } });
      expect(structured(result)).toMatchObject({ status: "approval-required", decideAt: expect.stringContaining("/teach/#/mcp/apr_") });
      expect(JSON.stringify(wire)).not.toContain("input_required");
      await client.close();
    }
  });

  it("sends no prompt when the deployment has no approval page or key", async () => {
    const d = await district(false);
    const { client, elicited } = await connect(d.mcp, await d.token());
    const result = await client.callTool({ name: "create_announcement", arguments: { offeringId: BIO.id, title: "No prompt", body: "Hi." } });
    expect(elicited).toHaveLength(0);
    expect(structured(result)).toMatchObject({ status: "approval-required" });
    expect(structured(result)).not.toHaveProperty("decideAt");
    await client.close();
  });

  it("refuses requestState that is forged, replayed on other arguments, or replayed by another delegation", async () => {
    const d = await district();
    const bearer = await d.token();
    const post = (token: string, params: Record<string, unknown>) => d.mcp.fetch(new Request(RESOURCE, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        "mcp-protocol-version": MODERN,
        "mcp-method": "tools/call",
        "mcp-name": String(params.name),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "tools/call",
        params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": { elicitation: { url: {} } } } },
      }),
    }));
    const args = { offeringId: BIO.id, title: "Sealed", body: "State." };
    const first = await (await post(bearer, { name: "create_announcement", arguments: args })).json() as { result: { resultType: string; requestState: string } };
    expect(first.result.resultType).toBe("input_required");
    const state = first.result.requestState;
    const refused = async (token: string, params: Record<string, unknown>) => {
      const body = await (await post(token, params)).json() as { error?: { code: number } };
      expect(body.error?.code).toBe(-32602);
    };
    await refused(bearer, { name: "create_announcement", arguments: { ...args, title: "Other" }, requestState: state });
    await refused(bearer, { name: "create_announcement", arguments: args, requestState: tamperMac(state) });
    await refused(bearer, { name: "create_announcement", arguments: args, requestState: "v1.e30.AAAA" });
    // Morgan again, but through a different client's delegation: the binding does not match.
    await refused(await d.token(), { name: "create_announcement", arguments: args, requestState: state });
    // The genuine retry still works.
    const genuine = await (await post(bearer, { name: "create_announcement", arguments: args, requestState: state, inputResponses: {} })).json() as { result: { resultType: string } };
    expect(genuine.result.resultType).toBe("input_required");
  });
});

describe("2026-07-28 conformance of the school MCP endpoint", () => {
  const envelope = { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {} };
  const raw = async (api: { fetch(r: Request): Promise<Response> }, bearer: string, body: unknown, headers: Record<string, string> = {}, method = "POST") =>
    api.fetch(new Request(RESOURCE, {
      method,
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${bearer}`, ...headers },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    }));

  it("answers server/discover, lists tools privately and deterministically, and identifies itself on every result", async () => {
    const d = await district();
    const bearer = await d.token();
    const discover = await (await raw(d.mcp, bearer, { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: envelope } },
      { "mcp-protocol-version": MODERN, "mcp-method": "server/discover" })).json() as { result: Record<string, unknown> };
    expect(discover.result).toMatchObject({
      resultType: "complete",
      // Only per-request revisions: 2025-11-25 is served through initialize, never named in an envelope.
      supportedVersions: [MODERN],
      capabilities: { tools: {} },
      ttlMs: expect.any(Number),
      cacheScope: "private",
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "educateos-school-tools" } },
    });
    const list = async () => (await (await raw(d.mcp, bearer, { jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: envelope } },
      { "mcp-protocol-version": MODERN, "mcp-method": "tools/list" })).json() as { result: { tools: { name: string }[]; ttlMs: number; cacheScope: string } }).result;
    const [a, b] = [await list(), await list()];
    expect(a).toMatchObject({ resultType: "complete", ttlMs: 0, cacheScope: "private" });
    expect(a.tools.map((t) => t.name)).toEqual(b.tools.map((t) => t.name));
  });

  it("rejects what 2026-07-28 says to reject, with the specified codes", async () => {
    const d = await district();
    const bearer = await d.token();
    const unsupported = await raw(d.mcp, bearer, { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { ...envelope, "io.modelcontextprotocol/protocolVersion": "2099-01-01" } } },
      { "mcp-protocol-version": "2099-01-01", "mcp-method": "tools/list" });
    expect(unsupported.status).toBe(400);
    expect(await unsupported.json()).toMatchObject({ error: { code: -32022, data: { requested: "2099-01-01", supported: expect.arrayContaining([MODERN]) } } });

    const noCapabilities = await raw(d.mcp, bearer, { jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN } } },
      { "mcp-protocol-version": MODERN, "mcp-method": "tools/list" });
    expect(noCapabilities.status).toBe(400);
    expect(await noCapabilities.json()).toMatchObject({ error: { code: -32602 } });

    const noMethodHeader = await raw(d.mcp, bearer, { jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: envelope } }, { "mcp-protocol-version": MODERN });
    expect(noMethodHeader.status).toBe(400);
    expect(await noMethodHeader.json()).toMatchObject({ error: { code: -32020 } });

    const unknown = await raw(d.mcp, bearer, { jsonrpc: "2.0", id: 4, method: "nope/x", params: { _meta: envelope } }, { "mcp-protocol-version": MODERN, "mcp-method": "nope/x" });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: { code: -32601 } });

    for (const method of ["GET", "DELETE"]) expect((await raw(d.mcp, bearer, undefined, {}, method)).status).toBe(405);

    // A session header from an older client is ignored, never minted or echoed.
    const withSession = await raw(d.mcp, bearer, { jsonrpc: "2.0", id: 5, method: "tools/list", params: { _meta: envelope } },
      { "mcp-protocol-version": MODERN, "mcp-method": "tools/list", "mcp-session-id": "stale" });
    expect(withSession.status).toBe(200);
    expect(withSession.headers.get("mcp-session-id")).toBeNull();
  });

  it("answers a revoked token with 401 invalid_token, so the client signs in again", async () => {
    const d = await district();
    const minted = await d.app.callForTool(
      "teacher.createMcpToken",
      { body: { label: "Revoked", scope: { level: "offering", districtId: BIO.districtId, schoolId: BIO.schoolId, offeringId: BIO.id }, access: "read-only", durationHours: 1 } },
      asMorgan("cor-mint-revoked"),
    );
    await d.app.callForTool("teacher.revokeDelegation", { params: { delegationId: minted.delegation.id } }, asMorgan("cor-revoke"));
    const response = await raw(d.mcp, minted.token, { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: envelope } }, { "mcp-protocol-version": MODERN, "mcp-method": "tools/list" });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toMatch(/^Bearer error="invalid_token", resource_metadata="https:\/\/school\.northfield\.example\/\.well-known\/oauth-protected-resource\/mcp"/);
  });

  it("advertises RFC 9207 iss support and Client ID Metadata Documents, and accepts application_type at registration", async () => {
    const d = await district();
    const metadata = await (await d.oauth.fetch(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`))).json();
    expect(metadata).toMatchObject({ authorization_response_iss_parameter_supported: true, client_id_metadata_document_supported: true });
    const register = (body: unknown) => d.oauth.fetch(new Request(`${ORIGIN}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    const native = await register({ client_name: "CLI", redirect_uris: ["http://127.0.0.1:4321/callback"], application_type: "native" });
    expect(native.status).toBe(201);
    expect(await native.json()).toMatchObject({ application_type: "native" });
    expect((await register({ client_name: "CLI", redirect_uris: ["http://127.0.0.1:4321/callback"], application_type: "desktop" })).status).toBe(400);
  });
});
