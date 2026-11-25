import { base64url, exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { browserSessionToken, createBrowserAuth, isBrowserAuthPath } from "../src/browser-auth.ts";

const origin = "https://staging.educateos.io";
const issuer = origin + "/api/auth";
const clientId = "educateos-web-staging";
const clientSecret = "a".repeat(43);
const flowId = "f".repeat(43);
const localSession = "s".repeat(43);
const teacher = "verified-teacher";
const register = { issuer, authorization_endpoint: issuer + "/oauth2/authorize", token_endpoint: issuer + "/oauth2/token",
  jwks_uri: issuer + "/jwks", userinfo_endpoint: issuer + "/oauth2/userinfo", end_session_endpoint: issuer + "/oauth2/end-session" };
const post = (path: string, fields: Record<string, string>, headers?: Record<string, string>) =>
  new Request(origin + path, { method: "POST", headers: { origin, ...headers }, body: new URLSearchParams(fields) });
function cookiePair(response: Response, name: string) {
  const header = response.headers.getSetCookie().find((c) => c.startsWith(name + "="));
  expect(header).toBeDefined();
  return header!.split(";")[0];
}

async function makeDistrict() {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA");
  const jwk = { ...(await exportJWK(publicKey)), kid: "signing", alg: "EdDSA", use: "sig" };
  const sign = (payload: Record<string, unknown>, typ = "JWT") =>
    new SignJWT(payload).setProtectedHeader({ alg: "EdDSA", typ, kid: jwk.kid }).sign(privateKey);
  const now = Math.floor(Date.now()/1000);
  const signedIn = { subject: teacher, verified: true, logoutStatus: 200 };
  const overrides: Record<string, unknown> = {};
  const requests: Request[] = [];
  let authQuery = new URLSearchParams();
  const formFields: Record<string, string>[] = [];
  const binding = { async fetch(request: Request) {
    requests.push(request.clone());
    const url = new URL(request.url);
    expect(url.origin).toBe(origin);
    switch (url.pathname) {
      case "/api/auth/.well-known/openid-configuration": return Response.json(register);
      case "/api/auth/jwks": return Response.json({ keys: [jwk] });
      case "/api/auth/oauth2/authorize": {
        authQuery = url.searchParams;
        const query = new URLSearchParams(authQuery);
        for (const key of authQuery.keys()) query.append("ba_param", key);
        query.set("sig", "provider-signature");
        return Response.redirect(origin + "/sign-in?" + query, 302);
      }
      case "/sign-in/context": return Response.json({ clientName: "EducateOS", scopes: ["openid", "email"] });
      case "/sign-in/email/request": return Response.json({ flowId }, { status: 202, headers: {
        "Set-Cookie": "__Host-nathan-email=test; Path=/; HttpOnly; Secure; SameSite=Lax" } });
      case "/sign-in/email/verify": {
        const data = await request.json() as Record<string, string>;
        return Response.json(data.totp ? { url: origin + "/consent?" + authQuery } : { twoFactorRedirect: true });
      }
      case "/api/auth/oauth2/consent": return Response.json({ url: origin + "/auth/callback?code=example&state=" + authQuery.get("state") });
      case "/api/auth/oauth2/token": {
        formFields.push(Object.fromEntries(new URLSearchParams(await request.text())));
        expect(request.headers.get("authorization")).toBe("Basic " + btoa(clientId + ":" + clientSecret));
        const id = await sign({ iss: issuer, aud: clientId, sub: teacher, sid: "teacher-session", nonce: authQuery.get("nonce"),
          iat: now, exp: now + 300, ...overrides });
        return Response.json({ id_token: id, token_type: "Bearer", access_token: "test-access" });
      }
      case "/api/auth/oauth2/userinfo": {
        expect(request.headers.get("authorization")).toBe("Bearer test-access");
        return Response.json({ sub: signedIn.subject, email: "teacher@example.org", email_verified: signedIn.verified });
      }
      case "/api/auth/sign-out": return Response.json({ success: signedIn.logoutStatus === 200 }, { status: signedIn.logoutStatus });
      default: throw Error("Unexpected private route");
    }
  } };
  const sessions = { issue: vi.fn(async () => localSession as string | null),
    revoke: vi.fn(async () => {}), backchannel: vi.fn(async () => {}) };
  const handle = createBrowserAuth({ origin, clientId, clientSecret, binding, sessions });
  async function start(next = "/teach/") {
    const response = (await handle(new Request(origin + "/auth/login?next=" + encodeURIComponent(next),
      { headers: { cookie: "secret=never; __Secure-nathan.session_token=provider" } })))!;
    expect(response.status).toBe(303);
    return { url: response.headers.get("location")!, transaction: cookiePair(response, "__Host-educateos-oidc"), state: authQuery.get("state")! };
  }
  async function finish(info: { state: string; transaction: string }) {
    return (await handle(new Request(origin + "/auth/callback?code=returned&state=" + info.state, { headers: { cookie: info.transaction } })))!;
  }
  return { handle, start, finish, requests, sessions, signedIn, sign, now, overrides, formFields };
}

describe("dedicated Nathan browser sign-in", () => {
  it("sends only Nathan cookies on authorization, exchanges with S256 and creates the linked teacher's opaque session", async () => {
    const d = await makeDistrict();
    const info = await d.start("/teach/class?tab=assignments");
    const query = new URL(info.url).searchParams;
    expect(query.get("client_id")).toBe(clientId);
    expect(query.get("redirect_uri")).toBe(origin + "/auth/callback");
    expect(query.get("resource")).toBe(origin + "/api");
    expect(query.get("scope")).toBe("openid email");
    expect(query.get("code_challenge_method")).toBe("S256");
    expect(d.requests.find(r => r.url.includes("/oauth2/authorize"))!.headers.get("cookie")).toBe("__Secure-nathan.session_token=provider");
    const response = await d.finish(info);
    expect(response.status).toBe(303);
    expect(new URL(response.headers.get("location")!, origin).pathname).toBe("/teach/class");
    const body = d.formFields[0]!;
    expect(body.resource).toBe(origin + "/api");
    expect(body.redirect_uri).toBe(origin + "/auth/callback");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.code_verifier));
    expect(base64url.encode(new Uint8Array(digest))).toBe(query.get("code_challenge"));
    expect(d.sessions.issue).toHaveBeenCalledWith({ issuer, clientId, subject: teacher, sid: "teacher-session", issuedAt: d.now });
    expect(browserSessionToken(new Request(origin, { headers: { cookie: cookiePair(response, "__Host-educateos-session") } }))).toBe(localSession);
    const cookie = response.headers.getSetCookie().find(v => v.startsWith("__Host-educateos-session"))!;
    for (const attr of ["Secure", "HttpOnly", "Path=/", "SameSite=Lax"]) expect(cookie).toContain(attr);
  });
  it("rejects a callback from another browser before exchanging the code", async () => {
    const d = await makeDistrict();
    const a = await d.start(), b = await d.start();
    const stale = await d.finish({ ...a, transaction: b.transaction });
    expect(stale.status).toBe(400);
    expect(stale.headers.getSetCookie()).toHaveLength(0);
    expect(d.formFields).toHaveLength(0);
    expect((await d.finish(b)).status).toBe(303);
  });
  it.each([
    ["wrong nonce", { nonce: "another-request" }], ["wrong audience", { aud: "another-client" }],
    ["wrong issuer", { iss: "https://issuer.example/api/auth" }], ["wrong authorized party", { azp: "other-client" }],
  ])("refuses an ID token with %s", async (_label, claims) => {
    const d = await makeDistrict(), info = await d.start();
    Object.assign(d.overrides, claims);
    expect((await d.finish(info)).status).toBe(400);
    expect(d.sessions.issue).not.toHaveBeenCalled();
  });
  it("requires matching verified UserInfo and a current district link, independent of email", async () => {
    const d = await makeDistrict();
    d.signedIn.subject = "another-user";
    expect((await d.finish(await d.start())).status).toBe(403);
    d.signedIn.subject = teacher; d.signedIn.verified = false;
    expect((await d.finish(await d.start())).status).toBe(403);
    expect(d.sessions.issue).not.toHaveBeenCalled();
    d.signedIn.verified = true; d.sessions.issue.mockResolvedValue(null);
    const denied = await d.finish(await d.start());
    expect(denied.status).toBe(403);
    expect(await denied.text()).toContain('href="/auth/logout"');
  });
  it("keeps the return path on the district and leaves the MCP discovery identifier to the district", async () => {
    const d = await makeDistrict();
    const done = await d.finish(await d.start("//other.example/"));
    expect(new URL(done.headers.get("location")!, origin).origin).toBe(origin);
    for (const path of ["/mcp", "/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource/mcp", "/studio"]) {
      expect(isBrowserAuthPath(path)).toBe(false);
      expect(await d.handle(new Request(origin + path))).toBe(null);
    }
  });
  it("serves the district's forms, validates the signed continuation and handles email code, authenticator and consent", async () => {
    const d = await makeDistrict(), info = await d.start();
    const signed = new URL(info.url).search.slice(1);
    const page = (await d.handle(new Request(info.url)))!;
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("/auth/email/request");
    expect(d.requests.at(-1)!.url).toBe(origin + "/sign-in/context");
    const email = (await d.handle(post("/auth/email/request", { email: "teacher@example.org", oauth_query: signed })))!;
    expect(email.status).toBe(200);
    expect(await email.text()).toContain("/auth/email/verify");
    expect(cookiePair(email, "__Host-nathan-email")).toBe("__Host-nathan-email=test");
    const mfa = (await d.handle(post("/auth/email/verify", { flowId, code: "123456" })))!;
    expect(await mfa.text()).toContain('name="totp"');
    const resumed = (await d.handle(post("/auth/email/verify", { flowId, totp: "654321" })))!;
    expect(resumed.status).toBe(303);
    expect(new URL(resumed.headers.get("location")!, origin).pathname).toBe("/consent");
    const consent = (await d.handle(new Request(origin + "/consent?" + signed)))!;
    expect(await consent.text()).toContain("/auth/consent");
    const returned = (await d.handle(post("/auth/consent", { accept: "true", oauth_query: signed })))!;
    expect(new URL(returned.headers.get("location")!, origin).pathname).toBe("/auth/callback");
    const link = (await d.handle(new Request(origin + "/sign-in/email")))!;
    const html = await link.text();
    expect(html).toContain("history.replaceState");
    expect(html).toContain("/auth/email/verify");
    expect(link.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(html).not.toContain("123456");
  });
  it("requires same-origin writes, rejects wrong protocol clients, and never forwards district credentials to Nathan", async () => {
    const d = await makeDistrict();
    expect((await d.handle(post("/auth/email/verify", { flowId, code: "123456" }, { origin: "https://other.example" })))!.status).toBe(403);
    expect((await d.handle(post("/auth/logout", {}, { "sec-fetch-site": "cross-site" })))!.status).toBe(403);
    expect((await d.handle(new Request(origin + "/api/auth/oauth2/authorize?client_id=unknown")))!.status).toBe(400);
    expect((await d.handle(new Request("https://other.example/auth/login")))!.status).toBe(404);
    expect(d.requests).toHaveLength(0);
    const logout = (await d.handle(post("/auth/logout", {}, { cookie: "__Host-educateos-session=" + localSession + "; __Secure-nathan.session_token=provider; extra=never" })))!;
    expect(d.sessions.revoke).toHaveBeenCalledWith(localSession);
    expect(d.requests.at(-1)!.headers.get("cookie")).toBe("__Secure-nathan.session_token=provider");
    expect(cookiePair(logout, "__Host-educateos-session")).toBe("__Host-educateos-session=");
    expect(new URL(logout.headers.get("location")!, origin).pathname).toBe("/sign-in");
  });
  it("clears the district session immediately and retains Nathan cookies until sign-out can be retried", async () => {
    const d = await makeDistrict();
    d.signedIn.logoutStatus = 503;
    const provider = "__Secure-nathan.session_token=provider";
    const failed = (await d.handle(post("/auth/logout", {}, { cookie: "__Host-educateos-session=" + localSession + "; " + provider })))!;
    expect(failed.status).toBe(503);
    expect(d.sessions.revoke).toHaveBeenCalledWith(localSession);
    expect(cookiePair(failed, "__Host-educateos-session")).toBe("__Host-educateos-session=");
    expect(failed.headers.getSetCookie().some(v => v.startsWith("__Secure-nathan.session_token="))).toBe(false);
    expect(await failed.text()).toContain('action="/auth/logout"');
    d.signedIn.logoutStatus = 200;
    const retry = (await d.handle(post("/auth/logout", {}, { cookie: provider })))!;
    expect(retry.status).toBe(303);
    expect(d.requests.at(-1)!.headers.get("cookie")).toBe(provider);
    expect(cookiePair(retry, "__Secure-nathan.session_token")).toBe("__Secure-nathan.session_token=");
  });
  it("accepts signed backchannel events only for the exact issuer and web client", async () => {
    const d = await makeDistrict();
    const event = { iss: issuer, aud: clientId, sub: teacher, sid: "teacher-session", jti: "event-id",
      iat: d.now, exp: d.now + 120, toe: d.now - 3, events: { "http://schemas.openid.net/event/backchannel-logout": {} } };
    const receive = async (extra: Record<string, unknown>, typ = "logout+jwt") =>
      (await d.handle(post("/auth/backchannel-logout", { logout_token: await d.sign({ ...event, ...extra }, typ) })))!.status;
    for (const invalid of [{ nonce: "forbidden" }, { aud: "other" }, { toe: d.now + 1 }, { exp: d.now + 121 }, { events: {} }]) {
      expect(await receive(invalid)).toBe(400);
    }
    expect(await receive({}, "JWT")).toBe(400);
    expect(d.sessions.backchannel).not.toHaveBeenCalled();
    expect(await receive({})).toBe(204);
    expect(d.sessions.backchannel).toHaveBeenCalledWith({ issuer, clientId, subject: teacher, sid: "teacher-session",
      jti: "event-id", eventTime: d.now - 3 });
  });
});
