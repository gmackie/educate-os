import { env, runInDurableObject } from "cloudflare:test";
import { generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { NORTHFIELD } from "@educateos/fixtures";
import { startDistrict } from "../src/district.ts";
import { composeRequestVerifiers, NATHAN_ASSERTION_HEADER, nathanRequestVerifier } from "../src/nathan.ts";
import type { DistrictWorkerConfig } from "../src/config.ts";
import { ACCESS_AUDIENCES, ACCESS_ISSUER, MCP_ORIGIN, TEST_CONFIG } from "./fixtures.ts";

const NATHAN_ORIGIN = "https://login.northfield.example";
const NATHAN_ISSUER = `${NATHAN_ORIGIN}/api/auth`;
const NATHAN_JWKS = `${NATHAN_ISSUER}/jwks`;
const DISTRICT_AUD = `${MCP_ORIGIN}/api`;

describe("nathanRequestVerifier & composeRequestVerifiers (ADR-0003 / ADR-0017)", () => {
  it("verifies Nathan user and machine at+jwt tokens, refuses agent tokens on /api, and never reads token roles", async () => {
    const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
    const verifiedEmails: (string | undefined)[] = [];
    const verifier = nathanRequestVerifier({
      issuer: NATHAN_ISSUER,
      jwksUri: NATHAN_JWKS,
      audiences: [DISTRICT_AUD],
      keys: async () => publicKey,
      onVerified: async (_id, email) => {
        verifiedEmails.push(email);
      },
    });

    const now = Math.floor(Date.now() / 1000);
    const sign = (claims: Record<string, unknown>, typ = "at+jwt") =>
      new SignJWT({ iss: NATHAN_ISSUER, aud: DISTRICT_AUD, iat: now, exp: now + 300, ...claims })
        .setProtectedHeader({ alg: "EdDSA", typ, kid: "k1" })
        .sign(privateKey);

    // 1. User token via Authorization: Bearer
    const userJwt = await sign({ sub: "usr_morgan", principal_kind: "user", email: "morgan@northfield.example", roles: ["district-admin"] });
    const userRes = await verifier(new Request(`${MCP_ORIGIN}/api/me`, { headers: { authorization: `Bearer ${userJwt}` } }));
    expect(userRes).toEqual({ issuer: NATHAN_ISSUER, subject: "usr_morgan", credential: "person" });
    expect(verifiedEmails).toEqual(["morgan@northfield.example"]);

    // 2. Machine token via x-nathan-jwt-assertion header maps to service credential with nathan-machine: prefix
    const machineJwt = await sign({ sub: "svc_sync", principal_kind: "machine" });
    const machineRes = await verifier(new Request(`${MCP_ORIGIN}/api/sync`, { headers: { [NATHAN_ASSERTION_HEADER]: machineJwt } }));
    expect(machineRes).toEqual({ issuer: NATHAN_ISSUER, subject: "nathan-machine:svc_sync", credential: "service" });

    // 3. Agent token is refused on /api (belongs on /mcp only)
    const agentJwt = await sign({ sub: "usr_morgan", principal_kind: "agent" });
    expect(await verifier(new Request(`${MCP_ORIGIN}/api/me`, { headers: { authorization: `Bearer ${agentJwt}` } }))).toBeUndefined();

    // 4. ID token (typ: "JWT" instead of "at+jwt") is refused
    const idJwt = await sign({ sub: "usr_morgan", principal_kind: "user" }, "JWT");
    expect(await verifier(new Request(`${MCP_ORIGIN}/api/me`, { headers: { authorization: `Bearer ${idJwt}` } }))).toBeUndefined();

    // 5. Lifetime > 900s is refused
    const longJwt = await sign({ sub: "usr_morgan", principal_kind: "user", exp: now + 3600 });
    expect(await verifier(new Request(`${MCP_ORIGIN}/api/me`, { headers: { authorization: `Bearer ${longJwt}` } }))).toBeUndefined();

    // 6. composeRequestVerifiers falls through from undefined verifier to Nathan verifier
    const composed = composeRequestVerifiers(undefined, async () => undefined, verifier);
    expect(await composed(new Request(`${MCP_ORIGIN}/api/me`, { headers: { authorization: `Bearer ${userJwt}` } }))).toEqual({
      issuer: NATHAN_ISSUER,
      subject: "usr_morgan",
      credential: "person",
    });
  });

  it("refuses a DPoP-bound token presented as a bearer token", async () => {
    const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
    const verifier = nathanRequestVerifier({ issuer: NATHAN_ISSUER, jwksUri: NATHAN_JWKS, audiences: [DISTRICT_AUD], keys: async () => publicKey });
    const now = Math.floor(Date.now() / 1000);
    const bound = await new SignJWT({
      iss: NATHAN_ISSUER, aud: DISTRICT_AUD, iat: now, exp: now + 300, sub: "usr_morgan", principal_kind: "user",
      cnf: { jkt: "0ZcOCORZNYy-DWpqq30jZyJGHTN0d2HglBV3uiguA4I" },
    }).setProtectedHeader({ alg: "EdDSA", typ: "at+jwt", kid: "k1" }).sign(privateKey);
    expect(await verifier(new Request(`${MCP_ORIGIN}/api/me`, { headers: { authorization: `Bearer ${bound}` } }))).toBeUndefined();
  });
});

describe("district-worker Nathan MCP mode & Gatekeeper PDP wiring (ADR-0017)", () => {
  it("publishes Nathan /mcp-oauth metadata when DISTRICT_CONFIG.mcp.mode === 'nathan' and returns 503 on Nathan binding outage", async () => {
    const nathanConfig: DistrictWorkerConfig = {
      ...TEST_CONFIG,
      directory: {
        ...NORTHFIELD,
        district: { ...NORTHFIELD.district, trustedIssuers: [...NORTHFIELD.district.trustedIssuers, NATHAN_ISSUER] },
        principals: NORTHFIELD.principals.map((p) =>
          p.kind !== "staff"
            ? p
            : { ...p, externalIdentities: [...p.externalIdentities, { districtId: p.districtId, issuer: NATHAN_ISSUER, subject: `nathan_${p.id}` }] },
        ),
      },
      mcp: {
        mode: "nathan",
        origin: MCP_ORIGIN,
        nathanOrigin: NATHAN_ORIGIN,
        scopes: ["lms:read", "lms:write"],
      },
    };

    await runInDurableObject(env.DISTRICT.getByName("nathan-mcp-mode"), async (_instance, state) => {
      const started = await startDistrict(
        state.storage,
        {
          config: JSON.stringify(nathanConfig),
          accessIssuer: ACCESS_ISSUER,
          accessAudiences: ACCESS_AUDIENCES,
        },
        {
          importFetch: async () => new Response(null, { status: 404 }),
          nathanBinding: {
            mcpGrant: async () => {
              throw new Error("nathan_temporarily_down");
            },
          },
        },
      );
      expect(started.mcp).toBeDefined();

      const metaRes = await started.mcp!.fetch(new Request(`${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp`));
      expect(metaRes.status).toBe(200);
      expect(await metaRes.json()).toEqual({
        resource: `${MCP_ORIGIN}/mcp`,
        authorization_servers: [`${NATHAN_ORIGIN}/mcp-oauth`],
        scopes_supported: ["lms:read", "lms:write"],
        bearer_methods_supported: ["header"],
        // A DPoP-bound Nathan token is accepted; Nathan's bearer tokens are too, unless requireDpop.
        dpop_signing_alg_values_supported: ["ES256"],
        dpop_bound_access_tokens_required: false,
      });

      const outageRes = await started.mcp!.fetch(
        new Request(`${MCP_ORIGIN}/mcp`, {
          method: "POST",
          headers: {
            authorization: "Bearer synthetic-nathan-token",
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
        }),
      );
      expect(outageRes.status).toBe(503);
      expect(outageRes.headers.get("retry-after")).toBe("5");
      expect(await outageRes.json()).toEqual({ error: "temporarily_unavailable" });
    });
  });

  it("supports an external MCP config with an explicit authorizationServer distinct from issuer", async () => {
    const splitConfig: DistrictWorkerConfig = {
      ...TEST_CONFIG,
      mcp: {
        origin: MCP_ORIGIN,
        issuer: NATHAN_ISSUER,
        authorizationServer: `${NATHAN_ORIGIN}/mcp-oauth`,
        jwksUri: NATHAN_JWKS,
        algorithms: ["EdDSA"],
      },
    };

    await runInDurableObject(env.DISTRICT.getByName("nathan-split-as"), async (_instance, state) => {
      const started = await startDistrict(
        state.storage,
        {
          config: JSON.stringify(splitConfig),
          accessIssuer: ACCESS_ISSUER,
          accessAudiences: ACCESS_AUDIENCES,
        },
        { importFetch: async () => new Response(null, { status: 404 }) },
      );
      const metaRes = await started.mcp!.fetch(new Request(`${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp`));
      expect(metaRes.status).toBe(200);
      expect(await metaRes.json()).toEqual({
        resource: `${MCP_ORIGIN}/mcp`,
        authorization_servers: [`${NATHAN_ORIGIN}/mcp-oauth`],
        scopes_supported: ["mcp:tools"],
        bearer_methods_supported: ["header"],
        // External mode is a profile resource by default, so its tokens must be DPoP-bound.
        dpop_signing_alg_values_supported: ["ES256"],
        dpop_bound_access_tokens_required: true,
      });
    });
  });
});
