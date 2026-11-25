/** Private service binding to the dedicated NathanAppAuth entrypoint. */
export interface BrowserAuthBinding {
  fetch(request: Request): Promise<Response>;
}

export const privateHeaders = {
  "cache-control": "private, no-store",
  "referrer-policy": "strict-origin",
  "x-content-type-options": "nosniff",
};

/** A public status code without provider details or credentials. */
export class BrowserAuthError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("District sign-in could not complete");
    this.status = status;
  }
}

export function fail(status: number): never { throw new BrowserAuthError(status); }

export function requireMethod(request: Request, method: string): void {
  if (request.method !== method) fail(405);
}

export function requireSameOriginPost(request: Request, origin: string): void {
  requireMethod(request, "POST");
  const site = request.headers.get("sec-fetch-site");
  if (request.headers.get("origin") !== origin || (site !== null && site !== "same-origin")) fail(403);
}

/** Read one small HTML/OAuth form without buffering an unbounded request in the district object. */
export async function readForm(request: Request): Promise<URLSearchParams> {
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/x-www-form-urlencoded") fail(415);
  const reader = request.body?.getReader();
  if (!reader) fail(400);
  const decoder = new TextDecoder();
  let text = "", size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return new URLSearchParams(text + decoder.decode());
      size += value.byteLength;
      if (size > 32_768) { void reader.cancel().catch(() => {}); fail(413); }
      text += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}

export function single(form: URLSearchParams, name: string): string {
  const values = form.getAll(name);
  if (values.length !== 1 || !values[0]) fail(400);
  return values[0];
}

const providerCookie = (name: string) => name === "__Host-nathan-email" || /^__Secure-nathan\.[\w.-]+$/.test(name);

export function cookies(request: Request): string[] {
  return (request.headers.get("cookie") ?? "").split(";").map((c) => c.trim());
}

export function readCookie(request: Request, name: string): string | undefined {
  const prefix = name + "=";
  const matches = cookies(request).filter((c) => c.startsWith(prefix));
  return matches.length === 1 ? matches[0]!.slice(prefix.length) : undefined;
}

export function hostCookie(name: string, value: string, seconds: number): string {
  return name + "=" + value + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" + seconds;
}

export function providerHeaders(request: Request, includeCookies: boolean): Headers {
  const headers = new Headers({ accept: "application/json" });
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) headers.set("cf-connecting-ip", ip);
  if (includeCookies) {
    const allowed = cookies(request).filter((c) => providerCookie(c.split("=")[0]!));
    if (allowed.length) headers.set("cookie", allowed.join("; "));
  }
  return headers;
}

export function copyProviderCookies(response: Response, target: Headers): void {
  for (const raw of response.headers.getSetCookie()) {
    const [pair, ...attrs] = raw.split(";").map((c) => c.trim().toLowerCase());
    const originalName = raw.slice(0, raw.indexOf("="));
    if (!pair || !providerCookie(originalName) || attrs.some((a) => /^domain\s*=/.test(a)) ||
        !attrs.includes("path=/") || !attrs.includes("secure") || !attrs.includes("httponly")) fail(502);
    target.append("set-cookie", raw);
  }
}

export function clearProviderCookies(request: Request, target: Headers): void {
  for (const c of cookies(request)) {
    const name = c.split("=")[0]!;
    if (providerCookie(name)) target.append("set-cookie", hostCookie(name, "", 0));
  }
}

/** Provider redirects may reach only the pages that finish this district's code flow. */
export async function continuation(response: Response, origin: string): Promise<string> {
  if (response.status >= 400) fail(response.status >= 500 ? 503 : response.status);
  const raw = response.headers.get("location") ?? (await response.json() as { url?: unknown }).url;
  if (typeof raw !== "string" || !URL.canParse(raw, origin)) fail(502);
  const url = new URL(raw, origin);
  if (url.origin !== origin || url.username || url.password || url.hash ||
      !["/sign-in", "/sign-in/email", "/consent", "/auth/callback"].includes(url.pathname)) fail(502);
  return url.href;
}

export function nextPath(raw: string | null, origin: string): string {
  if (!raw || raw.length > 2048 || !raw.startsWith("/") || raw.startsWith("//") || /[\\\p{Cc}]/u.test(raw)) return "/teach/";
  const url = new URL(raw, origin);
  return url.origin === origin && !url.pathname.startsWith("//") ? url.pathname + url.search + url.hash : "/teach/";
}

export function redirect(location: string, headers: Headers = new Headers(privateHeaders)): Response {
  headers.set("location", location);
  return new Response(null, { status: 303, headers });
}
