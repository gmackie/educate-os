import { sdkFetch, type FetchOptions } from "./fetch.js";

const encoder = new TextEncoder();
const base64 = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const encode = (value: unknown) => base64(encoder.encode(JSON.stringify(value)));
const hash = (value: string) => crypto.subtle.digest("SHA-256", encoder.encode(value));

/** Account-owned sender key and its public RFC 7638 thumbprint. */
export type ProductKey = { privateJwk: JsonWebKey; publicJwk: JsonWebKey; thumbprint: string };

/** Creates a key for one connected account. Only the public half goes on the wire. */
export async function createProductKey(): Promise<ProductKey> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const privateJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  const { crv, kty, x, y } = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const publicJwk = { crv, kty, x, y };
  return { privateJwk, publicJwk, thumbprint: base64(await hash(JSON.stringify(publicJwk))) };
}

/** RFC 9449 proof for a single request. Each call chooses a fresh jti. */
export async function productProof(
  key: ProductKey,
  method: string,
  endpoint: string,
  token?: string,
  nonce?: string,
) {
  const url = new URL(endpoint);
  const header = encode({ alg: "ES256", typ: "dpop+jwt", jwk: key.publicJwk });
  const payload = encode({
    htu: url.origin + url.pathname,
    htm: method,
    iat: Math.floor(Date.now() / 1000),
    jti: crypto.randomUUID(),
    ...(token ? { ath: base64(await hash(token)) } : {}),
    ...(nonce ? { nonce } : {}),
  });
  const input = header + "." + payload;
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    key.privateJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  return (
    input +
    "." +
    base64(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        privateKey,
        encoder.encode(input),
      ),
    )
  );
}

/** Limits signed OAuth requests to the configured district and handles its one-use nonce challenge. */
export function districtFetch(issuer: string, key: ProductKey, options: FetchOptions) {
  const fetcher = sdkFetch(options);
  return async (...[url, init]: Parameters<typeof fetcher>) => {
    const target = new URL(String(url));
    if (target.origin !== issuer)
      throw new Error("District OAuth endpoint does not match the configured issuer.");
    if (target.href !== issuer + "/oauth/token" || init?.method?.toUpperCase() !== "POST")
      return fetcher(url, init);
    const send = async (nonce?: string) => {
      const headers = new Headers(init.headers);
      headers.set("DPoP", await productProof(key, "POST", target.href, undefined, nonce));
      return fetcher(url, { ...init, headers, redirect: "error" });
    };
    const response = await send();
    const nonce = response.headers.get("DPoP-Nonce");
    if (!nonce || ![400, 401].includes(response.status)) return response;
    const problem = (await response
      .clone()
      .json()
      .catch(() => null)) as { error?: string } | null;
    return problem?.error === "use_dpop_nonce" ? send(nonce) : response;
  };
}

/** Exchanges the district grant for this exact resource, then signs one product HTTP request. */
export async function productAuthorization(
  issuer: string,
  endpoint: string,
  scope: string,
  subject: string,
  key: ProductKey,
  httpMethod: string,
  options: FetchOptions,
) {
  let clientId: unknown;
  try {
    const payload = atob((subject.split(".")[1] ?? "").replaceAll("-", "+").replaceAll("_", "/"));
    clientId = JSON.parse(payload)?.client_id;
  } catch {
    throw new Error("District returned an unreadable subject token.");
  }
  if (typeof clientId !== "string" || !clientId) throw new Error("District token lacks its OAuth client.");
  const body = new URLSearchParams({
    client_id: clientId,
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
    subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
    subject_token: subject,
    resource: endpoint,
    scope,
  });
  const response = await districtFetch(
    issuer,
    key,
    options,
  )(issuer + "/oauth/token", { method: "POST", body });
  if (!response.ok) throw new Error("District refused the delegated product grant.");
  const result = (await response.json()) as { token_type?: string; access_token?: string };
  if (
    result.token_type?.toLowerCase() !== "dpop" ||
    typeof result.access_token !== "string" ||
    !result.access_token
  ) {
    throw new Error("District returned an invalid delegated product grant.");
  }
  return {
    token: result.access_token,
    proof: await productProof(key, httpMethod, endpoint, result.access_token),
  };
}
