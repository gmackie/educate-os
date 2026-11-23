// DPoP (RFC 9449) on the district's built-in MCP authorization server and `/mcp` (ADR-0017): a
// proof at the token endpoint binds the access token to a key, every `/mcp` request with it must
// prove that key again over the token, and the proven key is what an Attest mandate's leaf
// delegate is bound to.
import { calculateJwkThumbprint, decodeJwt, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { describe, expect, it } from "vitest";
import { NORTHFIELD } from "@educateos/fixtures";
import { authorityFor, createDistrictApp, inMemoryDistrictStores } from "@educateos/district-app";
import { AcademicDirectory } from "@educateos/academics";
import {
  ATTEST_MANDATE_PURPOSE,
  ATTEST_MANDATE_SCHEMA,
  AttestMandateGate,
  attestKeyThumbprint,
  SchoolToolRunner,
  signAttestDocument,
  staticMandateTrust,
  type AgentMandate,
  type AttestJwk,
} from "@educateos/policy";
import { createSchoolMcpApi, DpopProofError, InMemoryDpopReplayCache, verifyDpopProof } from "../src/index.ts";
import { createBuiltInMcpOAuth, InMemoryMcpOAuthStorage } from "../src/oauth-server.ts";
import { lmsSchoolTools } from "../src/lms-tools.ts";

const ORIGIN = "https://school.northfield.example";
const RESOURCE = `${ORIGIN}/mcp`;
const TOKEN_ENDPOINT = `${ORIGIN}/oauth/token`;
const CLIENT = "https://agent.northfield.example/client.json";
const REDIRECT = "https://agent.northfield.example/callback";
const MANDATE_ISSUER = "https://consent.northfield.example";
const MORGAN = NORTHFIELD.principals.find((p) => p.id === "prn_nf-morgan-lee")!;
const BIO = NORTHFIELD.offerings.find((o) => o.id === "off_nf-bio-fall-p2")!;

interface ProofKey { privateKey: CryptoKey; jwk: JWK; jkt: string }

async function proofKey(): Promise<ProofKey> {
  const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
  const jwk = await exportJWK(publicKey);
  return { privateKey, jwk, jkt: await calculateJwkThumbprint(jwk) };
}

async function sha256Base64Url(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A DPoP proof by `key`; `claims` override the defaults, and `undefined` drops one. */
async function proof(key: ProofKey, method: string, url: string, options: { accessToken?: string; claims?: Record<string, unknown>; header?: Record<string, unknown> } = {}) {
  const claims: Record<string, unknown> = {
    htm: method,
    htu: url,
    iat: Math.floor(Date.now() / 1000),
    jti: crypto.randomUUID(),
    ...(options.accessToken === undefined ? {} : { ath: await sha256Base64Url(options.accessToken) }),
    ...options.claims,
  };
  for (const [k, v] of Object.entries(claims)) if (v === undefined) delete claims[k];
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk: key.jwk, ...options.header } as never)
    .sign(key.privateKey);
}

describe("DPoP proofs (RFC 9449 §4.3)", () => {
  const verify = async (p: string, extra: Partial<Parameters<typeof verifyDpopProof>[0]> = {}) =>
    verifyDpopProof({ proof: p, method: "POST", url: RESOURCE, replay: new InMemoryDpopReplayCache(), now: Date.now(), ...extra });

  it("accepts a fresh proof for this request and returns its key thumbprint", async () => {
    const key = await proofKey();
    expect(await verify(await proof(key, "POST", RESOURCE, { accessToken: "tok" }), { accessToken: "tok", jkt: key.jkt })).toBe(key.jkt);
    // htu is compared without query or fragment.
    expect(await verify(await proof(key, "POST", `${RESOURCE}?x=1`), { url: `${RESOURCE}?y=2` })).toBe(key.jkt);
  });

  it("refuses a proof for another method or URL, without or with the wrong ath, or by another key", async () => {
    const key = await proofKey();
    const other = await proofKey();
    await expect(verify(await proof(key, "GET", RESOURCE))).rejects.toBeInstanceOf(DpopProofError);
    await expect(verify(await proof(key, "POST", `${ORIGIN}/other`))).rejects.toBeInstanceOf(DpopProofError);
    await expect(verify(await proof(key, "POST", "https://evil.example/mcp"))).rejects.toBeInstanceOf(DpopProofError);
    await expect(verify(await proof(key, "POST", RESOURCE), { accessToken: "tok" })).rejects.toBeInstanceOf(DpopProofError);
    await expect(verify(await proof(key, "POST", RESOURCE, { accessToken: "other" }), { accessToken: "tok" })).rejects.toBeInstanceOf(DpopProofError);
    await expect(verify(await proof(key, "POST", RESOURCE, { accessToken: "tok" }))).rejects.toBeInstanceOf(DpopProofError);
    await expect(verify(await proof(other, "POST", RESOURCE), { jkt: key.jkt })).rejects.toBeInstanceOf(DpopProofError);
  });

  it("refuses a stale or future proof beyond the skew, a replayed jti, a wrong typ and a private key", async () => {
    const key = await proofKey();
    const nowSeconds = Math.floor(Date.now() / 1000);
    await expect(verify(await proof(key, "POST", RESOURCE, { claims: { iat: nowSeconds - 61 } }))).rejects.toBeInstanceOf(DpopProofError);
    await expect(verify(await proof(key, "POST", RESOURCE, { claims: { iat: nowSeconds + 31 } }))).rejects.toBeInstanceOf(DpopProofError);
    expect(await verify(await proof(key, "POST", RESOURCE, { claims: { iat: nowSeconds + 20 } }))).toBe(key.jkt);
    await expect(verify(await proof(key, "POST", RESOURCE, { claims: { jti: undefined } }))).rejects.toBeInstanceOf(DpopProofError);

    const replay = new InMemoryDpopReplayCache();
    const once = await proof(key, "POST", RESOURCE);
    expect(await verify(once, { replay })).toBe(key.jkt);
    await expect(verify(once, { replay })).rejects.toBeInstanceOf(DpopProofError);
    // A refused proof never burns its jti.
    const fresh = await proof(key, "POST", RESOURCE);
    await expect(verify(fresh, { replay, method: "GET" })).rejects.toBeInstanceOf(DpopProofError);
    expect(await verify(fresh, { replay })).toBe(key.jkt);

    await expect(verify(await proof(key, "POST", RESOURCE, { header: { typ: "JWT" } }))).rejects.toBeInstanceOf(DpopProofError);
    const privateJwk = await exportJWK(key.privateKey);
    await expect(verify(await proof(key, "POST", RESOURCE, { header: { jwk: privateJwk } }))).rejects.toBeInstanceOf(DpopProofError);
    await expect(verify(`${once}, ${fresh}`)).rejects.toBeInstanceOf(DpopProofError);
  });
});

async function setup(options: { requireDpop?: boolean; mandateKey?: { publicJwk: AttestJwk } } = {}) {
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
    // A Client ID Metadata Document client: a mandate's delegate is an HTTPS client ID.
    fetchClientMetadata: async () => Response.json({ client_id: CLIENT, client_name: "Agent", redirect_uris: [REDIRECT] }),
    ...(options.requireDpop === undefined ? {} : { requireDpop: options.requireDpop }),
  });
  const mandates = options.mandateKey === undefined ? undefined : new AttestMandateGate({
    audience: RESOURCE,
    ports: staticMandateTrust({ trustedIssuers: [{ issuer: MANDATE_ISSUER, kid: "consent-1", jwk: options.mandateKey.publicJwk }] }),
    requiredScopes: () => ["mcp:tools"],
  });
  const runner = new SchoolToolRunner({
    engine: app.engine,
    tools: lmsSchoolTools(app, stores.directory, directory),
    approvals: { store: stores.toolApprovals },
    ...(mandates === undefined ? {} : { mandates, audit: stores.audit }),
  });
  const mcp = createSchoolMcpApi({
    districtId: app.districtId,
    runner,
    tokens: oauth,
    allowedOrigins: [],
    resource: { origin: ORIGIN, authorizationServers: [ORIGIN], scopes: ["mcp:tools"], dpop: { algorithms: ["ES256"], required: options.requireDpop === true } },
  });

  /** Consent and a code for {@link CLIENT}, as Morgan. */
  async function code(verifier: string) {
    const authUrl = new URL(`${ORIGIN}/oauth/authorize`);
    for (const [k, v] of Object.entries({
      response_type: "code", client_id: CLIENT, redirect_uri: REDIRECT, code_challenge: await sha256Base64Url(verifier),
      code_challenge_method: "S256", resource: RESOURCE, scope: "mcp:tools",
    })) authUrl.searchParams.set(k, v);
    const nonce = /name="nonce" value="([^"]+)"/.exec(await (await oauth.fetch(new Request(authUrl))).text())![1]!;
    const approved = await oauth.fetch(new Request(`${ORIGIN}/oauth/authorize`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ nonce, scopeId: `offering:${BIO.id}`, access: "read-only", durationHours: "24", decision: "approve" }).toString(),
    }));
    return new URL(approved.headers.get("location")!).searchParams.get("code")!;
  }

  /** A token-endpoint POST, with a DPoP proof when `dpop` is given. */
  const tokenRequest = (params: Record<string, string>, dpop?: string) => oauth.fetch(new Request(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...(dpop === undefined ? {} : { dpop }) },
    body: new URLSearchParams(params).toString(),
  }));

  /** Exchanges a fresh code; `key` makes the request DPoP. */
  async function exchange(key?: ProofKey) {
    const verifier = "v".repeat(64);
    return tokenRequest(
      { grant_type: "authorization_code", code: await code(verifier), client_id: CLIENT, redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE },
      key === undefined ? undefined : await proof(key, "POST", TOKEN_ENDPOINT),
    );
  }

  /** One `tools/call` of `list_modules` on `/mcp`. */
  const call = (authorization: string, dpop?: string, meta?: Record<string, unknown>) => mcp.fetch(new Request(RESOURCE, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization,
      "mcp-protocol-version": "2025-11-25",
      ...(dpop === undefined ? {} : { dpop }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_modules", arguments: { offeringId: BIO.id }, ...(meta === undefined ? {} : { _meta: meta }) } }),
  }));
  const outcomeOf = async (response: Response) => JSON.parse(((await response.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text) as { status: string; error?: { message: string } };

  return { oauth, mcp, stores, code, exchange, tokenRequest, call, outcomeOf };
}

describe("DPoP-bound tokens from the built-in authorization server", () => {
  it("advertises DPoP in authorization server and protected resource metadata", async () => {
    const { oauth, mcp } = await setup();
    expect(await (await oauth.fetch(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`))).json())
      .toMatchObject({ dpop_signing_alg_values_supported: ["ES256"] });
    expect(await (await mcp.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`))).json())
      .toMatchObject({ dpop_signing_alg_values_supported: ["ES256"], dpop_bound_access_tokens_required: false });
  });

  it("binds the token to the proof's key and accepts it only as DPoP with a fresh proof over it", async () => {
    const { exchange, call, outcomeOf } = await setup();
    const key = await proofKey();
    const issued = await exchange(key);
    expect(issued.status).toBe(200);
    const tokens = await issued.json() as { access_token: string; token_type: string };
    expect(tokens.token_type).toBe("DPoP");
    expect(decodeJwt(tokens.access_token).cnf).toStrictEqual({ jkt: key.jkt });

    const ok = await call(`DPoP ${tokens.access_token}`, await proof(key, "POST", RESOURCE, { accessToken: tokens.access_token }));
    expect(ok.status).toBe(200);
    expect(await outcomeOf(ok)).toMatchObject({ status: "ok" });

    // A DPoP-bound token presented as Bearer, even with a valid proof, is refused.
    const asBearer = await call(`Bearer ${tokens.access_token}`, await proof(key, "POST", RESOURCE, { accessToken: tokens.access_token }));
    expect(asBearer.status).toBe(401);
    // No proof, a proof by another key, without ath, for another URL, or a replayed one.
    const noProof = await call(`DPoP ${tokens.access_token}`);
    expect(noProof.status).toBe(401);
    expect(noProof.headers.get("www-authenticate")).toMatch(/^DPoP error="invalid_dpop_proof", algs="ES256"/);
    expect((await call(`DPoP ${tokens.access_token}`, await proof(await proofKey(), "POST", RESOURCE, { accessToken: tokens.access_token }))).status).toBe(401);
    expect((await call(`DPoP ${tokens.access_token}`, await proof(key, "POST", RESOURCE))).status).toBe(401);
    expect((await call(`DPoP ${tokens.access_token}`, await proof(key, "POST", `${ORIGIN}/elsewhere`, { accessToken: tokens.access_token }))).status).toBe(401);
    const once = await proof(key, "POST", RESOURCE, { accessToken: tokens.access_token });
    expect((await call(`DPoP ${tokens.access_token}`, once)).status).toBe(200);
    expect((await call(`DPoP ${tokens.access_token}`, once)).status).toBe(401);
  });

  it("keeps bearer tokens working for clients that send no proof, and refuses them as DPoP", async () => {
    const { exchange, call, outcomeOf } = await setup();
    const tokens = await (await exchange()).json() as { access_token: string; token_type: string };
    expect(tokens.token_type).toBe("Bearer");
    expect(decodeJwt(tokens.access_token).cnf).toBeUndefined();
    expect(await outcomeOf(await call(`Bearer ${tokens.access_token}`))).toMatchObject({ status: "ok" });
    const key = await proofKey();
    const asDpop = await call(`DPoP ${tokens.access_token}`, await proof(key, "POST", RESOURCE, { accessToken: tokens.access_token }));
    expect(asDpop.status).toBe(401);
    expect(asDpop.headers.get("www-authenticate")).toMatch(/^DPoP error="invalid_token"/);
  });

  it("binds the refresh token to the key: a refresh without it is refused and leaves the token usable", async () => {
    const { exchange, tokenRequest } = await setup();
    const key = await proofKey();
    const tokens = await (await exchange(key)).json() as { refresh_token: string };
    const refresh = { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: CLIENT };
    const unproven = await tokenRequest(refresh);
    expect(unproven.status).toBe(400);
    expect(await unproven.json()).toStrictEqual({ error: "invalid_dpop_proof" });
    expect((await tokenRequest(refresh, await proof(await proofKey(), "POST", TOKEN_ENDPOINT))).status).toBe(400);
    const rotated = await tokenRequest(refresh, await proof(key, "POST", TOKEN_ENDPOINT));
    expect(rotated.status).toBe(200);
    const next = await rotated.json() as { access_token: string; token_type: string };
    expect(next.token_type).toBe("DPoP");
    expect(decodeJwt(next.access_token).cnf).toStrictEqual({ jkt: key.jkt });
  });

  it("refuses a bad token-endpoint proof before spending the code", async () => {
    const { tokenRequest, code } = await setup();
    const key = await proofKey();
    const verifier = "v".repeat(64);
    const params = { grant_type: "authorization_code", code: await code(verifier), client_id: CLIENT, redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE };
    const stale = await proof(key, "POST", TOKEN_ENDPOINT, { claims: { iat: Math.floor(Date.now() / 1000) - 120 } });
    const refused = await tokenRequest(params, stale);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toStrictEqual({ error: "invalid_dpop_proof" });
    // A proof that carries an ath is not a token-endpoint proof; nor is one for another endpoint.
    expect((await tokenRequest(params, await proof(key, "POST", TOKEN_ENDPOINT, { accessToken: "x" }))).status).toBe(400);
    expect((await tokenRequest(params, await proof(key, "POST", RESOURCE))).status).toBe(400);
    // The code is still unspent.
    const issued = await tokenRequest(params, await proof(key, "POST", TOKEN_ENDPOINT));
    expect(issued.status).toBe(200);
    expect((await issued.json() as { token_type: string }).token_type).toBe("DPoP");
  });

  it("with requireDpop, issues and accepts DPoP-bound tokens only", async () => {
    const { exchange, mcp } = await setup({ requireDpop: true });
    const refused = await exchange();
    expect(refused.status).toBe(400);
    expect(await refused.json()).toStrictEqual({ error: "invalid_dpop_proof" });
    expect((await exchange(await proofKey())).status).toBe(200);
    expect(await (await mcp.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`))).json())
      .toMatchObject({ dpop_bound_access_tokens_required: true });
  });
});

describe("Attest mandates over DPoP-bound tokens (ADR-0017)", () => {
  async function mandateWorld() {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const issuerPrivate = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as AttestJwk;
    const issuerPublic = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as AttestJwk;
    const world = await setup({ mandateKey: { publicJwk: issuerPublic } });
    const mandateFor = async (holder: JWK) => {
      const now = Date.now();
      const mandate: AgentMandate = {
        schema: ATTEST_MANDATE_SCHEMA,
        id: `mnd_${crypto.randomUUID()}`,
        issuer: MANDATE_ISSUER,
        subject: MORGAN.id,
        tenant: MORGAN.districtId,
        delegate: { clientId: CLIENT, keyThumbprint: await attestKeyThumbprint(holder as AttestJwk) },
        audience: RESOURCE,
        actions: ["educateos.mcp.list_modules"],
        constraints: { resources: [`offering:${BIO.id}`], purposes: [ATTEST_MANDATE_PURPOSE], terms: { effect: { equals: "read" } } },
        issuedAt: now - 60_000,
        validFrom: now - 60_000,
        validUntil: now + 3_600_000,
        statusRef: "status:dpop",
        mayDelegate: false,
        maxDelegationDepth: 0,
      };
      return signAttestDocument(mandate, "consent-1", issuerPrivate);
    };
    return { ...world, mandateFor };
  }

  it("binds the leaf delegate to the key the DPoP proof proved, refusing a mandate for another key", async () => {
    const { exchange, call, outcomeOf, mandateFor } = await mandateWorld();
    const key = await proofKey();
    const tokens = await (await exchange(key)).json() as { access_token: string };
    const send = async (mandate: string) => outcomeOf(await call(
      `DPoP ${tokens.access_token}`,
      await proof(key, "POST", RESOURCE, { accessToken: tokens.access_token }),
      { "attest.mandates": [mandate] },
    ));
    expect(await send(await mandateFor(key.jwk))).toMatchObject({ status: "ok" });
    const other = await proofKey();
    const refused = await send(await mandateFor(other.jwk));
    expect(refused).toMatchObject({ status: "error" });
    expect(refused.error?.message).toContain("(delegate_mismatch)");
  });

  it("binds a bearer token's mandate by client_id alone, as documented", async () => {
    const { exchange, call, outcomeOf, mandateFor } = await mandateWorld();
    const tokens = await (await exchange()).json() as { access_token: string };
    // Any holder key passes with a bearer token: nothing proved one.
    const outcome = await outcomeOf(await call(`Bearer ${tokens.access_token}`, undefined, { "attest.mandates": [await mandateFor((await proofKey()).jwk)] }));
    expect(outcome).toMatchObject({ status: "ok" });
  });
});
