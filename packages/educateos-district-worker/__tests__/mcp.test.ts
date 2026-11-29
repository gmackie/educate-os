// The organization MCP endpoint (SCHO-174) end to end in workerd: a synthetic authorization server
// (standing in for Nathan, NATH-6) issues access tokens, the official MCP client speaks 2026-07-28
// to the deployed Worker, and the district decides every call from its own records: identity links,
// the teacher's delegation (IF-06) and the live directory.
import { createExecutionContext, env, runInDurableObject, SELF } from "cloudflare:test";
import { createLocalJWKSet, importJWK, SignJWT, type JWK, type JWTPayload } from "jose";
import { ATTEST_MANDATE_PURPOSE, ATTEST_MANDATE_SCHEMA, attestKeyThumbprint, signAttestDocument, type AttestJwk } from "@educateos/policy";
import { afterEach, describe, expect, it } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { NORTHFIELD } from "@educateos/fixtures";
import { ROUTES, routePath } from "@educateos/district-app/routes";
import worker from "../src/worker.ts";
import { startDistrict } from "../src/district.ts";
import { ACCESS_AUDIENCE, ACCESS_ISSUER, MCP_ISSUER, MCP_ORIGIN, mcpSubject, TEST_CONFIG } from "./fixtures.ts";

const MORGAN = NORTHFIELD.principals.find((p) => p.id === "prn_nf-morgan-lee")!;
const RIVERA = NORTHFIELD.principals.find((p) => p.id === "prn_nf-teacher-rivera")!;
const BIO = NORTHFIELD.offerings.find((o) => o.id === "off_nf-bio-fall-p2")!;
const RESOURCE = `${MCP_ORIGIN}/mcp`;
const district = () => env.DISTRICT.getByName(NORTHFIELD.district.id);

/** Read-only access to Morgan's Biology P2 offering and its roster. */
const CEILING = {
  scope: { level: "offering", districtId: BIO.districtId, schoolId: BIO.schoolId, offeringId: BIO.id },
  actions: ["read", "list", "invoke-tool"],
  kinds: ["offering", "enrollment"],
  classifications: ["course", "district-internal"],
};

/** A teacher's own call to the district API, signed in through Access. */
async function asTeacher(principal: typeof MORGAN, name: "teacher.issueDelegation" | "teacher.revokeDelegation", input: { params?: Record<string, string>; body?: unknown }) {
  const key = await importJWK(JSON.parse(env.TEST_ACCESS_PRIVATE_JWK) as JWK, "RS256");
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({ iss: ACCESS_ISSUER, aud: ACCESS_AUDIENCE, sub: principal.externalIdentities[0]!.subject, iat: now, exp: now + 300 })
    .setProtectedHeader({ alg: "RS256", kid: "test-access-key" }).sign(key);
  const spec = ROUTES[name];
  const response = await SELF.fetch(new URL(routePath(spec.path, input.params), MCP_ORIGIN), {
    method: spec.method,
    headers: { "content-type": "application/json", "cf-access-jwt-assertion": assertion },
    body: JSON.stringify(input.body ?? {}),
  });
  expect(response.status).toBeLessThan(300);
  return response.json() as Promise<{ id: string }>;
}

/** A delegation from `principal` to a client of its own, so no two tests share one. */
async function delegate(principal = MORGAN) {
  const clientId = `https://planner.example/${crypto.randomUUID()}/client.json`;
  const delegation = await asTeacher(principal, "teacher.issueDelegation", {
    body: { client: { issuer: MCP_ISSUER, clientId }, ceiling: CEILING, durationHours: 1 },
  });
  return { clientId, delegation };
}

/** An access token as the synthetic authorization server issues it; `claims` override the defaults. */
async function token(principal: typeof MORGAN, clientId: string, claims: JWTPayload = {}) {
  const key = await importJWK(JSON.parse(env.TEST_MCP_ISSUER_PRIVATE_JWK) as JWK, "ES256");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ iss: MCP_ISSUER, sub: mcpSubject(principal.id), aud: RESOURCE, iat: now, exp: now + 300, jti: crypto.randomUUID(), client_id: clientId, scope: "mcp:tools", ...claims })
    .setProtectedHeader({ alg: "ES256", typ: "at+jwt", kid: "test-mcp-key" }).sign(key);
}

/** The official MCP client, connected to the deployed Worker with `bearer`, recording each response's status. */
async function connect(bearer: string) {
  const statuses: number[] = [];
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    requestInit: { headers: { authorization: `Bearer ${bearer}` } },
    fetch: async (url, init) => {
      const response = await SELF.fetch(new Request(url, init));
      statuses.push(response.status);
      return response;
    },
  });
  const client = new Client({ name: "district-conformance", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await client.connect(transport);
  return { client, statuses };
}
const outcome = async (client: Client, name: string, args: Record<string, unknown>) =>
  JSON.parse(((await client.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text) as { status: string; error?: { code: string } };

/** One `/mcp` POST with `bearer`, for refusals no client gets past. */
const post = (bearer: string | undefined) => SELF.fetch(RESOURCE, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
});

/** Rewrites Morgan's stored directory record, as a roster sync or an administrator would. */
async function changeMorgan(change: Record<string, unknown>) {
  await runInDurableObject(district(), (_instance, state) => {
    const row = state.storage.sql.exec<{ record_json: string }>("SELECT record_json FROM academic_principals WHERE id = ?", MORGAN.id).one();
    state.storage.sql.exec("UPDATE academic_principals SET record_json = ? WHERE id = ?", JSON.stringify({ ...JSON.parse(row.record_json), ...change }), MORGAN.id);
    // A directory write outside the store moves its version, as a commit does (SCHO-390).
    state.storage.sql.exec("UPDATE academic_directory SET version = version + 1 WHERE singleton = 1");
  });
}
const SEEDED_MORGAN = TEST_CONFIG.directory.principals.find((p) => p.id === MORGAN.id)!;
afterEach(async () => { await changeMorgan(SEEDED_MORGAN); });

describe("the organization MCP endpoint (SCHO-174)", () => {
  it("publishes RFC 9728 metadata naming the configured issuer, and challenges a missing token with it", async () => {
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const response = await SELF.fetch(`${MCP_ORIGIN}${path}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ resource: RESOURCE, authorization_servers: [MCP_ISSUER], scopes_supported: ["mcp:tools"], bearer_methods_supported: ["header"],
        dpop_signing_alg_values_supported: ["ES256"], dpop_bound_access_tokens_required: false });
    }
    const challenged = await post(undefined);
    expect(challenged.status).toBe(401);
    expect(challenged.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="mcp:tools"`);
  });

  it("serves nothing when the configuration leaves it off", async () => {
    const { mcp: _mcp, ...off } = TEST_CONFIG;
    for (const path of ["/mcp", "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const response = await worker.fetch!(new Request(`${MCP_ORIGIN}${path}`, { method: path === "/mcp" ? "POST" : "GET" }) as never, { ...env, DISTRICT_CONFIG: JSON.stringify(off) }, createExecutionContext());
      expect(response.status).toBe(404);
    }
  });

  it("lets a delegated client discover, list and call tools inside the ceiling, and refuses one outside it", async () => {
    const { clientId } = await delegate();
    const { client } = await connect(await token(MORGAN, clientId));
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["get_offering", "get_roster", "update_course", "list_modules", "list_quizzes", "get_gradebook"]));
    // The curated catalog leaves out human-only approvals, deletes, identity links, delegations, accommodations, and exports.
    expect(names.some((n) => /approve|delete|identity|export|delegation|accommodation|release_quiz|grant_district_admin/.test(n))).toBe(false);
    expect(await outcome(client, "get_roster", { offeringId: BIO.id })).toMatchObject({ status: "ok" });
    // Morgan may list the district's schools herself, but the delegation covers only her class.
    expect(await outcome(client, "list_schools", {})).toMatchObject({ status: "error", error: { code: "not-found" } });
    await client.close();
  });

  it("refuses a wrong audience, a wrong issuer, an expired token and a missing scope", async () => {
    const { clientId } = await delegate();
    const now = Math.floor(Date.now() / 1000);
    for (const claims of [
      { aud: `${MCP_ORIGIN}/api` },
      { aud: "https://other-district.example/mcp" },
      { iss: ACCESS_ISSUER },
      { iat: now - 900, exp: now - 600 },
      { scope: "openid" },
    ]) {
      expect((await post(await token(MORGAN, clientId, claims))).status).toBe(401);
    }
  });

  it("refuses, with 403, a client the teacher has not delegated to", async () => {
    await delegate(); // Morgan's delegation to another client lends this one nothing.
    const response = await post(await token(MORGAN, "https://unregistered.example/client.json"));
    expect(response.status).toBe(403);
    // Rivera holds no delegation at all.
    expect((await post(await token(RIVERA, "https://unregistered.example/client.json"))).status).toBe(403);
  });

  it("stops the next call, listing included, once the delegation is revoked, with the same unexpired token", async () => {
    const { clientId, delegation } = await delegate();
    const { client, statuses } = await connect(await token(MORGAN, clientId));
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    await asTeacher(MORGAN, "teacher.revokeDelegation", { params: { delegationId: delegation.id } });
    await expect(client.listTools()).rejects.toThrow();
    expect(statuses.at(-1)).toBe(403);
    await expect(client.callTool({ name: "get_roster", arguments: { offeringId: BIO.id } })).rejects.toThrow();
    expect(statuses.at(-1)).toBe(403);
  });

  it("stops the next call once the teacher is deactivated or their identity link is removed", async () => {
    const { clientId } = await delegate();
    const bearer = await token(MORGAN, clientId);
    expect((await post(bearer)).status).toBe(200);
    await changeMorgan({ status: "inactive" });
    expect((await post(bearer)).status).toBe(401);
    await changeMorgan({ status: "active", externalIdentities: SEEDED_MORGAN.externalIdentities.filter((i) => i.issuer !== MCP_ISSUER) });
    expect((await post(bearer)).status).toBe(401);
  });

  it("supports built-in Cloudflare OAuth 2.1, scoped personal bearer tokens, and the HTTP approval queue over Durable Object storage", async () => {
    // The Worker's DistrictObject reads DISTRICT_CONFIG from its own binding (external mode here), so
    // built-in mode is started in-process over a Durable Object's real SQLite storage instead.
    await runInDurableObject(env.DISTRICT.getByName("mcp-builtin"), async (_instance, state) => {
      const built = await startDistrict(state.storage, {
        config: JSON.stringify({ ...TEST_CONFIG, mcp: { mode: "builtin", origin: MCP_ORIGIN, allowDrafts: true } }),
        accessIssuer: ACCESS_ISSUER,
        accessAudiences: ACCESS_AUDIENCE,
      }, { importFetch: async () => new Response(null, { status: 404 }) });
      const mcp = built.mcp!;
      const asMorgan = { principal: { districtId: MORGAN.districtId, principalId: MORGAN.id }, channel: "http" as const, correlationId: "cor-builtin", origin: MCP_ORIGIN };

      // 1. Discovery metadata & JWKS
      const asMeta = await mcp.fetch(new Request(`${MCP_ORIGIN}/.well-known/oauth-authorization-server`));
      expect(asMeta.status).toBe(200);
      expect(await asMeta.json()).toMatchObject({
        issuer: MCP_ORIGIN,
        authorization_endpoint: `${MCP_ORIGIN}/oauth/authorize`,
        token_endpoint: `${MCP_ORIGIN}/oauth/token`,
        registration_endpoint: `${MCP_ORIGIN}/oauth/register`,
        code_challenge_methods_supported: ["S256"],
      });
      const jwks = await mcp.fetch(new Request(`${MCP_ORIGIN}/.well-known/jwks.json`));
      expect(jwks.status).toBe(200);
      expect((await jwks.json() as { keys: unknown[] }).keys.length).toBeGreaterThanOrEqual(1);
      const resourceMeta = await mcp.fetch(new Request(`${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp`));
      expect(await resourceMeta.json()).toMatchObject({ resource: RESOURCE, authorization_servers: [MCP_ORIGIN] });

      // 2. Morgan mints a scoped personal bearer token in the Management UI
      const minted = await built.app.callForTool("teacher.createMcpToken", {
        body: {
          label: "Workerd E2E Token",
          scope: { level: "offering", districtId: BIO.districtId, schoolId: BIO.schoolId, offeringId: BIO.id },
          access: "read-write",
          durationHours: 24,
        },
      }, asMorgan);
      expect(minted.token.startsWith("edum_")).toBe(true);
      expect(minted.delegation.client.issuer).toBe(MCP_ORIGIN);

      // 3. /mcp with the token: a draft runs at once, a consequential write queues
      const mcpCall = async (method: string, params: Record<string, unknown>) => {
        const res = await mcp.fetch(new Request(RESOURCE, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${minted.token}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }));
        expect(res.status).toBe(200);
        return res.json() as Promise<{ result: { content?: { text: string }[]; tools?: { name: string }[] } }>;
      };
      const listed = await mcpCall("tools/list", {});
      expect(listed.result.tools!.map((t) => t.name)).toEqual(expect.arrayContaining(["list_modules", "create_module", "create_announcement"]));
      const draft = JSON.parse((await mcpCall("tools/call", { name: "create_module", arguments: { offeringId: BIO.id, title: "Built-in MCP Draft Module" } })).result.content![0]!.text) as { status: string };
      expect(draft.status).toBe("ok");
      const queued = JSON.parse((await mcpCall("tools/call", { name: "create_announcement", arguments: { offeringId: BIO.id, title: "Hello class", body: "Quiz Friday." } })).result.content![0]!.text) as { status: string; approvalId: string; digest: string };
      expect(queued.status).toBe("approval-required");

      // 4. Morgan approves it in the Management UI; the MCP channel cannot.
      await expect(built.app.callForTool("teacher.approveToolAction", { params: { approvalId: queued.approvalId }, body: { digest: queued.digest } }, { ...asMorgan, channel: "mcp-tool" })).rejects.toThrow();
      const approved = await built.app.callForTool("teacher.approveToolAction", { params: { approvalId: queued.approvalId }, body: { digest: queued.digest } }, asMorgan);
      expect(approved).toMatchObject({ status: "applied" });

      // 4b. A 2026-07-28 client that opens URLs is sent to the teacher's approval page instead, and
      // its retry, carrying the state sealed with the district's derived key, reports the decision.
      const modernCall = async (params: Record<string, unknown>) => (await mcp.fetch(new Request(RESOURCE, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${minted.token}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": String(params.name),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/call", params: {
          ...params,
          _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": { elicitation: { url: {} } } },
        } }),
      }))).json() as Promise<{ result: { resultType: string; requestState?: string; structuredContent?: unknown; inputRequests?: Record<string, { params: { url: string } }> } }>;
      const promptArgs = { offeringId: BIO.id, title: "Field trip", body: "Permission slips by Friday." };
      const prompted = await modernCall({ name: "create_announcement", arguments: promptArgs });
      expect(prompted.result.resultType).toBe("input_required");
      const [key, request] = Object.entries(prompted.result.inputRequests!)[0]!;
      expect(request.params.url).toMatch(new RegExp(`^${MCP_ORIGIN.replaceAll(".", "\\.")}/teach/#/mcp/apr_`));
      const promptedId = request.params.url.slice(request.params.url.lastIndexOf("/") + 1);
      expect(await built.app.callForTool("teacher.approveToolAction", { params: { approvalId: promptedId } }, asMorgan)).toMatchObject({ status: "applied" });
      const retried = await modernCall({ name: "create_announcement", arguments: promptArgs, inputResponses: { [key]: { action: "accept" } }, requestState: prompted.result.requestState });
      expect(retried.result).toMatchObject({ resultType: "complete", structuredContent: { status: "applied", approvalId: promptedId } });

      // 5. Revoking the token stops the next call
      await built.app.callForTool("teacher.revokeMcpToken", { params: { tokenId: minted.record.id } }, asMorgan);
      const afterRevoke = await mcp.fetch(new Request(RESOURCE, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${minted.token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      }));
      expect(afterRevoke.status).toBe(401);
    });
  });

  it("refuses an Attest mandate on the very next call once its subject revokes it, from the district's own storage", async () => {
    await runInDurableObject(env.DISTRICT.getByName("mcp-mandate-revocation"), async (_instance, state) => {
      const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
      const issuerPrivate = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as AttestJwk;
      const { kty, crv, x, y } = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as AttestJwk;
      const built = await startDistrict(state.storage, {
        config: JSON.stringify({
          ...TEST_CONFIG,
          attestMandates: { trustedIssuers: [{ issuer: "https://consent.northfield.example", kid: "consent-1", jwk: { kty, crv, x, y } }] },
        }),
        accessIssuer: ACCESS_ISSUER,
        accessAudiences: ACCESS_AUDIENCE,
      }, {
        importFetch: async () => new Response(null, { status: 404 }),
        mcpKeys: createLocalJWKSet({ keys: [JSON.parse(env.TEST_MCP_ISSUER_PUBLIC_JWK) as JWK] }),
      });
      const asMorgan = { principal: { districtId: MORGAN.districtId, principalId: MORGAN.id }, channel: "http" as const, correlationId: "cor-mandate", origin: MCP_ORIGIN };
      const clientId = `https://planner.example/${crypto.randomUUID()}/client.json`;
      await built.app.callForTool("teacher.issueDelegation", { body: { client: { issuer: MCP_ISSUER, clientId }, ceiling: CEILING, durationHours: 1 } }, asMorgan);
      const now = Date.now();
      const mandate = await signAttestDocument({
        schema: ATTEST_MANDATE_SCHEMA,
        id: "mnd_worker",
        issuer: "https://consent.northfield.example",
        subject: MORGAN.id,
        tenant: MORGAN.districtId,
        // A bearer token proves no key, so the delegate is bound by client_id alone.
        delegate: { clientId, keyThumbprint: await attestKeyThumbprint({ kty, crv, x, y }) },
        audience: RESOURCE,
        actions: ["educateos.mcp.get_roster"],
        constraints: { resources: [`offering:${BIO.id}`], purposes: [ATTEST_MANDATE_PURPOSE], terms: { effect: { equals: "read" } } },
        issuedAt: now - 60_000,
        validFrom: now - 60_000,
        validUntil: now + 3_600_000,
        statusRef: "status:worker",
        mayDelegate: false,
        maxDelegationDepth: 0,
      }, "consent-1", issuerPrivate);
      const bearer = await token(MORGAN, clientId);
      const call = async () => {
        const response = await built.mcp!.fetch(new Request(RESOURCE, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${bearer}`, "mcp-protocol-version": "2025-11-25" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_roster", arguments: { offeringId: BIO.id }, _meta: { "attest.mandates": [mandate] } } }),
        }));
        expect(response.status).toBe(200);
        return JSON.parse(((await response.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text) as { status: string; error?: { message: string } };
      };
      expect(await call()).toMatchObject({ status: "ok" });

      // Rivera cannot end Morgan's mandate; Morgan can, and the next call refuses at once.
      await expect(built.app.callForTool("teacher.revokeAgentMandate", { body: { mandate } }, { ...asMorgan, principal: { ...asMorgan.principal, principalId: RIVERA.id } })).rejects.toThrow();
      expect(await call()).toMatchObject({ status: "ok" });
      const revoked = await built.app.callForTool("teacher.revokeAgentMandate", { body: { mandate } }, asMorgan);
      expect(revoked).toMatchObject({ revokedBy: MORGAN.id, via: "subject" });
      const refused = await call();
      expect(refused).toMatchObject({ status: "error" });
      expect(refused.error?.message).toContain("(status_unavailable)");
      // Only the digest, who and when are stored.
      const rows = state.storage.sql.exec<{ revocation_json: string }>("SELECT revocation_json FROM educateos_agent_mandate_revocations").toArray();
      expect(rows.map((r) => JSON.parse(r.revocation_json) as unknown)).toStrictEqual([revoked]);
    });
  });
});
