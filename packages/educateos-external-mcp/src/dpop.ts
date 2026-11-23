// OAuth 2.0 Demonstrating Proof of Possession (DPoP, RFC 9449) for the district's built-in MCP
// authorization server and its `/mcp` resource. A client that sends a DPoP proof to the token
// endpoint gets an access token bound to the proof's key (`cnf.jkt`, RFC 7638 thumbprint); every
// `/mcp` request with that token must then carry `Authorization: DPoP <token>` and a fresh proof
// signed by the same key, for this method and URL, over this token (`ath`). A copied token is
// useless without the key, and the key the transport proved is what an Attest mandate's leaf
// delegate is bound to (ADR-0017).
//
// Proofs are ES256 only, the one algorithm advertised. Freshness is the `iat` window plus, unless a
// district turns them off, a server-provided nonce (RFC 9449 §8 and §9): a proof without a current
// one is answered `use_dpop_nonce` with a `DPoP-Nonce` to retry with. Nonces are stateless: each is
// its issue time and an HMAC over it, the district and its origin, under a key derived from the
// district's signing key, and is good for {@link DPOP_NONCE_TTL_SECONDS}. Single use is a per-key
// `jti` cache in the district's Durable Object storage, kept until no proof with that `iat` could be
// accepted any more.
import { calculateJwkThumbprint, decodeJwt, EmbeddedJWK, jwtVerify, type JWK } from "jose";
import { EducateOsError } from "@educateos/contracts";

/** The `Authorization` scheme a DPoP-bound access token is presented under. */
export const DPOP_AUTH_SCHEME = "DPoP";
/** The request header a DPoP proof is sent in. */
export const DPOP_HEADER = "dpop";
/** The `typ` a proof's JWS header must carry. */
export const DPOP_PROOF_TYPE = "dpop+jwt";
/** The proof signing algorithms accepted and advertised (`dpop_signing_alg_values_supported`). */
export const DPOP_SIGNING_ALGORITHMS: readonly string[] = ["ES256"];
/** How old a proof's `iat` may be. */
export const DPOP_PROOF_MAX_AGE_SECONDS = 60;
/** How far ahead of the district's clock a proof's `iat` may be. */
export const DPOP_CLOCK_SKEW_SECONDS = 30;

/** The response header a server-provided nonce is sent in (RFC 9449 §8). */
export const DPOP_NONCE_HEADER = "DPoP-Nonce";
/** How long a server-provided nonce is accepted after it is issued. */
export const DPOP_NONCE_TTL_SECONDS = 300;
/** A nonce with less than this left gets a fresh one on a successful response. */
export const DPOP_NONCE_REFRESH_SECONDS = 60;

const MAX_PROOF_LENGTH = 8192;
const NONCE = /^([0-9a-z]{1,11})\.([A-Za-z0-9_-]{43})$/;
const JTI = /^[\x21-\x7e]{16,256}$/;

/** Thrown for a missing, malformed, stale, replayed or mismatched DPoP proof: `invalid_dpop_proof`. */
export class DpopProofError extends EducateOsError {
  constructor() {
    super("unauthenticated", "The DPoP proof was not accepted.");
    this.name = "DpopProofError";
  }
}

/**
 * Thrown for a proof that is otherwise acceptable but carries no current server nonce:
 * `use_dpop_nonce`. `nonce` is a fresh one for the client to retry with.
 */
export class DpopNonceError extends DpopProofError {
  /** The nonce to send back in `DPoP-Nonce`. */
  readonly nonce: string;
  constructor(nonce: string) {
    super();
    this.nonce = nonce;
    this.name = "DpopNonceError";
  }
}

/** Issues and checks server-provided DPoP nonces (RFC 9449 §8). */
export interface DpopNonces {
  /** A fresh nonce, issued at `now` (Unix ms). */
  issue(now: number): Promise<string>;
  /** Milliseconds `nonce` stays acceptable at `now`; undefined when it is not one of ours or has expired. */
  check(nonce: string, now: number): Promise<number | undefined>;
}

/**
 * Stateless {@link DpopNonces}: a nonce is `<issued-at seconds, base 36>.<HMAC-SHA256>` over that
 * time and `context`, under `key`. `context` names the issuer (district and origin), so a nonce
 * from another district does not verify here even if two keys ever met.
 */
export function createDpopNonces(key: () => Promise<Uint8Array>, context: string): DpopNonces {
  let hmac: Promise<CryptoKey> | undefined;
  const hmacKey = () => {
    hmac ??= key().then((raw) => crypto.subtle.importKey("raw", new Uint8Array(raw), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]))
      .catch((error: unknown) => {
        hmac = undefined;
        throw error;
      });
    return hmac;
  };
  const message = (issuedAt: string) => new TextEncoder().encode(`educateos-dpop-nonce-v1\n${context}\n${issuedAt}`);
  return {
    async issue(now) {
      const issuedAt = Math.floor(now / 1000).toString(36);
      return `${issuedAt}.${base64url(new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(), message(issuedAt))))}`;
    },
    async check(nonce, now) {
      const match = NONCE.exec(nonce);
      if (match === null) return undefined;
      const issuedAt = parseInt(match[1]!, 36);
      const remaining = (issuedAt + DPOP_NONCE_TTL_SECONDS) * 1000 - now;
      // Never issued in the future (beyond skew), and not yet expired.
      if (issuedAt * 1000 > now + DPOP_CLOCK_SKEW_SECONDS * 1000 || remaining <= 0) return undefined;
      let mac: Uint8Array<ArrayBuffer>;
      try {
        mac = base64urlDecode(match[2]!);
      } catch {
        return undefined;
      }
      return (await crypto.subtle.verify("HMAC", await hmacKey(), mac, message(match[1]!))) ? remaining : undefined;
    },
  };
}

/**
 * Single-use memory for proof `jti`s. `claim` records `key` until `expiresAt` (Unix ms), forgetting
 * expired keys, and answers false when the key is already recorded: the proof is a replay. It must
 * be atomic, so two concurrent requests with one proof cannot both claim it.
 */
export interface DpopReplayCache {
  claim(key: string, expiresAt: number, now: number): Promise<boolean>;
}

/** In-memory {@link DpopReplayCache} for tests and the local harness. */
export class InMemoryDpopReplayCache implements DpopReplayCache {
  readonly #seen = new Map<string, number>();
  async claim(key: string, expiresAt: number, now: number): Promise<boolean> {
    for (const [k, until] of this.#seen) if (until <= now) this.#seen.delete(k);
    if (this.#seen.has(key)) return false;
    this.#seen.set(key, expiresAt);
    return true;
  }
}

/** What one proof must match. */
export interface DpopProofExpectation {
  /** The compact proof from the `DPoP` header. */
  proof: string;
  /** The request method. */
  method: string;
  /** The request URL; compared without its query and fragment (RFC 9449 §4.3). */
  url: string;
  /** The access token presented with it, whose hash the proof's `ath` must be. Absent at the token endpoint. */
  accessToken?: string;
  /** The key thumbprint the proof must be signed with: the token's `cnf.jkt`, or a refresh token's binding. */
  jkt?: string;
  /**
   * Server-provided nonces: when given, the proof's `nonce` must be a current one, else
   * {@link DpopNonceError}. Absent, a proof needs no nonce.
   */
  nonces?: DpopNonces;
  /** Replay memory. */
  replay: DpopReplayCache;
  /** The clock, in Unix milliseconds. */
  now: number;
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64urlDecode(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
}

async function sha256Base64url(text: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

/** `scheme://host[:port]/path` of a URL, without query or fragment; undefined when it does not parse. */
function htuOf(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    return `${url.origin}${url.pathname}`;
  } catch {
    return undefined;
  }
}

/**
 * Verifies one DPoP proof (RFC 9449 §4.3) and returns its key's RFC 7638 thumbprint. Checks, in
 * order: one well-formed compact JWS of `typ: dpop+jwt`, ES256, signed by the public JWK its own
 * header carries; `htm` and `htu` naming this request; `iat` within the window; `ath` over the
 * access token when one is presented (and none otherwise); the expected key; a current server
 * `nonce` when `nonces` is given; and last, so a refused proof never burns a `jti`, that the `jti`
 * was not seen before for this key.
 *
 * @throws DpopNonceError for a proof that is acceptable but for its nonce.
 * @throws DpopProofError for any other proof that is not accepted.
 */
export async function verifyDpopProof(expect: DpopProofExpectation): Promise<string> {
  const { proof } = expect;
  // `Headers.get` joins repeated headers with ", ": a JWS has no comma, so one means two proofs.
  if (proof.length === 0 || proof.length > MAX_PROOF_LENGTH || proof.includes(",")) throw new DpopProofError();
  let header: { jwk?: JWK };
  let payload: Record<string, unknown>;
  try {
    const verified = await jwtVerify(proof, EmbeddedJWK, { typ: DPOP_PROOF_TYPE, algorithms: [...DPOP_SIGNING_ALGORITHMS] });
    header = verified.protectedHeader as { jwk?: JWK };
    payload = verified.payload as Record<string, unknown>;
  } catch {
    throw new DpopProofError();
  }
  const jwk = header.jwk;
  // A proof key is public: a header carrying a private component is refused outright.
  if (jwk === undefined || jwk.d !== undefined || jwk.kty !== "EC" || jwk.crv !== "P-256") throw new DpopProofError();
  const { htm, htu, iat, jti, ath, nonce } = payload;
  const nowSeconds = expect.now / 1000;
  const expectedHtu = htuOf(expect.url);
  if (
    typeof htm !== "string" || htm !== expect.method.toUpperCase() ||
    typeof htu !== "string" || expectedHtu === undefined || htuOf(htu) !== expectedHtu ||
    typeof iat !== "number" || !Number.isFinite(iat) ||
    iat < nowSeconds - DPOP_PROOF_MAX_AGE_SECONDS || iat > nowSeconds + DPOP_CLOCK_SKEW_SECONDS ||
    typeof jti !== "string" || !JTI.test(jti)
  ) {
    throw new DpopProofError();
  }
  if (expect.accessToken === undefined) {
    if (ath !== undefined) throw new DpopProofError();
  } else if (typeof ath !== "string" || ath !== await sha256Base64url(expect.accessToken)) {
    throw new DpopProofError();
  }
  const jkt = await calculateJwkThumbprint({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, "sha256");
  if (expect.jkt !== undefined && jkt !== expect.jkt) throw new DpopProofError();
  // RFC 9449 §8: a proof without a current nonce is answered with one to retry with.
  if (expect.nonces !== undefined && (typeof nonce !== "string" || (await expect.nonces.check(nonce, expect.now)) === undefined)) {
    throw new DpopNonceError(await expect.nonces.issue(expect.now));
  }
  const expiresAt = (iat + DPOP_PROOF_MAX_AGE_SECONDS + DPOP_CLOCK_SKEW_SECONDS) * 1000;
  if (!(await expect.replay.claim(`${jkt}:${await sha256Base64url(jti)}`, expiresAt, expect.now))) throw new DpopProofError();
  return jkt;
}

/**
 * For a response to a request whose proof was verified with `nonces`: a fresh nonce when the one it
 * carried has less than {@link DPOP_NONCE_REFRESH_SECONDS} left, so the client never has to be
 * challenged mid-session (RFC 9449 §8.2). Undefined when its nonce is still good for a while.
 */
export async function refreshedDpopNonce(proof: string, nonces: DpopNonces, now: number): Promise<string | undefined> {
  let nonce: unknown;
  try {
    nonce = decodeJwt(proof).nonce;
  } catch {
    nonce = undefined;
  }
  const remaining = typeof nonce === "string" ? await nonces.check(nonce, now) : undefined;
  return remaining === undefined || remaining < DPOP_NONCE_REFRESH_SECONDS * 1000 ? nonces.issue(now) : undefined;
}
