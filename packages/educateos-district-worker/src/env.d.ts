// Project-specific Env augmentation for Wrangler's generated types. These are deploy inputs, so none
// is in the config.

declare namespace Cloudflare {
  interface Env {
    /** Optional installer-owned Workers AI binding. No provider API key is needed. */
    PLANNER_AI?: import("./planner-runtime.ts").PlannerModelBinding;
    /** Mandatory existing EducateOsAiCallGuard entrypoint when planner AI is enabled. */
    PLANNER_AI_GUARD?: import("./planner-runtime.ts").PlannerGuardBinding;
    /**
     * The AI call guard's `EducateOsAiUsage` entrypoint, whose ledger holds the Workshop's AI spend
     * for this district. With it, the administrator's AI usage and cost reports include that spend.
     */
    AI_GUARD_USAGE?: import("@educateos/district-app").GuardLedgerReader;
    /** Optional installer binding to the configured Workshop's WorkshopAssessmentReleases entrypoint. */
    WORKSHOP_ASSESSMENT_RELEASES?: import("./district.ts").DistrictSeams["workshopReleases"];
    /** The district's configuration as JSON (see `DistrictWorkerConfig` in config.ts). */
    DISTRICT_CONFIG: string;
    /**
     * The Cloudflare jurisdiction the district's Durable Object is in (ADR-0015, jurisdiction.ts):
     * `us`, set by the installer on a new install. Unset, the object is unpinned, as every district
     * deployed before ADR-0015 is; setting it on such a district would start an empty one.
     */
    DATA_JURISDICTION?: string;
    /** The Access team domain assertions are verified against, as the kernel's `CF_ACCESS_ISS`. */
    CF_ACCESS_ISS?: string;
    /**
     * The audiences of the Access applications whose assertions are accepted, comma-separated: the
     * district's own, and the instance Workshop's when its EducateOS connector forwards sign-ins.
     */
    CF_ACCESS_AUD?: string;
    /**
     * The LTI 1.3 Tool's public https origin, such as `https://district.example.org` (SCHO-177).
     * Unset, the district serves no LTI routes.
     */
    LTI_TOOL_ORIGIN?: string;
    /**
     * `on` runs the district's LTI 1.3 Platform (SCHO-179) beside its Tool, at the same origin,
     * hosting third-party tools. Anything else, or unset, leaves it off; no production
     * configuration sets it yet. It needs `LTI_TOOL_ORIGIN`.
     */
    LTI_PLATFORM?: string;
    /**
     * The district-app bearer token Clever issued for the district (SCHO-203), a Worker secret.
     * Unset, no Clever roster syncs.
     */
    CLEVER_DISTRICT_TOKEN?: string;
    /** JSON key for the district-authorized Classroom DWD service account. */
    GOOGLE_CLASSROOM_SERVICE_ACCOUNT_KEY?: string;
    /**
     * The public school manifest's settings as JSON (`SchoolManifestSettings` in school-manifest.ts,
     * ADR-0014): origin, brand, sign-in methods, features. Unset, the manifest uses its defaults.
     */
    SCHOOL_MANIFEST?: string;
    /**
     * This Worker's version, when the service that deployed it injects one. Typed structurally, as
     * the router types it, since its shape is not ours to guarantee.
     */
    CF_VERSION_METADATA?: { tag?: unknown };
    /**
     * The key device access tokens are MACed with (SCHO-261), a Worker secret of at least 32
     * characters. Unset, device sign-in is off and `/api/m/*` answers 503.
     */
    DEVICE_TOKEN_SECRET?: string;
    /**
     * The AI-enabled demo district the "AI isn't enabled" page at `/ai` links to (ai-disabled.ts), on a
     * district with no Workshop that serves `/ai` itself. Unset, the page has no link.
     */
    AI_DEMO_URL?: string;
    /**
     * A read-only Cloudflare API token (Account Analytics Read, Access: Audit Logs Read, Workers
     * Scripts Read) for `/api/ops/analytics` (SCHO-263), a Worker secret. Unset, that route answers
     * 501 `analytics-not-configured`; nothing else needs it.
     */
    CF_ANALYTICS_TOKEN?: string;
    /** The Cloudflare account the analytics token reads (SCHO-263). */
    CF_ACCOUNT_ID?: string;
    /** The district's Worker names, comma-separated, whose invocations analytics reports (SCHO-263). */
    ANALYTICS_SCRIPTS?: string;
    /** The district's zone tag, for HTTP traffic by status (SCHO-263). Optional. */
    ANALYTICS_ZONE_TAG?: string;
    /**
     * Hall Monitor in the same account, which students' discussion posts are screened at when
     * `DISTRICT_CONFIG.discussionScreening` is set (SCHO-308). Preferred over `HALL_MONITOR_URL`.
     */
    HALL_MONITOR?: Fetcher;
    /**
     * Hall Monitor's https origin, which students' discussion posts are screened at when
     * `DISTRICT_CONFIG.discussionScreening` is set and no `HALL_MONITOR` is bound (SCHO-305).
     */
    HALL_MONITOR_URL?: string;
    /** The private Ed25519 or P-256 JWK Hall Monitor service tokens are signed with, a Worker secret. */
    HALL_MONITOR_SIGNING_KEY?: string;
    /** The issuer Hall Monitor trusts those tokens from. */
    HALL_MONITOR_ISSUER?: string;
    /** Their audience. Defaults to `hall-monitor`. */
    HALL_MONITOR_AUDIENCE?: string;
    /**
     * The release keys marketplace publisher credentials are verified against (SCHO-209), as JSON (a
     * `ReleaseTrust` from `@educateos/releases`, public keys only). Unset, no marketplace listing installs.
     */
    MARKETPLACE_TRUST?: string;
    /**
     * The OCS publishers whose signed course bundles the district's course library imports
     * (SCHO-331), as JSON (a `PublisherTrust` from `@educateos/ocs`: publisher domains with their
     * public keys, and the district's own unsigned domains). Unset, no course bundle imports.
     */
    COURSE_LIBRARY_TRUST?: string;
    /**
     * Demo deployments only (SCHO-326): the showcase this Worker may seed, which
     * `DISTRICT_CONFIG.demo.showcase` must also name. Set by the generated demo and schoolos.gmac.io
     * configs (scripts/production), never by the package's own config or a release.
     */
    DEMO_SHOWCASE?: string;
    /**
     * Demo deployments only (SCHO-326): the bearer token of the demo operator's seed routes
     * (`/api/demo/operator/*`, demo-operator.ts), a Worker secret of at least 32 characters. Unset,
     * shorter, or on a Worker without `DEMO_SHOWCASE`, those routes are 404. Set only while seeding.
     */
    DEMO_OPERATOR_TOKEN?: string;
    /**
     * Point-in-time recovery (SCHO-373): the bearer token of the recovery routes
     * (`/api/recovery/*`, recovery.ts), a Worker secret of at least 32 characters, required together
     * with an Access sign-in. Unset or shorter, those routes are 404. Set only for the length of a
     * recovery (docs/educateos/runbooks/backup-and-restore.md), then deleted.
     */
    RECOVERY_TOKEN?: string;
    /**
     * Product analytics (SCHO-350): the analytics service this district's pages may send usage
     * events to, as JSON (`ProductAnalyticsDeployment` from `@educateos/district-app`: an https
     * `host` origin and a `project`). Set only by the generated demo district and Northfield (schoolos.gmac.io)
     * configs (scripts/production),
     * never by a customer district until its legal review is done (DATFLR-3). Unset, analytics stays
     * off; set, a district administrator must still turn it on.
     */
    PRODUCT_ANALYTICS?: string;
    /** The canonical product origin and confidential client for this district's dedicated browser issuer. */
    DISTRICT_BROWSER_ORIGIN?: string;
    NATHAN_CLIENT_ID?: string;
    NATHAN_CLIENT_SECRET?: string;
    NATHAN_AUTH?: import("./district-browser.ts").DistrictBrowserOptions["auth"];
    NATHAN_ACCESS?: import("./district-browser.ts").DistrictBrowserOptions["access"];
    NATHAN_PROVISION?: import("./district-browser.ts").DistrictBrowserOptions["provision"];
    ASSETS?: Fetcher;
    /**
     * Optional service binding to CourseKeep, the district's own LMS Worker (ADR-0018 amendment 3). Its
     * course records are read through it only where `DISTRICT_CONFIG.lms` chooses `coursekeep`.
     */
    COURSEKEEP?: import("@educateos/district-app").CourseKeepService;
    /** Optional same-account service binding to Nathan's `NathanVerifier` entrypoint (NATH-14, ADR-0017). */
    NATHAN?: import("@educateos/external-mcp/nathan-auth").NathanMcpBinding;
    /**
     * The district's active Comprehensive Learner Record issuing key (ADR-0009 K1), a Worker
     * secret: a private Ed25519 JWK (`kty`, `crv`, `x`, `d`) with its `kid`. It needs
     * `DISTRICT_CONFIG.clr`; unset, the district issues no CLR.
     */
    CLR_SIGNING_KEY?: string;
    /**
     * The public Ed25519 JWKs (each with its `kid`, and `revoked: true` for a compromised key) of
     * the issuing keys the district rotated away from, as a JSON array, so credentials they signed
     * still verify. Never a private key.
     */
    CLR_RETIRED_KEYS?: string;
    /** Optional same-account service binding to the district's Gatekeeper PDP Worker (ADR-0017). */
    GATEKEEPER?: Fetcher;
    /** Optional same-account service binding sealed decision roots are anchored through (ATTE-19, ADR-0017). */
    DECISION_ANCHOR?: Fetcher;
    /** Optional bearer secret sent with each decision root anchor post (`DISTRICT_CONFIG.decisionLedger.anchor`, ADR-0017). */
    DECISION_ANCHOR_TOKEN?: string;
  }
}
