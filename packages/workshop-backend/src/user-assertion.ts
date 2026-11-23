// User assertions (`UserAssertionClaims` in workshop-shared): short ES256 JWSs naming the owner of
// the workspace a gatekeeper's call is made from, which the gatekeeper forwards to a verifier the
// deployment configured (an outbound PDP). They name a user and grant nothing; nothing here accepts
// one. Off unless USER_ASSERTION_SIGNING_KEY is set, and issued only to the vendors the deployment
// lists in USER_ASSERTION_AUDIENCES, so a gatekeeper can never opt itself in. Both are env vars, not
// AdminConfig, for the reason sign-in config is (see AGENTS.md).

import {
  USER_ASSERTION_JWT_TYPE, type UserAssertionClaims,
} from "@gadgets/workshop-shared/gatekeeper";
import { publicPath } from "./public-path.js";

const LIFETIME_SECONDS = 60;
const encoder = new TextEncoder();

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

type UserAssertionEnv = Pick<Cloudflare.Env, "PUBLIC_BASE_URL" | "PUBLIC_BASE_PATH" |
    "USER_ASSERTION_SIGNING_KEY" | "USER_ASSERTION_AUDIENCES">;

type SigningKey = { privateKey: CryptoKey; publicJwk: JsonWebKey & { kid: string } };

// One import per isolate and key: the secret only changes with a deploy, which starts new isolates.
let cached: { secret: string; key: Promise<SigningKey> } | undefined;

function signingKey(secret: string): Promise<SigningKey> {
  if (cached?.secret !== secret) cached = { secret, key: importSigningKey(secret) };
  return cached.key;
}

async function importSigningKey(secret: string): Promise<SigningKey> {
  let pkcs8 = Uint8Array.from(atob(secret.trim()), character => character.charCodeAt(0));
  let algorithm = { name: "ECDSA", namedCurve: "P-256" };
  // Extractable only for the moment it takes to derive the public half; the key kept is not.
  // `exportKey` is typed for every format; "jwk" always yields a JsonWebKey.
  let { d: _d, key_ops: _ops, ext: _ext, ...publicPart } = await crypto.subtle.exportKey(
      "jwk", await crypto.subtle.importKey("pkcs8", pkcs8, algorithm, true, ["sign"])) as JsonWebKey;
  let privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, algorithm, false, ["sign"]);
  // The kid is the key's RFC 7638 thumbprint, so rotating the key rotates it with nothing to keep in
  // step.
  let thumbprint = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(
      { crv: publicPart.crv, kty: publicPart.kty, x: publicPart.x, y: publicPart.y })));
  let kid = base64url(thumbprint);
  return { privateKey, publicJwk: { ...publicPart, kid, alg: "ES256", use: "sig" } };
}

/** The vendors (lowercase) the deployment issues user assertions to; empty when it issues none. */
export function userAssertionAudiences(env: UserAssertionEnv): Set<string> {
  if (!env.USER_ASSERTION_SIGNING_KEY) return new Set();
  return new Set((env.USER_ASSERTION_AUDIENCES ?? "").split(",")
      .map(vendor => vendor.trim().toLowerCase()).filter(Boolean));
}

/**
 * The `iss` of the deployment's assertions. Throws when PUBLIC_BASE_URL is unset, since a verifier
 * locates the keys from it.
 */
export function userAssertionIssuer(env: UserAssertionEnv): string {
  if (!env.PUBLIC_BASE_URL) throw new Error("PUBLIC_BASE_URL is not configured.");
  return new URL(env.PUBLIC_BASE_URL).origin + publicPath(env, "");
}

/**
 * A fresh assertion that `userId` (a user Durable Object ID, as hex) is who a call by vendor
 * `vendorId`'s gatekeeper is made for, or null when the deployment issues none to that vendor.
 * Throws when it should issue one but is misconfigured, so the gatekeeper refuses rather than
 * quietly naming no one.
 */
export async function issueUserAssertion(
    env: UserAssertionEnv, userId: string, vendorId: string): Promise<string | null> {
  let audience = vendorId.toLowerCase();
  if (!userAssertionAudiences(env).has(audience)) return null;
  if (!/^[0-9a-f]{64}$/.test(userId)) throw new Error("Not a user ID.");
  let { privateKey, publicJwk } = await signingKey(env.USER_ASSERTION_SIGNING_KEY!);
  let iat = Math.floor(Date.now() / 1000);
  let claims: UserAssertionClaims = {
    iss: userAssertionIssuer(env), sub: userId, aud: audience,
    iat, exp: iat + LIFETIME_SECONDS, jti: crypto.randomUUID(),
  };
  let input = [
    { alg: "ES256", typ: USER_ASSERTION_JWT_TYPE, kid: publicJwk.kid }, claims,
  ].map(part => base64url(encoder.encode(JSON.stringify(part)))).join(".");
  // WebCrypto's ECDSA signature is already the raw r || s that JWS ES256 uses.
  let signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" }, privateKey, encoder.encode(input));
  return `${input}.${base64url(signature)}`;
}

/** Serves `USER_ASSERTION_JWKS_PATH`: the public key, or no keys when none is configured. */
export async function serveUserAssertionJwks(env: UserAssertionEnv): Promise<Response> {
  let headers = { "Cache-Control": "public, max-age=300", "Content-Type": "application/jwk-set+json" };
  let secret = env.USER_ASSERTION_SIGNING_KEY;
  if (!secret) return new Response(JSON.stringify({ keys: [] }), { headers });
  try {
    let { publicJwk } = await signingKey(secret);
    return new Response(JSON.stringify({ keys: [publicJwk] }), { headers });
  } catch {
    // Never echo anything about the secret.
    return new Response("User assertion key is misconfigured.",
        { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
