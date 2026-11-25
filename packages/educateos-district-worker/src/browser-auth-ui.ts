// The sign-in documents live outside the district SPA. Native form posts keep code and consent
// out of URLs; only the emailed fragment needs script to reach the same-browser proof endpoint.
import { copyProviderCookies, fail, privateHeaders, providerHeaders, readForm, redirect, requireMethod, requireSameOriginPost, single, continuation } from "./browser-auth-http.ts";
import type { BrowserAuthBinding } from "./browser-auth-http.ts";

const esc = (value: string) => value.replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const hidden = (name: string, value: string) => '<input type="hidden" name="' + name + '" value="' + esc(value) + '">';
const restart = '<a href="/auth/login">Start sign-in again</a>';
const styles = `
:root{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif}*{box-sizing:border-box}body{margin:0;min-height:100svh;display:grid;place-items:center;background:Canvas;color:CanvasText}
main{width:min(100% - 2rem,27rem);padding:1.5rem}.brand{font-weight:700}h1{font-size:1.6rem;line-height:1.2;margin:1.5rem 0 .7rem}
form,label{display:grid;gap:.5rem}form{margin:1rem 0;gap:1rem}input:not([type=hidden]),button{width:100%;padding:.8rem;font:inherit;border:1px solid GrayText;border-radius:.4rem}
button{cursor:pointer;font-weight:600;background:ButtonFace;color:ButtonText}a{color:LinkText}input:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid Highlight;outline-offset:3px}
`;

function page(title: string, body: string, status = 200, headers = new Headers(privateHeaders), script?: string): Response {
  const nonce = crypto.randomUUID();
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("x-frame-options", "DENY");
  headers.set("content-security-policy", "default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; style-src 'nonce-" + nonce + "'; script-src 'nonce-" + nonce + "'");
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${title} · EducateOS</title><style nonce="${nonce}">${styles}</style><main><span class="brand">EducateOS</span><h1>${title}</h1>${body}</main>${script ? '<script nonce="' + nonce + '">' + script + '</script>' : ""}</html>`, { status, headers });
}

export function browserError(status: number, headers?: Headers): Response {
  const message = status === 403 ? "This sign-in does not have access to the district."
    : status === 429 ? "Too many attempts. Wait a few minutes and try again."
      : status >= 500 ? "District sign-in is temporarily unavailable." : "Your sign-in request could not be verified.";
  const action = status === 403 ? '<a href="/auth/logout">Use a different account</a>' : restart;
  return page("Sign-in could not finish", "<p>" + message + "</p>" + action, status, headers);
}

export function entryPage(next: string): Response {
  return page("Sign in to your district", '<form action="/auth/login" method="get">' + hidden("next", next) + '<button>Continue to sign-in</button></form>');
}

export function logoutPage(): Response {
  return page("Sign out of EducateOS?", '<form action="/auth/logout" method="post"><button>Sign out</button></form>');
}

export function logoutRetryPage(headers: Headers): Response {
  return page("Finish signing out", '<p>You have signed out of the district. The identity service could not finish signing out your account.</p><form action="/auth/logout" method="post"><button>Retry sign-out</button></form>', 503, headers);
}

function codePage(flow: string, factor: boolean, headers: Headers, retry: boolean): Response {
  const title = factor ? "Enter your authenticator code" : "Check your email";
  const copy = factor ? "Use the six-digit code from your authenticator app." : "If this address has district access, enter the code within five minutes or open the emailed link in this browser.";
  return page(title, '<p>' + copy + '</p>' + (retry ? '<p role="alert">That code could not be verified. Try again.</p>' : "") +
    '<form action="/auth/email/verify" method="post">' + hidden("flowId", flow) +
    '<label>Six-digit ' + (factor ? "authenticator" : "email") + ' code<input name="' + (factor ? "totp" : "code") +
    '" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus></label><button>Continue</button></form>' + restart, retry ? 400 : 200, headers);
}

const redeemFragment = `
const proof = /^#([A-Za-z0-9_-]{43})\\.(\\d{6})$/.exec(location.hash);
history.replaceState(null, "", location.pathname);
if (proof) {
  const form = document.getElementById("redeem");
  form.elements.namedItem("flowId").value = proof[1];
  form.elements.namedItem("code").value = proof[2];
  form.submit();
}`;

function sameBrowserLink(): Response {
  return page("Open your sign-in link", '<p>Use the browser where you requested your email. You can also enter the code in your original tab.</p><form id="redeem" hidden action="/auth/email/verify" method="post">' +
    hidden("flowId", "") + hidden("code", "") + '</form>' + restart, 200, undefined, redeemFragment);
}

function privatePost(binding: BrowserAuthBinding, browser: Request, origin: string, path: string, data: object): Promise<Response> {
  const headers = providerHeaders(browser, true);
  headers.set("origin", origin);
  headers.set("sec-fetch-site", "same-origin");
  headers.set("content-type", "application/json");
  return binding.fetch(new Request(origin + path, { method: "POST", redirect: "manual", headers, body: JSON.stringify(data) }));
}

function signedQuery(params: URLSearchParams, clientId: string): string {
  const names = new Set(params.getAll("ba_param"));
  if (!names.size || params.getAll("sig").length !== 1 || !names.has("client_id") || single(params, "client_id") !== clientId) fail(400);
  const signed = new URLSearchParams();
  params.forEach((v, k) => { if (names.has(k) || k === "sig" || k === "ba_param") signed.append(k, v); });
  if (signed.toString().length > 12_000) fail(400);
  return signed.toString();
}

/** Serves only district-owned documents and their named actions; all factors stay with Nathan. */
export async function signInPage(request: Request, origin: string, clientId: string, binding: BrowserAuthBinding): Promise<Response> {
  const url = new URL(request.url), path = url.pathname;
  if (path === "/sign-in" || path === "/consent" || path === "/sign-in/email") {
    requireMethod(request, "GET");
    if (path === "/sign-in/email" && !url.search) return sameBrowserLink();
    const query = signedQuery(url.searchParams, clientId);
    const result = await privatePost(binding, request, origin, "/sign-in/context", { oauth_query: query });
    if (!result.ok) fail(result.status >= 500 ? 503 : 400);
    const context = await result.json() as { clientName?: unknown; scopes?: unknown; loginHint?: unknown };
    if (typeof context.clientName !== "string" || !Array.isArray(context.scopes) || !context.scopes.every(s => typeof s === "string")) fail(502);
    if (path === "/consent") {
      const labels: Record<string, string> = { openid: "Confirm your identity", email: "Share your verified email address" };
      const scopes = context.scopes.map((s: string) => "<li>" + esc(Object.hasOwn(labels, s) ? labels[s]! : s) + "</li>").join("");
      return page("Allow access?", "<p>" + esc(context.clientName) + " requests permission to</p><ul>" + scopes +
        '</ul><form action="/auth/consent" method="post">' + hidden("oauth_query", query) +
        '<button name="accept" value="true">Allow access</button><button name="accept" value="false">Decline</button></form>');
    }
    return page("Sign in to your district", '<form action="/auth/email/request" method="post">' + hidden("oauth_query", query) +
      '<label>District email address<input type="email" name="email" autocomplete="email" maxlength="254" value="' +
      esc(typeof context.loginHint === "string" ? context.loginHint : "") + '" required autofocus></label><button>Email me a code and link</button></form>');
  }
  requireSameOriginPost(request, origin);
  if (url.search) fail(400);
  const form = await readForm(request), headers = new Headers(privateHeaders);
  if (path === "/auth/email/verify") {
    const flow = single(form, "flowId"), factor = form.has("totp"), key = factor ? "totp" : "code", digits = single(form, key);
    if ((factor && form.has("code")) || !/^[\w-]{43}$/.test(flow) || !/^\d{6}$/.test(digits)) fail(400);
    const result = await privatePost(binding, request, origin, "/sign-in/email/verify", { flowId: flow, [key]: digits });
    if (result.status === 400) return codePage(flow, factor, headers, true);
    if (!result.ok) fail(result.status >= 500 ? 503 : result.status);
    copyProviderCookies(result, headers);
    const data = await result.json() as { twoFactorRedirect?: unknown; url?: unknown };
    return data.twoFactorRedirect === true ? codePage(flow, true, headers, false) :
      redirect(await continuation(Response.json(data), origin), headers);
  }
  const query = signedQuery(new URLSearchParams(single(form, "oauth_query")), clientId);
  if (path === "/auth/email/request") {
    const email = single(form, "email").trim();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400);
    const result = await privatePost(binding, request, origin, "/sign-in/email/request", { email, oauth_query: query });
    if (!result.ok) fail(result.status >= 500 ? 503 : result.status);
    const { flowId } = await result.json() as { flowId?: unknown };
    if (typeof flowId !== "string" || !/^[\w-]{43}$/.test(flowId)) fail(502);
    copyProviderCookies(result, headers);
    return codePage(flowId, false, headers, false);
  }
  const accept = single(form, "accept");
  if (path !== "/auth/consent" || !["true", "false"].includes(accept)) fail(400);
  const result = await privatePost(binding, request, origin, "/api/auth/oauth2/consent", { accept: accept === "true", oauth_query: query });
  const location = await continuation(result, origin);
  copyProviderCookies(result, headers);
  return redirect(location, headers);
}
