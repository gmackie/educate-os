import { plannerRuntimeLifecycle } from "./planner-runtime-lifecycle.ts";
// One district, composed over its Durable Object's storage: the district application and its school
// tools. This module imports nothing Workers-only, so it is type-checked on the web-standard surface
// with the rest of the EducateOS libraries it composes (ADR-0009); `district-object.ts` is the
// Durable Object shell around it.
import { createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
import { createSchoolMcpApi, DPOP_SIGNING_ALGORITHMS, toolScopeCheck, type McpAuthenticator, type McpTokenPresentation } from "@educateos/external-mcp";
import { describeMcpCatalog, lmsSchoolToolDescriptors, productOf, type LmsToolDescriptor } from "@educateos/external-mcp/lms-tools";
import {
  NATHAN_DEFAULT_MCP_SCOPES,
  NathanMcpAuthority,
  type NathanMcpBinding,
} from "@educateos/external-mcp/nathan-auth";
import {
  BUILTIN_OAUTH_AUTHORIZE_PATH,
  BUILTIN_OAUTH_BYPASS_PATHS,
  createBuiltInMcpOAuth,
  districtSigningKey,
  DurableObjectMcpOAuthStorage,
  type DistrictOAuthSigningKey,
} from "@educateos/external-mcp/oauth-server";
import { DelegatedResourceAuthority } from "@educateos/external-mcp/resource-auth";
import { AcademicDirectory } from "@educateos/academics";
import { checkDirectoryIntegrity, DistrictDirectorySnapshot, EducateOsError, PrincipalId, type VerifiedIdentity } from "@educateos/contracts";
import { createLogger } from "@gadgets/observability/logger";
import type { ImportFetch } from "@educateos/content-studio";
import {
  AccessSignIn,
  bootstrapAdminLink,
  CLEVER_ISSUER,
  createAccessSignInResolver,
  identityFromAccessPayload,
  createDirectoryPrincipalResolver,
  matchEmailKeyedUsers,
  type AccessSignInResolution,
  type EmailKeyedUserMatch,
} from "@educateos/identity";
import {
  AttestMandateGate,
  createGatekeeperHttpOverlay,
  SchoolToolRunner,
  staticMandateTrust,
  type ExternalPolicyOverlay,
} from "@educateos/policy";
import { decisionRootAnchor, districtDecisionLedger, type DistrictDecisionLedger } from "./decision-ledger.ts";
import { analyticsSettings, authorityFor, classroomCourseOf, cloudflareAnalytics, createDistrictApp, districtGrants, PublisherTrust, readProductAnalyticsDeployment, type CourseKeepService, type ClassroomGradeSource, type DistrictApp, type DistrictAppOptions, type RosterSourceFactory } from "@educateos/district-app";
import { clever, googleclassroom } from "@educateos/integrations";
import { durableDistrictStores, type DistrictSqlStorage } from "@educateos/district-app/durable-stores";
import { createSchoolToolService, type SchoolToolService } from "@educateos/gatekeeper";
import { accessAudiences, accessRequestVerifier } from "./access.ts";
import { browserSessionToken } from "./browser-auth.ts";
import { districtBrowser, type DistrictBrowserOptions } from "./district-browser.ts";
import { composeRequestVerifiers, nathanRequestVerifier } from "./nathan.ts";
import { readDistrictWorkerConfig, type DistrictWorkerConfig } from "./config.ts";
import { ReleaseTrust } from "@educateos/releases";
// Communication (SCHO-189)
import { cloudflareEmailSender, type SendEmailBinding } from "./mail.ts";
import { accountOwnerTickets, type AccountOwnerTicket } from "./account-owner.ts";

/** A connector's vendor ID, as the Workshop names it from its `GATEKEEPER_*` binding. */
const CONNECTOR_ID = /^[a-z0-9_-]{1,64}$/;
import type { DiscussionScreening, DiscussionScreeningSettings } from "@educateos/discussions";
// LTI 1.3 Tool (SCHO-177)
import { startDistrictLti, type DistrictLti, type DistrictLtiOptions } from "./lti.ts";
import { ltiPlatformEnabled } from "./lti-platform.ts";
import { platformToolPolicySources, TableGradeRouteStore, TablePlatformAgsStore, TablePlatformToolStore } from "@educateos/lti-district";
import { DurableObjectRecordTable } from "@educateos/lti-district/durable-object";
// Demo showcase (SCHO-326)
import { showcaseEnabled, startDistrictShowcase, withShowcaseReadings, type DistrictShowcase, type ShowcaseEvent } from "./showcase.ts";
import { demoOperatorEnabled, startDemoOperator, type DemoOperator, type DemoOperatorEvent } from "./demo-operator.ts";
// Comprehensive Learner Record (ADR-0009)
import { startDistrictClr, type DistrictClrService } from "./clr.ts";

/** The district application and its school tools. */
export interface District {
  /** The application: the `/api` surface and the AI call guard's read model. */
  app: DistrictApp;
  /** The school tools the EducateOS gatekeeper reaches. */
  tools: SchoolToolService;
  /** The district's LTI 1.3 Tool, when the deployment names its origin (SCHO-177). */
  lti: DistrictLti | undefined;
  /** Who a Workshop sign-in is, for the Workshop's `PRINCIPAL_RESOLVER` (SCHO-259). */
  principals: DistrictPrincipals;
  /** The product-owned browser sign-in and its active district sessions, on opted-in installations. */
  browser?: ReturnType<typeof districtBrowser>;
  /** The organization MCP endpoint and its RFC 9728 metadata, when `DISTRICT_CONFIG.mcp` turns it on (SCHO-174). */
  mcp: { fetch(request: Request): Promise<Response> } | undefined;
  /** The demo showcase's administrators' routes, on a demo district only (SCHO-326, see showcase.ts). */
  showcase: DistrictShowcase | undefined;
  /** The demo operator's token-authenticated seed routes, on a demo district with `DEMO_OPERATOR_TOKEN` only (SCHO-326, see demo-operator.ts). */
  demoOperator: DemoOperator | undefined;
  /** The decision ledger's scheduled sealing, when `DISTRICT_CONFIG.decisionLedger` turns the ledger on (ADR-0017). */
  decisionLedger: DistrictDecisionLedger | undefined;
  /** The Comprehensive Learner Record issuer's public documents, when the district configures one (ADR-0009, see clr.ts). */
  clr: DistrictClrService | undefined;
}

/** The paths the organization MCP endpoint and its built-in OAuth 2.1 server answer. */
export const MCP_PATHS: readonly string[] = [
  "/mcp",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  ...BUILTIN_OAUTH_BYPASS_PATHS,
  BUILTIN_OAUTH_AUTHORIZE_PATH,
];

/** The scope every MCP access token must carry. It opens the transport; the delegation and policy decide the rest. */
export const MCP_SCOPE = "mcp:tools";

/**
 * The Workshop's principal resolver seam over the district directory as it stands (SCHO-259), so
 * the Workshop on the district's origin names each person exactly as the district does: by their
 * Access identity's link, never by email.
 */
export interface DistrictPrincipals {
  /**
   * The principal a verified Access sign-in (`issuer`, `subject`, and `email`, which is ignored) is
   * linked to, or `unauthenticated`: the school has not set this person up. Rejects only when the
   * directory cannot answer (it fails its integrity checks).
   */
  resolveAccessSignIn(signIn: unknown): Promise<AccessSignInResolution>;
  /** Matches the Workshop's email-keyed users to the district's people, for its one-time migration. */
  matchEmailKeyedUsers(users: unknown): Promise<EmailKeyedUserMatch[]>;
  /**
   * Whether a principal the seam resolved is still an active person of this district, read from
   * the live directory (SCHO-309). A malformed or unknown ID is `inactive`. Rejects only when the
   * directory cannot answer (it fails its integrity checks).
   */
  principalStanding(principalId: unknown): Promise<{ outcome: "active" | "inactive" }>;
  /**
   * A single-use ticket naming an active principal the owner of one new account of connector
   * `vendorId` (`account-owner.ts`), for the Workshop kernel to pass to that connector; `refused`
   * for a principal not in standing, or a malformed vendor ID. Rejects only when the directory
   * cannot answer.
   */
  issueAccountOwnerTicket(principalId: unknown, vendorId: unknown): Promise<AccountOwnerTicket>;
}

/** The Worker's settings a district starts from: its vars, as text. */
export interface DistrictSettings {
  /** `DISTRICT_CONFIG`, the district's configuration as JSON. */
  config: string | undefined;
  /** `CF_ACCESS_ISS`, the Access team domain. */
  accessIssuer: string | undefined;
  /** `CF_ACCESS_AUD`, the audiences of the Access applications it accepts, comma-separated (see `accessAudiences`). */
  accessAudiences: string | undefined;
  /** `LTI_TOOL_ORIGIN`, the LTI Tool's public https origin. Without it the district serves no LTI routes. */
  ltiToolOrigin?: string | undefined;
  /** `LTI_PLATFORM`: `on` runs the LTI Platform beside the Tool (SCHO-179); anything else, or unset, does not. */
  ltiPlatform?: string | undefined;
  /** `CLEVER_DISTRICT_TOKEN`, the district-app token Clever issued for the district (SCHO-203). Without it no Clever roster syncs. */
  cleverDistrictToken?: string | undefined;
  /** `GOOGLE_CLASSROOM_SERVICE_ACCOUNT_KEY`, a JSON service-account key with district-authorized DWD. */
  classroomServiceAccountKey?: string | undefined;
  /** `DEVICE_TOKEN_SECRET`, the key device access tokens are MACed with (SCHO-261). Without it no device signs in. */
  deviceTokenSecret?: string | undefined;
  /** `DECISION_ANCHOR_TOKEN`, the bearer secret sealed decision roots are anchored with (ADR-0017), when `decisionLedger.anchor` is set. */
  decisionAnchorToken?: string | undefined;
  // Operations (SCHO-263)
  /** `CF_ANALYTICS_TOKEN`, the read-only Cloudflare token `/api/ops/analytics` reads with. Without it analytics is 501. */
  analyticsToken?: string | undefined;
  /** `CF_ACCOUNT_ID`, the account the analytics token reads. */
  analyticsAccountId?: string | undefined;
  /** `ANALYTICS_SCRIPTS`, the district's Worker names, comma-separated. */
  analyticsScripts?: string | undefined;
  /** `ANALYTICS_ZONE_TAG`, the district's zone. Optional. */
  analyticsZoneTag?: string | undefined;
  /** The release the district runs: `SCHOOL_MANIFEST`'s `release`, else the Worker's version tag. */
  releaseVersion?: string | undefined;
  // Marketplace (SCHO-209)
  /** `MARKETPLACE_TRUST`, the release keys marketplace listings are verified against, as JSON. Without it none installs. */
  marketplaceTrust?: string | undefined;
  // Course library (SCHO-331)
  /** `COURSE_LIBRARY_TRUST`, the OCS publishers whose signed course bundles the library imports, as JSON. Without it none imports. */
  courseLibraryTrust?: string | undefined;
  // Demo showcase (SCHO-326)
  /** `DEMO_SHOWCASE`, the showcase a demo deployment may seed; `DISTRICT_CONFIG.demo` must name it too. */
  demoShowcase?: string | undefined;
  /** `DEMO_OPERATOR_TOKEN`, the bearer token of the demo operator's seed routes, a Worker secret. */
  demoOperatorToken?: string | undefined;
  // Product analytics (SCHO-350)
  /** `PRODUCT_ANALYTICS`, the analytics service the district's pages may send usage events to, as JSON. Without it analytics stays off. */
  productAnalytics?: string | undefined;
  // Comprehensive Learner Record (ADR-0009)
  /** `CLR_SIGNING_KEY`, the active private Ed25519 issuing JWK. Without it, or `DISTRICT_CONFIG.clr`, no CLR is issued. */
  clrSigningKey?: string | undefined;
  /** `CLR_RETIRED_KEYS`, the public JWKs of rotated issuing keys, as a JSON array. */
  clrRetiredKeys?: string | undefined;
}

/** What a district reaches outside its storage. */
export interface DistrictSeams {
  /** Dedicated Nathan bindings for a product-owned browser session. */
  browser?: DistrictBrowserOptions;
  /** Installer-owned model and mandatory screening bindings. */
  plannerRuntime?: (policy: () => DistrictWorkerConfig["plannerAi"], table: DurableObjectRecordTable, subject: { districtId: DistrictWorkerConfig["directory"]["district"]["id"]; lifecycle: ReturnType<typeof durableDistrictStores>["studentLearningLifecycle"] }) => DistrictAppOptions["plannerAi"];
  /** Installer-provided release verification binding; no caller-supplied URL or publisher. */
  workshopReleases?: NonNullable<Parameters<typeof createDistrictApp>[0]["workshopReleases"]>;
  /** The AI call guard's ledger reports (`AI_GUARD_USAGE`), for the administrator's AI usage and cost. */
  guardLedger?: DistrictAppOptions["guardLedger"];
  /** CourseKeep's entrypoint (`COURSEKEEP`), which `DISTRICT_CONFIG.lms` may choose to serve the course records (ADR-0018). */
  coursekeep?: CourseKeepService;
  /** The fetch the Content Studio imports URLs with, after its own URL checks. */
  importFetch: ImportFetch;
  /** The keys Access assertions are verified with. Defaults to the team's published certs. */
  accessKeys?: JWTVerifyGetKey;
  /** The keys MCP access tokens are verified with (SCHO-174). Defaults to the configured `mcp.jwksUri`. */
  mcpKeys?: JWTVerifyGetKey;
  /** Optional keys Nathan browser/API tokens are verified with (ADR-0017). Defaults to `nathanAuth.jwksUri`. */
  nathanKeys?: JWTVerifyGetKey;
  /** Optional same-account `NathanVerifier` service binding (NATH-14, ADR-0017). */
  nathanBinding?: NathanMcpBinding;
  /** Optional fetch for Nathan HTTP `/mcp-oauth/grant` checks (defaults to global fetch). */
  nathanFetch?: typeof fetch;
  /** Optional strictly-narrowing Gatekeeper PDP overlay override (or derived from `DISTRICT_CONFIG.gatekeeperPdp`). */
  gatekeeperOverlay?: ExternalPolicyOverlay;
  /** Optional fetch for Gatekeeper PDP HTTP calls (e.g. a same-account `GATEKEEPER` service binding). */
  gatekeeperFetch?: typeof fetch;
  /** Optional fetch sealed decision roots are anchored with (e.g. a same-account `DECISION_ANCHOR` service binding). */
  decisionAnchorFetch?: typeof fetch;
  /** The Worker's Cloudflare Email Service binding (`SEND_EMAIL`), if it has one (SCHO-189). */
  sendEmail?: SendEmailBinding;
  /** Told the ID of a configuration revision policy cannot read and passes over (SCHO-232), to log it. */
  onUnreadableConfigRevision?: (revisionId: string) => void;
  /** Told the counts and size of each district export (SCHO-364), to log them. */
  onDistrictExported?: DistrictAppOptions["onDistrictExported"];
  /** Told the item count, withheld count and size of each student archive (SCHO-371), to log them. */
  onStudentArchiveExported?: DistrictAppOptions["onStudentArchiveExported"];
  /** The fetch LTI platform calls go through (SCHO-177). Defaults to the global fetch. */
  platformFetch?: typeof fetch;
  /** The fetch roster syncs reach their provider with (SCHO-203). Defaults to the global fetch. */
  rosterFetch?: typeof fetch;
  /** The fetch the analytics proxy reaches Cloudflare's API with (SCHO-263). Defaults to the global fetch. */
  analyticsFetch?: (request: Request) => Promise<Response>;
  /**
   * The Hall Monitor client students' discussion posts are screened with under the configured
   * settings (SCHO-305), built by the Worker from its `HALL_MONITOR_*` inputs. Without it, a
   * district that configures screening refuses every student post as screening-unavailable.
   */
  discussionHallMonitor?: (settings: DiscussionScreeningSettings) => DiscussionScreening["hallMonitor"];
  /** Told why a Classroom grade read was unavailable (SCHO-403), to log it. */
  onClassroomGradesUnavailable?: DistrictAppOptions["onClassroomGradesUnavailable"];
  /** Told what each demo showcase route did (SCHO-326), to log it. */
  onShowcaseEvent?: (event: ShowcaseEvent) => void;
  /** Told what each demo operator route did (SCHO-326), to log it. */
  onDemoOperatorEvent?: (event: DemoOperatorEvent) => void;
}

/** The Hall Monitor of a district that configures screening but cannot reach it: it refuses every post. */
const UNREACHABLE_HALL_MONITOR: DiscussionScreening["hallMonitor"] = {
  evaluate: async () => {
    throw new Error("Hall Monitor is not configured for discussion screening");
  },
};

/**
 * Parses `MARKETPLACE_TRUST` (SCHO-209): a `ReleaseTrust` of public keys only. Unset or empty means
 * the district installs no marketplace listings; anything else malformed fails the start, so a
 * misconfigured pin is never mistaken for none. The error never quotes the value.
 */
export function readMarketplaceTrust(text: string | undefined): ReleaseTrust | undefined {
  if (text === undefined || text === "") return undefined;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("MARKETPLACE_TRUST is not JSON");
  }
  const parsed = ReleaseTrust.safeParse(json);
  if (!parsed.success) throw new Error("MARKETPLACE_TRUST is not a release trust");
  return parsed.data;
}

/**
 * Parses `COURSE_LIBRARY_TRUST` (SCHO-331): a `PublisherTrust` of OCS publisher domains and their
 * public keys. Unset or empty means the district imports no course bundles; anything else malformed
 * fails the start, so a misconfigured pin is never mistaken for none. The error never quotes the value.
 */
export function readCourseLibraryTrust(text: string | undefined): PublisherTrust | undefined {
  if (text === undefined || text === "") return undefined;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("COURSE_LIBRARY_TRUST is not JSON");
  }
  const parsed = PublisherTrust.safeParse(json);
  if (!parsed.success) throw new Error("COURSE_LIBRARY_TRUST is not a publisher trust");
  return parsed.data;
}

function withClassroomGrades(
  source: ClassroomGradeSource | undefined,
  onUnavailable: DistrictAppOptions["onClassroomGradesUnavailable"],
): Pick<DistrictAppOptions, "classroomGrades" | "onClassroomGradesUnavailable"> {
  if (source === undefined) return {};
  return { classroomGrades: source, ...(onUnavailable === undefined ? {} : { onClassroomGradesUnavailable: onUnavailable }) };
}

/** The LTI Tool's Classroom grade passback (SCHO-428), when the district has a Classroom writer. */
function withClassroomPassback(
  provider: googleclassroom.GoogleClassroomProvider | undefined,
  stores: Parameters<typeof classroomCourseOf>[0],
): Pick<DistrictLtiOptions, "classroom"> {
  if (provider === undefined) return {};
  return { classroom: { provider, courseOf: (offeringId) => classroomCourseOf(stores, offeringId) } };
}

/** The district ID `DISTRICT_CONFIG` names, which its Durable Object is named by. */
export function configuredDistrictId(config: string | undefined): string {
  return readDistrictWorkerConfig(config).directory.district.id;
}

/**
 * Builds a Clever or Classroom roster source using deployment credentials. Other providers
 * return an explicit unavailable reason; credentials never come from configuration revisions.
 */
export function workerRosterSource(
  token: string | undefined,
  rosterFetch: typeof fetch,
  classroom?: { config: NonNullable<DistrictWorkerConfig["classroom"]>; key: string | undefined },
): RosterSourceFactory {
  return (rostering) => {
    if (rostering.provider === "google-classroom") {
      if (classroom === undefined) return { reason: "no Classroom connection is configured" };
      if (!classroom.key) return { reason: "no GOOGLE_CLASSROOM_SERVICE_ACCOUNT_KEY secret is set" };
      const tokens = googleclassroom.serviceAccountTokens({
        key: classroom.key,
        scopes: classroom.config.rosterScopes === "read-write"
          ? googleclassroom.CLASSROOM_ROSTER_SCOPES_READ_WRITE
          : googleclassroom.CLASSROOM_ROSTER_SCOPES,
        fetch: rosterFetch,
      });
      return { source: googleclassroom.classroomRosterSource(new googleclassroom.GoogleClassroomClient({
        tokens, admin: classroom.config.admin, fetch: rosterFetch,
      }), classroom.config.roster) };
    }
    if (rostering.provider !== "clever") return { reason: `the district Worker has no roster source for ${rostering.provider}` };
    if (rostering.clever === undefined) return { reason: "the roster names no Clever district" };
    if (token === undefined || token === "") return { reason: "no CLEVER_DISTRICT_TOKEN secret is set" };
    return { source: clever.cleverRosterSource(new clever.CleverDataClient({ connection: rostering.clever, token, fetch: rosterFetch })) };
  };
}

/**
 * The live, read-only Classroom grade reads behind the "From Google Classroom" panel (SCHO-403),
 * when the deployment has a Classroom connection and its key; otherwise `undefined`, and the
 * panel's routes answer `not-connected`. Tokens ask for the roster reads plus reading coursework
 * and submissions, in the `.readonly` or read-write form the domain delegated (`rosterScopes`).
 * Requests are short and retried once, so a page load never waits long on Classroom.
 */
export function workerClassroomGrades(
  classroom: { config: NonNullable<DistrictWorkerConfig["classroom"]>; key: string | undefined } | undefined,
  classroomFetch: typeof fetch,
): ClassroomGradeSource | undefined {
  if (classroom === undefined || !classroom.key) return undefined;
  const tokens = googleclassroom.serviceAccountTokens({
    key: classroom.key,
    scopes: classroom.config.rosterScopes === "read-write"
      ? googleclassroom.CLASSROOM_GRADE_READ_SCOPES_READ_WRITE
      : googleclassroom.CLASSROOM_GRADE_READ_SCOPES,
    fetch: classroomFetch,
    retry: CLASSROOM_GRADE_RETRY,
  });
  return new googleclassroom.ClassroomGradeReader(new googleclassroom.GoogleClassroomClient({
    tokens,
    admin: classroom.config.admin,
    fetch: classroomFetch,
    retry: CLASSROOM_GRADE_RETRY,
    limits: { maxResponseBytes: 4 * 1024 * 1024, maxListItems: 10_000, requestTimeoutMs: 8_000 },
  }));
}

/**
 * Publishing approved grades to Google Classroom (SCHO-428), when the deployment has a Classroom
 * connection and its key; otherwise `undefined`, and no offering can be routed to Classroom. Each
 * write acts as the course's owner, with the delegated roster scopes plus
 * `classroom.coursework.students`: the read-write roster scopes for a read-write domain, the
 * read-only ones otherwise (that domain must then delegate `coursework.students` too, or writes are
 * refused). The provider never retries a create, and only coursework this project created is graded.
 */
export function workerClassroomWriter(
  classroom: { config: NonNullable<DistrictWorkerConfig["classroom"]>; key: string | undefined } | undefined,
  classroomFetch: typeof fetch,
): googleclassroom.GoogleClassroomProvider | undefined {
  if (classroom === undefined || !classroom.key) return undefined;
  const tokens = googleclassroom.serviceAccountTokens({
    key: classroom.key,
    scopes: classroom.config.rosterScopes === "read-write"
      ? googleclassroom.CLASSROOM_GRADE_READ_SCOPES_READ_WRITE
      : googleclassroom.CLASSROOM_GRADE_SCOPES,
    fetch: classroomFetch,
    retry: CLASSROOM_WRITE_RETRY,
  });
  return new googleclassroom.GoogleClassroomProvider(new googleclassroom.GoogleClassroomClient({
    tokens,
    admin: classroom.config.admin,
    fetch: classroomFetch,
    retry: CLASSROOM_WRITE_RETRY,
    limits: { maxResponseBytes: 4 * 1024 * 1024, maxListItems: 10_000, requestTimeoutMs: 15_000 },
  }));
}

/** An administrator or teacher is waiting, but a grade is worth one more try than a page view. */
const CLASSROOM_WRITE_RETRY = { maxAttempts: 3, baseDelayMs: 250, maxDelayMs: 2_000, maxRetryAfterMs: 5_000 };

/** Two attempts, a short wait, and no long `Retry-After`: a page is waiting. */
const CLASSROOM_GRADE_RETRY = { maxAttempts: 2, baseDelayMs: 250, maxDelayMs: 1_000, maxRetryAfterMs: 2_000 };

const logger = createLogger<{ principalId: string }>({ component: "educateos.district.bootstrap-admin" });

/**
 * Starts the district in `storage`: its stores (the directory seeded from the configuration on
 * first start), the application over them, and the directory's operations as school tools,
 * decided by the application's engine with writes queued in the same storage. Both the `/api`
 * surface and the gatekeeper's `authenticate` sign in through Cloudflare Access and resolve the
 * identity through the directory as it stands, so they cannot disagree about who a caller is.
 */
export async function startDistrict(storage: DistrictSqlStorage, settings: DistrictSettings, seams: DistrictSeams): Promise<District> {
  const config = readDistrictWorkerConfig(settings.config);
  const runtimeTable = new DurableObjectRecordTable(storage);
  // The decision ledger (ADR-0017) is opt-in: each leaf commits the release it was decided under.
  const stores = durableDistrictStores(storage, config.directory, plannerRuntimeLifecycle(runtimeTable), config.decisionLedger === undefined ? {} : {
    decisionLedger: { releaseId: settings.releaseVersion ?? null },
  });
  if (config.additionalTrustedIssuers !== undefined) {
    const { snapshot, version } = await stores.directory.load();
    const trustedIssuers = [...new Set([...snapshot.district.trustedIssuers, ...config.additionalTrustedIssuers])];
    if (JSON.stringify(snapshot.district.trustedIssuers) !== JSON.stringify(trustedIssuers)) {
      const next = DistrictDirectorySnapshot.parse({ ...snapshot, district: { ...snapshot.district, trustedIssuers } });
      if (checkDirectoryIntegrity(next).length > 0) {
        throw new Error("Deployment issuer trust would invalidate existing district identity links.");
      }
      await stores.directory.commit(next, version);
    }
  }
  // The district's first administrators are linked on their first sign-in (SCHO-441), on every
  // path a sign-in arrives by: the district's own requests and the Workshop's resolver seam.
  const bootstrapAdmins = config.bootstrapAdmins ?? [];
  const bootstrapSignIn = async (identity: VerifiedIdentity, email: string | undefined): Promise<void> => {
    if (bootstrapAdmins.length === 0 || email === undefined) return;
    const { snapshot, version } = await stores.directory.load();
    const linked = bootstrapAdminLink(snapshot, { identity, email, bootstrapAdmins });
    if (linked === undefined) return;
    try {
      await stores.directory.commit(linked.directory, version);
      logger.info("linked a bootstrap administrator on first sign-in", { event: "district.bootstrap-admin.linked", principalId: linked.principalId });
    } catch (error) {
      // A concurrent change moved the directory: the next sign-in tries again against it.
      logger.warn("could not link a bootstrap administrator", { event: "district.bootstrap-admin.failed", principalId: linked.principalId, error });
    }
  };
  const audiences = accessAudiences(settings.accessAudiences);
  const accessVerifier = settings.accessIssuer && audiences.length > 0
    ? accessRequestVerifier({
      issuer: settings.accessIssuer,
      audiences,
      ...(seams.accessKeys === undefined ? {} : { keys: seams.accessKeys }),
      ...(config.cleverSso === undefined ? {} : { clever: config.cleverSso }),
      onVerified: bootstrapSignIn,
    })
    : undefined;
  const nathanVerifier = config.nathanAuth === undefined
    ? undefined
    : nathanRequestVerifier({
      issuer: config.nathanAuth.issuer ?? `${config.nathanAuth.nathanOrigin}/api/auth`,
      jwksUri: config.nathanAuth.jwksUri ?? `${config.nathanAuth.issuer ?? `${config.nathanAuth.nathanOrigin}/api/auth`}/jwks`,
      audiences: config.nathanAuth.audiences,
      ...(config.nathanAuth.algorithms === undefined ? {} : { algorithms: config.nathanAuth.algorithms }),
      ...(seams.nathanKeys === undefined ? {} : { keys: seams.nathanKeys }),
      onVerified: bootstrapSignIn,
    });
  const browser = seams.browser && districtBrowser(seams.browser, stores.directory, storage, config.browserAdmissions ?? []);
  if (accessVerifier === undefined && nathanVerifier === undefined && browser === undefined) {
    throw new Error("Cloudflare Access issuer and audience must both be configured (or configure DISTRICT_CONFIG.nathanAuth).");
  }
  const verifyAssertion = composeRequestVerifiers(accessVerifier, nathanVerifier);
  const verifyRequest = (request: Request) => browser && browserSessionToken(request)
    ? browser.verify(request) : verifyAssertion(request);
  const authority = authorityFor(config.authority);
  const marketplaceTrust = readMarketplaceTrust(settings.marketplaceTrust);
  const courseLibraryTrust = readCourseLibraryTrust(settings.courseLibraryTrust);
  const productAnalytics = readProductAnalyticsDeployment(settings.productAnalytics);
  const analytics = analyticsSettings({
    CF_ANALYTICS_TOKEN: settings.analyticsToken,
    CF_ACCOUNT_ID: settings.analyticsAccountId,
    ANALYTICS_SCRIPTS: settings.analyticsScripts,
    ANALYTICS_ZONE_TAG: settings.analyticsZoneTag,
  });
  // The LTI Platform (SCHO-179): its registered tools are subjects of the district's policy engine
  // on the `lti-service` channel, with the authority their deployments give them (NRPS rosters, AGS
  // line items, results and scores).
  const ltiPlatform = settings.ltiToolOrigin !== undefined && settings.ltiToolOrigin !== "" && ltiPlatformEnabled(settings.ltiPlatform);
  // Demo showcase (SCHO-326): on only where the configuration and the deployment both name it.
  const showcase = showcaseEnabled(config.demo, settings.demoShowcase);
  const clr = await startDistrictClr(storage, {
    config: config.clr,
    districtName: (await stores.directory.load()).snapshot.district.name,
    signingKey: settings.clrSigningKey,
    retiredKeys: settings.clrRetiredKeys,
  });
  // One signing key for the built-in OAuth server's tokens and the district's CourseKeep grants.
  const oauthStorage = new DurableObjectMcpOAuthStorage(storage);
  const signingKey = districtSigningKey(oauthStorage);
  const app = await createDistrictApp({
    stores,
    verifyRequest,
    ...coursekeepFor(config, seams.coursekeep, signingKey),
    // The offerings' grade routes live in the LTI tables, on this same storage (ADR-0018).
    gradeRoutes: new TableGradeRouteStore(runtimeTable),
    plannerAi: seams.plannerRuntime?.(() => readDistrictWorkerConfig(settings.config).plannerAi, runtimeTable, { districtId: config.directory.district.id, lifecycle: stores.studentLearningLifecycle }),
    // IT review (SCHO-376): how sign-ins are verified, for the console's read-only settings. The
    // audience tags themselves are not passed, only how many there are.
    signIn: seams.browser ? { verifier: "nathan-browser", issuer: seams.browser.origin + "/api/auth" } : {
      verifier: "cloudflare-access",
      teamDomain: settings.accessIssuer ?? config.nathanAuth?.issuer ?? config.nathanAuth?.nathanOrigin ?? "",
      applications: audiences.length,
      ...(config.cleverSso === undefined ? {} : { cleverDistrictId: config.cleverSso.districtId }),
    },
    ...(ltiPlatform
      ? { policySources: platformToolPolicySources(new TablePlatformToolStore(new DurableObjectRecordTable(storage)), new TablePlatformAgsStore(new DurableObjectRecordTable(storage))) }
      : {}),
    ...(seams.workshopReleases === undefined ? {} : { workshopReleases: seams.workshopReleases }),
    ...(seams.guardLedger === undefined ? {} : { guardLedger: seams.guardLedger }),
    importFetch: showcase === undefined ? seams.importFetch : withShowcaseReadings(seams.importFetch),
    ...(seams.onUnreadableConfigRevision === undefined ? {} : { onUnreadableConfigRevision: seams.onUnreadableConfigRevision }),
    ...(seams.onDistrictExported === undefined ? {} : { onDistrictExported: seams.onDistrictExported }),
    ...(seams.onStudentArchiveExported === undefined ? {} : { onStudentArchiveExported: seams.onStudentArchiveExported }),
    ...(clr === undefined ? {} : { clr }),
    authority,
    // Scheduled roster sync (SCHO-203)
    rosterSource: workerRosterSource(settings.cleverDistrictToken, seams.rosterFetch ?? ((input, init) => fetch(input, init)),
      config.classroom === undefined ? undefined : { config: config.classroom, key: settings.classroomServiceAccountKey }),
    // From Google Classroom (SCHO-403): over the same connection and fetch as the roster.
    ...withClassroomGrades(workerClassroomGrades(
      config.classroom === undefined ? undefined : { config: config.classroom, key: settings.classroomServiceAccountKey },
      seams.rosterFetch ?? ((input, init) => fetch(input, init)),
    ), seams.onClassroomGradesUnavailable),
    ...(config.rosterServicePrincipalId === undefined ? {} : { rosterServicePrincipalId: config.rosterServicePrincipalId }),
    ...(config.fundingPools === undefined ? {} : { fundingPools: config.fundingPools }),
    ...(config.aiMonthlyDistrictCapUsdNano === undefined ? {} : { aiMonthlyDistrictCapUsdNano: config.aiMonthlyDistrictCapUsdNano }),
    ...(config.cloudflareAccount === undefined ? {} : { cloudflareAccount: config.cloudflareAccount }),
    ...(config.modelCatalog === undefined ? {} : { modelCatalog: config.modelCatalog }),
    ...(config.approvedExternalHosts === undefined ? {} : { approvedExternalHosts: config.approvedExternalHosts }),
    ...(config.retention === undefined ? {} : { retention: config.retention }),
    // Communication (SCHO-189): email only with both the binding and a configured sender. The family
    // digest goes out over the guardian relationships this object stores (SCHO-188).
    ...(seams.sendEmail === undefined || config.email === undefined
      ? {}
      : { mail: cloudflareEmailSender(seams.sendEmail, { from: config.email.from, fromName: config.email.fromName }) }),
    ...(config.email?.appUrl === undefined ? {} : { appUrl: config.email.appUrl }),
    // Devices (SCHO-261)
    ...(settings.deviceTokenSecret === undefined ? {} : { deviceTokenSecret: settings.deviceTokenSecret }),
    // Discussions (SCHO-305): configured screening always screens, failing closed when Hall Monitor
    // cannot be reached; without it each student post waits for a teacher unless told otherwise.
    ...(config.discussionScreening === undefined ? {} : {
      discussionScreening: {
        hallMonitor: seams.discussionHallMonitor?.(config.discussionScreening) ?? UNREACHABLE_HALL_MONITOR,
        settings: config.discussionScreening,
      },
    }),
    ...(config.unscreenedStudentPosts === undefined ? {} : { unscreenedStudentPosts: config.unscreenedStudentPosts }),
    ...(config.homeLearning === undefined ? {} : { homeLearning: config.homeLearning }),
    // Operations (SCHO-263): analytics only with a token. The global fetch is bound, as workerd requires.
    release: { version: settings.releaseVersion },
    // Marketplace (SCHO-209): listings are verified offline against the deployment's pin.
    ...(marketplaceTrust === undefined ? {} : { marketplaceTrust }),
    // Course library (SCHO-331): bundles are verified against the deployment's publisher pin.
    ...(courseLibraryTrust === undefined ? {} : { courseLibraryTrust }),
    // Product analytics (SCHO-350): the service the deployment names; an administrator still turns it on.
    ...(productAnalytics === undefined ? {} : { productAnalytics }),
    ...(analytics === undefined ? {} : {
      opsAnalytics: cloudflareAnalytics(analytics, { fetch: seams.analyticsFetch ?? fetch.bind(globalThis), now: () => new Date() }),
    }),
  });

  const directory = new AcademicDirectory({ store: stores.directory, authority, authorizer: app.engine });
  const gatekeeperOverlay: ExternalPolicyOverlay | undefined = seams.gatekeeperOverlay ?? (
    config.gatekeeperPdp === undefined
      ? undefined
      : createGatekeeperHttpOverlay({
        origin: config.gatekeeperPdp.origin,
        tenant: config.gatekeeperPdp.tenant,
        protocol: config.gatekeeperPdp.protocol,
        ...(config.gatekeeperPdp.actionPrefix === undefined ? {} : { actionPrefix: config.gatekeeperPdp.actionPrefix }),
        ...(config.gatekeeperPdp.timeoutMs === undefined ? {} : { timeoutMs: config.gatekeeperPdp.timeoutMs }),
        ...(seams.gatekeeperFetch === undefined ? {} : { fetch: seams.gatekeeperFetch }),
      })
  );
  const lti = settings.ltiToolOrigin === undefined || settings.ltiToolOrigin === ""
    ? undefined
    : startDistrictLti({
      storage,
      app,
      stores,
      verifyRequest,
      toolOrigin: settings.ltiToolOrigin,
      platform: ltiPlatform,
      platformFetch: seams.platformFetch ?? ((input, init) => fetch(input, init)),
      // The issuers people sign in with are never an LMS's (SCHO-306).
      reservedIssuers: [...(settings.accessIssuer ? [settings.accessIssuer] : []), CLEVER_ISSUER],
      ...withClassroomPassback(workerClassroomWriter(
        config.classroom === undefined ? undefined : { config: config.classroom, key: settings.classroomServiceAccountKey },
        seams.rosterFetch ?? ((input, init) => fetch(input, init)),
      ), stores),
    });
  await lti?.platform?.restoreGradebook();
  // One tool catalog for every agent surface: the EducateOS connector in the AI workspace gets the
  // same tools as the MCP endpoint, decided by the same runner rules and approval queue. A district
  // running the LTI Tool adds its LMS tools (lti-tools.ts).
  const toolDescriptors = [...lmsSchoolToolDescriptors(app, stores.directory, directory), ...lti?.tools ?? []];
  const runner = new SchoolToolRunner({
    engine: app.engine,
    tools: toolDescriptors.map((d) => d.tool),
    approvals: { store: stores.toolApprovals },
    ...(gatekeeperOverlay === undefined ? {} : { overlay: gatekeeperOverlay }),
  });
  const authenticateBrowser = async (request: Request) => {
    try {
      const identity = await verifyRequest(request);
      if (identity === undefined) return null;
      const resolved = await createDirectoryPrincipalResolver((await stores.directory.load()).snapshot).resolve(identity);
      return { principalId: resolved.principalId, districtId: resolved.districtId };
    } catch {
      return null;
    }
  };
  const ownerTickets = accountOwnerTickets(storage);
  const tools = createSchoolToolService({
    districtId: app.districtId,
    runner,
    authenticate: authenticateBrowser,
    async redeemAccountOwnerTicket(ticket, vendorId) {
      const principalId = await ownerTickets.redeem(ticket, vendorId);
      // Standing is checked again: a person removed since the ticket was issued gets no account.
      if (principalId === null || (await principalStanding(principalId)).outcome !== "active") return null;
      return { principalId: principalId as PrincipalId, districtId: app.districtId };
    },
    serveAs: (principal, request) => app.serveAs(principal, request),
    gadgetAssessmentRead: (principal, assignmentId) => app.gadgetAssessmentRead(principal, assignmentId),
    gadgetAssessmentSubmit: (principal, assignmentId, request) => app.gadgetAssessmentSubmit(principal, assignmentId, request),
  });
  // The same issuer and Clever setting the district's own sign-in reads, so the two agree. The
  // seam carries no Clever claims, so a Clever district resolves no Workshop sign-in this way.
  const access = { issuer: settings.accessIssuer ?? "", ...(config.cleverSso === undefined ? {} : { clever: config.cleverSso }) };
  // Whether a principal is still an active person of this district, from the live directory.
  async function principalStanding(principalId: unknown): Promise<{ outcome: "active" | "inactive" }> {
    const directory = (await stores.directory.load()).snapshot;
    if (checkDirectoryIntegrity(directory).length > 0) {
      throw new EducateOsError("unavailable", "The district directory failed its integrity checks.");
    }
    const id = PrincipalId.safeParse(principalId);
    const principal = id.success ? directory.principals.find((p) => p.id === id.data) : undefined;
    const active = principal !== undefined && principal.districtId === directory.district.id && principal.status === "active";
    return { outcome: active ? "active" : "inactive" };
  }
  const principals: DistrictPrincipals = {
    async resolveAccessSignIn(signIn) {
      const parsed = AccessSignIn.safeParse(signIn);
      if (parsed.success && parsed.data.email !== undefined) {
        let identity: VerifiedIdentity | undefined;
        try {
          identity = identityFromAccessPayload({ iss: parsed.data.issuer, sub: parsed.data.subject }, access);
        } catch {
          identity = undefined;
        }
        if (identity !== undefined) await bootstrapSignIn(identity, parsed.data.email);
      }
      const directory = (await stores.directory.load()).snapshot;
      return createAccessSignInResolver({ directory, access }).resolveAccessSignIn(signIn);
    },
    async matchEmailKeyedUsers(users) {
      return matchEmailKeyedUsers((await stores.directory.load()).snapshot, users);
    },
    principalStanding,
    async issueAccountOwnerTicket(principalId, vendorId) {
      if (typeof vendorId !== "string" || !CONNECTOR_ID.test(vendorId)) return { outcome: "refused" };
      if ((await principalStanding(principalId)).outcome !== "active") return { outcome: "refused" };
      return { outcome: "issued", ticket: await ownerTickets.issue(String(principalId), vendorId) };
    },
  };
  return {
    app,
    tools,
    ...(browser ? { browser } : {}),
    lti,
    principals,
    decisionLedger: config.decisionLedger === undefined || stores.decisionLedger === undefined ? undefined : districtDecisionLedger(stores.decisionLedger, config.decisionLedger, {
      anchor: decisionRootAnchor(config.decisionLedger, {
        ...(seams.decisionAnchorFetch === undefined ? {} : { fetch: seams.decisionAnchorFetch }),
        token: settings.decisionAnchorToken,
      }),
    }),
    mcp: startDistrictMcp(
      { storage: oauthStorage, signingKey },
      config,
      stores,
      app,
      toolDescriptors,
      authenticateBrowser,
      seams.mcpKeys,
      gatekeeperOverlay,
      seams.nathanBinding,
      seams.nathanFetch,
    ),
    showcase: showcase === undefined ? undefined : startDistrictShowcase({
      app,
      verifyRequest,
      accessIssuer: settings.accessIssuer,
      name: showcase,
      ...(seams.onShowcaseEvent === undefined ? {} : { onEvent: seams.onShowcaseEvent }),
    }),
    demoOperator: !demoOperatorEnabled(config.demo, settings.demoShowcase, settings.demoOperatorToken) ? undefined : startDemoOperator({
      app,
      token: settings.demoOperatorToken,
      verifyRequest,
      ...(seams.onDemoOperatorEvent === undefined ? {} : { onEvent: seams.onDemoOperatorEvent }),
    }),
    clr,
  };
}

const lmsLogger = createLogger({ component: "educateos.district.lms" });

/**
 * CourseKeep for the district app (ADR-0018 amendment 3), when `DISTRICT_CONFIG.lms` chooses it and the
 * Worker has the `COURSEKEEP` binding: each call carries a grant signed with the built-in MCP issuer's
 * key, whose JWKS CourseKeep verifies it with. Otherwise nothing, and LMS-lite serves the records as before.
 */
function coursekeepFor(
  config: DistrictWorkerConfig,
  service: CourseKeepService | undefined,
  signingKey: () => Promise<DistrictOAuthSigningKey>,
): Pick<DistrictAppOptions, "coursekeep"> {
  if (config.lms?.provider !== "coursekeep") return {};
  if (service === undefined || config.mcp === undefined) {
    lmsLogger.warn("CourseKeep is configured but not bound; LMS-lite serves the course records", { event: "district.lms.coursekeep-unbound" });
    return {};
  }
  const grants = districtGrants({ issuer: config.mcp.origin, audience: config.lms.url, districtId: config.directory.district.id, signingKey });
  return { coursekeep: { service, grants } };
}

/**
 * The organization MCP endpoint (full LMS-lite tool catalog), or `undefined` when `DISTRICT_CONFIG.mcp`
 * is absent. Supports built-in Cloudflare Access-backed OAuth 2.1 + scoped personal bearer tokens
 * (zero external IdP) as well as an external OAuth authorization server. Every call runs through
 * the district's real `SchoolToolRunner`, `PolicyEngine`, live directory standing, active IF-06
 * delegation ceiling, and shared durable human approval queue.
 */
function startDistrictMcp(
  oauth: { storage: DurableObjectMcpOAuthStorage; signingKey: () => Promise<DistrictOAuthSigningKey> },
  config: DistrictWorkerConfig,
  stores: ReturnType<typeof durableDistrictStores>,
  app: DistrictApp,
  descriptors: readonly LmsToolDescriptor[],
  authenticateBrowser: (request: Request) => Promise<{ principalId: import("@educateos/contracts").PrincipalId; districtId: import("@educateos/contracts").DistrictId } | null>,
  keys: JWTVerifyGetKey | undefined,
  gatekeeperOverlay: ExternalPolicyOverlay | undefined,
  nathanBinding: NathanMcpBinding | undefined,
  nathanFetch: typeof fetch | undefined,
): District["mcp"] {
  const settings = config.mcp;
  const allowDrafts = settings?.allowDrafts === true;
  // Attest agent mandates (ADR-0017): the OAuth scopes a mandated call must also hold. Nathan's
  // scopes name the effect; the built-in and external issuers grant `mcp:tools` alone.
  const mandateGate = settings === undefined || config.attestMandates === undefined
    ? undefined
    : new AttestMandateGate({
      audience: `${settings.origin}/mcp`,
      require: config.attestMandates.require,
      ports: staticMandateTrust({
        trustedIssuers: config.attestMandates.trustedIssuers,
        // The configured digests seed the list; the district's own revocations are read per call.
        ...(config.attestMandates.revokedDigests === undefined ? {} : { revokedDigests: config.attestMandates.revokedDigests }),
        revocations: { isRevoked: async (digest) => (await stores.agentMandateRevocations.get(digest)) !== undefined },
      }),
      requiredScopes: settings.mode === "nathan"
        ? (effect) => [effect === "read" ? "lms:read" : effect === "draft" ? "lms:draft" : "lms:write"]
        : () => [MCP_SCOPE],
    });
  const mcpRunner = new SchoolToolRunner({
    engine: app.engine,
    tools: descriptors.map((d) => d.tool),
    approvals: { store: stores.toolApprovals },
    ...(gatekeeperOverlay === undefined ? {} : { overlay: gatekeeperOverlay }),
    ...(mandateGate === undefined ? {} : { mandates: mandateGate, audit: stores.audit }),
  });
  const catalogEntries = describeMcpCatalog(descriptors, allowDrafts);

  if (settings === undefined) {
    app.configureMcp({
      status: {
        enabled: false,
        endpoint: null,
        authMode: "off",
        issuer: null,
        allowDrafts: false,
        allowedOrigins: [],
        toolCount: catalogEntries.length,
      },
      tools: () => catalogEntries,
      runner: () => mcpRunner,
    });
    return undefined;
  }

  const isNathan = settings.mode === "nathan";
  const isExternal = !isNathan && "issuer" in settings;
  const oauthStorage = oauth.storage;

  const nathanAuth: NathanMcpAuthority | undefined = isNathan
    ? new NathanMcpAuthority({
      resource: `${settings.origin}/mcp`,
      nathanOrigin: settings.nathanOrigin,
      ...(settings.issuer === undefined ? {} : { issuer: settings.issuer }),
      ...(settings.jwksUri === undefined ? {} : { jwksUri: settings.jwksUri }),
      ...(settings.algorithms === undefined ? {} : { algorithms: settings.algorithms }),
      ...(keys === undefined ? {} : { keys }),
      ...(nathanBinding === undefined ? {} : { binding: nathanBinding }),
      ...(settings.grantCheck === undefined ? {} : { grantCheck: settings.grantCheck }),
      ...(settings.requireExplicitDelegation === undefined ? {} : { requireExplicitDelegation: settings.requireExplicitDelegation }),
      ...(nathanFetch === undefined ? {} : { fetch: nathanFetch }),
      // Nathan issues bearer tokens today; a DPoP-bound one is accepted, and required only on request.
      dpop: { replay: oauthStorage },
      ...(settings.requireDpop === true ? { senderBinding: "dpop" as const } : {}),
      directory: async () => (await stores.directory.load()).snapshot,
      delegations: stores.delegations,
    })
    : undefined;

  // An external issuer is EducateOS under the delegated identity profile unless `profile: false`.
  const underProfile = isExternal && settings.profile !== false;
  const externalDpopRequired = isExternal && (settings.requireDpop ?? underProfile);
  const externalAuth: McpAuthenticator | undefined = isExternal
    ? new DelegatedResourceAuthority({
      ...(underProfile ? { profile: { district: app.districtId } } : {}),
      dpop: { replay: oauthStorage },
      senderBinding: externalDpopRequired ? "dpop" : "optional",
      resource: `${settings.origin}/mcp`,
      issuer: {
        issuer: settings.issuer,
        keys: keys ?? createRemoteJWKSet(new URL(settings.jwksUri), { timeoutDuration: 5000, cooldownDuration: 30_000 }),
        algorithms: settings.algorithms,
      },
      requiredScopes: [MCP_SCOPE],
      resolver: async () => createDirectoryPrincipalResolver((await stores.directory.load()).snapshot),
      delegations: stores.delegations,
    })
    : undefined;

  const upstreamAuth: McpAuthenticator | undefined = nathanAuth ?? externalAuth;
  // Every mode accepts DPoP-bound tokens (RFC 9449); this is whether `/mcp` requires them.
  const requireDpop = upstreamAuth === undefined && "requireDpop" in settings && settings.requireDpop === true;
  const dpopRequired = isNathan ? settings.requireDpop === true : isExternal ? externalDpopRequired : requireDpop;
  const builtInOAuth = createBuiltInMcpOAuth({
    origin: settings.origin,
    districtId: app.districtId,
    allowedOrigins: settings.allowedOrigins ?? [],
    storage: oauthStorage,
    signingKey: oauth.signingKey,
    directory: async () => (await stores.directory.load()).snapshot,
    delegations: stores.delegations,
    policy: app.engine,
    mcpTokens: stores.mcpTokens,
    authenticateBrowser,
    ...(upstreamAuth === undefined ? {} : { externalAuthenticator: upstreamAuth }),
    ...(requireDpop ? { requireDpop: true } : {}),
    ...("offeringBoundProducts" in settings && settings.offeringBoundProducts ? { offeringBoundProducts: settings.offeringBoundProducts } : {}),
    ...(config.attestMandates?.require !== true && "productAudiences" in settings && settings.productAudiences ? { productAudiences: settings.productAudiences } : {}),
    ...("dpopNonces" in settings && settings.dpopNonces === false ? { dpopNonces: false } : {}),
  });

  const authorizationServer = isNathan
    ? nathanAuth!.authorizationServer
    : isExternal
      ? (settings.authorizationServer ?? settings.issuer)
      : settings.origin;
  const advertisedScopes = isNathan ? (settings.scopes ?? NATHAN_DEFAULT_MCP_SCOPES) : [MCP_SCOPE];
  const tokens: McpAuthenticator = upstreamAuth !== undefined
    ? {
      authenticate: async (token: string) => {
        // Scoped personal bearer tokens (`edum_*`) still work alongside Nathan or external OAuth issuers.
        if (token.startsWith("edum_")) return builtInOAuth.authenticate(token);
        return upstreamAuth.authenticate(token);
      },
      // The same, with the token's verified OAuth client (and proven DPoP key) for binding Attest
      // mandate chains.
      authenticateWithGrant: async (token: string, presentation?: McpTokenPresentation) => {
        if (token.startsWith("edum_")) return builtInOAuth.authenticateWithGrant(token, presentation);
        if (upstreamAuth.authenticateWithGrant !== undefined) return upstreamAuth.authenticateWithGrant(token, presentation);
        if (presentation?.scheme === "DPoP") throw new EducateOsError("unauthenticated", "The access token was not accepted.");
        return { principal: await upstreamAuth.authenticate(token) };
      },
    }
    : builtInOAuth;

  app.configureMcp({
    status: {
      enabled: true,
      endpoint: `${settings.origin}/mcp`,
      authMode: upstreamAuth !== undefined ? "external" : "builtin",
      issuer: authorizationServer,
      allowDrafts,
      allowedOrigins: settings.allowedOrigins ?? [],
      toolCount: catalogEntries.length,
    },
    tools: () => catalogEntries,
    runner: () => mcpRunner,
    registeredClients: () => builtInOAuth.listClients(),
  });

  const mcpApi = createSchoolMcpApi({
    districtId: app.districtId,
    runner: mcpRunner,
    tokens,
    allowedOrigins: settings.allowedOrigins ?? [],
    allowDrafts,
    resource: {
      origin: settings.origin,
      authorizationServers: [authorizationServer],
      scopes: advertisedScopes,
      dpop: { algorithms: DPOP_SIGNING_ALGORITHMS, required: dpopRequired },
    },
    // Per-tool scopes are the identity profile's; the built-in and Nathan issuers keep theirs.
    ...(underProfile ? { toolScopes: toolScopeCheck(descriptors.map((d) => d.tool), productOf) } : {}),
    // 2026-07-28 clients that can open a URL are sent to the teacher's approval page for a queued write.
    approvalUrl: (approvalId) => `${settings.origin}/teach/#/mcp/${encodeURIComponent(approvalId)}`,
    requestStateKey: () => builtInOAuth.requestStateKey(),
  });

  const oauthPaths = new Set([...BUILTIN_OAUTH_BYPASS_PATHS, BUILTIN_OAUTH_AUTHORIZE_PATH]);
  return {
    fetch(request: Request): Promise<Response> {
      const { pathname } = new URL(request.url);
      if (oauthPaths.has(pathname)) {
        if (upstreamAuth !== undefined) return Promise.resolve(new Response(null, { status: 404 }));
        return builtInOAuth.fetch(request);
      }
      return mcpApi.fetch(request);
    },
  };
}
