// OAuth 2.0 Demonstrating Proof of Possession (DPoP, RFC 9449) for the district's built-in MCP
// authorization server and its `/mcp` resource. A client that sends a DPoP proof to the token
// endpoint gets an access token bound to the proof's key (`cnf.jkt`, RFC 7638 thumbprint); every
// `/mcp` request with that token must then carry `Authorization: DPoP <token>` and a fresh proof
// signed by the same key, for this method and URL, over this token (`ath`). A copied token is
// useless without the key, and the key the transport proved is what an Attest mandate's leaf
// delegate is bound to (ADR-0017).
//
// Proofs are ES256 only, the one algorithm advertised. Server-provided nonces (RFC 9449 §8) are not
// used: freshness is the `iat` window and single use is a per-key `jti` cache in the district's
// Durable Object storage, kept until no proof with that `iat` could be accepted any more.
import { calculateJwkThumbprint, EmbeddedJWK, jwtVerify, type JWK } from "jose";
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

const MAX_PROOF_LENGTH = 8192;
const JTI = /^[\x21-\x7e]{16,256}$/;

/** Thrown for a missing, malformed, stale, replayed or mismatched DPoP proof: `invalid_dpop_proof`. */
export class DpopProofError extends EducateOsError {
  constructor() {
    super("unauthenticated", "The DPoP proof was not accepted.");
    this.name = "DpopProofError";
  }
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
 * access token when one is presented (and none otherwise); the expected key; and last, so a refused
 * proof never burns a `jti`, that the `jti` was not seen before for this key.
 *
 * @throws DpopProofError for any proof that is not accepted.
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
  const { htm, htu, iat, jti, ath } = payload;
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
  const expiresAt = (iat + DPOP_PROOF_MAX_AGE_SECONDS + DPOP_CLOCK_SKEW_SECONDS) * 1000;
  if (!(await expect.replay.claim(`${jkt}:${await sha256Base64url(jti)}`, expiresAt, expect.now))) throw new DpopProofError();
  return jkt;
}
