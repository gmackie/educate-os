import { jwtVerify, type JWTVerifyGetKey } from "jose";
import { EducateOsError, type DelegationId, type DistrictId, type VerifiedPrincipal } from "@educateos/contracts";
import type { PrincipalResolver } from "@educateos/identity";
import { delegationInForce, type DelegationStore, type VerifiedClientGrant } from "@educateos/policy";
import { DPOP_AUTH_SCHEME, DpopProofError, verifyDpopProof, type DpopReplayCache } from "./dpop.ts";
import type { McpTokenPresentation } from "./index.ts";

// The district `/mcp` as an OAuth protected resource (SCHO-174). The authorization server is the
// district's configured issuer (Nathan, NATH-6, or EducateOS under the delegated identity profile);
// this module only checks the access tokens it issues and decides, from district records alone, who
// the caller is and which delegation bounds it. Nothing in a token names a role, a principal or a
// delegation; under the profile, its `district` must name this one.

/** The issuer whose access tokens a district `/mcp` accepts, from trusted deployment configuration. */
export interface ResourceIssuer {
  /** The issuer URL, compared exactly with `iss`. */
  issuer: string;
  /** Its signing keys, from a JWKS URL in configuration: never a URL a token header names. */
  keys: JWTVerifyGetKey;
  /** The asymmetric algorithms it signs with. */
  algorithms: readonly string[];
}

/** What a {@link DelegatedResourceAuthority} is built from. */
export interface DelegatedResourceAuthorityOptions {
  /** The resource's exact URL, `https://<district>/mcp`: the only audience accepted (RFC 8707). */
  resource: string;
  /** The one trusted issuer. */
  issuer: ResourceIssuer;
  /** Scopes every token must carry, such as `mcp:tools`. A scope opens the transport and nothing more. */
  requiredScopes: readonly string[];
  /** Must read the current directory on every call, so an unlinked or deactivated principal stops at once. */
  resolver: () => Promise<PrincipalResolver>;
  /** The district's delegations (IF-06), read on every call. */
  delegations: Pick<DelegationStore, "list">;
  /**
   * The longest token lifetime accepted, `exp - iat`. Defaults to {@link MAX_ACCESS_TOKEN_SECONDS},
   * or under `profile` to {@link PROFILE_MAX_ACCESS_TOKEN_SECONDS}, which it may not exceed there.
   */
  maxLifetimeSeconds?: number;
  /**
   * Set when this resource is a product under the delegated identity profile
   * (`docs/educateos/product-contracts/identity.md`): every token must name `district`, carry an
   * `act` naming its client, and live at most {@link PROFILE_MAX_ACCESS_TOKEN_SECONDS}.
   */
  profile?: {
    /** The district this resource serves, compared exactly with each token's `district`. */
    district: DistrictId;
  };
  /**
   * DPoP (RFC 9449). Given, a token with `cnf.jkt` is accepted when presented as `DPoP` with a
   * fresh proof by that key, whose `jti` is claimed in `replay`. Absent, a bound token is refused.
   */
  dpop?: {
    /** Single-use memory for proof `jti`s, such as the district's OAuth storage. */
    replay: DpopReplayCache;
  };
  /**
   * `dpop` refuses every token without `cnf.jkt`; `optional` also accepts unbound bearer tokens.
   * Defaults to `dpop` under `profile`, else `optional`. `dpop` needs {@link dpop}.
   */
  senderBinding?: "dpop" | "optional";
  /** The clock, in milliseconds. */
  now?: () => number;
}

/** The longest access-token lifetime accepted by default outside the identity profile: ten minutes. */
export const MAX_ACCESS_TOKEN_SECONDS = 600;
/** The longest access-token lifetime the delegated identity profile allows: five minutes. */
export const PROFILE_MAX_ACCESS_TOKEN_SECONDS = 300;

/** How far the issuer's clock may run ahead of or behind the district's, for `iat`, `nbf` and `exp`. */
const CLOCK_SKEW_SECONDS = 30;

const CLIENT_ID = /^[\x21-\x7e]{1,255}$/;
const JTI = /^[\x21-\x7e]{1,255}$/;
const JKT = /^[A-Za-z0-9_-]{43}$/;

/** A caller the transport must refuse with 401: no usable token, or no linked active principal. */
const unauthenticated = () => new EducateOsError("unauthenticated", "The access token was not accepted.");
/** A caller the transport must refuse with 403: a good token whose client acts under no single delegation. */
const forbidden = () => new EducateOsError("forbidden", "No delegation from this person to this client is in force.");
/** A token naming no person (RFC 9068 §2.2 client credentials): refused with 403, on every tool. */
const serviceAccount = () => new EducateOsError("forbidden", "A service-account token cannot act for a person.");

/**
 * Verifies an access JWT from the configured issuer and resolves the delegated subject it acts as.
 *
 * The token must be `typ: at+jwt` (RFC 9068), signed with an allowed algorithm by a configured key,
 * from the exact issuer, for the exact resource as its only audience, unexpired and within its
 * `nbf`, no longer-lived than the maximum, carrying a `jti`, every required scope and a
 * `client_id`. A token whose `sub` is its `client_id`, or whose `act` names anyone but its client,
 * names no person and is refused as a service account (403). Under the identity profile, `act` is
 * required as well and `district` must be this resource's district. A DPoP-bound token
 * (`cnf.jkt`) is accepted only as `DPoP` with a proof by its key over this request and this token;
 * `senderBinding: "dpop"` refuses every other.
 *
 * Its `(iss, sub)` resolves to a principal through the district's identity links, and that principal
 * must have issued exactly one delegation in force to the client `(iss, client_id)`. Every check
 * runs on every call, so revoking the delegation, deactivating the principal or unlinking the
 * identity refuses the next request whatever the token's expiry.
 */
export class DelegatedResourceAuthority {
  readonly #options: DelegatedResourceAuthorityOptions & { now: () => number; maxLifetimeSeconds: number; senderBinding: "dpop" | "optional" };

  constructor(options: DelegatedResourceAuthorityOptions) {
    const { issuer, resource, profile } = options;
    if (issuer.algorithms.length === 0 || issuer.algorithms.some((a) => !/^(RS|PS|ES)(256|384|512)$|^EdDSA$/.test(a))) {
      throw new Error("Explicit asymmetric algorithms are required");
    }
    const url = new URL(resource);
    if (url.protocol !== "https:" || url.pathname !== "/mcp" || url.search || url.hash || url.username || url.password) {
      throw new Error("The resource must be an https URL ending in /mcp");
    }
    if (options.requiredScopes.length === 0) throw new Error("At least one required scope is needed");
    const maxLifetimeSeconds = options.maxLifetimeSeconds ?? (profile ? PROFILE_MAX_ACCESS_TOKEN_SECONDS : MAX_ACCESS_TOKEN_SECONDS);
    if (profile && maxLifetimeSeconds > PROFILE_MAX_ACCESS_TOKEN_SECONDS) throw new Error("The identity profile allows lifetimes of at most 300 s");
    const senderBinding = options.senderBinding ?? (profile ? "dpop" : "optional");
    if (senderBinding === "dpop" && options.dpop === undefined) throw new Error("Requiring DPoP needs a proof replay cache");
    this.#options = { ...options, now: options.now ?? Date.now, maxLifetimeSeconds, senderBinding };
  }

  /**
   * The delegated subject `token`, presented as a bearer token, acts as.
   *
   * @throws EducateOsError `unauthenticated` for any token, link or principal that is not accepted;
   *   `forbidden` for a service-account token, or when the principal has no delegation, or more
   *   than one, in force to the client.
   */
  async authenticate(token: string): Promise<VerifiedPrincipal & { delegationId: DelegationId }> {
    return (await this.authenticateWithGrant(token)).principal;
  }

  /**
   * As {@link authenticate}, for a token presented as `presentation` (`Bearer` when absent), with
   * the token's client, scopes, expiry and proven key for binding an Attest mandate chain.
   *
   * @throws DpopProofError for a bound token whose proof is missing or not accepted.
   */
  async authenticateWithGrant(token: string, presentation?: McpTokenPresentation): Promise<{ principal: VerifiedPrincipal & { delegationId: DelegationId }; grant: VerifiedClientGrant }> {
    const asDpop = presentation?.scheme === DPOP_AUTH_SCHEME;
    if (presentation !== undefined && !asDpop && presentation.scheme !== "Bearer") throw unauthenticated();
    const { issuer, resource, now, profile, dpop } = this.#options;
    let payload;
    try {
      ({ payload } = await jwtVerify(token, issuer.keys, {
        issuer: issuer.issuer,
        audience: resource,
        algorithms: [...issuer.algorithms],
        typ: "at+jwt",
        requiredClaims: ["sub", "iat", "exp", "jti", "client_id", "scope", ...(profile ? ["district"] : [])],
        currentDate: new Date(now()),
        clockTolerance: CLOCK_SKEW_SECONDS,
      }));
    } catch {
      throw unauthenticated();
    }
    const { sub, iat, exp, aud, jti, scope, client_id: clientId, cnf, act, district } = payload;
    const nowSeconds = now() / 1000;
    if (
      typeof sub !== "string" || sub === "" ||
      typeof iat !== "number" || typeof exp !== "number" ||
      iat > nowSeconds + CLOCK_SKEW_SECONDS || exp - iat > this.#options.maxLifetimeSeconds ||
      // One audience only: a token minted for several resources is replayable at each of them.
      (Array.isArray(aud) && aud.length !== 1) ||
      typeof jti !== "string" || !JTI.test(jti) ||
      typeof clientId !== "string" || !CLIENT_ID.test(clientId) ||
      typeof scope !== "string" ||
      (profile !== undefined && district !== profile.district)
    ) {
      throw unauthenticated();
    }
    // Identity profile §5: a token naming no person is a service account's, whatever its scopes.
    const actor = act === undefined ? undefined : (act as { sub?: unknown } | null)?.sub;
    if (sub === clientId || (act !== undefined && actor !== clientId) || (profile !== undefined && act === undefined)) {
      throw serviceAccount();
    }
    // RFC 9449 §7.1: a bound token only as `DPoP` with a proof by its key; an unbound one only as `Bearer`.
    let keyThumbprint: string | undefined;
    if (cnf !== undefined) {
      const jkt = (cnf as { jkt?: unknown } | null)?.jkt;
      if (typeof jkt !== "string" || !JKT.test(jkt) || !asDpop || dpop === undefined) throw unauthenticated();
      if (presentation?.proof === undefined) throw new DpopProofError();
      keyThumbprint = await verifyDpopProof({
        proof: presentation.proof,
        method: presentation.method,
        url: presentation.url,
        accessToken: token,
        jkt,
        replay: dpop.replay,
        now: now(),
      });
    } else if (asDpop || this.#options.senderBinding === "dpop") {
      throw unauthenticated();
    }
    const scopes = scope.split(" ").filter(Boolean);
    if (this.#options.requiredScopes.some((required) => !scopes.includes(required))) throw unauthenticated();

    let principal;
    try {
      const resolver = await this.#options.resolver();
      principal = await resolver.resolve({ issuer: issuer.issuer, subject: sub, credential: "person" });
    } catch {
      throw unauthenticated();
    }
    const at = new Date(now());
    const matching = (await this.#options.delegations.list()).filter((delegation) =>
      delegation.districtId === principal.districtId &&
      delegation.grantorPrincipalId === principal.principalId &&
      delegation.client.issuer === issuer.issuer &&
      delegation.client.clientId === clientId &&
      delegationInForce(delegation, at));
    // Two in force would leave the bound to a guess, so neither applies until one is revoked.
    if (matching.length !== 1) throw forbidden();
    return {
      principal: { districtId: principal.districtId, principalId: principal.principalId, delegationId: matching[0]!.id },
      grant: {
        issuer: issuer.issuer,
        clientId,
        audience: resource,
        scopes,
        expiresAt: exp * 1000,
        ...(keyThumbprint === undefined ? {} : { keyThumbprint }),
      },
    };
  }
}
