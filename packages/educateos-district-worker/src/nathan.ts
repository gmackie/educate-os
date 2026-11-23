// Nathan IdP request verifier for district `/api` and browser sign-in (ADR-0003, ADR-0017).
//
// Lets a district authenticate staff, students, and service accounts via a district-owned Nathan
// IdP (`https://login.<district>/api/auth`) alongside or instead of Cloudflare Access, resolving
// `(iss, sub)` through the district's live directory without ever trusting email or token `roles`.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { VerifiedIdentity } from "@educateos/contracts";
import type { RequestVerifier } from "@educateos/district-app";

/** Optional request header Nathan Gateway or an edge proxy puts a verified Nathan access JWT in. */
export const NATHAN_ASSERTION_HEADER = "x-nathan-jwt-assertion";

/** Configuration for {@link nathanRequestVerifier}. */
export interface NathanVerifierOptions {
  /** Exact Nathan OIDC token issuer, e.g. `https://login.northfield.example/api/auth`. */
  readonly issuer: string;
  /** Exact JWKS URL on the issuer's origin, e.g. `https://login.northfield.example/api/auth/jwks`. */
  readonly jwksUri: string;
  /** Exact accepted audience(s) for district API access tokens (e.g. `https://northfield.educateos.io/api`). */
  readonly audiences: readonly string[];
  /** Allowed asymmetric algorithms. Defaults to `["EdDSA"]`. */
  readonly algorithms?: readonly ("EdDSA" | "ES256" | "RS256" | "PS256")[];
  /** Maximum accepted token lifetime in seconds (`exp - iat`). Defaults to 900 (Nathan NATH-15 cap). */
  readonly maxLifetimeSeconds?: number;
  /** Optional custom JWKS resolver (for tests). */
  readonly keys?: JWTVerifyGetKey;
  /** Called with each verified identity and optional email hint (for one-time bootstrapAdmin linking). */
  readonly onVerified?: (identity: VerifiedIdentity, email: string | undefined) => Promise<void>;
  /** Clock in milliseconds. */
  readonly now?: () => number;
}

const CLOCK_SKEW_SECONDS = 30;
const remoteKeySets = new Map<string, JWTVerifyGetKey>();

function jwksFor(jwksUri: string): JWTVerifyGetKey {
  let keys = remoteKeySets.get(jwksUri);
  if (keys === undefined) {
    keys = createRemoteJWKSet(new URL(jwksUri), { timeoutDuration: 5_000, cooldownDuration: 30_000 });
    remoteKeySets.set(jwksUri, keys);
  }
  return keys;
}

function extractNathanToken(request: Request): string | undefined {
  const assertion = request.headers.get(NATHAN_ASSERTION_HEADER)?.trim();
  if (assertion) return assertion;
  const auth = request.headers.get("authorization");
  if (!auth) return undefined;
  const match = /^Bearer ([^\s]+)$/i.exec(auth);
  return match?.[1];
}

/**
 * Verifies Nathan RFC 9068 `at+jwt` access tokens (NATH-15) into an ADR-0003
 * {@link VerifiedIdentity}. Never reads token `roles` claims and never accepts ID tokens (`typ` must
 * be `at+jwt`). Nathan's `NathanVerifier` entrypoint has no request-verification method, and its
 * session cookie is host-only on Nathan's origin, so a district verifies the token itself.
 * DPoP-bound tokens (`cnf`) are refused: this verifier checks no proof of possession, so accepting
 * one as a bearer token would drop the binding Nathan put on it.
 */
export function nathanRequestVerifier(options: NathanVerifierOptions): RequestVerifier {
  const issuerUrl = new URL(options.issuer);
  const jwksUrl = new URL(options.jwksUri);
  if (issuerUrl.protocol !== "https:" || jwksUrl.protocol !== "https:" || jwksUrl.origin !== issuerUrl.origin) {
    throw new Error("Nathan issuer and jwksUri must be https URLs on the same origin.");
  }
  const audience = options.audiences.filter((a) => a.trim() !== "");
  if (audience.length === 0) {
    throw new Error("Nathan verifier requires at least one audience.");
  }
  const algorithms = options.algorithms && options.algorithms.length > 0 ? [...options.algorithms] : ["EdDSA"];
  const maxLifetimeSeconds = Math.min(Math.max(60, options.maxLifetimeSeconds ?? 900), 900);
  const keys = options.keys ?? jwksFor(options.jwksUri);
  const now = options.now ?? Date.now;

  return async (request: Request): Promise<VerifiedIdentity | undefined> => {
    const token = extractNathanToken(request);
    if (token === undefined || token.length > 16_384) return undefined;

    let payload: Record<string, unknown>;
    try {
      const verified = await jwtVerify(token, keys, {
        issuer: options.issuer,
        audience,
        algorithms,
        typ: "at+jwt",
        requiredClaims: ["sub", "iat", "exp"],
        currentDate: new Date(now()),
        clockTolerance: CLOCK_SKEW_SECONDS,
      });
      payload = verified.payload as Record<string, unknown>;
    } catch {
      return undefined;
    }

    const { sub, iat, exp, principal_kind: kind, cnf } = payload;
    const nowSeconds = now() / 1000;
    if (
      typeof sub !== "string" || sub === "" ||
      typeof iat !== "number" || typeof exp !== "number" ||
      iat > nowSeconds + CLOCK_SKEW_SECONDS ||
      exp - iat > maxLifetimeSeconds ||
      cnf !== undefined
    ) {
      return undefined;
    }
    if (kind !== "user" && kind !== "machine") {
      // Agent tokens belong on `/mcp` under an explicit delegation, never as direct browser/API sessions.
      return undefined;
    }
    const identity: VerifiedIdentity = kind === "machine"
      ? { issuer: options.issuer, subject: `nathan-machine:${sub}`, credential: "service" }
      : { issuer: options.issuer, subject: sub, credential: "person" };
    await options.onVerified?.(identity, typeof payload.email === "string" ? payload.email : undefined);
    return identity;
  };
}

/**
 * Tries each configured {@link RequestVerifier} in order (e.g. Cloudflare Access first, then
 * Nathan) and returns the first verified identity, or `undefined` if none accepted the request.
 */
export function composeRequestVerifiers(...verifiers: readonly (RequestVerifier | undefined)[]): RequestVerifier {
  const active = verifiers.filter((v): v is RequestVerifier => v !== undefined);
  return async (request: Request): Promise<VerifiedIdentity | undefined> => {
    for (const verify of active) {
      const identity = await verify(request);
      if (identity !== undefined) return identity;
    }
    return undefined;
  };
}
