// The district is the OIDC relying party. Nathan supplies authentication, while the district
// resolves the verified (issuer, subject) to an existing principal before issuing its own session.
import { base64url, createRemoteJWKSet, customFetch, EncryptJWT, errors, jwtDecrypt, jwtVerify } from "jose";
import { BrowserAuthError, clearProviderCookies, continuation, copyProviderCookies, fail, hostCookie, nextPath,
  privateHeaders, providerHeaders, readCookie, readForm, redirect, requireMethod, requireSameOriginPost, single } from "./browser-auth-http.ts";
import type { BrowserAuthBinding } from "./browser-auth-http.ts";
import { browserError, entryPage, logoutPage, logoutRetryPage, signInPage } from "./browser-auth-ui.ts";

const transactionCookie = "__Host-educateos-oidc";
const sessionCookie = "__Host-educateos-session";
const transactionSeconds = 600;
const idLimit = 256;
const encoder = new TextEncoder();

/** The lifetime of the district's opaque browser session in seconds. */
export const BROWSER_SESSION_SECONDS = 8 * 3600;

/** Signed proof from the confidential web client's ID token. Times are Unix seconds. */
export interface BrowserSessionProof {
  issuer: string;
  clientId: string;
  subject: string;
  sid: string;
  issuedAt: number;
}

/** A verified OIDC backchannel logout event. An absent sid covers the subject through eventTime. */
export interface BrowserLogoutEvent {
  issuer: string;
  clientId: string;
  subject: string;
  sid?: string;
  jti: string;
  eventTime: number;
}

/** Local operations commit against the district's authoritative identity links and session store. */
export interface BrowserSessions {
  issue(proof: BrowserSessionProof): Promise<string | null>;
  revoke(token: string): Promise<void>;
  backchannel(event: BrowserLogoutEvent): Promise<void>;
}

interface BrowserAuthOptions {
  origin: string;
  clientId: string;
  clientSecret: string;
  binding: BrowserAuthBinding;
  sessions: BrowserSessions;
}

const metadataPath = "/api/auth/.well-known/openid-configuration";
const metadataPaths = new Set([metadataPath, "/.well-known/openid-configuration/api/auth", "/.well-known/oauth-authorization-server/api/auth"]);
const reads = new Set([...metadataPaths, "/api/auth/jwks", "/api/auth/oauth2/userinfo"]);
const authorize = "/api/auth/oauth2/authorize", token = "/api/auth/oauth2/token", revoke = "/api/auth/oauth2/revoke";
const protocolPaths = new Set([...reads, authorize, token, revoke]);
const paths = new Set([...protocolPaths, "/sign-in", "/sign-in/email", "/consent",
  "/auth/email/request", "/auth/email/verify", "/auth/consent", "/auth/login", "/auth/callback", "/auth/logout", "/auth/backchannel-logout"]);

/** The exact browser routes owned by the dedicated binding, independent of the district MCP issuer. */
export function isBrowserAuthPath(pathname: string): boolean { return paths.has(pathname); }

/** A single opaque browser token; duplicate and malformed cookie values carry no district identity. */
export function browserSessionToken(request: Request): string | undefined {
  const value = readCookie(request, sessionCookie);
  return value && /^[A-Za-z0-9_-]{43,128}$/.test(value) ? value : undefined;
}

const isIdentity = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= idLimit && !/\p{Cc}/u.test(v);
const randomSecret = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const sha256 = async (value: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
const expiredTransaction = () => hostCookie(transactionCookie, "", 0);

function signatureFailure(error: unknown): never {
  if (error instanceof errors.JOSEError && (/^ERR_JW[TS]_/.test(error.code) ||
      error instanceof errors.JOSEAlgNotAllowed || error instanceof errors.JOSENotSupported || error instanceof errors.JWKSNoMatchingKey)) fail(400);
  fail(503);
}

function publicResponse(response: Response): Response {
  if (response.status >= 300 && response.status < 400) fail(502);
  const headers = new Headers(privateHeaders);
  for (const name of ["content-type", "www-authenticate", "retry-after"]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers });
}

/** Builds a district-owned browser request handler. Unrelated requests return null. */
export function createBrowserAuth({ origin, clientId, clientSecret, binding, sessions }: BrowserAuthOptions) {
  if (!URL.canParse(origin) || new URL(origin).origin !== origin || !origin.startsWith("https://") ||
      !/^[\w.-]{1,128}$/.test(clientId) || clientSecret.length < 32) throw Error("Invalid district browser authentication configuration");
  const issuer = origin + "/api/auth", resource = origin + "/api", callback = origin + "/auth/callback";
  const bound = (url: string, init?: RequestInit) => binding.fetch(new Request(url, { ...init, redirect: "manual" }));
  const jwks = createRemoteJWKSet(new URL(issuer + "/jwks"), {
    [customFetch]: (url, init) => bound(url, init),
    timeoutDuration: 5000,
  });
  const transactionKey = () => sha256("EducateOS browser OIDC transaction v1\u0000" + clientSecret);
  const basic = "Basic " + btoa(encodeURIComponent(clientId) + ":" + encodeURIComponent(clientSecret));

  async function metadata() {
    const result = await bound(origin + metadataPath);
    if (!result.ok) fail(503);
    const doc = await result.json() as Record<string, unknown>;
    if (doc.issuer !== issuer || doc.authorization_endpoint !== origin + authorize || doc.token_endpoint !== origin + token ||
        doc.jwks_uri !== issuer + "/jwks" || doc.userinfo_endpoint !== issuer + "/oauth2/userinfo") fail(502);
    return doc;
  }

  async function start(request: Request, url: URL): Promise<Response> {
    requireMethod(request, "GET");
    await metadata();
    const proof = { state: randomSecret(), nonce: randomSecret(), verifier: randomSecret(), next: nextPath(url.searchParams.get("next"), origin) };
    const encrypted = await new EncryptJWT(proof).setProtectedHeader({ alg: "dir", enc: "A256GCM" })
      .setIssuer(issuer).setAudience(clientId).setIssuedAt().setExpirationTime(transactionSeconds + "s").encrypt(await transactionKey());
    const query = new URLSearchParams({ client_id: clientId, redirect_uri: callback, resource, response_type: "code", scope: "openid email",
      state: proof.state, nonce: proof.nonce, code_challenge_method: "S256", code_challenge: base64url.encode(await sha256(proof.verifier)) });
    const result = await bound(origin + authorize + "?" + query, { headers: providerHeaders(request, true) });
    const location = await continuation(result, origin);
    const headers = new Headers(privateHeaders);
    copyProviderCookies(result, headers);
    headers.append("set-cookie", hostCookie(transactionCookie, encrypted, transactionSeconds));
    return redirect(location, headers);
  }

  async function exchange(request: Request, url: URL, headers: Headers): Promise<Response> {
    requireMethod(request, "GET");
    const encrypted = readCookie(request, transactionCookie);
    if (!encrypted || encrypted.length > 8192 ||
        (url.searchParams.has("iss") && single(url.searchParams, "iss") !== issuer)) fail(400);
    const state = single(url.searchParams, "state");
    const { payload: tx } = await jwtDecrypt(encrypted, await transactionKey(), { issuer, audience: clientId, maxTokenAge: transactionSeconds,
      requiredClaims: ["iat", "exp"], keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"] }).catch(() => fail(400));
    if (tx.state !== state || typeof tx.verifier !== "string" || typeof tx.nonce !== "string" || typeof tx.next !== "string") fail(400);
    // A stale callback can arrive after another tab has started a fresh transaction.
    headers.append("set-cookie", expiredTransaction());
    if (url.searchParams.has("error")) fail(400);
    const code = single(url.searchParams, "code");
    await metadata();
    const result = await bound(origin + token, { method: "POST", headers: { authorization: basic, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code_verifier: tx.verifier, code, redirect_uri: callback, resource }).toString() });
    if (!result.ok) fail(result.status < 500 ? 400 : 503);
    const tokens = await result.json() as Record<string, unknown>;
    if (typeof tokens.id_token !== "string" || tokens.id_token.length > 16_384 || typeof tokens.access_token !== "string" ||
        !tokens.access_token || tokens.access_token.length > 16_384 || String(tokens.token_type).toLowerCase() !== "bearer") fail(502);
    const { payload, protectedHeader } = await jwtVerify(tokens.id_token, jwks, { issuer, audience: clientId, algorithms: ["EdDSA"],
      requiredClaims: ["exp", "iat", "sub", "sid", "nonce"], maxTokenAge: transactionSeconds }).catch(signatureFailure);
    if ((protectedHeader.typ !== undefined && protectedHeader.typ.toLowerCase() !== "jwt") ||
        !isIdentity(payload.sub) || !isIdentity(payload.sid) || !Number.isSafeInteger(payload.iat) || payload.nonce !== tx.nonce ||
        (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId) ||
        (payload.azp !== undefined && payload.azp !== clientId)) fail(400);
    const userinfo = await bound(issuer + "/oauth2/userinfo", { headers: { authorization: "Bearer " + tokens.access_token } });
    if (!userinfo.ok) fail(userinfo.status < 500 ? 403 : 503);
    const user = await userinfo.json() as Record<string, unknown>;
    if (user.sub !== payload.sub || user.email_verified !== true || typeof user.email !== "string" || !user.email) fail(403);
    const opaque = await sessions.issue({ issuer, clientId, subject: payload.sub, sid: payload.sid, issuedAt: payload.iat! });
    if (opaque === null) fail(403);
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(opaque)) fail(503);
    headers.append("set-cookie", hostCookie(sessionCookie, opaque, BROWSER_SESSION_SECONDS));
    return redirect(nextPath(tx.next, origin), headers);
  }

  async function end(request: Request): Promise<Response> {
    if (request.method === "GET") return logoutPage();
    requireSameOriginPost(request, origin);
    const local = browserSessionToken(request);
    if (local) await sessions.revoke(local);
    const headers = new Headers(privateHeaders);
    headers.append("set-cookie", hostCookie(sessionCookie, "", 0));
    headers.append("set-cookie", expiredTransaction());
    const upstream = providerHeaders(request, true);
    if (upstream.has("cookie")) {
      upstream.set("origin", origin);
      upstream.set("content-type", "application/json");
      upstream.set("sec-fetch-site", "same-origin");
      try {
        const result = await bound(issuer + "/sign-out", { method: "POST", headers: upstream, body: "{}" });
        if (!result.ok) return logoutRetryPage(headers);
        const provider = new Headers();
        copyProviderCookies(result, provider);
        clearProviderCookies(request, headers);
        for (const cookie of provider.getSetCookie()) headers.append("set-cookie", cookie);
      } catch { return logoutRetryPage(headers); }
    }
    return redirect("/sign-in", headers);
  }

  async function backchannel(request: Request, url: URL): Promise<Response> {
    requireMethod(request, "POST");
    if (url.search) fail(400);
    const logoutToken = single(await readForm(request), "logout_token");
    if (logoutToken.length > 16_384) fail(400);
    const { payload: p } = await jwtVerify(logoutToken, jwks, { issuer, audience: clientId, algorithms: ["EdDSA"], typ: "logout+jwt",
      requiredClaims: ["sub", "jti", "iat", "exp", "toe", "events"], maxTokenAge: 120, clockTolerance: 30 }).catch(signatureFailure);
    const events = p.events;
    const event = events && typeof events === "object" && !Array.isArray(events) ?
      (events as Record<string, unknown>)["http://schemas.openid.net/event/backchannel-logout"] : undefined;
    if (!event || typeof event !== "object" || Array.isArray(event) || Object.keys(event).length !== 0 ||
        !isIdentity(p.sub) || !isIdentity(p.jti) || (p.sid !== undefined && !isIdentity(p.sid)) || "nonce" in p ||
        (Array.isArray(p.aud) && p.aud.length !== 1) || !Number.isSafeInteger(p.iat) || !Number.isSafeInteger(p.exp) ||
        typeof p.toe !== "number" || !Number.isSafeInteger(p.toe) || p.exp! <= p.iat! || p.exp! - p.iat! > 120 || p.toe < 0 || p.toe > p.iat!) fail(400);
    await sessions.backchannel({ issuer, clientId, subject: p.sub, ...(p.sid === undefined ? {} : { sid: p.sid }), jti: p.jti, eventTime: p.toe });
    return new Response(null, { status: 204, headers: privateHeaders });
  }

  async function protocol(request: Request, url: URL): Promise<Response> {
    const path = url.pathname;
    if (reads.has(path)) {
      requireMethod(request, "GET");
      if (url.search) fail(400);
      if (metadataPaths.has(path)) {
        const doc = await metadata();
        // The dedicated gateway serves one confidential web client and the authorization-code flow.
        // Native clients, management, discovery-time registration and end-session have no public routes.
        return Response.json({ issuer, authorization_endpoint: doc.authorization_endpoint, token_endpoint: doc.token_endpoint,
          jwks_uri: doc.jwks_uri, userinfo_endpoint: doc.userinfo_endpoint, revocation_endpoint: origin + revoke,
          response_types_supported: ["code"], grant_types_supported: ["authorization_code"], subject_types_supported: ["public"],
          scopes_supported: ["openid", "email"], code_challenge_methods_supported: ["S256"], id_token_signing_alg_values_supported: ["EdDSA"],
          token_endpoint_auth_methods_supported: ["client_secret_basic"], revocation_endpoint_auth_methods_supported: ["client_secret_basic"] },
          { headers: privateHeaders });
      }
      const headers = providerHeaders(request, false);
      if (path === "/api/auth/oauth2/userinfo") {
        const auth = request.headers.get("authorization");
        if (!auth || !/^Bearer \S+$/i.test(auth)) fail(401);
        headers.set("authorization", auth);
      }
      return publicResponse(await bound(url.href, { headers }));
    }
    if (path === authorize) {
      requireMethod(request, "GET");
      const q = url.searchParams;
      if (url.search.length > 12_000 || single(q, "client_id") !== clientId || single(q, "redirect_uri") !== callback ||
          single(q, "resource") !== resource || single(q, "response_type") !== "code" || single(q, "code_challenge_method") !== "S256" ||
          !/^[\w-]{43}$/.test(single(q, "code_challenge")) || !single(q, "state") || !single(q, "nonce") ||
          single(q, "scope").split(" ").some(scope => !["openid", "email"].includes(scope))) fail(400);
      const provider = await bound(url.href, { headers: providerHeaders(request, true) });
      const location = await continuation(provider, origin), headers = new Headers(privateHeaders);
      copyProviderCookies(provider, headers);
      return redirect(location, headers);
    }
    requireMethod(request, "POST");
    if (url.search) fail(400);
    const auth = request.headers.get("authorization");
    if (!auth?.startsWith("Basic ")) fail(401);
    const form = await readForm(request);
    if (form.has("client_secret") || (form.has("client_id") && single(form, "client_id") !== clientId)) fail(400);
    let authId: string;
    try { authId = decodeURIComponent(atob(auth.slice(6)).split(":", 1)[0]!); } catch { fail(401); }
    if (authId !== clientId) fail(401);
    if (path === token && (single(form, "grant_type") !== "authorization_code" || single(form, "redirect_uri") !== callback ||
        single(form, "resource") !== resource || !single(form, "code") || !single(form, "code_verifier"))) fail(400);
    if (path === revoke && !single(form, "token")) fail(400);
    const headers = providerHeaders(request, false);
    headers.set("authorization", auth);
    headers.set("content-type", "application/x-www-form-urlencoded");
    return publicResponse(await bound(url.href, { method: "POST", headers, body: form.toString() }));
  }

  return async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url), path = url.pathname;
    if (!isBrowserAuthPath(path)) return null;
    if (url.origin !== origin) return browserError(404);
    const headers = new Headers(privateHeaders);
    try {
      if (protocolPaths.has(path)) return await protocol(request, url);
      if (path === "/auth/login") return await start(request, url);
      if (path === "/auth/callback") return await exchange(request, url, headers);
      if (path === "/auth/logout") return await end(request);
      if (path === "/auth/backchannel-logout") return await backchannel(request, url);
      if (path === "/sign-in" && !url.searchParams.has("sig")) {
        requireMethod(request, "GET");
        return entryPage(nextPath(url.searchParams.get("next"), origin));
      }
      return await signInPage(request, origin, clientId, binding);
    } catch (error) {
      const status = error instanceof BrowserAuthError ? error.status : 503;
      return protocolPaths.has(path) || path === "/auth/backchannel-logout"
        ? Response.json({ error: status >= 500 ? "temporarily_unavailable" : "invalid_request" }, { status, headers })
        : browserError(status, headers);
    }
  };
}
