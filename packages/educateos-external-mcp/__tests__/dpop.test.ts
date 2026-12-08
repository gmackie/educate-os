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
import { createDpopNonces, createSchoolMcpApi, DpopNonceError, DpopProofError, InMemoryDpopReplayCache, verifyDpopProof } from "../src/index.ts";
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

async function setup(options: { productAudience?: string; productAudiences?: { lms?: string }; offeringBound?: boolean; wholeDistrict?: boolean; requireDpop?: boolean; dpopNonces?: boolean; mandateKey?: { publicJwk: AttestJwk }; storage?: InMemoryMcpOAuthStorage; now?: () => number } = {}) {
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
    storage: options.storage ?? new InMemoryMcpOAuthStorage(),
    directory: async () => (await stores.directory.load()).snapshot,
    delegations: stores.delegations,
    policy: app.engine,
    mcpTokens: stores.mcpTokens,
    authenticateBrowser: async () => ({ principalId: options.wholeDistrict ? NORTHFIELD.roleAssignments.find(a => a.role === "district-admin")!.principalId : MORGAN.id, districtId: MORGAN.districtId }),
    // A Client ID Metadata Document client: a mandate's delegate is an HTTPS client ID.
    fetchClientMetadata: async () => Response.json({ client_id: CLIENT, client_name: "Agent", redirect_uris: [REDIRECT] }),
    ...(options.offeringBound ? { offeringBoundProducts: ["classcheck" as const] } : {}),
    ...(options.productAudience ? { productAudiences: { classcheck: options.productAudience, xapi: "https://xapi.example/mcp" } } : {}),
    ...(options.productAudiences ? { productAudiences: options.productAudiences } : {}),
    ...(options.requireDpop === undefined ? {} : { requireDpop: options.requireDpop }),
    ...(options.dpopNonces === undefined ? {} : { dpopNonces: options.dpopNonces }),
    ...(options.now === undefined ? {} : { now: options.now }),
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

  /** The consent page for {@link CLIENT}, as Morgan; `extra` adds authorization request parameters. */
  async function authorize(verifier: string, extra: Record<string, string> = {}) {
    const authUrl = new URL(`${ORIGIN}/oauth/authorize`);
    for (const [k, v] of Object.entries({
      response_type: "code", client_id: CLIENT, redirect_uri: REDIRECT, code_challenge: await sha256Base64Url(verifier),
      code_challenge_method: "S256", resource: RESOURCE, scope: "mcp:tools", ...extra,
    })) authUrl.searchParams.set(k, v);
    return oauth.fetch(new Request(authUrl));
  }

  /** Consent and a code for {@link CLIENT}, as Morgan. */
  async function code(verifier: string, extra: Record<string, string> = {}) {
    const nonce = /name="nonce" value="([^"]+)"/.exec(await (await authorize(verifier, extra)).text())![1]!;
    const approved = await oauth.fetch(new Request(`${ORIGIN}/oauth/authorize`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ nonce, scopeId: options.wholeDistrict ? "district" : `offering:${BIO.id}`, access: "read-only", durationHours: "24", decision: "approve" }).toString(),
    }));
    return new URL(approved.headers.get("location")!).searchParams.get("code")!;
  }

  /** A token-endpoint POST, with a DPoP proof when `dpop` is given. */
  const tokenRequest = (params: Record<string, string>, dpop?: string) => oauth.fetch(new Request(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...(dpop === undefined ? {} : { dpop }) },
    body: new URLSearchParams(params).toString(),
  }));

  let nonce: string | undefined;
  /** A current server nonce, learned as a client does: from a `use_dpop_nonce` answer. */
  async function serverNonce(): Promise<string | undefined> {
    if (options.dpopNonces === false) return undefined;
    nonce ??= (await tokenRequest({}, await proof(await proofKey(), "POST", TOKEN_ENDPOINT))).headers.get("dpop-nonce")!;
    return nonce;
  }
  /** As the bare {@link proof}, carrying the server's current nonce (a `nonce` claim overrides it). */
  const proofWithNonce: typeof proof = async (key, method, url, o = {}) =>
    proof(key, method, url, { ...o, claims: { nonce: await serverNonce(), ...o.claims } });

  /** Exchanges a fresh code; `key` makes the request DPoP. */
  async function exchange(key?: ProofKey) {
    const verifier = "v".repeat(64);
    return tokenRequest(
      { grant_type: "authorization_code", code: await code(verifier), client_id: CLIENT, redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE },
      key === undefined ? undefined : await proofWithNonce(key, "POST", TOKEN_ENDPOINT),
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

  return { oauth, mcp, stores, authorize, code, exchange, tokenRequest, call, outcomeOf, proof: proofWithNonce, serverNonce };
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
    const { exchange, call, outcomeOf, proof } = await setup();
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
    const { exchange, call, outcomeOf, proof } = await setup();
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
    const { exchange, tokenRequest, proof } = await setup();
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
    const { tokenRequest, code, proof } = await setup();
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

describe("server-provided DPoP nonces (RFC 9449 §8, §9)", () => {
  const verifier = "v".repeat(64);
  const codeParams = async (code: (v: string) => Promise<string>) =>
    ({ grant_type: "authorization_code", code: await code(verifier), client_id: CLIENT, redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE });

  it("checks a nonce it issued, until it expires, and refuses forged, future and other issuers' nonces", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const nonces = createDpopNonces(async () => key, "district-a");
    const t0 = Date.now();
    const issued = await nonces.issue(t0);
    expect(issued).toMatch(/^[0-9a-z]+\.[A-Za-z0-9_-]{43}$/);
    expect(await nonces.check(issued, t0)).toBeGreaterThan(299_000);
    expect(await nonces.check(issued, t0 + 299_000)).toBeGreaterThan(0);
    expect(await nonces.check(issued, t0 + 301_000)).toBeUndefined();
    const [time, mac] = issued.split(".") as [string, string];
    const forged = `${time}.${mac[0] === "A" ? "B" : "A"}${mac.slice(1)}`;
    expect(await nonces.check(forged, t0)).toBeUndefined();
    expect(await nonces.check(`${(Math.floor(t0 / 1000) + 600).toString(36)}.${mac}`, t0)).toBeUndefined();
    expect(await nonces.check("not-a-nonce", t0)).toBeUndefined();
    // Another district's nonce, even under the same key material, does not verify.
    expect(await createDpopNonces(async () => key, "district-b").check(issued, t0)).toBeUndefined();
    expect(await createDpopNonces(async () => crypto.getRandomValues(new Uint8Array(32)), "district-a").check(issued, t0)).toBeUndefined();
  });

  it("verifyDpopProof asks for a nonce only of a proof that is otherwise acceptable, and does not burn its jti", async () => {
    const nonces = createDpopNonces(async () => crypto.getRandomValues(new Uint8Array(32)), "district-a");
    const replay = new InMemoryDpopReplayCache();
    const key = await proofKey();
    const verify = (p: string) => verifyDpopProof({ proof: p, method: "POST", url: RESOURCE, nonces, replay, now: Date.now() });
    const jti = crypto.randomUUID();
    const without = verify(await proof(key, "POST", RESOURCE, { claims: { jti } }));
    await expect(without).rejects.toBeInstanceOf(DpopNonceError);
    const { nonce } = await without.then(() => { throw new Error("accepted"); }, (error: DpopNonceError) => error);
    expect(await nonces.check(nonce, Date.now())).toBeGreaterThan(0);
    // An otherwise bad proof is invalid_dpop_proof, not a nonce challenge.
    const wrongMethod = verify(await proof(key, "GET", RESOURCE));
    await expect(wrongMethod).rejects.toBeInstanceOf(DpopProofError);
    await expect(wrongMethod).rejects.not.toBeInstanceOf(DpopNonceError);
    // The retry may reuse the jti, since the challenged proof never claimed it.
    expect(await verify(await proof(key, "POST", RESOURCE, { claims: { jti, nonce } }))).toBe(key.jkt);
  });

  it("answers a token request without a nonce use_dpop_nonce, then honours the retry without spending the code first", async () => {
    const { tokenRequest, code } = await setup();
    const key = await proofKey();
    const params = await codeParams(code);
    const challenged = await tokenRequest(params, await proof(key, "POST", TOKEN_ENDPOINT));
    expect(challenged.status).toBe(400);
    expect(await challenged.json()).toStrictEqual({ error: "use_dpop_nonce" });
    const nonce = challenged.headers.get("dpop-nonce");
    expect(nonce).toBeTruthy();
    const issued = await tokenRequest(params, await proof(key, "POST", TOKEN_ENDPOINT, { claims: { nonce } }));
    expect(issued.status).toBe(200);
    expect((await issued.json() as { token_type: string }).token_type).toBe("DPoP");
    // A fresh nonce is good for minutes: no new one on the response.
    expect(issued.headers.get("dpop-nonce")).toBeNull();
  });

  it("challenges a /mcp proof without a nonce with 401 use_dpop_nonce, and accepts the retry", async () => {
    const { exchange, call, outcomeOf } = await setup();
    const key = await proofKey();
    const { access_token: token } = await (await exchange(key)).json() as { access_token: string };
    const challenged = await call(`DPoP ${token}`, await proof(key, "POST", RESOURCE, { accessToken: token }));
    expect(challenged.status).toBe(401);
    expect(challenged.headers.get("www-authenticate")).toMatch(/^DPoP error="use_dpop_nonce", algs="ES256"/);
    const nonce = challenged.headers.get("dpop-nonce");
    expect(nonce).toBeTruthy();
    const ok = await call(`DPoP ${token}`, await proof(key, "POST", RESOURCE, { accessToken: token, claims: { nonce } }));
    expect(ok.status).toBe(200);
    expect(await outcomeOf(ok)).toMatchObject({ status: "ok" });
  });

  it("refuses an expired nonce with a fresh one, and refreshes a nonce near expiry on success", async () => {
    let clock = Date.now();
    const { exchange, call, serverNonce, tokenRequest } = await setup({ now: () => clock });
    const key = await proofKey();
    const at = () => ({ iat: Math.floor(clock / 1000) });
    const { access_token: token } = await (await exchange(key)).json() as { access_token: string };
    const old = (await serverNonce())!;

    clock += 250_000;
    const refreshed = await call(`DPoP ${token}`, await proof(key, "POST", RESOURCE, { accessToken: token, claims: { ...at(), nonce: old } }));
    expect(refreshed.status).toBe(200);
    const next = refreshed.headers.get("dpop-nonce");
    expect(next).toBeTruthy();
    expect(next).not.toBe(old);

    clock += 60_000;
    const expired = await tokenRequest({}, await proof(key, "POST", TOKEN_ENDPOINT, { claims: { ...at(), nonce: old } }));
    expect(expired.status).toBe(400);
    expect(await expired.json()).toStrictEqual({ error: "use_dpop_nonce" });
    expect(expired.headers.get("dpop-nonce")).toBeTruthy();
    // The refreshed one is still good: the proof is accepted, and only the empty grant is not.
    const accepted = await tokenRequest({}, await proof(key, "POST", TOKEN_ENDPOINT, { claims: { ...at(), nonce: next } }));
    expect(await accepted.json()).toStrictEqual({ error: "unsupported_grant_type" });
  });

  it("refuses a forged nonce and another district's nonce", async () => {
    const { tokenRequest, serverNonce } = await setup();
    const other = await setup();
    const key = await proofKey();
    const nonce = (await serverNonce())!;
    const [time, mac] = nonce.split(".") as [string, string];
    const forged = `${time}.${mac[0] === "A" ? "B" : "A"}${mac.slice(1)}`;
    for (const bad of [forged, (await other.serverNonce())!]) {
      const refused = await tokenRequest({}, await proof(key, "POST", TOKEN_ENDPOINT, { claims: { nonce: bad } }));
      expect(await refused.json()).toStrictEqual({ error: "use_dpop_nonce" });
    }
  });

  it("with dpopNonces off, needs no nonce and sends none", async () => {
    const { exchange, call, outcomeOf } = await setup({ dpopNonces: false });
    const key = await proofKey();
    const issued = await exchange(key);
    expect(issued.status).toBe(200);
    expect(issued.headers.get("dpop-nonce")).toBeNull();
    const { access_token: token } = await issued.json() as { access_token: string };
    expect(await outcomeOf(await call(`DPoP ${token}`, await proof(key, "POST", RESOURCE, { accessToken: token })))).toMatchObject({ status: "ok" });
  });
});

describe("dpop_jkt on the authorization request (RFC 9449 §10)", () => {
  const verifier = "v".repeat(64);
  const codeParams = async (code: string) =>
    ({ grant_type: "authorization_code", code, client_id: CLIENT, redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE });

  it("binds the code to the key: only a proof by it may exchange the code", async () => {
    const { code, tokenRequest, proof } = await setup();
    const key = await proofKey();
    const issued = await tokenRequest(await codeParams(await code(verifier, { dpop_jkt: key.jkt })), await proof(key, "POST", TOKEN_ENDPOINT));
    expect(issued.status).toBe(200);
    expect(decodeJwt((await issued.json() as { access_token: string }).access_token).cnf).toStrictEqual({ jkt: key.jkt });

    const byOther = await tokenRequest(await codeParams(await code(verifier, { dpop_jkt: key.jkt })), await proof(await proofKey(), "POST", TOKEN_ENDPOINT));
    expect(byOther.status).toBe(400);
    expect(await byOther.json()).toStrictEqual({ error: "invalid_grant" });
    const unproven = await tokenRequest(await codeParams(await code(verifier, { dpop_jkt: key.jkt })));
    expect(await unproven.json()).toStrictEqual({ error: "invalid_grant" });
  });

  it("refuses a malformed dpop_jkt", async () => {
    const { authorize } = await setup();
    expect((await authorize(verifier, { dpop_jkt: "not a thumbprint" })).status).toBe(400);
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
    const { exchange, call, outcomeOf, mandateFor, proof } = await mandateWorld();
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

describe("RFC 8693 product exchange with live district delegation", () => {
  it.each([true, false])("honors district-wide consent and refuses narrower consent (district=%s)", async wholeDistrict => {
    const target = "https://classcheck.example/mcp";
    const scope = "mcp:tools attendance:read";
    const { code, tokenRequest, proof: sign, stores } = await setup({ productAudience: target, wholeDistrict });
    const key = await proofKey();
    const verifier = "v".repeat(64);
    const response = await tokenRequest({
      grant_type: "authorization_code", code: await code(verifier, { scope }), client_id: CLIENT,
      redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE,
    }, await sign(key, "POST", TOKEN_ENDPOINT));
    const { access_token } = await response.json() as { access_token: string };
    const exchange = async (extra: Record<string, string> = {}, proofKey = key) => tokenRequest({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: access_token,
      subject_token_type: "urn:ietf:params:oauth:token-type:access_token", client_id: CLIENT,
      resource: target, scope, ...extra,
    }, await sign(proofKey, "POST", TOKEN_ENDPOINT));
    const product = await exchange();
    if (!wholeDistrict) {
      expect(product.status).toBe(400);
      expect(await product.json()).toMatchObject({ error: "invalid_scope" });
      return;
    }
    expect(product.status).toBe(200);
    const body = await product.json() as { access_token: string; token_type: string; expires_in: number };
    expect(body.token_type).toBe("DPoP");
    expect(body.expires_in).toBeLessThanOrEqual(300);
    expect(decodeJwt(body.access_token)).toMatchObject({ aud: target, scope, cnf: { jkt: key.jkt },
      iss: ORIGIN, district: NORTHFIELD.district.id, client_id: CLIENT, act: { sub: CLIENT } });
    expect((await exchange({ audience: "https://other.example/mcp" })).status).toBe(400);
    expect((await exchange({ scope: "mcp:tools attendance:write" })).status).toBe(400);
    expect((await exchange({}, await proofKey())).status).toBe(400);
    const [delegation] = await stores.delegations.list();
    await stores.delegations.put({ ...delegation!, revoked: { by: delegation!.grantorPrincipalId, at: new Date().toISOString() } });
    expect((await exchange()).status).toBe(400);
  });
  it.each([
    ["https://xapi.example/mcp", "mcp:tools statements/read"],
    ["https://classcheck.example/mcp", "mcp:tools attendance:read"],
  ])("carries an offering ceiling to %s on the teacher's district-bound token", async (target, scope) => {
    const { code, tokenRequest, proof: sign } = await setup({ productAudience: "https://classcheck.example/mcp", offeringBound: true });
    const key = await proofKey();
    const verifier = "v".repeat(64);
    const issued = await tokenRequest({
      grant_type: "authorization_code", code: await code(verifier, { scope }), client_id: CLIENT,
      redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE,
    }, await sign(key, "POST", TOKEN_ENDPOINT));
    const subject = await issued.json() as { access_token: string };
    const exchanged = await tokenRequest({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: subject.access_token,
      subject_token_type: "urn:ietf:params:oauth:token-type:access_token", client_id: CLIENT,
      resource: target, scope,
    }, await sign(key, "POST", TOKEN_ENDPOINT));
    expect(exchanged.status).toBe(200);
    const { access_token } = await exchanged.json() as { access_token: string };
    expect(decodeJwt(access_token)).toMatchObject({ sub: MORGAN.id, educateos_offering: BIO.id, scope, aud: target });
  });

});

describe("RFC 8693 exchange for CourseKeep's /mcp (ADR-0018)", () => {
  it("mints a DPoP-bound lms:read token for CourseKeep, and no write scope a read-only delegation does not reach", async () => {
    const target = "https://lms.northfield.example/mcp";
    const { code, tokenRequest, proof: sign } = await setup({ productAudiences: { lms: target }, wholeDistrict: true });
    const key = await proofKey();
    const verifier = "v".repeat(64);
    const issued = await tokenRequest({
      grant_type: "authorization_code", code: await code(verifier, { scope: "mcp:tools lms:read lms:write" }), client_id: CLIENT,
      redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE,
    }, await sign(key, "POST", TOKEN_ENDPOINT));
    const { access_token } = await issued.json() as { access_token: string };
    expect(decodeJwt(access_token)).toMatchObject({ product_resources: [target] });
    const exchange = async (scope: string, resource = target) => tokenRequest({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: access_token,
      subject_token_type: "urn:ietf:params:oauth:token-type:access_token", client_id: CLIENT, resource, scope,
    }, await sign(key, "POST", TOKEN_ENDPOINT));

    const read = await exchange("mcp:tools lms:read");
    expect(read.status).toBe(200);
    const body = await read.json() as { access_token: string; token_type: string; expires_in: number };
    expect(body.token_type).toBe("DPoP");
    expect(body.expires_in).toBeLessThanOrEqual(300);
    expect(decodeJwt(body.access_token)).toMatchObject({ aud: target, scope: "mcp:tools lms:read", cnf: { jkt: key.jkt },
      iss: ORIGIN, sub: NORTHFIELD.roleAssignments.find(a => a.role === "district-admin")!.principalId,
      district: NORTHFIELD.district.id, client_id: CLIENT, act: { sub: CLIENT } });

    // The read-only delegation has no `create` or `update`, so no `lms:write` token.
    expect(await (await exchange("mcp:tools lms:write")).json()).toMatchObject({ error: "invalid_scope" });
    // Another product's scope never rides on a CourseKeep token, nor one the consent left out.
    expect(await (await exchange("mcp:tools attendance:read")).json()).toMatchObject({ error: "invalid_scope" });
    expect(await (await exchange("mcp:tools lms:draft")).json()).toMatchObject({ error: "invalid_scope" });
    // Only the configured CourseKeep audience, and never the district's own `/mcp`.
    expect(await (await exchange("mcp:tools lms:read", "https://lms.elsewhere.example/mcp")).json()).toMatchObject({ error: "invalid_target" });
    expect(await (await exchange("mcp:tools lms:read", RESOURCE)).json()).toMatchObject({ error: "invalid_target" });
  });

  it("advertises the lms scopes only where a CourseKeep audience is configured", async () => {
    const metadata = async (productAudiences?: { lms?: string }) => {
      const { oauth } = await setup(productAudiences ? { productAudiences } : {});
      return await (await oauth.fetch(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`))).json() as { scopes_supported: string[]; grant_types_supported: string[] };
    };
    const on = await metadata({ lms: "https://lms.northfield.example/mcp" });
    expect(on.scopes_supported).toEqual(expect.arrayContaining(["lms:read", "lms:draft", "lms:write"]));
    expect(on.grant_types_supported).toContain("urn:ietf:params:oauth:grant-type:token-exchange");
    expect((await metadata()).scopes_supported).not.toContain("lms:read");
  });
});
