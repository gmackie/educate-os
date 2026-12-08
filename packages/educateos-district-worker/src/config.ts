// The district Worker's deployment configuration, read from the `DISTRICT_CONFIG` var (a JSON
// document) and validated strictly, so a malformed deployment fails closed rather than guessing.
// It holds what `DistrictAppOptions` takes from the deployment rather than from the district's
// stores. Everything administrators change later (configuration, funding allocations, the roster)
// is stored in the district's Durable Object, not here.
import { z } from "zod";
import { PlannerRuntimePolicy } from "./planner-runtime-policy.ts";
import { WorkshopPolicySettings } from "./workshop-policy.ts";
import { googleclassroom } from "@educateos/integrations";
import { DistrictDirectorySnapshot, PrincipalId } from "@educateos/contracts";
import { BootstrapAdmin } from "@educateos/identity";
import { AuthoritySetting } from "@educateos/district-app";
import { CloudflareAccountFacts, FundingPoolSet, GovernedModel, UsdNano } from "@educateos/ai-governance";
import { RetentionPolicy } from "@educateos/workspaces";
import { DiscussionScreeningSettings } from "@educateos/discussions";

const HttpsOrigin = z.url({ protocol: /^https$/ }).refine((value) => new URL(value).origin === value, "expected a bare https origin");

const ProductAudience = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash && url.toString() === value;
}, "expected a canonical HTTPS resource URL without credentials or a fragment");

/**
 * Built-in Cloudflare-native MCP mode: the district Worker itself acts as the OAuth 2.1
 * authorization server (PKCE S256, Dynamic Client Registration, Client ID Metadata Documents,
 * ES256 access tokens + rotating refresh tokens) backed by Cloudflare Access on `/oauth/authorize`,
 * plus scoped personal bearer tokens minted in the Management UI. Zero external IdP required.
 */
export const BuiltInDistrictMcpSettings = z.strictObject({
  /** Built-in Cloudflare Access-backed OAuth 2.1 + scoped personal tokens. */
  mode: z.literal("builtin").default("builtin"),
  /** The district's public origin. The resource, and every token's only audience, is `<origin>/mcp`. */
  origin: HttpsOrigin,
  /** When true, low-risk draft tools (draft modules, pages, activities, quizzes, feedback) run immediately while consequential writes wait in the approval queue. */
  allowDrafts: z.boolean().default(true),
  /** Exact browser origins allowed to call `/mcp`. Absent, only clients that send no Origin. */
  allowedOrigins: z.array(HttpsOrigin).max(30).optional(),
  /**
   * When true, the token endpoint issues only DPoP-bound access tokens (RFC 9449) and `/mcp`
   * refuses a built-in OAuth access token that is not. Absent or false, DPoP is each client's
   * choice. Personal `edum_*` tokens are bearer tokens either way.
   */
  requireDpop: z.boolean().optional(),
  /** Products whose deployed version enforces the signed offering restriction on every tool. */
  offeringBoundProducts: z.array(z.enum(["classcheck", "playtrek", "lms"])).max(3).optional(),
  /** Product MCP resource URLs to which this district may delegate explicitly consented scopes. */
  productAudiences: z.strictObject({
    classcheck: ProductAudience.optional(),
    playtrek: ProductAudience.optional(),
    xapi: ProductAudience.optional(),
    /** The district's CourseKeep `/mcp`, for tokens a person's client calls CourseKeep with (ADR-0018). */
    lms: ProductAudience.optional(),
  }).refine(a => new Set(Object.values(a)).size === Object.values(a).length, "Product audiences must be distinct").optional(),
  /**
   * Server-provided DPoP nonces (RFC 9449 §8 and §9). Absent or true, every DPoP proof must carry a
   * current nonce, which a client learns from a `use_dpop_nonce` answer's `DPoP-Nonce` header.
   * False turns them off, for a DPoP client that cannot follow the nonce retry.
   */
  dpopNonces: z.boolean().optional(),
});

/**
 * External OAuth issuer mode (SCHO-174): `/mcp` as an OAuth protected resource for a separate
 * authorization server, with RFC 9728 metadata.
 */
export const ExternalDistrictMcpSettings = z.strictObject({
  /** External authorization server mode. */
  mode: z.literal("external").optional(),
  /** The district's public origin. The resource, and every token's only audience, is `<origin>/mcp`. */
  origin: HttpsOrigin,
  /**
   * The authorization server's token issuer, compared exactly with each token's `iss`.
   * The district must list it in `trustedIssuers` and link people's subjects under it.
   */
  issuer: z.url({ protocol: /^https$/ }).max(2048),
  /**
   * Optional RFC 9728 / RFC 8414 authorization server URL advertised to MCP clients when it differs
   * from the JWT `iss` claim (for example Nathan NATH-14's `/mcp-oauth` vs `/api/auth`). Defaults
   * to `issuer`.
   */
  authorizationServer: z.url({ protocol: /^https$/ }).max(2048).optional(),
  /** Its JWKS URL, on the issuer's origin. Keys are fetched from here only, never from a token. */
  jwksUri: z.url({ protocol: /^https$/ }).max(2048),
  /** The asymmetric algorithms it signs access tokens with. */
  algorithms: z.array(z.enum(["RS256", "PS256", "ES256", "EdDSA"])).min(1),
  /** When true, low-risk draft tools run immediately while consequential writes wait in the approval queue. */
  allowDrafts: z.boolean().optional(),
  /** Exact browser origins allowed to call `/mcp`. Absent, only clients that send no Origin. */
  allowedOrigins: z.array(HttpsOrigin).max(30).optional(),
  /**
   * Absent or true, `/mcp` is a product resource under the delegated identity profile
   * (`docs/educateos/product-contracts/identity.md`): every token must name this district in
   * `district`, carry `jti` and an `act` naming its client, live at most 300 s, and hold the called
   * tool's scope (`lms:read`, `lms:draft` or `lms:write`). False accepts a generic issuer's tokens,
   * which must still carry `jti` and name a person.
   */
  profile: z.boolean().optional(),
  /**
   * Whether every token must be DPoP-bound (RFC 9449). Defaults to true under `profile`, false
   * otherwise. DPoP-bound tokens are accepted either way.
   */
  requireDpop: z.boolean().optional(),
}).refine((mcp) => new URL(mcp.jwksUri).origin === new URL(mcp.issuer).origin, { message: "jwksUri must be on the issuer's origin", path: ["jwksUri"] })
  .refine((mcp) => mcp.authorizationServer === undefined || new URL(mcp.authorizationServer).origin === new URL(mcp.issuer).origin, { message: "authorizationServer must be on the issuer's origin", path: ["authorizationServer"] });

/**
 * First-class Nathan remote MCP mode (NATH-14 / NATH-15 / ADR-0017): advertises Nathan's
 * `/mcp-oauth` authorization server via RFC 9728, verifies EdDSA `at+jwt` tokens under
 * `<nathanOrigin>/api/auth`, checks live grant revocation within 30 s (via `NATHAN` binding or
 * `/mcp-oauth/grant`), and bridges verified scopes into bounded IF-06 delegations.
 */
export const NathanDistrictMcpSettings = z.strictObject({
  /** Nathan IdP / NATH-14 remote MCP mode. */
  mode: z.literal("nathan"),
  /** The district's public origin. The resource, and every token's only audience, is `<origin>/mcp`. */
  origin: HttpsOrigin,
  /** Nathan's bare HTTPS origin, e.g. `https://login.northfield.example`. */
  nathanOrigin: HttpsOrigin,
  /** Optional override for Nathan's token `iss` (defaults to `<nathanOrigin>/api/auth`). */
  issuer: z.url({ protocol: /^https$/ }).max(2048).optional(),
  /** Optional override for Nathan's JWKS URL (defaults to `<issuer>/jwks`). */
  jwksUri: z.url({ protocol: /^https$/ }).max(2048).optional(),
  /** Allowed asymmetric signing algorithms (defaults to `["EdDSA"]`). */
  algorithms: z.array(z.enum(["EdDSA", "ES256", "RS256", "PS256"])).min(1).optional(),
  /** Scopes advertised in RFC 9728 metadata (defaults to `["lms:read", "lms:draft", "lms:write", "mcp:tools"]`). */
  scopes: z.array(z.string().min(1).max(64)).min(1).max(16).optional(),
  /** Live grant verification mode (`"binding-or-http"` default; `"jwt-only"` skips `/mcp-oauth/grant`). */
  grantCheck: z.enum(["binding-or-http", "jwt-only"]).optional(),
  /** When true, requires an explicit IF-06 delegation row instead of bridging Nathan's verified scopes. */
  requireExplicitDelegation: z.boolean().optional(),
  /**
   * When true, every Nathan token must be DPoP-bound (RFC 9449). Absent or false, Nathan's bearer
   * tokens are accepted too. DPoP-bound tokens are accepted either way.
   */
  requireDpop: z.boolean().optional(),
  /** When true, low-risk draft tools run immediately while consequential writes wait in the approval queue. */
  allowDrafts: z.boolean().default(true),
  /** Exact browser origins allowed to call `/mcp`. Absent, only clients that send no Origin. */
  allowedOrigins: z.array(HttpsOrigin).max(30).optional(),
}).refine((mcp) => mcp.issuer === undefined || new URL(mcp.issuer).origin === mcp.nathanOrigin, { message: "issuer must be on nathanOrigin", path: ["issuer"] })
  .refine((mcp) => mcp.jwksUri === undefined || new URL(mcp.jwksUri).origin === mcp.nathanOrigin, { message: "jwksUri must be on nathanOrigin", path: ["jwksUri"] });

/**
 * Optional Nathan browser/API authentication alongside Cloudflare Access (ADR-0003, ADR-0017).
 * The district must list the Nathan issuer in `trustedIssuers` or `additionalTrustedIssuers`.
 */
export const DistrictNathanAuthSettings = z.strictObject({
  /** Nathan's bare HTTPS origin, e.g. `https://login.northfield.example`. */
  nathanOrigin: HttpsOrigin,
  /** Optional token `iss` override (defaults to `<nathanOrigin>/api/auth`). */
  issuer: z.url({ protocol: /^https$/ }).max(2048).optional(),
  /** Optional JWKS URL override (defaults to `<issuer>/jwks`). */
  jwksUri: z.url({ protocol: /^https$/ }).max(2048).optional(),
  /** Exact expected audience(s) on Nathan API access tokens (e.g. `https://northfield.educateos.io/api`). */
  audiences: z.array(z.url({ protocol: /^https$/ }).max(2048)).min(1).max(8),
  /** Allowed asymmetric algorithms (defaults to `["EdDSA"]`). */
  algorithms: z.array(z.enum(["EdDSA", "ES256", "RS256", "PS256"])).min(1).optional(),
}).refine((n) => n.issuer === undefined || new URL(n.issuer).origin === n.nathanOrigin, { message: "issuer must be on nathanOrigin", path: ["issuer"] })
  .refine((n) => n.jwksUri === undefined || new URL(n.jwksUri).origin === n.nathanOrigin, { message: "jwksUri must be on nathanOrigin", path: ["jwksUri"] });

/**
 * Optional strictly-narrowing Gatekeeper PDP overlay for tool calls (ADR-0017). Runs inside the
 * district's own Cloudflare account (via `GATEKEEPER` service binding or HTTPS origin); can only
 * add denials, approvals, or Attest challenges on top of EducateOS's FERPA floor.
 */
export const DistrictGatekeeperPdpSettings = z.strictObject({
  /** Gatekeeper Worker bare HTTPS origin (used as request origin even when reached via `GATEKEEPER` binding). */
  origin: HttpsOrigin,
  /** Explicit Gatekeeper tenant ID mapped to this district. */
  tenant: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/i, "expected a Gatekeeper tenant ID"),
  /** Wire protocol (`"tenant-authorize"` default, or OpenID `"authzen"`). */
  protocol: z.enum(["tenant-authorize", "authzen"]).default("tenant-authorize"),
  /** Prefix for canonical action keys (defaults to `"educateos.mcp"`). */
  actionPrefix: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/i).optional(),
  /** Per-call timeout in milliseconds (100..10000). */
  timeoutMs: z.int().min(100).max(10_000).optional(),
});

const Base64UrlCoordinate = z.string().regex(/^[A-Za-z0-9_-]{43}$/, "expected a base64url P-256 coordinate");

/**
 * Optional Attest agent mandate enforcement on `/mcp` tool calls (ADR-0017). A client may send a
 * root-first chain of `attest.agent-mandate/v1` JWS in `_meta["attest.mandates"]`; it is verified
 * against these keys and can only narrow what the caller's token and delegation already allow.
 * A mandate is active until its `validUntil` unless its payload digest is revoked: in
 * `revokedDigests`, or in the district's live revocation list (`/api/teacher/mcp/mandates/revoke`,
 * `/api/admin/mcp/mandates/revoke`), which every mandated call reads.
 */
export const DistrictAttestMandateSettings = z.strictObject({
  /** Public ES256 (P-256) keys trusted to sign mandates. */
  trustedIssuers: z.array(z.strictObject({
    /** The mandate `issuer` (for a delegate agent, its HTTPS client ID). */
    issuer: z.url({ protocol: /^https$/ }).max(2048),
    /** The JWS `kid`. */
    kid: z.string().min(1).max(256),
    /** The public key. A private component is refused. */
    jwk: z.strictObject({
      kty: z.literal("EC"),
      crv: z.literal("P-256"),
      x: Base64UrlCoordinate,
      y: Base64UrlCoordinate,
      kid: z.string().max(256).optional(),
      alg: z.literal("ES256").optional(),
      use: z.literal("sig").optional(),
    }),
    /** `root` (default) may issue a chain's first mandate; `delegate` only verifies child links. */
    role: z.enum(["root", "delegate"]).optional(),
  })).min(1).max(50)
    .refine((keys) => new Set(keys.map((k) => `${k.issuer} ${k.kid}`)).size === keys.length, "issuer and kid pairs repeat"),
  /** When true, every `/mcp` tool call must carry a valid chain. Either way, a chain sent is enforced. */
  require: z.boolean().default(false),
  /**
   * Payload digests (lowercase SHA-256 hex) of revoked mandates: a deployment seed, honoured
   * beside the live revocation list. Removing a digest here does not un-revoke a live revocation.
   */
  revokedDigests: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(1000).optional(),
});

/**
 * Opt-in GATE-12 hash-chained decision ledger (ADR-0017). When enabled, every policy decision the
 * district audits is also appended, in the same SQLite transaction as its audit row, as a salted
 * hash-chain leaf; the hourly district job seals the waiting leaves into RFC 6962 Merkle epochs, and
 * district administrators read each decision's third-party inclusion proof at
 * `/api/admin/audit/ledger/proofs/:decisionId`. Leaves of family decisions are redacted (hashes
 * kept) when the home-learning retention purge deletes their audit rows.
 */
export const DistrictDecisionLedgerSettings = z.strictObject({
  /** Must be `true`: absent settings leave the ledger off. */
  enabled: z.literal(true),
  /**
   * Minutes between seals (60 by default, 60..10080). Sealing runs on the district's hourly Cron
   * Trigger, which seals when at least this long has passed since the latest epoch, so an interval
   * shorter than an hour cannot be honoured and is refused.
   */
  sealIntervalMinutes: z.int().min(60).max(10_080).default(60),
  /** The most leaves one epoch seals (10000 by default); a larger backlog seals into several epochs. */
  maxLeavesPerEpoch: z.int().min(1).max(10_000).optional(),
  /**
   * Optional ATTE-19 anchor: a district-owned HTTPS endpoint each sealed root is POSTed to
   * (`educateos.decision-root/v1`), reached through the `DECISION_ANCHOR` service binding when the
   * Worker has one, with `DECISION_ANCHOR_TOKEN` as a bearer secret when set. A failed anchor
   * leaves the epoch sealed with `anchor: null`; it never blocks sealing or a decision.
   */
  anchor: z.strictObject({ url: z.url({ protocol: /^https$/ }).max(2048) }).optional(),
});
/** The decision ledger settings. */
export type DistrictDecisionLedgerSettings = z.infer<typeof DistrictDecisionLedgerSettings>;

/**
 * The district's Comprehensive Learner Record issuer (ADR-0009). Its keys are Worker secrets
 * (`CLR_SIGNING_KEY`, `CLR_RETIRED_KEYS`), never configuration.
 */
export const DistrictClrSettings = z.strictObject({
  /**
   * The district's own public origin (ADR-0014), which the issuer's `did:web` and profile are
   * named by and its documents served at. A district that changes hostname keeps the old one
   * serving them, since `did:web` keeps no history.
   */
  origin: HttpsOrigin,
  /** The issuer's display name. Defaults to the district's name in its directory. */
  issuerName: z.string().trim().min(1).max(200).optional(),
  /**
   * Who requests a learner's CLR (ADR-0009: below the district's self-consent age, the guardian).
   * EducateOS holds no ages, so the district's guardian relationships say who is a minor: one that
   * is active and records that the guardian needs no consent from the student (`not-required`).
   *
   * - `none` (the default, when absent): only a minor's guardian requests one (`guardian.childClr`);
   *   no learner does, so a minor whose guardian is not yet recorded is never served as an adult.
   * - `eligible-learners`: every learner not so recorded requests their own, and a minor's guardian
   *   requests theirs. For a district whose learners are old enough to consent, or that records
   *   every minor's guardian.
   */
  selfService: z.enum(["eligible-learners", "none"]).optional(),
});

/**
 * Which LMS serves the district's course records (ADR-0018 amendment 3): the built-in LMS-lite, or
 * CourseKeep, the district's own LMS Worker, reached over the `COURSEKEEP` service binding.
 */
export const DistrictLmsSettings = z.discriminatedUnion("provider", [
  z.strictObject({ provider: z.literal("lms-lite") }),
  z.strictObject({
    provider: z.literal("coursekeep"),
    /** CourseKeep's origin, such as `https://lms.district.example`: the only audience of the district grants each call carries. */
    url: HttpsOrigin,
  }),
]);
/** Which LMS serves the district's course records. */
export type DistrictLmsSettings = z.infer<typeof DistrictLmsSettings>;

/**
 * The district's organization MCP endpoint: built-in Cloudflare OAuth 2.1 (zero external IdP),
 * first-class Nathan (`NATH-14`/`NATH-15`), or a generic external OAuth authorization server.
 * Absent, `/mcp` and its metadata answer 404.
 */
export const DistrictMcpSettings = z.union([NathanDistrictMcpSettings, ExternalDistrictMcpSettings, BuiltInDistrictMcpSettings]);
/** The district's MCP endpoint settings. */
export type DistrictMcpSettings = z.infer<typeof DistrictMcpSettings>;

/** The district Worker's configuration. */
export const DistrictWorkerConfig = z.strictObject({
  /**
   * The directory the district's object is seeded with the first time it starts: the district
   * itself, and at least the administrators who will import the roster. Once the object holds a
   * directory this is ignored, apart from the district's ID, which must still match it.
   */
  directory: DistrictDirectorySnapshot,
  /** One-time admissions for existing people using the dedicated browser issuer. The installer supplies the approved mailboxes. */
  browserAdmissions: z.array(z.strictObject({ principalId: PrincipalId, email: z.email().max(254) })).max(20)
    .refine(rows => new Set(rows.map(row => row.principalId)).size === rows.length, "duplicate browser principal")
    .refine(rows => new Set(rows.map(row => row.email.toLowerCase())).size === rows.length, "duplicate browser mailbox").optional(),
  /** Optional guarded planner runtime. Default disabled; never browser-configurable. */
  plannerAi: PlannerRuntimePolicy.optional(),
  /** Explicit Workshop mint grants. Absent denies every capability request. */
  workshopPolicy: WorkshopPolicySettings.optional(),
  /**
   * The district's first administrators (SCHO-441), whom the installer named and who are not yet
   * in `directory`. The first verified sign-in carrying one's email creates that principal with
   * that identity and `district-admin`, once (see `BootstrapAdmin` in `@educateos/identity`). An
   * entry whose principal already exists is ignored, so leaving this set after setup is harmless.
   */
  bootstrapAdmins: z.array(BootstrapAdmin).min(1).max(20)
    .refine((admins) => new Set(admins.map((a) => a.principalId)).size === admins.length, "principal IDs repeat")
    .optional(),
  /**
   * Deployment-controlled issuers to add to an existing directory at startup. Existing trust
   * and identity links are preserved; removing this setting does not revoke persisted trust.
   * This does not change Access JWT verification or create identity links.
   */
  additionalTrustedIssuers: z.array(z.url({ protocol: /^https$/ })).min(1).max(100).optional(),
  /**
   * Which system owns each directory record type: `"oneroster"` (the default: the roster owns
   * every type), `"local"` (EducateOS owns every type, for a district with no roster, such as a
   * homeschool co-op, whose administrators build classes through the admin API), or a full
   * `AuthorityMap` for a mixed district.
   */
  authority: AuthoritySetting.optional(),
  /**
   * Clever SSO (SCHO-203): set when the district's Access application signs people in through an
   * OIDC login method for Clever that passes Clever's claims through. Such a sign-in is resolved as
   * the Clever user ID under `issuer` (Clever's own, `https://clever.com`, when absent), which the
   * district must list in `trustedIssuers` and its Clever roster's identity mapping must name. It
   * is deployment configuration, not a configuration revision, so an administrator's session
   * cannot change how people sign in.
   */
  cleverSso: z.strictObject({
    /** Clever's ID of the district. A sign-in from any other Clever district is refused. */
    districtId: z.string().regex(/^[0-9a-f]{24}$/),
    issuer: z.url({ protocol: /^https$/ }).optional(),
  }).optional(),
  /**
   * The service principal a scheduled roster sync acts as (SCHO-203) when it revokes the course
   * grants of people the roster dropped: a `service` principal in the directory with a district-admin
   * grant. Without it the hourly roster sync does not run; an administrator can still run one.
   */
  rosterServicePrincipalId: PrincipalId.optional(),
  /** Classroom DWD connection. The private key is a Worker secret, never configuration. */
  classroom: z.strictObject({
    /** Workspace administrator the roster reads act as. */
    admin: z.email(),
    /** Course selection, schools, term and allowed domains for this district. */
    roster: googleclassroom.ClassroomRosterConfig,
    /** Match the exact scopes delegated by the Workspace administrator. */
    rosterScopes: z.enum(["readonly", "read-write"]).default("readonly"),
  }).optional(),
  /** The district's AI funding pools. Defaults to none, so no AI request is funded. */
  fundingPools: FundingPoolSet.optional(),
  /** The district's monthly cap on its course and personal pools' allocations together. */
  aiMonthlyDistrictCapUsdNano: UsdNano.optional(),
  /** The Cloudflare account the district's AI usage is billed to, for the net cost estimate. */
  cloudflareAccount: CloudflareAccountFacts.optional(),
  /** The district gateway's model catalog. */
  modelCatalog: z.array(GovernedModel).optional(),
  /** Hosts students may save links to as external artifacts. */
  approvedExternalHosts: z.array(z.string().min(1).max(253)).max(100).optional(),
  /** How long course workspaces are kept after their term closes. */
  retention: RetentionPolicy.optional(),
  /**
   * Email (SCHO-189): notification and family digest email, sent through the Worker's own
   * `SEND_EMAIL` Cloudflare Email Service binding in the district's account. Absent, or without the
   * binding, nothing is emailed; in-app notifications work either way.
   */
  email: z.strictObject({
    /** The sender address: on a domain the district has onboarded to Email Service. */
    from: z.email().max(254),
    /** The sender's display name. */
    fromName: z.string().trim().min(1).max(100).regex(/^[^\r\n<>"]+$/, "no line breaks, angle brackets or quotes").optional(),
    /** The district's EducateOS address, linked from every email. */
    appUrl: z.url({ protocol: /^https$/ }).max(2048).optional(),
  }).optional(),
  /**
   * Discussions (SCHO-305): the Hall Monitor tenant, pinned policy profile and cost center student
   * posts are screened under. Hall Monitor is reached at `HALL_MONITOR_URL` with service tokens
   * signed by `HALL_MONITOR_SIGNING_KEY`; if either is missing, every student post is refused as
   * screening-unavailable rather than published unscreened.
   */
  discussionScreening: DiscussionScreeningSettings.optional(),
  /**
   * What happens to a student post when `discussionScreening` is absent: `"hold"` (the default)
   * keeps each for a teacher's approval; `"publish"` is for synthetic demo districts only.
   */
  unscreenedStudentPosts: z.enum(["hold", "publish"]).optional(),
  /**
   * Home learning for families (ADR-0016): set on a community installation, with how it admits
   * newcomers (`open`, `approval` or `invite-only`). Absent (the default), the family and learner
   * routes answer `not-found`. A community also sets `authority: "local"`, and its Access policy
   * must admit the people who may sign up.
   */
  homeLearning: z.strictObject({
    signup: z.enum(["open", "approval", "invite-only"]),
    /** Days a practice session is kept; the hourly job deletes older ones. Unset keeps them until the family deletes them. */
    retentionDays: z.int().min(30).max(3650).optional(),
    /** How families reach whoever runs the installation (an email address or https link), stated in the family notice. */
    contact: z.string().trim().min(3).max(200).optional(),
  }).optional(),
  /**
   * The organization MCP endpoint (SCHO-174 / ADR-0017). Absent (the default), `/mcp` and its
   * metadata are 404. Supports built-in Cloudflare OAuth 2.1, Nathan (`mode: "nathan"`), or a
   * generic external OAuth issuer.
   */
  mcp: DistrictMcpSettings.optional(),
  /**
   * Optional Nathan IdP authentication for `/api` and browser sign-in alongside Cloudflare Access
   * (ADR-0003, ADR-0017).
   */
  nathanAuth: DistrictNathanAuthSettings.optional(),
  /**
   * Optional strictly-narrowing Gatekeeper PDP overlay for school/MCP tool calls (ADR-0017).
   */
  gatekeeperPdp: DistrictGatekeeperPdpSettings.optional(),
  /**
   * Optional GATE-12 hash-chained decision ledger with scheduled Merkle epoch sealing (ADR-0017).
   * Absent (the default), no ledger is kept and the ledger routes answer `not-found`.
   */
  decisionLedger: DistrictDecisionLedgerSettings.optional(),
  /**
   * Optional Attest agent mandate enforcement on `/mcp` tool calls (ADR-0017). Only narrows; has
   * no effect without `mcp`.
   */
  attestMandates: DistrictAttestMandateSettings.optional(),
  /**
   * Comprehensive Learner Record issuance (ADR-0009, ADR-0017). With it and a `CLR_SIGNING_KEY`
   * secret, a student can take a CLR 2.0 credential of their teacher-approved achievements with
   * their archive, signed by the district, and the district publishes its `did:web` document, key
   * set, issuer profile and status list at `origin`. Absent, or without the secret, CLRs are
   * refused as `unavailable` and those paths are 404.
   */
  clr: DistrictClrSettings.optional(),
  /**
   * Demo districts only (SCHO-326): the showcase an administrator may seed and present
   * (`/api/demo/showcase/*`, see showcase.ts). It takes effect only when the Worker's committed
   * `DEMO_SHOWCASE` var names the same showcase, which only the demo deployments' generated configs
   * set, so neither this setting nor that var alone turns it on. Absent (every real district), those
   * routes are 404. Unlike `directory`, it is read on every start.
   */
  demo: z.strictObject({ showcase: z.enum(["northfield"]) }).optional(),
  /**
   * Which LMS serves the district's course records (ADR-0018 amendment 3). Absent or `lms-lite`
   * (the default), the built-in LMS-lite does, as before. `coursekeep` reads them from CourseKeep over the
   * Worker's `COURSEKEEP` service binding, each call under a district grant signed with the built-in
   * MCP issuer's key and verified against its `/.well-known/jwks.json`, so it needs the built-in
   * `mcp`. Without the binding the district stays on LMS-lite.
   */
  lms: DistrictLmsSettings.optional(),
}).refine((config) => config.lms?.provider !== "coursekeep" || (config.mcp !== undefined && config.mcp.mode !== "nathan" && !("issuer" in config.mcp)), {
  message: "CourseKeep grants are signed by the built-in MCP issuer: set mcp to the built-in mode",
  path: ["lms"],
});
/** The district Worker's configuration. */
export type DistrictWorkerConfig = z.infer<typeof DistrictWorkerConfig>;

let cached: { text: string; config: DistrictWorkerConfig } | undefined;

/** Parses `DISTRICT_CONFIG`. The error names invalid fields only, never their values, which may be personal data. */
export function readDistrictWorkerConfig(text: string | undefined): DistrictWorkerConfig {
  if (text === undefined || text === "") throw new Error("DISTRICT_CONFIG is not set");
  if (cached?.text === text) return cached.config;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("DISTRICT_CONFIG is not JSON");
  }
  const parsed = DistrictWorkerConfig.safeParse(json);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "(root)"))].slice(0, 10);
    throw new Error(`DISTRICT_CONFIG is invalid at: ${fields.join(", ")}`);
  }
  cached = { text, config: parsed.data };
  return parsed.data;
}
