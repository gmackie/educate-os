// Nathan remote MCP resource authenticator (NATH-14 / NATH-15 / ADR-0017).
//
// Bridges EducateOS's `/mcp` protected resource with a district-owned Nathan IdP:
// - RFC 9728 metadata advertises Nathan's MCP authorization server (`https://<host>/mcp-oauth`),
//   while JWTs are verified under Nathan's unified token issuer (`https://<host>/api/auth`) and
//   JWKS (`https://<host>/api/auth/jwks`).
// - Enforces NATH-14/NATH-15 token rules: `typ: at+jwt`, `EdDSA` (or explicitly configured
//   asymmetric alg), exact `iss`, single `aud === https://<district>/mcp`, `principal_kind: "agent"`,
//   `nathan_grant`, lifetime <= 300 s (configurable up to 600 s). Never reads token `roles`.
// - Performs Nathan's live grant check via the same-account `NathanVerifier` service binding
//   (`mcpGrant`) or `POST <nathanOrigin>/mcp-oauth/grant` with a <= 30 s per-token cache and
//   fail-closed `unavailable` (HTTP 503) when Nathan or its JWKS cannot be reached.
// - Resolves `(iss, sub)` through EducateOS's live directory (ADR-0003) and binds an IF-06
//   delegation: intersects any explicit per-class delegation if present, otherwise derives a
//   strictly bounded staff-only delegation ceiling from Nathan's verified scopes and live roster.
// - Accepts a DPoP-bound token (RFC 9449, `cnf.jkt`) as `DPoP` with a fresh proof by its key when
//   `dpop` is configured, and refuses every unbound token under `senderBinding: "dpop"`.
import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey } from "jose";
import {
  DelegationId,
  EducateOsError,
  type DistrictDirectorySnapshot,
  type PrincipalId,
  type Scope,
  type VerifiedPrincipal,
} from "@educateos/contracts";
import { isDistrictAdmin } from "@educateos/academics";
import { createDirectoryPrincipalResolver } from "@educateos/identity";
import {
  DelegableAction,
  DelegableKind,
  delegationInForce,
  subjectFactsFrom,
  type Delegation,
  type DelegationStore,
  type VerifiedClientGrant,
} from "@educateos/policy";
import { DPOP_AUTH_SCHEME, DpopProofError, verifyDpopProof, type DpopReplayCache } from "./dpop.ts";
import type { McpAuthenticator, McpTokenPresentation } from "./index.ts";

/** Default maximum lifetime for Nathan NATH-14 remote MCP access tokens (300 s). */
export const NATHAN_MCP_MAX_TOKEN_SECONDS = 300;
/** Maximum grant-check cache TTL matching Nathan's 60-second revocation guarantee. */
export const NATHAN_GRANT_MAX_CACHE_SECONDS = 30;
/** Default Nathan scopes accepted by EducateOS `/mcp`. */
export const NATHAN_DEFAULT_MCP_SCOPES: readonly string[] = ["lms:read", "lms:draft", "lms:write", "mcp:tools"];

const CLOCK_SKEW_SECONDS = 15;
const CLIENT_ID_RE = /^[\x21-\x7e]{1,255}$/;
const JKT_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_CACHE_ENTRIES = 1_000;

/** jose error codes that mean the token itself is unusable (401), not a Nathan/JWKS outage (503). */
const TOKEN_ERROR_CODES = new Set([
  "ERR_JWT_INVALID",
  "ERR_JWT_EXPIRED",
  "ERR_JWT_CLAIM_VALIDATION_FAILED",
  "ERR_JWS_INVALID",
  "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
  "ERR_JOSE_ALG_NOT_ALLOWED",
  "ERR_JOSE_NOT_SUPPORTED",
  "ERR_JWKS_NO_MATCHING_KEY",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
]);

/** Live grant response returned by Nathan's `NathanVerifier.mcpGrant` or `POST /mcp-oauth/grant`. */
export interface NathanGrantStatus {
  readonly active: boolean;
  readonly sub?: string;
  readonly clientId?: string;
  readonly grantId?: string;
  readonly scopes?: readonly string[];
  readonly exp?: number;
}

/** Same-account Cloudflare service binding to Nathan's `NathanVerifier` entrypoint (NATH-14). */
export interface NathanMcpBinding {
  mcpGrant(input: { token: string; resource: string }): Promise<NathanGrantStatus>;
}

/** Configuration for {@link NathanMcpAuthority}. */
export interface NathanMcpAuthorityOptions {
  /** Exact district `/mcp` resource URL (`https://<district>/mcp`). */
  readonly resource: string;
  /** Nathan's bare HTTPS origin, e.g. `https://login.northfield.example`. */
  readonly nathanOrigin: string;
  /** Nathan's token issuer (`iss`). Defaults to `<nathanOrigin>/api/auth`. */
  readonly issuer?: string;
  /** Nathan's JWKS URL. Defaults to `<issuer>/jwks`. */
  readonly jwksUri?: string;
  /** Allowed asymmetric signing algorithms. Defaults to `["EdDSA"]`. */
  readonly algorithms?: readonly ("EdDSA" | "ES256" | "RS256" | "PS256")[];
  /** Optional custom JWKS resolver (for tests). */
  readonly keys?: JWTVerifyGetKey;
  /** Optional same-account `NathanVerifier` service binding (preferred fast path). */
  readonly binding?: NathanMcpBinding;
  /**
   * How live grant revocation is verified:
   * - `"binding-or-http"` (default): uses `binding.mcpGrant` when present, otherwise `POST <nathanOrigin>/mcp-oauth/grant`.
   * - `"jwt-only"`: verifies the signed JWT locally without calling `/mcp-oauth/grant` (for offline/test setups).
   */
  readonly grantCheck?: "binding-or-http" | "jwt-only";
  /** Cache TTL for live grant answers in seconds (clamped to `0..30`). Defaults to 30. */
  readonly cacheSeconds?: number;
  /** Maximum accepted access-token lifetime (`exp - iat`). Defaults to 300 s (max 600 s). */
  readonly maxLifetimeSeconds?: number;
  /**
   * When true, requires an explicit pre-existing IF-06 delegation in `delegations` (403 otherwise).
   * When false (default), intersects an explicit delegation if one exists and otherwise bridges
   * Nathan's verified scopes (`lms:read`, `lms:draft`, `lms:write`, `mcp:tools`) into a bounded
   * staff-only delegation capped by the person's live roster standing.
   */
  readonly requireExplicitDelegation?: boolean;
  /**
   * DPoP (RFC 9449). Given, a token with `cnf.jkt` is accepted when presented as `DPoP` with a
   * fresh proof by that key, whose `jti` is claimed in `replay`. Absent, a bound token is refused.
   */
  readonly dpop?: { readonly replay: DpopReplayCache };
  /**
   * `dpop` refuses every token without `cnf.jkt`; `optional` (the default) also accepts Nathan's
   * unbound bearer tokens. `dpop` needs {@link dpop}.
   */
  readonly senderBinding?: "dpop" | "optional";
  /** Live directory snapshot reader (read on every request). */
  readonly directory: () => Promise<DistrictDirectorySnapshot>;
  /** District IF-06 delegation store. */
  readonly delegations: DelegationStore;
  /** Fetch implementation for HTTP `/mcp-oauth/grant` checks. */
  readonly fetch?: typeof fetch;
  /** Clock in milliseconds. */
  readonly now?: () => number;
}

const unauthenticated = () => new EducateOsError("unauthenticated", "The Nathan MCP access token was not accepted.");
const forbidden = () => new EducateOsError("forbidden", "This Nathan client is not permitted to act for this staff member.");
const unavailable = () => new EducateOsError("unavailable", "The district's Nathan authorization server is temporarily unavailable.");

async function sha256Hex(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function assertBareHttpsOrigin(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.origin !== raw || url.username || url.password) {
    throw new Error("nathanOrigin must be a bare https:// origin");
  }
  return url.origin;
}

function highestStaffScope(snapshot: DistrictDirectorySnapshot, principalId: PrincipalId, at: Date): Scope | undefined {
  const facts = subjectFactsFrom(snapshot, principalId, at);
  if (facts === undefined || !facts.active) return undefined;
  if (
    isDistrictAdmin(snapshot, principalId, at) ||
    facts.roles.some((r) => r.scope.level === "district" && ["district-admin", "curriculum-admin"].includes(r.role))
  ) {
    return { level: "district", districtId: snapshot.district.id };
  }
  const schoolRole = facts.roles.find((r) => r.scope.level === "school" && ["school-admin", "curriculum-admin"].includes(r.role));
  if (schoolRole !== undefined && schoolRole.scope.level === "school") {
    return { level: "school", districtId: snapshot.district.id, schoolId: schoolRole.scope.schoolId };
  }
  const taught = snapshot.offerings.find((offering) =>
    snapshot.enrollments.some((e) =>
      e.offeringId === offering.id &&
      e.principalId === principalId &&
      (e.role === "teacher" || e.role === "co-teacher") &&
      e.status === "active",
    ),
  );
  if (taught !== undefined) {
    return { level: "offering", districtId: taught.districtId, schoolId: taught.schoolId, offeringId: taught.id };
  }
  return undefined;
}

function actionsFromNathanScopes(scopes: readonly string[]): DelegableAction[] {
  const allowsWrite = scopes.includes("lms:write") || scopes.includes("lms:draft") || scopes.includes("mcp:tools");
  const allowsRead = allowsWrite || scopes.includes("lms:read");
  if (!allowsRead) return [];
  return allowsWrite
    ? ["read", "list", "create", "update", "review", "invoke-tool"]
    : ["read", "list", "invoke-tool"];
}

/**
 * Verifies Nathan NATH-14/NATH-15 remote MCP access tokens for EducateOS `/mcp`, checks live
 * grant status within Nathan's 60-second revocation window, resolves the live ADR-0003 principal,
 * and binds an IF-06 delegation ceiling.
 */
export class NathanMcpAuthority implements McpAuthenticator {
  readonly nathanOrigin: string;
  readonly issuer: string;
  readonly authorizationServer: string;
  readonly jwksUri: string;
  readonly #resource: string;
  readonly #algorithms: readonly string[];
  readonly #keys: JWTVerifyGetKey;
  readonly #binding: NathanMcpBinding | undefined;
  readonly #grantCheck: "binding-or-http" | "jwt-only";
  readonly #cacheSeconds: number;
  readonly #maxLifetimeSeconds: number;
  readonly #requireExplicitDelegation: boolean;
  readonly #dpop: { readonly replay: DpopReplayCache } | undefined;
  readonly #senderBinding: "dpop" | "optional";
  readonly #directory: () => Promise<DistrictDirectorySnapshot>;
  readonly #delegations: DelegationStore;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #cache = new Map<string, { until: number; status: NathanGrantStatus }>();

  constructor(options: NathanMcpAuthorityOptions) {
    const resourceUrl = new URL(options.resource);
    if (resourceUrl.protocol !== "https:" || resourceUrl.pathname !== "/mcp" || resourceUrl.search || resourceUrl.hash) {
      throw new Error("resource must be an https://.../mcp URL");
    }
    this.nathanOrigin = assertBareHttpsOrigin(options.nathanOrigin);
    this.issuer = options.issuer ?? `${this.nathanOrigin}/api/auth`;
    this.authorizationServer = `${this.nathanOrigin}/mcp-oauth`;
    this.jwksUri = options.jwksUri ?? `${this.issuer}/jwks`;
    if (new URL(this.issuer).origin !== this.nathanOrigin || new URL(this.jwksUri).origin !== this.nathanOrigin) {
      throw new Error("issuer and jwksUri must share nathanOrigin");
    }
    this.#resource = options.resource;
    this.#algorithms = options.algorithms && options.algorithms.length > 0 ? [...options.algorithms] : ["EdDSA"];
    this.#keys = options.keys ?? createRemoteJWKSet(new URL(this.jwksUri), { timeoutDuration: 5_000, cooldownDuration: 30_000 });
    this.#binding = options.binding;
    this.#grantCheck = options.grantCheck ?? "binding-or-http";
    this.#cacheSeconds = Math.min(Math.max(0, options.cacheSeconds ?? NATHAN_GRANT_MAX_CACHE_SECONDS), NATHAN_GRANT_MAX_CACHE_SECONDS);
    this.#maxLifetimeSeconds = Math.min(Math.max(60, options.maxLifetimeSeconds ?? NATHAN_MCP_MAX_TOKEN_SECONDS), 600);
    this.#requireExplicitDelegation = options.requireExplicitDelegation === true;
    this.#dpop = options.dpop;
    this.#senderBinding = options.senderBinding ?? "optional";
    if (this.#senderBinding === "dpop" && this.#dpop === undefined) throw new Error("Requiring DPoP needs a proof replay cache");
    this.#directory = options.directory;
    this.#delegations = options.delegations;
    this.#fetch = options.fetch ?? fetch.bind(globalThis);
    this.#now = options.now ?? Date.now;
  }

  /** Verifies the JWT itself. `bound`: it must carry `cnf.jkt`, returned as `jkt`; otherwise it must carry no `cnf`. */
  async #verifyJwtLocally(token: string, bound = false): Promise<{ sub: string; clientId: string; grantId: string; scopes: string[]; exp: number; jkt?: string }> {
    let payload: Record<string, unknown>;
    try {
      const verified = await jwtVerify(token, this.#keys, {
        issuer: this.issuer,
        audience: this.#resource,
        algorithms: [...this.#algorithms],
        typ: "at+jwt",
        requiredClaims: ["sub", "iat", "exp", "client_id", "scope"],
        currentDate: new Date(this.#now()),
        clockTolerance: CLOCK_SKEW_SECONDS,
      });
      payload = verified.payload as Record<string, unknown>;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && TOKEN_ERROR_CODES.has(String((error as { code: unknown }).code))) {
        throw unauthenticated();
      }
      throw unavailable();
    }
    const { sub, iat, exp, aud, scope, client_id: clientId, principal_kind: principalKind, nathan_grant: grantId, cnf } = payload;
    const nowSeconds = this.#now() / 1000;
    const jkt = (cnf as { jkt?: unknown } | null | undefined)?.jkt;
    if (
      (bound ? typeof jkt !== "string" || !JKT_RE.test(jkt) : cnf !== undefined) ||
      typeof sub !== "string" || sub === "" ||
      typeof iat !== "number" || typeof exp !== "number" ||
      iat > nowSeconds + CLOCK_SKEW_SECONDS ||
      exp - iat > this.#maxLifetimeSeconds ||
      (Array.isArray(aud) && aud.length !== 1) ||
      typeof clientId !== "string" || !CLIENT_ID_RE.test(clientId) ||
      typeof scope !== "string" ||
      principalKind !== "agent" ||
      typeof grantId !== "string" || grantId === ""
    ) {
      throw unauthenticated();
    }
    const scopes = scope.split(" ").filter(Boolean);
    return { sub, clientId, grantId, scopes, exp, ...(typeof jkt === "string" ? { jkt } : {}) };
  }

  async #checkLiveGrant(token: string, bound: boolean): Promise<NathanGrantStatus> {
    if (this.#binding !== undefined) {
      try {
        return await this.#binding.mcpGrant({ token, resource: this.#resource });
      } catch {
        throw unavailable();
      }
    }
    const verified = await this.#verifyJwtLocally(token, bound);
    if (this.#grantCheck === "jwt-only") {
      return {
        active: true,
        sub: verified.sub,
        clientId: verified.clientId,
        grantId: verified.grantId,
        scopes: verified.scopes,
        exp: verified.exp,
      };
    }
    let response: Response;
    try {
      response = await this.#fetch(`${this.nathanOrigin}/mcp-oauth/grant`, {
        method: "POST",
        redirect: "manual",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({ resource: this.#resource }).toString(),
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      throw unavailable();
    }
    if (response.status >= 300 && response.status < 400) throw unavailable();
    if (!response.ok) throw unavailable();
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw unavailable();
    }
    if (parsed === null || typeof parsed !== "object" || typeof (parsed as { active?: unknown }).active !== "boolean") {
      throw unavailable();
    }
    return parsed as NathanGrantStatus;
  }

  async authenticate(token: string): Promise<VerifiedPrincipal & { delegationId: DelegationId }> {
    return (await this.authenticateWithGrant(token)).principal;
  }

  /**
   * As {@link authenticate}, for a token presented as `presentation` (`Bearer` when absent), with
   * the live grant's client, scopes and expiry, and for a DPoP-bound token the key its proof
   * proved, for binding an Attest mandate chain. A bearer token's mandate delegate binds by
   * `client_id` alone (ADR-0017).
   *
   * @throws DpopProofError for a bound token whose proof is missing or not accepted.
   */
  async authenticateWithGrant(token: string, presentation?: McpTokenPresentation): Promise<{ principal: VerifiedPrincipal & { delegationId: DelegationId }; grant?: VerifiedClientGrant }> {
    let keyThumbprint: string | undefined;
    if (presentation?.scheme === DPOP_AUTH_SCHEME) {
      if (this.#dpop === undefined) throw unauthenticated();
      // The binding is read from the signature-verified token, whichever way the grant is checked.
      const { jkt } = await this.#verifyJwtLocally(token, true);
      if (presentation.proof === undefined) throw new DpopProofError();
      keyThumbprint = await verifyDpopProof({
        proof: presentation.proof,
        method: presentation.method,
        url: presentation.url,
        accessToken: token,
        jkt: jkt!,
        replay: this.#dpop.replay,
        now: this.#now(),
      });
    } else {
      // RFC 9449 §7.1: a bound token is never accepted as `Bearer`. Reading `cnf` unverified only
      // ever refuses; a token that does not decode is left to the grant check, which may be down (503).
      let cnf: unknown;
      try {
        cnf = decodeJwt(token).cnf;
      } catch {
        cnf = undefined;
      }
      if (cnf !== undefined || this.#senderBinding === "dpop") throw unauthenticated();
    }
    const { principal, status } = await this.#authenticate(token, keyThumbprint !== undefined);
    if (status.exp === undefined) return { principal };
    return {
      principal,
      grant: {
        issuer: this.issuer,
        clientId: status.clientId!,
        audience: this.#resource,
        scopes: [...status.scopes!],
        expiresAt: status.exp * 1000,
        ...(keyThumbprint === undefined ? {} : { keyThumbprint }),
      },
    };
  }

  async #authenticate(token: string, bound: boolean): Promise<{ principal: VerifiedPrincipal & { delegationId: DelegationId }; status: NathanGrantStatus }> {
    const nowMs = this.#now();
    const cacheKey = await sha256Hex(token);
    let grant: NathanGrantStatus;
    const hit = this.#cache.get(cacheKey);
    if (hit !== undefined && hit.until > nowMs) {
      grant = hit.status;
    } else {
      grant = await this.#checkLiveGrant(token, bound);
      if (this.#cacheSeconds > 0) {
        const expMs = grant.exp !== undefined ? grant.exp * 1000 : nowMs + this.#cacheSeconds * 1000;
        const until = nowMs + Math.min(this.#cacheSeconds * 1000, Math.max(0, expMs - nowMs));
        if (this.#cache.size >= MAX_CACHE_ENTRIES) {
          const oldest = this.#cache.keys().next().value;
          if (oldest !== undefined) this.#cache.delete(oldest);
        }
        this.#cache.set(cacheKey, { until, status: grant });
      }
    }

    if (
      !grant.active ||
      typeof grant.sub !== "string" || grant.sub === "" ||
      typeof grant.clientId !== "string" || !CLIENT_ID_RE.test(grant.clientId) ||
      !Array.isArray(grant.scopes)
    ) {
      throw unauthenticated();
    }

    const actions = actionsFromNathanScopes(grant.scopes);
    if (actions.length === 0) throw unauthenticated();

    const snapshot = await this.#directory();
    let principal: VerifiedPrincipal;
    try {
      principal = await createDirectoryPrincipalResolver(snapshot).resolve({
        issuer: this.issuer,
        subject: grant.sub,
        credential: "person",
      });
    } catch {
      throw unauthenticated();
    }

    const at = new Date(nowMs);
    const person = snapshot.principals.find((p) => p.id === principal.principalId && p.status === "active");
    if (person === undefined || person.kind !== "staff") throw forbidden();

    // Prefer an explicit per-class IF-06 delegation when the staff member created one in EducateOS.
    const explicit = (await this.#delegations.list()).filter((d) =>
      d.districtId === principal.districtId &&
      d.grantorPrincipalId === principal.principalId &&
      d.client.issuer === this.issuer &&
      d.client.clientId === grant.clientId &&
      !d.id.startsWith("dlg_nathan-") &&
      delegationInForce(d, at),
    );
    if (explicit.length > 1) throw forbidden();
    if (explicit.length === 1) {
      const chosen = explicit[0]!;
      // Intersect Nathan's live scopes with the explicit delegation: never widen either one.
      const intersectedActions = chosen.ceiling.actions.filter((a) => actions.includes(a));
      if (intersectedActions.length === 0) throw forbidden();
      if (intersectedActions.length === chosen.ceiling.actions.length) {
        return { principal: { districtId: principal.districtId, principalId: principal.principalId, delegationId: chosen.id }, status: grant };
      }
      const narrowedId = DelegationId.parse(`dlg_nathan-${(await sha256Hex(`${chosen.id}:${intersectedActions.join(",")}`)).slice(0, 32)}`);
      const narrowed: Delegation = {
        ...chosen,
        id: narrowedId,
        ceiling: { ...chosen.ceiling, actions: intersectedActions },
      };
      await this.#delegations.put(narrowed);
      return { principal: { districtId: principal.districtId, principalId: principal.principalId, delegationId: narrowedId }, status: grant };
    }

    if (this.#requireExplicitDelegation) throw forbidden();

    // Bridge Nathan's verified grant + live scopes into a bounded staff-only IF-06 delegation
    // capped by the teacher/admin's current roster scope.
    const staffScope = highestStaffScope(snapshot, principal.principalId, at);
    if (staffScope === undefined) throw forbidden();
    const bridgedId = DelegationId.parse(
      `dlg_nathan-${(await sha256Hex(`${principal.districtId}:${principal.principalId}:${this.issuer}:${grant.clientId}:${grant.grantId ?? "live"}`)).slice(0, 32)}`,
    );
    const expiryMs = Math.min(
      nowMs + 24 * 60 * 60 * 1000,
      grant.exp !== undefined ? Math.max(grant.exp * 1000, nowMs + 60_000) : nowMs + 24 * 60 * 60 * 1000,
    );
    const bridged: Delegation = {
      id: bridgedId,
      districtId: principal.districtId,
      grantorPrincipalId: principal.principalId,
      client: { issuer: this.issuer, clientId: grant.clientId },
      ceiling: {
        scope: staffScope,
        actions,
        kinds: [...DelegableKind.options],
        classifications: ["public", "district-internal", "course", "teacher-only"],
      },
      issuedAt: at.toISOString(),
      expiresAt: new Date(expiryMs).toISOString(),
    };
    await this.#delegations.put(bridged);
    return { principal: { districtId: principal.districtId, principalId: principal.principalId, delegationId: bridgedId }, status: grant };
  }
}
