import { plannerActivityEvidence, type PlannerActivityEvidenceSource } from "./planner-activity-evidence.ts";
import { plannerExplanation, type PlannerAiOptions } from "./planner-ai.ts";
import { advancePlannerCoach, plannerLesson } from "./planner-coaching.ts";
import { assertPlannerAssessment, plannerKnowledge } from "./planner-evidence.ts";
import { importWorkshopAssessmentBlueprint, verifyWorkshopAssessmentBlueprint, type WorkshopAssessmentReleaseSource } from "@educateos/assessment-sdk";
import { GadgetAssessmentSubmission, GadgetCheckpointSubmission, checkpointContent, GADGET_CHECKPOINT_MEDIA_TYPE } from "./gadget-assessment.ts";
import {
  AuthorizationRequest,
  EducateOsError,
  guardianRelationshipInForce,
  UnlinkedSignInError,
  type Action,
  type Authorizer,
  type Caller,
  type DistrictDirectorySnapshot,
  type DistrictId,
  type GradeRouteReader,
  type OfferingId,
  type PolicySettings,
  type Principal,
  PrincipalId,
  type RequestChannel,
  type ResourceRef,
  type VerifiedIdentity,
  type VerifiedPrincipal,
} from "@educateos/contracts";
import { confirmWorkshopUserLink, createDirectoryPrincipalResolver, type PrincipalResolver, type ResolvedPrincipal } from "@educateos/identity";
import { ACADEMIC_OPERATIONS, AcademicDirectory, assertSyncWritable, DIRECTORY_ENTITY_KINDS, invokeOperation, isDistrictAdmin, type AcademicOperationName, type AcademicStore } from "@educateos/academics";
import { DelegableKind, directoryPolicyInformation, PolicyEngine, subjectFactsFrom, type PolicyDecider, type PolicyRule, type RelationshipSource, type SchoolToolRunner, type SubjectSource } from "@educateos/policy";
import { RetentionPolicy, transitionPrincipal, WorkspaceDirectory } from "@educateos/workspaces";
import { LearningArtifacts } from "@educateos/learning-artifacts";
import { AssessmentService, GradebookService, AssignmentId } from "@educateos/lms-records";
import { catalogAlignmentSource, ContentStudio, type AlignmentSource, type ContentReviewer, type ImportFetch } from "@educateos/content-studio";
import { contentStudioReleases, CourseContentService, CurriculumService, type AiHelpPolicySource, type OfferingScope } from "@educateos/curriculum";
import { CatalogMirror, catalogSeedRelease, type VerifyRelease } from "@educateos/catalog";
import type { ReleaseTrust } from "@educateos/releases";
import { approveStandards, educationLevelsOf, learningGoalsFor, listStandards, withdrawStandards } from "./standards.ts";
import { assertPlannerReview, plannerConflict, plannerOpportunities, plannerRecipeOpportunities, plannerTeacherView, type PlannerPlan } from "./planner.ts";
import { recipeClassOf, resolveClassRecipes } from "./learning-recipe-approval.ts";
import { AiLedger, ledgerGovernor, mergeCostSummaries, mergeUsageReports, type AiRequestGovernor, type CloudflareAccountFacts, type FundingPool, type GovernedModel, type UsdNano } from "@educateos/ai-governance";
import { createDraftRevision, DesiredState, planConfigurationChange, SHIPPED_REGISTRY, type CapabilityRegistry } from "@educateos/config";
import { integrationHealth, oneroster } from "@educateos/integrations";
import { ArtifactsGitBackend, InMemoryCredentialLedger, ProjectArtifacts, type ArtifactsPlan } from "@educateos/artifacts-git";
import { AssessmentCi, AssessmentRuns, assertRubricAuthority, builtinRegistry, signRubricRelease, verifyRubricRelease, type EvaluatorRegistry } from "@educateos/assessment-ci";
import { changeAllocations, effectivePools } from "./funding.ts";
import { applyRosterImport, runRosterSyncOver, type RosterSyncOutcome, type RosterSyncSettings, contentBody, installAndAssign, keepArtifact, publishStarterMaterial, runCiAndSuggest, termClosedEvents } from "./adapters.ts";
import { CORRELATION_HEADER, errorResponse, fileResponse, jsonResponse, matchRoute, parsePart, readJsonBody } from "./http.ts";
import { configPolicySource, DEFAULT_POLICY_FLOOR, DISTRICT_APP_RULES } from "./policy.ts";
import { CLR_MEDIA_TYPE, ROUTES, STUDENT_ARCHIVE_MEDIA_TYPE, type AssignmentViewBody, type DistrictExportManifest, type FileDownload, type McpDelegationScopeOption, type McpRegisteredClientView, type McpStatusBody, type McpToolCatalogEntry, type OperationRouteName, type ParsedRouteInput, type RouteName, type RouteResponse, type RouteSpec, type Surface, type WithCookie } from "./routes.ts";
import { McpBearerTokenId, McpBearerTokenRecord, mintMcpBearerSecret, toMcpBearerTokenView } from "./mcp-tokens.ts";
import type { DistrictAppStores } from "./stores.ts";
import { guardDirectoryOver, type GuardDirectory, type GuardLedgerReader } from "./guard-directory.ts";
import { authorityFor, ONEROSTER_AUTHORITY, type AuthoritySetting } from "./authority.ts";
import { encodeBase64, exportCourseCartridge, importCourseCartridge, previewCourseCartridge } from "./course-authoring.ts";
// Guardians (ADR-0012, SCHO-188)
import { Delegations, guardianGuidanceRelationships, guardianRelationships, GuardianRelationships } from "@educateos/policy";
import { GuardianInvitations, IdentityLinkAdminService } from "@educateos/identity-links";
import { guardianHandlers, type GuardianRouteName } from "./guardians.ts";
import { lmsLiteProvider, type LmsProvider } from "./lms-provider.ts";
import { remoteLmsProvider, type RemoteLmsOptions } from "./lms-provider-remote.ts";
import { familyAdults, familyNotice, HomeLearningService, type ChildSession, type HomeLearningPurge } from "@educateos/home-learning";
import { childSessionToken, deleteCommunityPrincipal, enforceChildSession, homeLearningHandlers, joinCommunity, type HomeLearningOptions, type HomeLearningRouteName } from "./home-learning.ts";
import { guidanceHandlers, type GuidanceRouteName } from "./guidance-routes.ts";
// Communication (SCHO-189)
import { calendarFeedPath } from "./routes.ts";
import { CommunicationService, digestWeekOf, FamilyDigest, isEmpty, renderDigest, type Announcement, type MailSender } from "./communication/index.ts";
// Discussions (SCHO-190)
import { DiscussionService, studentPostView, type DiscussionScreening } from "@educateos/discussions";
// Quizzes (SCHO-191)
import { QuizService } from "@educateos/quizzes";
import { quizGrading } from "./quizzes.ts";
// Devices (SCHO-261)
import { DeviceCredentials, isDeviceApiPath, serveDeviceApi, type DeviceRecord } from "./devices.ts";
import { productAnalyticsForAdmin, productAnalyticsForClient, type ProductAnalyticsDeployment } from "./product-analytics.ts";
import type { DeviceBody } from "./routes.ts";
// Pairing (SCHO-261)
import { CONNECT_PHONE_PATH, isPairApiPath, PairingRelay, type WebPrincipal } from "./pairing.ts";
// Marketplace (SCHO-209)
import { installListing, packBody, packTemplates } from "./marketplace.ts";
// Course library (SCHO-331)
import type { PublisherTrust } from "@educateos/ocs";
import { importCourseBundle, latestCourses, libraryPolicies, planLibraryInstall } from "./course-library.ts";
import { installCourse, previewCourseInstall, readingsFetch, type CourseInstallServices } from "./course-install.ts";
// District export (SCHO-364)
import { buildDistrictExport } from "./district-export.ts";
// Student archive (SCHO-371)
import { DistrictStudentRecordSource, exportCredentialOnlyArchive, StudentArchiveExporter, validateArchive, type StudentArchiveExport } from "@educateos/portability";
// Comprehensive Learner Record (ADR-0009)
import { districtClrSubject, holdsMinorsRights, type DistrictClr } from "./clr.ts";
import { CompetencyAttainments } from "./competency-attainment.ts";
// Operations (SCHO-263)
// IT review (SCHO-376)
import { decisionEntry, MAX_LEDGER_DECISION_IDS, MAX_SCREENING_ENTRIES, OUTCOME_EFFECTS, screeningEntries, signInCoverage, type DecisionPageBody, type SealedEpochBody, type SignInDeployment } from "./admin-review.ts";
import { ledgerDecisionIdPrefix, WRITE_ACTIONS, type DecisionLedger, type PolicyAuditPage, type SealedDecisionEpoch } from "@educateos/policy";
import { attestDocumentDigest, parseAgentMandate, type AgentMandate } from "@educateos/policy";
import { DistrictOps, isOpsApiPath, type OpsAiUsage, type OpsAnalyticsSource, type OpsReleaseInfo } from "./ops.ts";
// From Google Classroom (SCHO-403)
import { studentClassroomGrades, teacherClassroomGrades, type ClassroomGradeSource, type ClassroomGradesInput } from "./classroom-grades.ts";

/**
 * Verifies a request's credential (a bearer token, a Cloudflare Access assertion) and returns the
 * identity it proves, or undefined if it proves none. It must check signature, issuer, audience and
 * expiry; the application trusts nothing else about the request.
 */
export type RequestVerifier = (request: Request) => Promise<VerifiedIdentity | undefined>;

/** What a district application is built from. */
export interface DistrictAppOptions {
  /** Installer-provided Workshop release capability. Assessment pins fail closed without it. */
  workshopReleases?: WorkshopAssessmentReleaseSource;
  /** Where the district's state is kept. See `inMemoryDistrictStores`. */
  stores: DistrictAppStores;
  /** Verifies each request's credential. */
  verifyRequest: RequestVerifier;
  /**
   * Builds the principal resolver for the directory as it stands. Defaults to
   * `createDirectoryPrincipalResolver`; it is rebuilt per request, so a roster import takes effect
   * on the next one.
   */
  resolverFor?: (directory: DistrictDirectorySnapshot) => PrincipalResolver;
  /** The fetch the Content Studio imports URLs with. Its SSRF guard runs before every call. */
  importFetch: ImportFetch;
  /**
   * Which system owns each directory record type: a profile (`oneroster`, or `local` for a district
   * with no roster that authors its own classes) or a full map. Defaults to the OneRoster roster
   * for every type.
   */
  authority?: AuthoritySetting;
  /** How the roster relates to the IdP. Defaults to the district's first trusted issuer, keyed by `username`. */
  roster?: oneroster.OneRosterImportConfig;
  /**
   * Builds the roster source the head configuration revision's `rostering` names (SCHO-203), such
   * as a Clever source over the district's token, or says why this deployment has none. Without it
   * no roster sync runs; CSV imports are unaffected.
   */
  rosterSource?: RosterSourceFactory;
  /**
   * The service principal a scheduled roster sync acts as when it revokes the course grants of
   * people the roster dropped. It needs authority over the district's enrollments (a district-admin
   * grant). Without it a scheduled sync does not run; an administrator can still run one.
   */
  rosterServicePrincipalId?: PrincipalId;
  /** How long course workspaces are kept after their term closes. Defaults to a year. */
  retention?: RetentionPolicy;
  /** Hosts students may save links to as external artifacts. Defaults to none. */
  approvedExternalHosts?: readonly string[];
  /**
   * The district's AI funding pools. Defaults to none, so no AI request is funded. Administrators
   * change their monthly allocations through `admin.updateFundingPools`; the latest allocation
   * revision overrides the allocation configured here.
   */
  fundingPools?: readonly FundingPool[];
  /**
   * The district's overall monthly cap on its course and personal pools' allocations together, so
   * the allowances it hands out never promise more than it funds. Defaults to none.
   */
  aiMonthlyDistrictCapUsdNano?: UsdNano;
  /**
   * The Cloudflare account the district's AI usage is billed to, for the net estimate in
   * `admin.aiCostSummary`. Without it only the gross model cost is reported.
   */
  cloudflareAccount?: CloudflareAccountFacts;
  /**
   * The AI call guard's ledger, when the guard runs for this district. `admin.aiUsage` and
   * `admin.aiCostSummary` then add its spend to the district ledger's, since the Workshop's model
   * calls are recorded there rather than here; `admin.aiUsage` adds its refusals, and
   * `admin.aiFunding` and `admin.aiProjection` its own funding pools, beside the district's.
   */
  guardLedger?: GuardLedgerReader;
  /** The district gateway's model catalog. */
  modelCatalog?: readonly GovernedModel[];
  /** The AI-help levels above each offering. Defaults to `full` help allowed district-wide. */
  aiHelp?: AiHelpPolicySource;
  /** Optional guarded planner gateway adapter. Missing bindings leave curriculum available. */
  plannerAi?: PlannerAiOptions;
  /** Optional paired activity evidence source. No external tool is available by default. */
  plannerActivityEvidence?: PlannerActivityEvidenceSource;
  /** Verifies framework releases before the catalog mirror installs them. Defaults to the catalog's own seed releases only. */
  verifyCatalogRelease?: VerifyRelease;
  /**
   * The release keys marketplace publisher credentials are checked against (SCHO-209): the
   * deployment's pin, never anything a request carries. Without it no marketplace listing installs.
   */
  marketplaceTrust?: ReleaseTrust;
  /**
   * The publishers whose OCS courses the district's course library accepts (SCHO-331): the
   * deployment's committed pin of publisher domains and their public keys, and the district's own
   * domains, which publish unsigned. Never anything a request carries. Without it no course bundle
   * imports.
   */
  courseLibraryTrust?: PublisherTrust;
  /** Resolves resource and activity alignments. Defaults to the district's approved catalog releases. */
  alignments?: AlignmentSource;
  /** The Content Studio's optional AI reviewer. */
  contentReviewer?: ContentReviewer;
  /** The pinned evaluator releases Assessment CI runs. Defaults to the built-in evaluators. */
  evaluators?: EvaluatorRegistry;
  /** Enables multi-file projects (W03), on Cloudflare Artifacts when `plan` is given, else as bundles. */
  projects?: { plan: ArtifactsPlan | undefined };
  /** The capability registry configuration is compiled against. Defaults to the shipped packs. */
  registry?: CapabilityRegistry;
  /** The policy floor before the first configuration revision is applied. */
  defaultPolicy?: PolicySettings;
  /**
   * Told the size of each district export an administrator takes (SCHO-364), counts only, for the
   * Worker to log: once the streamed ZIP has been sent whole (SCHO-367). Shared code imports no
   * logger, so the Node harness can run it.
   */
  onDistrictExported?: (exported: { counts: DistrictExportManifest["counts"]; bytes: number }) => void;
  /**
   * Told the size of each student archive a student takes (SCHO-371): how many items it holds,
   * how many were withheld, and its bytes, for the Worker to log. Never who, or what.
   */
  onStudentArchiveExported?: (exported: { items: number; withheld: number; bytes: number }) => void;
  /**
   * The deployment's Comprehensive Learner Record issuer and status list (ADR-0009). Without it,
   * `student.exportClr` and `admin.revokeClr` refuse with `unavailable`.
   */
  clr?: DistrictClr;
  /**
   * Told the ID of a configuration revision policy cannot read and passes over (SCHO-232), once per
   * revision, for the Worker to log. Shared code imports no logger, so the Node harness can run it.
   */
  onUnreadableConfigRevision?: (revisionId: string) => void;
  /** The policy rule table. Defaults to `DISTRICT_APP_RULES`. */
  rules?: readonly PolicyRule[];
  /**
   * Policy facts the district's other services keep: subjects that are not directory principals
   * and the relationships their records establish, such as a registered LTI tool and its
   * deployments (SCHO-179). The engine reads them beside the directory's.
   */
  policySources?: { subjects?: readonly SubjectSource[]; relationships?: readonly RelationshipSource[] };
  /** The clock. Defaults to the system clock. */
  now?: () => Date;
  /**
   * Where a guardian redeems an invitation: the family app's invitation page. The token is added
   * as the URL's fragment, so it never reaches a server's logs. Defaults to `/family/invitation`
   * on the request's origin. Email delivery is still to come (L5); until then the administrator
   * hands the link over.
   */
  guardianInvitationPage?: string;
  /**
   * Home learning for families (ADR-0016), as a community installation offers it, with how it
   * admits newcomers. Without it the family and learner routes answer `not-found`.
   */
  homeLearning?: HomeLearningOptions;

  // Communication (SCHO-189)
  /** Where notification and digest email goes, through a provider in the district's own account. Without it nothing is emailed. */
  mail?: MailSender;
  /** The district's EducateOS address, linked from emails. */
  appUrl?: string;

  // Discussions (SCHO-190).
  /**
   * Hall Monitor screening for students' discussion posts: the district's Hall Monitor client and
   * the policy profile posts are evaluated under. Without it, `unscreenedStudentPosts` decides.
   */
  discussionScreening?: DiscussionScreening;
  /**
   * What happens to a student post when there is no `discussionScreening`: `"hold"` (the default)
   * keeps each for a teacher's approval; `"publish"` publishes it unscreened, for synthetic demos.
   */
  unscreenedStudentPosts?: "hold" | "publish";

  // Devices (SCHO-261)
  /**
   * `DEVICE_TOKEN_SECRET`: the key the district MACs device access tokens with. Without it (or with
   * one shorter than 32 characters) device sign-in is off, and `/api/m/*` answers 503.
   */
  deviceTokenSecret?: string;

  // Product analytics (SCHO-350)
  /**
   * The analytics service this deployment names (`PRODUCT_ANALYTICS`). Without it, product
   * analytics cannot be turned on and every signed-in person's pages are told it is off.
   */
  productAnalytics?: ProductAnalyticsDeployment;

  // IT review (SCHO-376)
  /**
   * How this deployment verifies sign-ins, for the admin console's read-only sign-in settings.
   * Without it the console says the deployment did not say.
   */
  signIn?: SignInDeployment;

  // From Google Classroom (SCHO-403)
  /**
   * Where class grades are read live from Google Classroom, when the deployment has a Classroom
   * connection. Without it, or when the head configuration's roster is not Classroom, the
   * `classroomGrades` routes answer `not-connected` and the panels show nothing.
   */
  classroomGrades?: ClassroomGradeSource;
  /**
   * The offerings' grade routes (ADR-0018), which `DistrictApp.lms.bindingFor` reports and the
   * Classroom grade panel reads its course from. Without it, every offering's grades are `unset`.
   */
  gradeRoutes?: GradeRouteReader;
  /**
   * CourseKeep (ADR-0018 amendment 3): when given, the district's course records are read from CourseKeep
   * over its service binding, each call under a fresh district grant. Absent, the built-in LMS-lite
   * serves them, as before.
   */
  coursekeep?: Pick<RemoteLmsOptions, "service" | "grants">;
  /** Told why a Classroom grade read was unavailable, for the Worker to log. */
  onClassroomGradesUnavailable?: (failure: { surface: "student" | "teacher"; error: unknown }) => void;

  // Operations (SCHO-263)
  /** What the district says about the release it runs, on `/api/ops/health` and `/api/ops/releases`. */
  release?: OpsReleaseInfo;
  /**
   * The Cloudflare analytics proxy behind `/api/ops/analytics` (`cloudflareAnalytics`), when the
   * district holds a read-only analytics token. Without it that route answers 501
   * `analytics-not-configured`.
   */
  opsAnalytics?: OpsAnalyticsSource;
}

/** Builds a roster source for a configured `rostering`, or says why there is none. */
export type RosterSourceFactory = (rostering: DesiredState["rostering"]) => { source: oneroster.RosterSource } | { reason: string };

/** The district's roster sync job, which the district Worker runs on its hourly Cron Trigger (SCHO-203). */
export interface RosterJobs {
  /** Runs whichever roster sync the schedule says is due, as the roster service principal; or says why none ran. */
  runScheduledSync(): Promise<RosterSyncOutcome | { ran: false; reason: string }>;
}

/** The district's communication jobs, which the district Worker runs on its Cron Triggers (SCHO-189). */
export interface CommunicationJobs {
  /** Brings every student's notifications up to date and emails those owed an email. */
  runNotificationJob(): Promise<{ added: number; emailed: number; skipped: number; failed: number }>;
  /** Sends this week's family digest to every guardian not yet sent it. */
  runWeeklyDigest(): Promise<{ week: string; sent: number; skipped: number; failed: number; alreadyDone: number }>;
}

/** JSON-only result returned over the district service binding. */
export interface GadgetAssessmentResponse {
  status: number;
  body: string;
  correlationId: string | null;
}

/** Live MCP hooks registered by the Worker/runtime so the Management UI can inspect MCP and decide tool approvals. */
export interface McpRuntimeHooks {
  /** Current MCP server status (endpoint URL, auth mode, draft policy, allowed origins, tool count). */
  status: McpStatusBody;
  /** Tool catalog entries shown in the Management UI. */
  tools: () => McpToolCatalogEntry[];
  /** The active SchoolToolRunner whose durable approval queue human approvers decide over HTTP. */
  runner: () => SchoolToolRunner | undefined;
  /** OAuth clients registered via Dynamic Client Registration on the built-in authorization server. */
  registeredClients?: () => Promise<McpRegisteredClientView[]>;
}

/** One district's running application. */
export interface DistrictApp {
  /** The district. */
  readonly districtId: DistrictId;
  /**
   * Handles one HTTP request. Paths outside `/api/` answer `not-found`, except the pairing relay's
   * `/connect-phone` page (SCHO-261).
   */
  fetch(request: Request): Promise<Response>;
  /**
   * Handles one `/api` request as `principal`, whom the caller has already verified, instead of as
   * whoever the request's own credential proves: the EducateOS connector's school pages, which a
   * person reaches from their own Workshop session (SCHO-218). Routes, schemas, surfaces and
   * policy are exactly {@link fetch}'s, on the same `http` channel, since these are the person's
   * own actions. The principal is read from the directory as it stands: one this district does not
   * know, or that is not `active`, is `unauthenticated`, as is one of another district. The
   * onboarding route is refused, since it answers a sign-in that is nobody's principal yet, and
   * the calendar feed is not served, since a token alone authorizes it.
   */
  serveAs(principal: VerifiedPrincipal, request: Request): Promise<Response>;
  /**
   * Invokes one typed district route directly for an already-verified tool caller (`mcp-tool`,
   * `agent`, etc.), preserving `principal.delegationId`, `channel` and `correlationId` through
   * every inner domain service and policy check.
   */
  callForTool<N extends RouteName>(
    name: N,
    input: { params?: unknown; query?: unknown; body?: unknown },
    context: { principal: VerifiedPrincipal; channel: RequestChannel; correlationId: string; origin?: string },
  ): Promise<RouteResponse<N>>;
  /** Attaches the live MCP runner, status and catalog to the Management UI routes after construction. */
  configureMcp(hooks: McpRuntimeHooks): void;
  /** Narrow gatekeeper read for the verified student's configured assignment. */
  gadgetAssessmentRead(principal: VerifiedPrincipal, assignmentId: string): Promise<GadgetAssessmentResponse>;
  /** Applies a student-approved submission; no grade, role, model or other student can be selected. */
  gadgetAssessmentSubmit(principal: VerifiedPrincipal, assignmentId: string, request: unknown): Promise<GadgetAssessmentResponse>;
  /** Applies an approved source checkpoint obtained by the Gatekeeper from Workshop itself. */
  gadgetAssessmentSubmitCheckpoint(principal: VerifiedPrincipal, assignmentId: string, request: unknown): Promise<GadgetAssessmentResponse>;
  /** The one policy engine every service decides through. */
  readonly engine: PolicyEngine;
  /** The AI spend ledger. */
  readonly ledger: AiLedger;
  /** The governor a kernel AI Gateway seam calls around every model request (G01). */
  readonly aiGovernor: AiRequestGovernor;
  /**
   * What the EducateOS AI call guard may learn about a Workshop user (SCHO-132): their principal,
   * roles, workspace and grade bands, read afresh from the district's stores. It is not on the
   * `/api` surface; only a deployment that binds the guard to it can call it.
   */
  readonly guardDirectory: GuardDirectory;
  /** The district's framework catalog mirror. Callers authorize first; it records but does not decide. */
  readonly catalog: CatalogMirror;
  /** The stores, for operators and tests. */
  readonly stores: DistrictAppStores;
  /**
   * The LMS seam (ADR-0018): how code outside LMS-lite's services looks up the LMS's course
   * records, instead of reading LMS-lite's stores. Lookups only; callers authorize first.
   */
  readonly lms: LmsProvider;
  /** Publishes a verified LTI approval through the district's official-grade store. Internal only. */
  readonly recordApprovedLtiGrades: AssessmentService["recordApprovedLtiGrades"];
  /** The communication jobs (SCHO-189). Not on the `/api` surface. */
  readonly communication: CommunicationJobs;
  /** The roster sync job (SCHO-203). Not on the `/api` surface. */
  readonly rostering: RosterJobs;
  /**
   * Home learning's scheduled job (ADR-0016): deletes practice, and the audit trail's decisions
   * about families, older than the retention period, with spent child-session tokens and expired
   * invitations.
   */
  readonly homeLearning: { purgeExpired(): Promise<{ ran: false } | ({ ran: true; auditEvents: number } & HomeLearningPurge)> };
  /**
   * The device token service (SCHO-261): device registration for the pairing relay and the browser
   * sign-in path, and revocation for administrators and operators. Not on the `/api` surface itself.
   */
  readonly devices: DeviceCredentials;
  /**
   * The signed operations API and its keyring (SCHO-263): `/api/ops/*` is served by `fetch`, the
   * keyring by the `admin.*Ops*` routes.
   */
  readonly ops: DistrictOps;
}

/** The default `DistrictAppOptions.authority`: the OneRoster roster owns every directory record type. */
export const DEFAULT_AUTHORITY = ONEROSTER_AUTHORITY;

/** The routes a verified sign-in reaches before it is anyone's principal (ADR-0012). */
type OnboardingRouteName = "onboarding.previewGuardianInvitation" | "onboarding.redeemGuardianInvitation" | "onboarding.community" | "onboarding.joinCommunity";

/** Which principal kinds a surface answers. */
const SURFACE_KINDS: Record<Exclude<Surface, "onboarding">, readonly ResolvedPrincipal["kind"][]> = {
  me: ["student", "staff", "guardian"],
  student: ["student"],
  teacher: ["staff"],
  admin: ["staff"],
  guardian: ["guardian"],
  family: ["guardian"],
  learner: ["guardian"],
};

/** The principal a request runs as: who it is, without the sign-in that proved it. */
type RequestPrincipal = Omit<ResolvedPrincipal, "identity">;

const SERVED_PRINCIPAL = AuthorizationRequest.shape.subject;

/**
 * The directory's record of a principal the caller has already verified (`DistrictApp.serveAs`).
 * Nobody this directory does not hold as an `active` principal is anyone here: another district's,
 * an unknown ID, or someone since made inactive or graduated, whose roles ended with their status.
 */
function principalServedAs(snapshot: DistrictDirectorySnapshot, servedAs: VerifiedPrincipal): RequestPrincipal {
  const parsed = SERVED_PRINCIPAL.safeParse(servedAs);
  const principal = parsed.success && parsed.data.districtId === snapshot.district.id
    ? snapshot.principals.find((p) => p.id === parsed.data.principalId)
    : undefined;
  if (principal === undefined || principal.status !== "active") {
    throw new EducateOsError("unauthenticated", "This account is not an active principal of this district.");
  }
  return { districtId: principal.districtId, principalId: principal.id, kind: principal.kind };
}

/** Accepts a framework release only if it is byte-for-byte the catalog's own seed release. */
const seedReleasesOnly: VerifyRelease = async (release) => {
  try {
    const seed = await catalogSeedRelease(release.frameworkKey);
    return seed.version === release.version && seed.contentDigest === release.contentDigest;
  } catch {
    return false;
  }
};

// IT review (SCHO-376)
/** How many decisions one page of the console's audit screens lists. */
const AUDIT_PAGE = 50;
/** What the admin audit log counts as a change: every write, and exports. */
const ADMIN_CHANGES = [...WRITE_ACTIONS, "export"] as const;

/** The district's decision ledger (ADR-0017), or `not-found` when it keeps none. */
function decisionLedgerOf(stores: DistrictAppStores): DecisionLedger {
  if (stores.decisionLedger === undefined) throw new EducateOsError("not-found", "This district keeps no decision ledger.");
  return stores.decisionLedger;
}

/** A sealed epoch as the ledger routes answer it. */
function sealedEpochBody(epoch: SealedDecisionEpoch): SealedEpochBody {
  return { ...epoch, anchor: epoch.anchor === null ? null : { ...epoch.anchor } };
}

/** A page of the decision trail as the console lists it. */
function decisionPage(page: PolicyAuditPage, snapshot: DistrictDirectorySnapshot): DecisionPageBody {
  return {
    entries: page.entries.map((stored) => decisionEntry(stored, snapshot)),
    ...(page.nextBefore === undefined ? {} : { nextBefore: String(page.nextBefore) }),
  };
}

/**
 * Composes one district's EducateOS domain services into one application behind a typed `/api`
 * surface (see `ROUTES`). Every request:
 *
 * 1. gets a correlation ID, returned in `x-correlation-id` and in any error body, which every
 *    policy decision made for the request is audited under;
 * 2. is matched to a route, and its credential verified and resolved to a principal of this
 *    district through `@educateos/identity` (nothing in the request names who the caller is);
 * 3. has its path, query and body validated against the route's Zod schemas;
 * 4. calls the domain services, built for this request around the one shared `PolicyEngine`, which
 *    authorize it. A route returns only what they returned.
 *
 * Services that record but do not decide (the AI ledger, the catalog mirror, the configuration
 * compiler, the roster importer) are authorized here, through the same engine, before they are
 * called. Each district is its own application over its own stores: nothing is shared between two.
 */
/**
 * Feedback drafted through a school tool is the agent's suggestion, not the teacher's own judgement,
 * so it is recorded as suggested. The tool layer does not know which model the agent runs, only
 * how the call arrived. A direct (HTTP) caller enters their own feedback and names no suggester.
 */
function agentSuggestion(caller: Caller): { suggestedBy?: { kind: "ai"; modelId: string } } {
  return caller.channel === "http" ? {} : { suggestedBy: { kind: "ai", modelId: `agent:${caller.channel}` } };
}

export async function createDistrictApp(options: DistrictAppOptions): Promise<DistrictApp> {
  const { stores } = options;
  const lms = options.coursekeep === undefined
    ? lmsLiteProvider(stores, options.gradeRoutes)
    : remoteLmsProvider({ ...options.coursekeep, ...(options.gradeRoutes === undefined ? {} : { gradeRoutes: options.gradeRoutes }) });
  const districtId = (await stores.directory.load()).snapshot.district.id;
  const now = options.now ?? (() => new Date());
  const authority = authorityFor(options.authority);
  const retention = RetentionPolicy.parse(options.retention ?? { courseWorkspaceRetentionDays: 365 });
  const registry = options.registry ?? SHIPPED_REGISTRY;
  const policySource = configPolicySource(stores.config, options.defaultPolicy ?? DEFAULT_POLICY_FLOOR, options.onUnreadableConfigRevision);
  const informationOver = (directory: AcademicStore) => directoryPolicyInformation(directory, policySource, {
    relationships: [
      guardianRelationships(stores.guardianRelationships, directory, now),
      guardianGuidanceRelationships(stores.guidance.guardianGrants, stores.guardianRelationships, directory, now),
      familyAdults(stores.homeLearning),
      ...options.policySources?.relationships ?? [],
    ],
    subjects: options.policySources?.subjects ?? [],
    delegations: stores.delegations,
    now,
  });
  const information = informationOver(stores.directory);
  const rules = options.rules ?? DISTRICT_APP_RULES;
  const engine = new PolicyEngine({ information, audit: stores.audit, rules, now });
  // The same engine for explaining decisions (SCHO-175), except that it records nothing: the audit
  // trail holds only decisions that took effect.
  const simulator = new PolicyEngine({ information, audit: { record: async () => {} }, rules, now });
  const catalog = new CatalogMirror({ storage: stores.catalog, verifyRelease: options.verifyCatalogRelease ?? seedReleasesOnly });
  // Each request reads a framework's approved release at most once, rather than once for every
  // competency it resolves: a course install resolves hundreds, and reading a release is the
  // whole framework (cloned, or parsed and hashed from storage).
  const requestAlignments = (): AlignmentSource => {
    if (options.alignments !== undefined) return options.alignments;
    const approved = new Map<string, ReturnType<CatalogMirror["approvedRelease"]>>();
    return catalogAlignmentSource({
      approvedRelease: (key) => {
        let release = approved.get(key);
        if (release === undefined) {
          release = catalog.approvedRelease(key);
          approved.set(key, release);
        }
        return release;
      },
    });
  };
  // Course library (SCHO-331): reading the library needs no trust (its parts were checked as they
  // entered); this one admits nothing, so a library without a pin is still readable.
  const courseTrust = (): PublisherTrust => options.courseLibraryTrust ?? { localDomains: [], publishers: [] };
  const fundingPools = async () => effectivePools(options.fundingPools ?? [], (await stores.fundingAllocations.list()).at(-1));
  const fundingBody = async () => {
    const [report, revision] = await Promise.all([
      ledger.fundingReport(options.aiMonthlyDistrictCapUsdNano === undefined ? {} : { districtCapUsdNano: options.aiMonthlyDistrictCapUsdNano }),
      stores.fundingAllocations.list().then((revisions) => revisions.at(-1)),
    ]);
    return { report, ...(revision === undefined ? {} : { revision }) };
  };
  const ledger = new AiLedger({
    districtId,
    store: stores.ledger,
    now,
    source: {
      directory: async () => (await stores.directory.load()).snapshot,
      fundingPools,
      termClosures: () => termClosedEvents(stores.workspaces, districtId),
      modelCatalog: async () => [...(options.modelCatalog ?? [])],
      effectivePolicy: (scope) => policySource.effectivePolicy(scope),
    },
  });
  const evaluators = options.evaluators ?? builtinRegistry();
  const assessmentRuns = new AssessmentRuns({ runs: stores.assessmentRuns, rubrics: stores.rubrics, registry: evaluators, now });
  const projectsGit = options.projects === undefined
    ? undefined
    : new ArtifactsGitBackend({ plan: options.projects.plan, ledger: new InMemoryCredentialLedger() });
  const resolverFor = options.resolverFor ?? createDirectoryPrincipalResolver;
  // Devices (SCHO-261)
  const devices = new DeviceCredentials({
    districtId,
    store: stores.devices,
    secret: options.deviceTokenSecret,
    now,
    isActivePrincipal: async (principalId) =>
      (await stores.directory.load()).snapshot.principals.some((p) => p.id === principalId && p.status === "active"),
  });

  let mcpHooks: McpRuntimeHooks | undefined;

  const DEFAULT_MCP_STATUS: McpStatusBody = {
    enabled: false,
    endpoint: null,
    authMode: "off",
    issuer: null,
    allowDrafts: false,
    allowedOrigins: [],
    toolCount: 0,
  };

  function principalNameOf(snapshot: DistrictDirectorySnapshot, id: PrincipalId): string {
    return snapshot.principals.find((p) => p.id === id)?.displayName ?? id;
  }

  function delegableScopesFor(snapshot: DistrictDirectorySnapshot, principalId: PrincipalId, at: Date): McpDelegationScopeOption[] {
    const facts = subjectFactsFrom(snapshot, principalId, at);
    if (facts === undefined || !facts.active) return [];
    const options: McpDelegationScopeOption[] = [];
    const seen = new Set<string>();
    const add = (label: string, scope: McpDelegationScopeOption["scope"]) => {
      const key = JSON.stringify(scope);
      if (seen.has(key)) return;
      seen.add(key);
      options.push({ label, scope });
    };
    const admin = isDistrictAdmin(snapshot, principalId, at);
    if (admin || facts.roles.some((r) => r.scope.level === "district" && ["district-admin", "curriculum-admin"].includes(r.role))) {
      add(`Whole district (${snapshot.district.name})`, { level: "district", districtId: snapshot.district.id });
    }
    for (const school of snapshot.schools) {
      if (admin || facts.roles.some((r) => ["school-admin", "curriculum-admin"].includes(r.role) && (r.scope.level === "district" || (r.scope.level === "school" && r.scope.schoolId === school.id)))) {
        add(`School: ${school.name}`, { level: "school", districtId: snapshot.district.id, schoolId: school.id });
      }
    }
    for (const offering of snapshot.offerings) {
      const teaches = snapshot.enrollments.some((e) => e.offeringId === offering.id && e.principalId === principalId && (e.role === "teacher" || e.role === "co-teacher") && e.status === "active");
      const overSchool = facts.roles.some((r) => ["school-admin", "curriculum-admin"].includes(r.role) && r.scope.level === "school" && r.scope.schoolId === offering.schoolId);
      if (!admin && !teaches && !overSchool) continue;
      const course = snapshot.courses.find((c) => c.id === offering.courseId);
      const term = snapshot.terms.find((t) => t.id === offering.termId);
      const title = `${course?.title ?? offering.courseId} · ${offering.sectionName}${term ? ` (${term.name})` : ""}`;
      add(`Class: ${title}`, { level: "offering", districtId: offering.districtId, schoolId: offering.schoolId, offeringId: offering.id });
    }
    return options;
  }

  async function approvalListsFor(ctx: RequestContext, adminView: boolean) {
    const runner = mcpHooks?.runner();
    const session = { principal: ctx.subject, channel: ctx.caller.channel };
    const pendingRaw = runner === undefined ? [] : await runner.pendingFor(session);
    const allStored = await stores.toolApprovals.list();
    const isAdmin = adminView && isDistrictAdmin(ctx.snapshot, ctx.subject.principalId, now());
    const recentRaw = allStored
      .filter((a) => a.state !== "pending" && (isAdmin || a.subject.principalId === ctx.subject.principalId || a.decidedBy === ctx.subject.principalId))
      .toReversed()
      .slice(0, 30);
    return {
      pending: pendingRaw.map((item) => ({
        ...item,
        requesterName: principalNameOf(ctx.snapshot, item.subject.principalId),
      })),
      recent: recentRaw.map((item) => ({
        ...item,
        requesterName: principalNameOf(ctx.snapshot, item.subject.principalId),
        ...(item.decidedBy === undefined ? {} : { decidedByName: principalNameOf(ctx.snapshot, item.decidedBy) }),
      })),
    };
  }

  /**
   * The mandate a compact JWS carries, and its payload digest. The signature is not checked: the
   * digest commits to the payload, so a forged payload naming the caller as subject has its own
   * digest and can only revoke itself, never someone else's mandate.
   */
  async function agentMandateOf(jws: string): Promise<{ mandate: AgentMandate; digest: string }> {
    let mandate: AgentMandate;
    try {
      const encoded = jws.split(".")[1]!;
      const bytes = Uint8Array.from(atob(encoded.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
      mandate = parseAgentMandate(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    } catch {
      throw new EducateOsError("validation-failed", "That is not an Attest agent mandate.");
    }
    if (mandate.tenant !== districtId) throw new EducateOsError("forbidden", "That mandate is not for this district.");
    return { mandate, digest: await attestDocumentDigest(mandate) };
  }

  /**
   * Revokes one mandate after the engine allows it: as its subject (the rule needs the mandate's
   * owner, so only a shown mandate qualifies) or as a district admin. The decision is the audit
   * record, and names only the digest; a digest already revoked keeps its first revocation.
   */
  async function revokeAgentMandate(ctx: RequestContext, digest: string, subject: PrincipalId | undefined, via: "subject" | "admin") {
    await ctx.require(
      "update",
      { kind: "agent-mandate", id: digest, scope: { level: "district", districtId }, classification: "restricted", ...(subject === undefined ? {} : { ownerPrincipalId: subject }) },
      via === "admin" ? "Only a district administrator can revoke this agent mandate." : "You can revoke only agent mandates you are the subject of.",
    );
    return stores.agentMandateRevocations.revoke({ digest, revokedBy: ctx.subject.principalId, revokedAt: now().toISOString(), via });
  }

  async function mcpOverviewFor(ctx: RequestContext, adminView: boolean) {
    if (adminView) {
      await ctx.require(
        "read",
        { kind: "delegation", scope: { level: "district", districtId }, classification: "restricted" },
        "Only a district administrator can view district-wide MCP settings.",
      );
    }
    const delegationsRaw = await new Delegations({ store: stores.delegations, policy: ctx.decider, now }).list(ctx.caller);
    const visibleDelegations = adminView
      ? delegationsRaw
      : delegationsRaw.filter((d) => d.grantorPrincipalId === ctx.subject.principalId);
    const tokensRaw = await stores.mcpTokens.list();
    const visibleTokens = tokensRaw.filter((t) => adminView || t.principalId === ctx.subject.principalId);
    const approvals = await approvalListsFor(ctx, adminView);
    const registeredClients = adminView ? (await mcpHooks?.registeredClients?.() ?? []) : [];
    return {
      status: mcpHooks?.status ?? DEFAULT_MCP_STATUS,
      delegations: visibleDelegations.toReversed().map((d) => ({ ...d, grantorName: principalNameOf(ctx.snapshot, d.grantorPrincipalId) })),
      tokens: visibleTokens.toReversed().map((t) => ({ ...toMcpBearerTokenView(t), principalName: principalNameOf(ctx.snapshot, t.principalId) })),
      pendingApprovals: approvals.pending,
      recentApprovals: approvals.recent,
      registeredClients,
      scopes: delegableScopesFor(ctx.snapshot, ctx.subject.principalId, now()),
      tools: mcpHooks?.tools() ?? [],
    };
  }

  // Operations (SCHO-263): AI figures come from the district's own ledger, authoritative for budgets.
  const aiUsage: OpsAiUsage = {
    async month() {
      const period = now().toISOString().slice(0, 7);
      const events = (await ledger.usageEvents()).filter((event) => event.occurredAt.startsWith(period));
      const report = await ledger.fundingReport();
      let cost = 0n;
      for (const event of events) cost += BigInt(event.chargedUsdNano);
      return {
        requests: events.length,
        tokensIn: events.reduce((total, e) => total + e.inputTokens + e.cacheReadTokens + e.cacheWriteTokens, 0),
        tokensOut: events.reduce((total, e) => total + e.outputTokens, 0),
        cacheHits: events.filter((e) => e.cacheReadTokens > 0).length,
        costUsdNanos: Number(cost),
        ...(report.pools.length === 0 ? {} : { budgetUsdNanos: Number(BigInt(report.generativeAllocationUsdNano)) }),
      };
    },
    async principalMonth(principalId) {
      const period = now().toISOString().slice(0, 7);
      let cost = 0n;
      for (const event of await ledger.usageEvents()) {
        if (event.principalId === principalId && event.occurredAt.startsWith(period)) cost += BigInt(event.chargedUsdNano);
      }
      return Number(cost);
    },
  };
  const ops = new DistrictOps({
    store: stores.ops,
    directory: stores.directory,
    devices,
    authority,
    release: options.release ?? {},
    analytics: options.opsAnalytics,
    ai: aiUsage,
    now,
  });

  /** The roster sync the head configuration revision sets up: its provider, settings and source, or why it cannot run. */
  async function rosterSyncSetup(): Promise<{ provider: string; settings?: RosterSyncSettings; source?: oneroster.RosterSource; reason?: string }> {
    const head = (await stores.config.list()).at(-1);
    if (head === undefined) return { provider: "none", reason: "no configuration revision has been applied" };
    const desired = DesiredState.safeParse(head.desired);
    if (!desired.success) return { provider: "unknown", reason: "the head configuration revision cannot be read" };
    const { rostering } = desired.data;
    const { provider, identityMapping, schedule, removalHold } = rostering;
    if (identityMapping === undefined) return { provider, reason: "the roster has no identity mapping" };
    const built = options.rosterSource?.(rostering) ?? { reason: `this deployment has no roster source for ${provider}` };
    if ("reason" in built) return { provider, reason: built.reason };
    try {
      for (const kind of DIRECTORY_ENTITY_KINDS) assertSyncWritable(authority, kind, built.source.system ?? "oneroster");
    } catch (error) {
      if (error instanceof EducateOsError) return { provider, reason: `the roster does not own the directory: ${error.message}` };
      throw error;
    }
    const settings: RosterSyncSettings = {
      identityMapping,
      ...(schedule === undefined ? {} : { schedule }),
      ...(removalHold === undefined ? {} : { removalHold }),
    };
    return { provider, settings, source: built.source };
  }

  /**
   * What a Classroom grade read needs (SCHO-403): the source, whether the roster is Classroom, its
   * source map, and the course each offering's grades are returned to (ADR-0018).
   */
  async function classroomGradesInput(): Promise<ClassroomGradesInput> {
    const routedCourse = async (offeringId: OfferingId) => {
      const { officialGrades } = await lms.bindingFor(offeringId);
      return officialGrades.state === "returned" && officialGrades.via === "google-classroom" ? officialGrades.courseId : undefined;
    };
    const base = { source: options.classroomGrades, onUnavailable: options.onClassroomGradesUnavailable, routedCourse };
    if (options.classroomGrades === undefined) return { ...base, classroomRostered: false, sources: oneroster.EMPTY_SOURCE_MAP };
    const head = (await stores.config.list()).at(-1);
    const desired = head === undefined ? undefined : DesiredState.safeParse(head.desired);
    const classroomRostered = desired?.success === true && desired.data.rostering.provider === "google-classroom";
    return { ...base, classroomRostered, sources: classroomRostered ? await stores.rosterSources.load() : oneroster.EMPTY_SOURCE_MAP };
  }

  /**
   * One roster sync at a time: the sync record has no version check, so a scheduled run and an
   * administrator's run that overlapped (each provider call lets other requests in) could save
   * over each other's mirror and cursors. A second caller is told one is running.
   */
  let rosterSyncRunning = false;
  async function exclusiveRosterSync<T>(busy: () => T, run: () => Promise<T>): Promise<T> {
    if (rosterSyncRunning) return busy();
    rosterSyncRunning = true;
    try {
      return await run();
    } finally {
      rosterSyncRunning = false;
    }
  }

  /**
   * The caller's own student archive (SCHO-371): the exporter asks the engine about every item as
   * the caller, so what the archive holds is exactly what policy lets them export, each decision
   * audited. `student.exportArchive` and `student.exportClr` both export through it.
   */
  function exportStudentArchive(ctx: RequestContext) {
    const exporter = new StudentArchiveExporter({
      artifacts: ctx.artifacts(),
      workspaces: ctx.workspaces(),
      directory: stores.directory,
      policy: ctx.decider,
      records: new DistrictStudentRecordSource({ assessment: lms.recordsFor(ctx.caller.principal.principalId), studio: stores.contentStudio, directory: stores.directory }),
      mappings: stores.exportMappings,
      now,
    });
    return exporter.exportStudentArchive(ctx.caller);
  }

  /** The deployment's CLR issuance, or `unavailable` (ADR-0009). */
  function requireClr(): DistrictClr {
    if (options.clr === undefined) {
      throw new EducateOsError("unavailable", "Comprehensive Learner Record export is not available: the district has not configured a credential issuer.");
    }
    return options.clr;
  }

  /**
   * Issues `learner`'s CLR over `exported`, which must be the archive just exported about them, in
   * the format asked for. With `offerings`, only achievements in those classes are offered.
   */
  async function issueClr(
    ctx: RequestContext,
    clr: DistrictClr,
    exported: StudentArchiveExport,
    learner: PrincipalId,
    mediaType: "application/vc+jwt" | "application/vc+ld+json",
    offerings?: ReadonlySet<OfferingId>,
  ) {
    const { bytes, manifest } = exported;
    const archive = await validateArchive(bytes);
    const issuer = clr.issuer(async (issued, subject) => {
      if (issued.manifest.exportId !== manifest.exportId || subject !== manifest.subject) {
        throw new EducateOsError("forbidden", "A credential is issued only over the archive just exported for its learner.");
      }
      return districtClrSubject(
        ctx.snapshot,
        await stores.rosterSources.load(),
        await lms.recordsFor(ctx.caller.principal.principalId).studentGradeVersions(learner),
        learner,
        await stores.competencyAttainments.listForStudent(learner),
        offerings,
      );
    });
    const signed = await issuer.issue(archive, manifest.subject, { mediaType });
    return {
      fileName: `educateos-clr-${manifest.exportedAt.slice(0, 10)}.${signed.mediaType === CLR_MEDIA_TYPE ? "jwt" : "jsonld"}`,
      mediaType: signed.mediaType,
      credential: new TextDecoder().decode(signed.bytes),
    };
  }

  /** The competency attainments of the district, decided as `ctx`'s caller (ADR-0009 A2). */
  function competencyAttainmentsFor(ctx: RequestContext): CompetencyAttainments {
    return new CompetencyAttainments({
      store: stores.competencyAttainments,
      policy: ctx.decider,
      snapshot: ctx.snapshot,
      submissionOwner: (submissionId) => lms.recordsFor(ctx.caller.principal.principalId).submissionOwner(submissionId),
      approvedGoals: async (offeringId) => {
        const offering = ctx.snapshot.offerings.find((o) => o.id === offeringId);
        const course = ctx.snapshot.courses.find((c) => c.id === offering?.courseId);
        return course === undefined ? [] : (await learningGoalsFor(catalog, course)).goals;
      },
      now,
    });
  }

  async function requireStudentLearning(ctx: RequestContext, studentId: PrincipalId, action: "read" | "configure" | "delete"): Promise<void> {
    await ctx.require(action, { kind: "learning-guidance", id: studentId, ownerPrincipalId: studentId, scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can manage student learning-record disposition.");
    if (!ctx.snapshot.principals.some((p) => p.id === studentId && p.kind === "student" && p.districtId === districtId)) throw new EducateOsError("not-found", "We couldn't find that student in this district.");
  }

  /** The directory as a OneRoster export for Apple School Manager, once the caller may export the district. */
  async function oneRosterExport(ctx: RequestContext): Promise<oneroster.OneRosterExport> {
    await ctx.require("export", { kind: "district", scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can export the roster.");
    return oneroster.directoryToOneRoster(ctx.snapshot, { now: now(), ...(options.roster === undefined ? {} : { issuer: options.roster.issuer }) });
  }

  /** Everything one request uses, built around a decider that audits under its correlation ID. */
  class RequestContext {
    readonly correlationId: string;
    readonly principal: RequestPrincipal;
    readonly snapshot: DistrictDirectorySnapshot;
    readonly caller: Caller;
    readonly decider: PolicyDecider;
    readonly authorizer: Authorizer;
    readonly origin: string;
    /** The district's approved standards, as this request resolves alignments against them. */
    readonly alignments: AlignmentSource = requestAlignments();
    /** The browser's open child session (ADR-0016), resolved before any handler runs. */
    childSession: ChildSession | undefined = undefined;

    constructor(
      correlationId: string,
      principal: RequestPrincipal,
      snapshot: DistrictDirectorySnapshot,
      origin: string,
      channel: RequestChannel = "http",
      delegationId?: VerifiedPrincipal["delegationId"],
    ) {
      this.correlationId = correlationId;
      this.principal = principal;
      this.snapshot = snapshot;
      this.origin = origin;
      this.caller = {
        principal: {
          principalId: principal.principalId,
          districtId: principal.districtId,
          ...(delegationId === undefined ? {} : { delegationId }),
        },
        channel,
        correlationId,
      };
      this.decider = { decide: (request) => engine.decide(request, { correlationId }) };
      this.authorizer = { authorize: async (request) => (await this.decider.decide(request)).decision };
    }

    get subject() {
      return this.caller.principal;
    }

    homeLearning(): HomeLearningService {
      if (options.homeLearning === undefined) throw new EducateOsError("not-found", "Home learning isn't offered here.");
      const contact = options.homeLearning.contact;
      return new HomeLearningService({
        store: stores.homeLearning, authorizer: this.authorizer, districtId, now, ...homeLearningRetention(),
        operator: { name: this.snapshot.district.name, ...(contact === undefined ? {} : { contact }) },
      });
    }

    async deleteOwnPrincipal(): Promise<void> {
      await deleteCommunityPrincipal(stores.directory, this.subject.principalId);
    }

    academics(): AcademicDirectory {
      return new AcademicDirectory({ store: stores.directory, authority, authorizer: this.authorizer, now });
    }

    workspaces(): WorkspaceDirectory {
      return new WorkspaceDirectory({ workspaces: stores.workspaces, directory: stores.directory, policy: this.decider, retention, now });
    }

    artifacts(): LearningArtifacts {
      return new LearningArtifacts({
        records: stores.artifactRecords,
        content: stores.artifactContent,
        workspaces: stores.workspaces,
        directory: stores.directory,
        policy: this.decider,
        approvedExternalHosts: options.approvedExternalHosts ?? [],
        now,
      });
    }

    assessment(): AssessmentService {
      return new AssessmentService({
        records: stores.assessment,
        artifacts: this.artifacts(),
        content: stores.artifactContent,
        directory: stores.directory,
        policy: this.decider,
        now,
      });
    }

    ci(): AssessmentCi {
      return new AssessmentCi({ assessment: this.assessment(), runs: assessmentRuns });
    }

    /** The Content Studio, importing URLs with `fetch` (the district's import fetch unless given another, as a course install's readings are). */
    studio(fetch: ImportFetch = options.importFetch): ContentStudio {
      return new ContentStudio({
        districtId,
        storage: stores.contentStudio,
        authorizer: this.authorizer,
        channel: this.caller.channel,
        fetch,
        // Uploads are not offered by this application yet, so no malware scanner is configured.
        scanner: undefined,
        alignments: this.alignments,
        ...(options.contentReviewer === undefined ? {} : { reviewer: options.contentReviewer }),
        now: () => now().toISOString(),
      });
    }

    curriculum(): CurriculumService {
      return new CurriculumService({
        districtId,
        directory: this.snapshot,
        authorizer: this.authorizer,
        channel: this.caller.channel,
        releases: contentStudioReleases(stores.contentStudio),
        alignments: this.alignments,
        aiHelpPolicy: options.aiHelp ?? { layersFor: async () => ({ district: "full" }) },
        publisher: stores.codex,
        storage: stores.curriculum,
        now: () => now().toISOString(),
      });
    }

    projects(): ProjectArtifacts {
      if (projectsGit === undefined) throw new EducateOsError("unavailable", "Projects are not enabled in this district.");
      return new ProjectArtifacts({
        artifacts: this.artifacts(),
        git: projectsGit,
        workspaces: stores.workspaces,
        directory: stores.directory,
        policy: this.decider,
        now,
      });
    }

    // Guardians (ADR-0012, SCHO-188)
    guardianRelationships(): GuardianRelationships {
      return new GuardianRelationships({ store: stores.guardianRelationships, directory: stores.directory, policy: this.decider, now });
    }

    guardianInvitations(): GuardianInvitations {
      return guardianInvitationsFor(this.decider);
    }

    async publishedAnnouncements(offeringId: OfferingId): Promise<Announcement[]> {
      const listed = await communicationFor(this.decider, this.assessment()).listAnnouncements(this.caller, offeringId).catch((error: unknown) => {
        if (error instanceof EducateOsError && error.code === "not-found") return undefined;
        throw error;
      });
      return (listed?.announcements ?? []).filter((view) => view.published).map((view) => view.announcement);
    }

    identityLinks(): IdentityLinkAdminService {
      return new IdentityLinkAdminService({ store: stores.identityLinks, directory: stores.directory, policy: this.decider, now });
    }

    /** The offering's full scope, from the directory. */
    offeringScope(offeringId: OfferingId): OfferingScope {
      const offering = this.snapshot.offerings.find((o) => o.id === offeringId);
      if (offering === undefined) throw new EducateOsError("not-found", `offering ${offeringId} was not found.`);
      return { level: "offering", districtId: offering.districtId, schoolId: offering.schoolId, offeringId: offering.id };
    }

    /** Planner operations use the existing course policy, with explicit active enrollment checks. */
    async plannerAccess(offeringId: OfferingId, teacher: boolean, write = false) {
      const scope = this.offeringScope(offeringId);
      if (teacher) {
        if (!this.snapshot.enrollments.some((e) => e.offeringId === offeringId && e.principalId === this.principal.principalId && ["teacher", "co-teacher"].includes(e.role) && e.status === "active")) throw new EducateOsError("forbidden", "Only this class's active teachers can use its planner review.");
        await this.require(write ? "create" : "read", { kind: write ? "activity" : "rubric", scope, classification: "teacher-only" }, "Only this class's teachers can manage planner invitations and shared evidence.");
      } else {
        this.plannerStudent(offeringId, this.principal.principalId);
        await this.require(write ? "update" : "read", { kind: write ? "submission" : "offering", scope, classification: "course", ...(write ? { ownerPrincipalId: this.principal.principalId } : {}) }, "You cannot use this class's planner.");
      }
      const plans = (await stores.planner.list(offeringId)).filter((p) => teacher || p.studentId === this.principal.principalId);
      return teacher || write ? plans : Promise.all(plans.map((plan) => this.plannerStudentView(plan)));
    }

    /** Preserve archived evidence while showing current availability without rewriting stored history. */
    async plannerStudentView(plan: PlannerPlan): Promise<PlannerPlan> {
      const view = structuredClone(plan);
      for (const opportunity of view.opportunities) {
        delete opportunity.unavailableReason;
        try { await this.plannerApproved(opportunity, plan.offeringId); }
        catch (error) {
          if (!(error instanceof EducateOsError) || error.code !== "conflict") throw error;
          opportunity.unavailableReason = error.message;
        }
      }
      return view;
    }

    plannerStudent(offeringId: OfferingId, studentId: PrincipalId) {
      if (!this.snapshot.principals.some((p) => p.id === studentId && p.kind === "student" && p.status === "active") || !this.snapshot.enrollments.some((e) => e.offeringId === offeringId && e.principalId === studentId && e.role === "student" && e.status === "active")) {
        throw new EducateOsError("not-found", "This student is not actively enrolled in the class.");
      }
    }

    async plannerCreate(offeringId: OfferingId, studentId: PrincipalId, goal: string, skills: PlannerPlan["skills"], teacher: boolean, focus?: string): Promise<PlannerPlan> {
      const plans = await this.plannerAccess(offeringId, teacher, true);
      this.plannerStudent(offeringId, studentId);
      const offering = this.snapshot.offerings.find((o) => o.id === offeringId)!;
      const course = this.snapshot.courses.find((c) => c.id === offering.courseId);
      const levels = course === undefined ? undefined : educationLevelsOf(course.gradeBand);
      if (levels === undefined || (!["06", "07"].some((l) => levels.has(l)))) throw new EducateOsError("conflict", "Reviewed coaching lessons currently cover grades 6 and 7. No alignment is inferred for other grades.");
      if (focus && !levels.has(focus.startsWith("W.") ? focus.split(".")[1]!.padStart(2, "0") : focus[0]!.padStart(2, "0"))) throw new EducateOsError("conflict", "Choose a focus within this class grade band.");
      const createdAt = now().toISOString();
      const prior = plans.filter((p) => p.studentId === studentId);
      // Teacher-approved recipes decide the connection. Until a class has made a recipe
      // decision the fixed mapping still applies; after that, no recipe means no connection.
      const recipes = await resolveClassRecipes(catalog, await stores.guidance.records.list(offeringId), recipeClassOf(this.snapshot, offeringId));
      const opportunities = recipes.engaged ? plannerRecipeOpportunities(recipes.resolved, goal, prior, createdAt, focus) : await plannerOpportunities(catalog, goal, prior, createdAt, levels, focus);
      const plan: PlannerPlan = {
        id: crypto.randomUUID(), revision: 1, offeringId, studentId, goal, skills,
        source: teacher ? "teacher" : "student", authorId: this.principal.principalId,
        authorName: this.snapshot.principals.find((p) => p.id === this.principal.principalId)!.displayName,
        createdAt, opportunities,
      };
      // Whatever produced an opportunity, its standard must be in the approved release now.
      for (const opportunity of opportunities) await this.plannerApproved(opportunity, offeringId);
      await stores.planner.save(plan, 0);
      return plan;
    }

    /** New work and recommendations cannot use a withdrawn release, a hidden item, or an item the release does not contain. */
    async plannerApproved(opportunity: PlannerPlan["opportunities"][number], offeringId: OfferingId) {
      const state = await catalog.get(opportunity.frameworkKey);
      const release = state?.releases.find((r) => r.status === "approved" && r.release.contentDigest === opportunity.releaseDigest);
      const member = release?.release.content.nodes?.some((n) => n.uri === opportunity.node.uri && n.humanCodingScheme === opportunity.node.humanCodingScheme) === true;
      if (!member || state!.overlays.some((o) => o.nodeUri === opportunity.node.uri && o.hidden === true)) throw new EducateOsError("conflict", "These standards are no longer approved. Make a new plan with your teacher.");
      if (opportunity.recipe) {
        const recipes = await resolveClassRecipes(catalog, await stores.guidance.records.list(offeringId), recipeClassOf(this.snapshot, offeringId));
        const recipe = opportunity.recipe;
        if (!recipes.resolved.some((r) => r.record.recipeId === recipe.recipeId && r.record.version === recipe.version && r.record.contentDigest === recipe.contentDigest && r.releaseDigest === opportunity.releaseDigest && r.node.uri === opportunity.node.uri)) {
          throw new EducateOsError("conflict", "This recipe version is withdrawn, replaced, paused or no longer approved for this class. Your earlier work is kept; make a new plan with your teacher.");
        }
      }
    }

    /** Requires the engine to allow `action` on a resource, answering `forbidden` otherwise. */
    async require(action: Action, resource: ResourceRef, message: string): Promise<void> {
      const term = resource.scope.level === "district" || resource.scope.level === "school"
        ? undefined
        : this.snapshot.terms.find((t) => t.id === this.snapshot.offerings.find((o) => o.id === (resource.scope as OfferingScope).offeringId)?.termId);
      const { decision } = await this.decider.decide({
        subject: this.subject,
        action,
        resource,
        context: { channel: this.caller.channel, ...(term === undefined ? {} : { termState: term.state }) },
      });
      if (decision.effect !== "allow") throw new EducateOsError("forbidden", message);
    }

    /** Requires the engine to allow `action` on a district-level resource, answering `forbidden` otherwise. */
    async requireDistrict(action: Action, kind: ResourceRef["kind"]): Promise<void> {
      await this.require(action, { kind, scope: { level: "district", districtId }, classification: "district-internal" }, "Only a district administrator can do this.");
    }

    /** The services a course install in `offeringId` acts through, as this request's caller (SCHO-331). */
    async courseInstall(offeringId: OfferingId, plan: Awaited<ReturnType<typeof planLibraryInstall>>): Promise<CourseInstallServices> {
      const offering = this.offeringScope(offeringId);
      // Installing a course authors the class's activities and content: refused at once to anyone who could not.
      await this.require("create", { kind: "activity", scope: offering, classification: "teacher-only" }, "Only the class's teachers can install a course in it.");
      return {
        offering,
        caller: this.caller,
        snapshot: this.snapshot,
        curriculum: this.curriculum(),
        content: this.courseContent(),
        studio: this.studio(readingsFetch(plan.imports)),
        assessment: this.assessment(),
        signRubric: async (draft) => {
          await this.require("create", { kind: "rubric", scope: offering, classification: "teacher-only" }, "Only the class's teachers can sign its rubrics.");
          const release = await signRubricRelease(draft, this.caller, evaluators, now());
          await stores.rubrics.put(release);
          return { rubricId: release.rubricId, version: release.version };
        },
        isApproved: async (frameworkKey, competencyUri) => (await this.alignments.resolve(frameworkKey, competencyUri)) !== undefined,
        store: stores.courseLibrary,
        now: () => now().toISOString(),
      };
    }

    courseContent(): CourseContentService {
      return new CourseContentService({
        districtId,
        directory: this.snapshot,
        authorizer: this.authorizer,
        channel: this.caller.channel,
        storage: stores.courseContent,
        installations: stores.curriculum,
        now: () => now().toISOString(),
      });
    }

    /** An offering's roster with each enrolled principal's display name. */
    async rosterWithNames(offeringId: OfferingId) {
      const roster = await this.academics().roster(this.caller, offeringId);
      return roster.map((enrollment) => ({
        enrollment,
        displayName: this.snapshot.principals.find((p) => p.id === enrollment.principalId)?.displayName ?? "",
      }));
    }

    rosterConfig(): oneroster.OneRosterImportConfig {
      return options.roster ?? { issuer: this.snapshot.district.trustedIssuers[0]!, subject: { field: "username" } };
    }

    // Gradebook (SCHO-187)
    gradebook(): GradebookService {
      return new GradebookService({ records: stores.assessment, gradebooks: stores.gradebooks, directory: stores.directory, policy: this.decider, now });
    }

    // Discussions (SCHO-190).
    discussions(): DiscussionService {
      return new DiscussionService({
        districtId,
        directory: this.snapshot,
        authorizer: this.authorizer,
        channel: this.caller.channel,
        storage: stores.discussions,
        courseContent: stores.courseContent,
        assignmentsIn: async (offeringId) => (await lms.recordsFor(this.caller.principal.principalId).assignmentsIn(districtId, offeringId)).map((a) => a.id),
        ...(options.discussionScreening === undefined ? {} : { screening: options.discussionScreening }),
        ...(options.unscreenedStudentPosts === undefined ? {} : { unscreenedStudentPosts: options.unscreenedStudentPosts }),
        now: () => now().toISOString(),
      });
    }

    // Quizzes (SCHO-191)
    quizzes(): QuizService {
      return new QuizService({
        districtId,
        directory: this.snapshot,
        authorizer: this.authorizer,
        channel: this.caller.channel,
        storage: stores.quizzes,
        courseContent: stores.courseContent,
        grading: quizGrading({
          records: stores.assessment,
          assessment: this.assessment(),
          artifacts: this.artifacts(),
          workspaces: this.workspaces(),
          correlationId: this.correlationId,
          directory: this.snapshot,
        }),
        now: () => now().toISOString(),
      });
    }

    /** The display names of principals, by ID, for those the directory knows. */
    namesOf(ids: Iterable<string>) {
      const wanted = new Set(ids);
      return this.snapshot.principals.filter((p) => wanted.has(p.id)).map((p) => ({ principalId: p.id, displayName: p.displayName }));
    }

    /** The display names of the principals who wrote `posts`, and of those who reported them (which only staff views carry). */
    discussionAuthors(posts: readonly ({ authorId: string; flags?: readonly ({ kind: string; by?: string })[] } | object)[]) {
      const ids = new Set(posts.flatMap((post) => ("authorId" in post
        ? [post.authorId, ...(post.flags ?? []).flatMap((flag) => (flag.kind === "report" && flag.by !== undefined ? [flag.by] : []))]
        : [])));
      return this.snapshot.principals.filter((p) => ids.has(p.id)).map((p) => ({ principalId: p.id, displayName: p.displayName }));
    }
  }

  /**
   * An unlinked sign-in's error, marked `awaitingApproval` when that sign-in already asked to be
   * linked and an administrator has not decided yet (a guardian who accepted an invitation), so the
   * Learning Home can say "wait" instead of "send this ID" (SCHO-222). Any other error is unchanged.
   */
  const withLinkRequest = async (error: unknown): Promise<unknown> => {
    if (!(error instanceof UnlinkedSignInError)) return error;
    const { issuer, subject } = error.signIn;
    const waiting = (await stores.identityLinks.read()).open()
      .some((request) => request.kind === "identity-link" && request.link.identity.issuer === issuer && request.link.identity.subject === subject);
    return waiting ? new UnlinkedSignInError({ issuer, subject, awaitingApproval: true }, error.message) : error;
  };

  const guardianInvitationsFor = (decider: PolicyDecider) => new GuardianInvitations({
    store: stores.guardianInvitations,
    relationships: new GuardianRelationships({ store: stores.guardianRelationships, directory: stores.directory, policy: decider, now }),
    relationshipStore: stores.guardianRelationships,
    identityLinks: stores.identityLinks,
    directory: stores.directory,
    now,
  });

  // Communication (SCHO-189): the service over a decider, and its assessment reads through the same one.
  const communicationFor = (decider: PolicyDecider, assessment: AssessmentService = systemAssessment(decider), directory: AcademicStore = stores.directory) =>
    new CommunicationService({
      districtId,
      stores: stores.communication,
      directory,
      decider,
      assessment,
      ...(options.mail === undefined ? {} : { mail: options.mail }),
      ...(options.appUrl === undefined ? {} : { appUrl: options.appUrl }),
      now,
    });
  function systemAssessment(decider: PolicyDecider, directory: AcademicStore = stores.directory): AssessmentService {
    const artifacts = new LearningArtifacts({
      records: stores.artifactRecords,
      content: stores.artifactContent,
      workspaces: stores.workspaces,
      directory,
      policy: decider,
      approvedExternalHosts: options.approvedExternalHosts ?? [],
      now,
    });
    return new AssessmentService({ records: stores.assessment, artifacts, content: stores.artifactContent, directory, policy: decider, now });
  }
  // The weekly family digest goes out over the district's own guardian relationships (ADR-0012,
  // SCHO-188): the store the guardian routes and the policy engine read.
  const familyDigest = (communication: CommunicationService) =>
    new FamilyDigest({
      communication,
      stores: stores.communication,
      directory: stores.directory,
      guardians: stores.guardianRelationships,
      ...(options.mail === undefined ? {} : { mail: options.mail }),
      ...(options.appUrl === undefined ? {} : { appUrl: options.appUrl }),
      now,
    });
  const jobDecider: PolicyDecider = { decide: (request, decideOptions) => engine.decide(request, decideOptions) };
  /**
   * The notification sweep's screen (SCHO-370): the same reads and decisions over one read of the
   * directory, recording none, so an hour in which nothing changed writes nothing and reads the
   * directory once. Only students it finds owed a notification are synced through `jobDecider`,
   * whose decisions are recorded as any other system read is.
   */
  async function notificationScreen(): Promise<CommunicationService> {
    const directory = await directoryAsRead(stores.directory);
    const quiet = new PolicyEngine({ information: informationOver(directory), audit: { record: async () => {} }, rules, now });
    return communicationFor(quiet, systemAssessment(quiet, directory), directory);
  }
  /** The calendar feed: the one route a token alone authorizes, so it is served before sign-in. */
  async function serveCalendarFeed(request: Request, correlationId: string): Promise<Response | undefined> {
    const match = /^\/api\/calendar\/([^/]+)\.ics$/.exec(new URL(request.url).pathname);
    if (match === null || request.method !== "GET") return undefined;
    const decider: PolicyDecider = { decide: (decision) => engine.decide(decision, { correlationId }) };
    // A token is base64url, so it needs no decoding; anything else is simply not a token.
    const ics = await communicationFor(decider).feedIcs(match[1]!);
    if (ics === undefined) throw new EducateOsError("not-found", "No such calendar.");
    return new Response(ics, {
      status: 200,
      headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", [CORRELATION_HEADER]: correlationId },
    });
  }

  /** A guardian's home-learning status for `me.get` (ADR-0016): whether they have a family, and who is practicing here. */
  async function homeLearningStatus(ctx: RequestContext): Promise<NonNullable<RouteResponse<"me.get">["homeLearning"]>> {
    const hasFamily = await stores.homeLearning.familyOfAdult(ctx.subject.principalId) !== undefined;
    if (ctx.childSession === undefined) return { hasFamily, childSession: null };
    const { learner } = await ctx.homeLearning().practiceHome(ctx.subject, ctx.childSession);
    return { hasFamily, childSession: { learnerId: learner.id, displayName: learner.displayName, avatar: learner.avatar } };
  }

  type Handlers = { [N in Exclude<RouteName, GuardianRouteName | GuidanceRouteName | HomeLearningRouteName | OnboardingRouteName | OperationRouteName>]: (ctx: RequestContext, input: ParsedRouteInput<N>) => Promise<RouteResponse<N>> };

  /**
   * Runs a route bound to an academic operation (SCHO-173): its path parameters and body are the
   * operation's input, run through `invokeOperation` on the request's `rest` channel, the same
   * handler and decisions an agent's tool call gets. A body cannot name a different record than
   * the path, because the route's body schemas never carry the path's fields.
   */
  async function runOperation(ctx: RequestContext, operation: AcademicOperationName, input: { params?: object; body?: object }): Promise<unknown> {
    const caller = { ...ctx.caller, correlationId: ctx.correlationId };
    const outcome = await invokeOperation(ACADEMIC_OPERATIONS[operation], ctx.academics(), caller, { ...input.body, ...input.params });
    if (!outcome.ok) throw new EducateOsError(outcome.error.code, outcome.error.message);
    return outcome.value;
  }

  const handlers: Handlers = {
    "student.plannerKnowledge": async (ctx, { params }) => plannerKnowledge(await ctx.plannerAccess(params.offeringId, false), params.offeringId, ctx.principal.principalId),
    "student.plannerCoach": async (ctx, { params, body }) => {
      const plan = (await ctx.plannerAccess(params.offeringId, false, true)).find((p) => p.id === params.planId);
      const opportunity = plan?.opportunities.find((o) => o.id === params.opportunityId);
      if (!plan || !opportunity) throw new EducateOsError("not-found", "This opportunity was not found.");
      if (plan.revision !== body.revision) throw plannerConflict();
      if (opportunity.decision !== "accepted" || opportunity.challenge) throw new EducateOsError("conflict", "Accept this opportunity first. Shared challenge evidence cannot be changed.");
      await ctx.plannerApproved(opportunity, params.offeringId);
      opportunity.coaching ??= { lesson: plannerLesson(opportunity.code), step: 0, mode: "instruction", hints: 0, events: [], source: "curriculum" };
      advancePlannerCoach(opportunity.coaching, body.action, now().toISOString());
      if (body.action === "show") {
        const learnerOfferings = new Set(ctx.snapshot.enrollments.filter((e) => e.principalId === plan.studentId && e.role === "student" && e.status === "active").map((e) => e.offeringId));
        const learnerCourses = ctx.snapshot.offerings.filter((o) => learnerOfferings.has(o.id)).map((o) => ctx.snapshot.courses.find((c) => c.id === o.courseId));
        const bands = learnerCourses.map((c) => c && educationLevelsOf(c.gradeBand));
        const levels = bands.length > 0 && bands.every((b) => b !== undefined) ? new Set(bands.flatMap((b) => [...b!])) : undefined;
        opportunity.coaching.aiStatus = await plannerExplanation({ options: options.plannerAi, policy: { layersFor: async (scope) => {
          const effective = await policySource.effectivePolicy(scope);
          if (effective.aiSpending === "disabled") return { district: "none" };
          return options.aiHelp ? options.aiHelp.layersFor(scope) : { district: effective.aiHelp ?? "none" };
        } }, governor: ledgerGovernor(ledger), scope: ctx.offeringScope(params.offeringId), levels, plan, opportunity, allowAi: body.allowAi });
      }
      await ctx.plannerApproved(opportunity, params.offeringId);
      plan.revision++;
      await stores.planner.save(plan, body.revision);
      return ctx.plannerStudentView(plan);
    },
    "student.plannerChallenge": async (ctx, { params, body }) => {
      const plan = (await ctx.plannerAccess(params.offeringId, false, true)).find((p) => p.id === params.planId);
      const opportunity = plan?.opportunities.find((o) => o.id === params.opportunityId);
      if (!plan || !opportunity) throw new EducateOsError("not-found", "This opportunity was not found.");
      if (plan.revision !== body.revision) throw plannerConflict();
      const start = opportunity.coaching?.events.find((e) => e.action === "try");
      if (opportunity.decision !== "accepted" || opportunity.response === undefined || !start || opportunity.challenge) throw new EducateOsError("conflict", "Share your project response and choose Try myself first. Each challenge is shared once.");
      await ctx.plannerApproved(opportunity, params.offeringId);
      opportunity.challenge = { text: body.text, reflection: body.reflection, assistance: body.assistance, startedAt: start.at, sharedAt: now().toISOString(), source: "student-practice", helpEvents: opportunity.coaching!.events.filter((e) => e.action === "hint" || e.action === "show").length };
      plan.revision++;
      await stores.planner.save(plan, body.revision);
      return ctx.plannerStudentView(plan);
    },
    "student.planner": (ctx, { params }) => ctx.plannerAccess(params.offeringId, false),
    "student.planGoal": (ctx, { params, body }) => ctx.plannerCreate(params.offeringId, ctx.principal.principalId, body.goal, body.skills, false, body.focus),
    "teacher.planner": async (ctx, { params }) => (await ctx.plannerAccess(params.offeringId, true)).flatMap((p) => {
      const view = plannerTeacherView(p);
      return view === undefined ? [] : [view];
    }),
    "teacher.plannerInvite": async (ctx, { params, body }) => plannerTeacherView(await ctx.plannerCreate(params.offeringId, body.studentId, body.goal, body.skills, true, body.focus))!,
    "student.plannerDecision": async (ctx, { params, body }) => {
      const plan = (await ctx.plannerAccess(params.offeringId, false, true)).find((p) => p.id === params.planId);
      const opportunity = plan?.opportunities.find((o) => o.id === params.opportunityId);
      if (plan === undefined || opportunity === undefined) throw new EducateOsError("not-found", "This opportunity was not found.");
      if (plan.revision !== body.revision) throw plannerConflict();
      if (opportunity.response !== undefined) throw new EducateOsError("conflict", "This response has already been shared.");
      if (body.decision === "accepted") await ctx.plannerApproved(opportunity, params.offeringId);
      opportunity.decision = body.decision;
      plan.revision++;
      await stores.planner.save(plan, body.revision);
      return ctx.plannerStudentView(plan);
    },
    "student.plannerShare": async (ctx, { params, body }) => {
      const plan = (await ctx.plannerAccess(params.offeringId, false, true)).find((p) => p.id === params.planId);
      const opportunity = plan?.opportunities.find((o) => o.id === params.opportunityId);
      if (plan === undefined || opportunity === undefined) throw new EducateOsError("not-found", "This opportunity was not found.");
      if (plan.revision !== body.revision) throw plannerConflict();
      if (opportunity.decision !== "accepted" || opportunity.response !== undefined) throw new EducateOsError("conflict", "Accept the opportunity first. A shared response cannot be replaced.");
      await ctx.plannerApproved(opportunity, params.offeringId);
      const activityEvidence = body.activityEvidenceId === undefined ? undefined : await plannerActivityEvidence({ source: options.plannerActivityEvidence, reference: body.activityEvidenceId, districtId, plan, opportunity, assistance: body.assistance });
      await ctx.plannerApproved(opportunity, params.offeringId);
      opportunity.response = { text: body.text, assistance: body.assistance, ...(activityEvidence ? { activityEvidence } : {}), sharedAt: now().toISOString() };
      plan.revision++;
      await stores.planner.save(plan, body.revision);
      return ctx.plannerStudentView(plan);
    },
    "teacher.plannerReview": async (ctx, { params, body }) => {
      const plan = (await ctx.plannerAccess(params.offeringId, true, true)).find((p) => p.id === params.planId);
      const opportunity = plan?.opportunities.find((o) => o.id === params.opportunityId);
      if (plan === undefined || opportunity?.response === undefined) throw new EducateOsError("not-found", "No shared evidence was found.");
      if (plan.revision !== body.revision) throw plannerConflict();
      assertPlannerReview(body);
      const prior = (await ctx.plannerAccess(params.offeringId, true)).filter((p) => p.studentId === plan.studentId);
      assertPlannerAssessment(body, opportunity, prior, now().toISOString());
      if (body.decision === "recommend") {
        await ctx.plannerApproved(opportunity, params.offeringId);

      }
      const { revision: _revision, ...review } = body;
      opportunity.reviews.push({ ...review, by: ctx.principal.principalId, at: now().toISOString() });
      plan.revision++;
      await stores.planner.save(plan, body.revision);
      return plannerTeacherView(plan)!;
    },
    // Anyone signed in learns whether their pages may send usage events (SCHO-350); nothing about who decided.
    "me.productAnalytics": async (ctx) => productAnalyticsForClient(ctx.snapshot.district, options.productAnalytics),
    "me.get": async (ctx) => {
      const me = ctx.snapshot.principals.find((p) => p.id === ctx.principal.principalId)!;
      const facts = subjectFactsFrom(ctx.snapshot, me.id);
      const seen = new Set<string>();
      const roles = (facts?.roles ?? []).map(({ role, scope }) => ({ role, scope })).filter((r) => {
        const key = JSON.stringify(r);
        return seen.has(key) ? false : (seen.add(key), true);
      });
      return {
        principalId: me.id,
        districtId: me.districtId,
        kind: me.kind,
        displayName: me.displayName,
        roles,
        enrollments: ctx.snapshot.enrollments
          .filter((e) => e.principalId === me.id && e.status === "active")
          .map(({ offeringId, role }) => ({ offeringId, role })),
        ...(options.homeLearning !== undefined && me.kind === "guardian" ? { homeLearning: await homeLearningStatus(ctx) } : {}),
      };
    },

    // Student
    "student.listOfferings": async (ctx) => {
      // Every class the student was ever enrolled in, so a finished class keeps its name too.
      const offeringIds = new Set(ctx.snapshot.enrollments
        .filter((e) => e.principalId === ctx.principal.principalId && e.role === "student")
        .map((e) => e.offeringId));
      return [...offeringIds].flatMap((offeringId) => {
        const offering = ctx.snapshot.offerings.find((o) => o.id === offeringId);
        const course = ctx.snapshot.courses.find((c) => c.id === offering?.courseId);
        const term = ctx.snapshot.terms.find((t) => t.id === offering?.termId);
        return offering === undefined || course === undefined || term === undefined ? [] : [{ offering, course, term }];
      });
    },
    "student.listWorkspaces": (ctx) => ctx.workspaces().listMyWorkspaces(ctx.caller),
    "student.openPersonalWorkspace": (ctx) => ctx.workspaces().ensurePersonalWorkspace(ctx.caller),
    "student.openCourseWorkspace": (ctx, { params }) => ctx.workspaces().ensureCourseWorkspace(ctx.caller, params.offeringId),
    "student.listActivities": async (ctx, { params }) => {
      const curriculum = ctx.curriculum();
      const assigned = [];
      for (const assignment of await ctx.assessment().listAssignments(ctx.caller, params.offeringId)) {
        const activity = await curriculum.getActivity(ctx.subject, assignment.activityId).catch((error: unknown) => {
          if (error instanceof EducateOsError && error.code === "not-found") return undefined;
          throw error;
        });
        if (activity !== undefined) assigned.push({ assignment, activity });
      }
      return assigned;
    },
    "student.getActivity": (ctx, { params }) => ctx.curriculum().getActivity(ctx.subject, params.activityId),
    "student.getAssignment": (ctx, { params }) => assignmentView(ctx.assessment(), ctx.caller, params.assignmentId),
    "student.readStarterMaterial": async (ctx, { params }) => {
      const { material: { content: _stored, ...material }, content } = await ctx.assessment().readStarterMaterial(ctx.caller, params.assignmentId, params.materialId);
      return { material, content: contentBody(content) };
    },
    "student.listArtifacts": (ctx, { params }) => ctx.artifacts().listArtifacts(ctx.caller, params.workspaceId),
    "student.createArtifact": (ctx, { body }) => ctx.artifacts().createArtifact(ctx.caller, body),
    "student.saveRevision": (ctx, { params, body }) => ctx.artifacts().saveRevision(ctx.caller, params.artifactId, body),
    "student.getArtifact": async (ctx, { params, query }) => {
      const artifacts = ctx.artifacts();
      const { artifact } = await artifacts.getArtifact(ctx.caller, params.artifactId);
      const { revision, content } = await artifacts.readRevision(ctx.caller, params.artifactId, query.revisionId);
      return { artifact, revision, content: contentBody(content) };
    },
    "student.artifactHistory": (ctx, { params }) => ctx.artifacts().history(ctx.caller, params.artifactId),
    "student.keepArtifact": (ctx, { params }) =>
      keepArtifact(ctx.artifacts(), ctx.workspaces(), ctx.caller, params.workspaceId, params.artifactId),
    "student.createProject": (ctx, { body }) => ctx.projects().createProject(ctx.caller, body),
    "student.saveProject": (ctx, { params, body }) => ctx.projects().checkpoint(ctx.caller, params.artifactId, body),
    "student.projectHistory": (ctx, { params }) => ctx.projects().history(ctx.caller, params.artifactId),
    "student.submit": (ctx, { params, body }) => ctx.assessment().submit(ctx.caller, params.assignmentId, body.revisions),
    "student.listSubmissions": (ctx, { params }) => ctx.assessment().listSubmissions(ctx.caller, params.assignmentId),
    "student.getFeedback": (ctx, { params }) => ctx.assessment().getFeedback(ctx.caller, params.submissionId),
    "student.assignmentFeedback": (ctx, { params }) =>
      ctx.assessment().releasedFeedback(ctx.caller, params.assignmentId, ctx.principal.principalId),
    "student.withdrawSubmission": (ctx, { params }) => ctx.assessment().withdraw(ctx.caller, params.submissionId),
    "student.officialGrades": (ctx, { params }) =>
      ctx.assessment().officialGrades(ctx.caller, params.assignmentId, ctx.principal.principalId),
    // Student archive (SCHO-371): see exportStudentArchive.
    "student.exportArchive": async (ctx) => {
      const { bytes, manifest, withheld } = await exportStudentArchive(ctx);
      options.onStudentArchiveExported?.({ items: manifest.items.length, withheld: withheld.length, bytes: bytes.byteLength });
      const fileName = `educateos-archive-${manifest.exportedAt.slice(0, 10)}.educateos`;
      return { fileName, mediaType: STUDENT_ARCHIVE_MEDIA_TYPE, base64: encodeBase64(bytes), manifest, withheld };
    },
    // Comprehensive Learner Record (ADR-0009): the archive is exported exactly as above, so the
    // same surface and the same per-item decisions authorize it, and the issuer signs only over the
    // learner that archive is about, who is always the caller.
    // Only in a district that offers self-service (`eligible-learners`), and never to a learner it
    // records as a minor: their guardian requests it (`guardian.childClr`), as ADR-0009 recommends.
    "student.exportClr": async (ctx, { body }) => {
      const clr = requireClr();
      const principalId = ctx.principal.principalId;
      const at = now();
      const minor = clr.selfService !== "eligible-learners" || (await stores.guardianRelationships.listForStudent(principalId))
        .some((r) => r.districtId === districtId && holdsMinorsRights(r, at));
      if (minor) {
        await stores.audit.record({
          correlationId: ctx.correlationId, decidedAt: at.toISOString(), principalId, districtId, action: "export",
          resourceKind: "principal", resourceId: principalId, channel: ctx.caller.channel, effect: "deny", reason: "no-matching-grant", ruleId: "clr.learner.guardian-held",
        });
        throw new EducateOsError("forbidden", "Your guardian requests your learner record for you.");
      }
      return issueClr(ctx, clr, await exportStudentArchive(ctx), principalId, body.mediaType);
    },

    // Teacher
    "teacher.listOfferings": async (ctx) => {
      const teaching = new Map<string, "teacher" | "co-teacher">();
      for (const { role, scope } of subjectFactsFrom(ctx.snapshot, ctx.principal.principalId)?.roles ?? []) {
        if (scope.level !== "offering" || (role !== "teacher" && role !== "co-teacher")) continue;
        if (teaching.get(scope.offeringId) !== "teacher") teaching.set(scope.offeringId, role);
      }
      const offerings = await ctx.academics().listOfferings(ctx.caller);
      return offerings.flatMap((offering) => {
        const role = teaching.get(offering.id);
        const course = ctx.snapshot.courses.find((c) => c.id === offering.courseId);
        return role === undefined || course === undefined ? [] : [{ offering, course, role }];
      });
    },
    "teacher.roster": (ctx, { params }) => ctx.rosterWithNames(params.offeringId),
    "teacher.listWorkspaces": (ctx, { params }) => ctx.workspaces().listOfferingWorkspaces(ctx.caller, params.offeringId),
    "teacher.listWorkspaceArtifacts": (ctx, { params }) => ctx.artifacts().listArtifacts(ctx.caller, params.workspaceId),
    "teacher.importResource": (ctx, { params, body }) =>
      ctx.studio().submitUrl(ctx.subject, { url: body.url, targetScope: ctx.offeringScope(params.offeringId) }),
    "teacher.reviewQueue": (ctx, { params }) => ctx.studio().listQueue(ctx.subject, ctx.offeringScope(params.offeringId)),
    "teacher.listReleases": (ctx, { params }) => ctx.studio().listReleases(ctx.subject, ctx.offeringScope(params.offeringId)),
    "teacher.resourceReport": (ctx, { params }) => ctx.studio().getReport(ctx.subject, params.itemId),
    "teacher.approveResource": (ctx, { params, body }) => ctx.studio().approve(ctx.subject, params.itemId, body),
    "teacher.createActivity": (ctx, { params, body }) =>
      ctx.curriculum().createDraft(ctx.subject, { scope: ctx.offeringScope(params.offeringId), activity: body.activity }),
    "teacher.learningGoals": async (ctx, { params }) => {
      // Offered to whoever may author the class's activities, which is what the goals are for.
      const scope = ctx.offeringScope(params.offeringId);
      await ctx.require("create", { kind: "activity", scope, classification: "teacher-only" }, "Only the class's teachers can create its activities.");
      const offering = ctx.snapshot.offerings.find((o) => o.id === params.offeringId)!;
      const course = ctx.snapshot.courses.find((c) => c.id === offering.courseId);
      if (course === undefined) throw new EducateOsError("not-found", `offering ${params.offeringId} has no course.`);
      return learningGoalsFor(catalog, course);
    },
    // Competency attainment (ADR-0009 A2): see competency-attainment.ts.
    "teacher.competencyAttainments": (ctx, { params }) => competencyAttainmentsFor(ctx).list(ctx.caller, params.offeringId),
    "teacher.recordCompetencyAttainment": (ctx, { params, body }) => competencyAttainmentsFor(ctx).record(ctx.caller, params.offeringId, body),
    "teacher.approveCompetencyAttainment": (ctx, { params }) =>
      competencyAttainmentsFor(ctx).approve(ctx.caller, params.offeringId, params.attainmentId),
    "teacher.withdrawCompetencyAttainment": (ctx, { params }) =>
      competencyAttainmentsFor(ctx).withdraw(ctx.caller, params.offeringId, params.attainmentId),
    // A minor's Comprehensive Learner Record, requested and held by their guardian (ADR-0009). The
    // guardian's authority is a relationship in force that records the child as a minor; which
    // classes' achievements it carries is decided per class by the policy engine, as a list of the
    // child's official grades there (`guardian.child.read`), so the relationship's kinds and classes
    // bound it exactly as they bound the guardian's reads. The archive holds none of the child's work.
    "guardian.childClr": async (ctx, { params, body }) => {
      const clr = requireClr();
      const at = now();
      const child = ctx.snapshot.principals.find((p) => p.id === params.studentId && p.kind === "student" && p.status === "active");
      const holds = (await stores.guardianRelationships.listForGuardian(ctx.principal.principalId)).some((r) =>
        r.districtId === districtId && r.studentPrincipalId === params.studentId && guardianRelationshipInForce(r, at) && holdsMinorsRights(r, at));
      if (child === undefined || !holds) throw new EducateOsError("not-found", "We couldn't find that.");
      const candidates = new Set([
        ...ctx.snapshot.enrollments.filter((e) => e.principalId === child.id && e.role === "student").map((e) => e.offeringId),
        ...(await stores.competencyAttainments.listForStudent(child.id)).map((a) => a.offeringId),
      ]);
      const readable = new Set<OfferingId>();
      for (const offeringId of candidates) {
        const offering = ctx.snapshot.offerings.find((o) => o.id === offeringId);
        if (offering === undefined) continue;
        const term = ctx.snapshot.terms.find((t) => t.id === offering.termId);
        const { decision } = await ctx.decider.decide({
          subject: ctx.subject,
          action: "list",
          resource: {
            kind: "official-grade",
            scope: { level: "offering", districtId: offering.districtId, schoolId: offering.schoolId, offeringId },
            classification: "course",
            ownerPrincipalId: child.id,
          },
          context: { channel: ctx.caller.channel, ...(term === undefined ? {} : { termState: term.state }) },
        });
        if (decision.effect === "allow") readable.add(offeringId);
      }
      const exported = await exportCredentialOnlyArchive({
        mappings: stores.exportMappings, districtId, districtName: ctx.snapshot.district.name, learner: child.id, now: at,
      });
      const issued = await issueClr(ctx, clr, exported, child.id, body.mediaType, readable);
      // Who requested whose credential, by IDs alone: nothing it asserts.
      await stores.audit.record({
        correlationId: ctx.correlationId, decidedAt: at.toISOString(), principalId: ctx.principal.principalId, districtId, action: "export",
        resourceKind: "principal", resourceId: child.id, channel: ctx.caller.channel, effect: "allow", ruleId: "clr.guardian.issued",
      });
      return issued;
    },
    "teacher.marketplacePacks": async (ctx, { params }) => {
      // Offered to whoever may author the class's activities, which is what the templates are for.
      const scope = ctx.offeringScope(params.offeringId);
      await ctx.require("create", { kind: "activity", scope, classification: "teacher-only" }, "Only the class's teachers can create its activities.");
      return packTemplates(await stores.marketplacePacks.list());
    },
    // Course library (SCHO-331)
    "teacher.libraryCourses": async (ctx, { params }) => {
      // Offered to whoever may author the class's activities, which is what a course install does.
      const scope = ctx.offeringScope(params.offeringId);
      await ctx.require("create", { kind: "activity", scope, classification: "teacher-only" }, "Only the class's teachers can install a course in it.");
      const offering = ctx.snapshot.offerings.find((o) => o.id === params.offeringId)!;
      const course = ctx.snapshot.courses.find((c) => c.id === offering.courseId);
      const installs = await stores.courseLibrary.loadInstalls(params.offeringId);
      return latestCourses(await stores.courseLibrary.listCourses()).map((entry) => {
        const installed = installs?.courses.findLast((c) => c.packageId === entry.packageId);
        return {
          ...entry,
          matchesClass: course !== undefined && entry.subject === course.subject && entry.gradeBand === course.gradeBand,
          ...(installed === undefined ? {} : { installed: { version: installed.version, done: installed.completedAt !== undefined } }),
        };
      });
    },
    "teacher.previewCourseInstall": async (ctx, { params, body }) => {
      const plan = await planLibraryInstall(stores.courseLibrary.library(libraryPolicies(courseTrust(), now)), body.packageId, body.version);
      return previewCourseInstall(await ctx.courseInstall(params.offeringId, plan), plan);
    },
    "teacher.installCourse": async (ctx, { params, body }) => {
      const plan = await planLibraryInstall(stores.courseLibrary.library(libraryPolicies(courseTrust(), now)), body.packageId, body.version);
      const indexed = (await stores.courseLibrary.listCourses()).find((c) => c.packageId === body.packageId && c.version === body.version);
      if (indexed === undefined) throw new EducateOsError("not-found", "That course is not in the district's course library.");
      return installCourse(await ctx.courseInstall(params.offeringId, plan), plan, { maxUnits: body.maxUnits, digest: indexed.digest });
    },
    "teacher.publishActivity": (ctx, { params }) => ctx.curriculum().publish(ctx.subject, params.definitionId),
    "teacher.installActivity": (ctx, { params, body }) =>
      installAndAssign({
        curriculum: ctx.curriculum(),
        assessment: ctx.assessment(),
        caller: ctx.caller,
        snapshot: ctx.snapshot,
        definitionId: params.definitionId,
        version: body.version,
        offering: ctx.offeringScope(body.offeringId),
        settings: body.assignment,
      }),
    "teacher.bindGadgetAssessment": async (ctx, { params, body }) => {
      const assessment = ctx.assessment();
      const { assignment } = await assessment.getAssignment(ctx.caller, params.assignmentId);
      await ctx.require("create", { kind: "rubric", scope: ctx.offeringScope(assignment.offeringId), classification: "teacher-only" }, "Only the class's teachers can bind its Gadget assessment.");
      if (assignment.rubric === undefined) throw new EducateOsError("policy-violation", "Pin a rubric before configuring a Gadget assessment.");
      const blueprint = await importWorkshopAssessmentBlueprint(body.blueprint).catch(() => {
        throw new EducateOsError("validation-failed", "The public assessment definition does not match its digest.");
      });
      const rubric = await stores.rubrics.get(assignment.rubric);
      if (rubric === undefined) throw new EducateOsError("unavailable", "The assignment rubric release is unavailable.");
      await verifyRubricRelease(rubric);
      await assertRubricAuthority(rubric, assignment.offeringId, undefined);
      // District rubric versions are integers; the portable pin names them as N.0.0.
      // The signed rubric's digest commits to actual CI checks, including private config. Only
      // that opaque digest is public. The SDK evaluator field is authoring metadata: execution
      // uses AssessmentCi's verified evaluators inside this signed rubric, never a downloaded one.
      if (blueprint.definition.rubric.id !== rubric.rubricId || blueprint.definition.rubric.version !== `${rubric.version}.0.0` || blueprint.definition.rubric.digest !== rubric.signature.digest) {
        throw new EducateOsError("conflict", "The public assessment must pin this assignment's signed rubric ID, version (N.0.0), and digest.");
      }
      await verifyWorkshopAssessmentBlueprint(blueprint, options.workshopReleases).catch(() => {
        throw new EducateOsError("unavailable", "The configured Workshop could not verify this exact release. No pin was saved.");
      });
      const current = await stores.gadgetAssessments.get(assignment.id);
      if (current === undefined && (await assessment.listSubmissions(ctx.caller, assignment.id)).length !== 0) {
        throw new EducateOsError("conflict", "Configure the Gadget assessment before students submit work.");
      }
      return stores.gadgetAssessments.bind({ assignmentId: assignment.id, blueprint, rubric: assignment.rubric, boundBy: ctx.principal.principalId, boundAt: now().toISOString() });
    },
    "teacher.getGadgetAssessment": async (ctx, { params }) => {
      const { assignment } = await ctx.assessment().getAssignment(ctx.caller, params.assignmentId);
      await ctx.require("read", { kind: "rubric", scope: ctx.offeringScope(assignment.offeringId), classification: "teacher-only" }, "Only the class's teachers can read its Gadget assessment configuration.");
      const binding = await stores.gadgetAssessments.get(assignment.id);
      if (binding === undefined) return null;
      await verifyWorkshopAssessmentBlueprint(binding.blueprint, options.workshopReleases).catch(() => {
        throw new EducateOsError("unavailable", "The pinned release could not be verified with the configured Workshop. Submissions are blocked.");
      });
      return binding;
    },
    "teacher.listAssignments": (ctx, { params }) => ctx.assessment().listAssignments(ctx.caller, params.offeringId),
    "teacher.getAssignment": (ctx, { params }) => assignmentView(ctx.assessment(), ctx.caller, params.assignmentId),
    "teacher.updateAssignment": (ctx, { params, body: { dueAt, ...settings } }) =>
      ctx.assessment().updateAssignment(ctx.caller, params.assignmentId, { ...settings, ...(dueAt === undefined ? {} : { dueAt: new Date(dueAt).toISOString() }) }),
    "teacher.publishStarterMaterial": (ctx, { params, body }) =>
      publishStarterMaterial({
        artifacts: ctx.artifacts(),
        workspaces: ctx.workspaces(),
        assessment: ctx.assessment(),
        caller: ctx.caller,
        assignmentId: params.assignmentId,
        ...body,
      }),
    "teacher.getActivity": (ctx, { params }) => ctx.curriculum().getActivity(ctx.subject, params.activityId),
    "teacher.listSubmissions": (ctx, { params }) => ctx.assessment().listSubmissions(ctx.caller, params.assignmentId),
    "teacher.submittedContent": async (ctx, { params }) => {
      const { item, content } = await ctx.assessment().readSubmittedContent(ctx.caller, params.submissionId, params.artifactId);
      // The title names the activity step the work answers. Work the student has since deleted keeps its content, not its title.
      const title = await ctx.artifacts().getArtifact(ctx.caller, item.artifactId).then(
        ({ artifact }) => artifact.title,
        (error: unknown) => {
          if (error instanceof EducateOsError && error.code === "not-found") return undefined;
          throw error;
        },
      );
      return { item, content: contentBody(content), ...(title === undefined ? {} : { title }) };
    },
    "teacher.getFeedback": (ctx, { params }) => ctx.assessment().getFeedback(ctx.caller, params.submissionId),
    "teacher.addComment": (ctx, { params, body }) => ctx.assessment().addComment(ctx.caller, params.submissionId, { ...body, ...agentSuggestion(ctx.caller) }),
    "teacher.scoreCriterion": (ctx, { params, body }) => ctx.assessment().scoreCriterion(ctx.caller, params.submissionId, { ...body, ...agentSuggestion(ctx.caller) }),
    "teacher.releaseFeedback": (ctx, { params, body }) => ctx.assessment().advanceFeedback(ctx.caller, params.submissionId, body.state),
    "teacher.signRubric": async (ctx, { params, body }) => {
      // A rubric's checks can hold answer keys, so the release is teacher-only course material.
      await ctx.require("create", { kind: "rubric", scope: ctx.offeringScope(params.offeringId), classification: "teacher-only" }, "Only the class's teachers can sign its rubrics.");
      const release = await signRubricRelease(body.rubric, ctx.caller, evaluators, now());
      await stores.rubrics.put(release);
      return release;
    },
    "teacher.getRubric": async (ctx, { params }) => {
      await ctx.require("read", { kind: "rubric", scope: ctx.offeringScope(params.offeringId), classification: "teacher-only" }, "Only the class's teachers can read its rubrics.");
      const release = await stores.rubrics.get({ rubricId: params.rubricId, version: params.version });
      // A release bound to a class is that class's alone. An unbound one (as teacher.signRubric
      // signs them) is this class's only once one of its assignments uses it. The pin lookup
      // establishes ownership for the authorized rubric read without exposing an assignment list.
      const ours = release !== undefined && (release.offering === undefined
        ? (await lms.recordsFor(ctx.caller.principal.principalId).assignmentsIn(ctx.caller.principal.districtId, params.offeringId))
          .some((a) => a.rubric?.rubricId === release.rubricId && a.rubric.version === release.version)
        : release.offering.offeringId === params.offeringId);
      if (!ours) {
        throw new EducateOsError("not-found", `rubric ${params.rubricId} version ${params.version} not found.`);
      }
      return release;
    },
    "teacher.runCi": (ctx, { params, body }) => runCiAndSuggest(ctx.ci(), ctx.caller, params.submissionId, body.idempotencyKey),
    "teacher.recordGrade": (ctx, { params, body }) =>
      ctx.assessment().recordOfficialGrade(ctx.caller, { submissionId: params.submissionId, score: body.score }),
    "teacher.pendingGrades": (ctx, { params }) => ctx.assessment().pendingGradeProposals(ctx.caller, params.assignmentId),
    "teacher.officialGrades": (ctx, { params }) => ctx.assessment().officialGrades(ctx.caller, params.assignmentId, params.studentId),
    "teacher.approveGrade": (ctx, { params }) => ctx.assessment().approveGradeProposal(ctx.caller, params.proposalId),
    "teacher.declineGradeProposal": (ctx, { params, body }) => ctx.assessment().declineGradeProposal(ctx.caller, params.proposalId, body.reason),

    // Admin
    "admin.health": async (ctx) => {
      await ctx.requireDistrict("read", "district");
      const { snapshot } = ctx;
      const workspaces = (await stores.workspaces.load()).state;
      const artifacts = (await stores.artifactRecords.load()).state;
      const assessment = await lms.recordsFor(ctx.principal.principalId).counts();
      const items = await stores.contentStudio.listItems();
      const revisions = await stores.config.list();
      const head = revisions.at(-1);
      return {
        districtId,
        districtName: snapshot.district.name,
        directory: {
          schools: snapshot.schools.length,
          terms: snapshot.terms.length,
          offerings: snapshot.offerings.length,
          students: snapshot.principals.filter((p) => p.kind === "student").length,
          staff: snapshot.principals.filter((p) => p.kind === "staff").length,
          activeEnrollments: snapshot.enrollments.filter((e) => e.status === "active").length,
        },
        work: {
          workspaces: workspaces.workspaces.length,
          artifacts: artifacts.artifacts.filter((a) => a.deletedAt === undefined).length,
          submissions: assessment.submissions,
          installedActivities: assessment.assignments,
        },
        content: {
          awaitingReview: items.filter((item) => item.state === "reviewed").length,
          releases: (await stores.contentStudio.listReleases()).length,
        },
        config: { ...(head === undefined ? {} : { headRevisionId: head.id }), revisions: revisions.length },
        aiRequests: (await ledger.usageEvents()).length,
        authority,
      };
    },
    "admin.listOfferings": async (ctx) => {
      await ctx.requireDistrict("list", "offering");
      const offerings = await ctx.academics().listOfferings(ctx.caller);
      return offerings.flatMap((offering) => {
        const course = ctx.snapshot.courses.find((c) => c.id === offering.courseId);
        if (course === undefined) return [];
        const active = ctx.snapshot.enrollments.filter((e) => e.offeringId === offering.id && e.status === "active");
        const teachers = active
          .filter((e) => e.role !== "student")
          .map((e) => ctx.snapshot.principals.find((p) => p.id === e.principalId)?.displayName ?? "");
        return [{ offering, course, teachers, students: active.filter((e) => e.role === "student").length }];
      });
    },
    "admin.directoryNames": async (ctx) => {
      await ctx.requireDistrict("list", "offering");
      const academics = ctx.academics();
      const [schools, terms, courses, offerings] = await Promise.all([
        academics.listSchools(ctx.caller),
        academics.listTerms(ctx.caller),
        academics.listCourses(ctx.caller),
        academics.listOfferings(ctx.caller),
      ]);
      const titles = new Map(courses.map((c) => [c.id, c.title]));
      return {
        schools: schools.map(({ id, name }) => ({ id, name })),
        terms: terms.map(({ id, name }) => ({ id, name })),
        offerings: offerings.map((o) => ({ id: o.id, name: `${titles.get(o.courseId) ?? "Course"} · ${o.sectionName}` })),
      };
    },
    // Learning standards (SCHO-220)
    "admin.workshopUserLinks": async (ctx) => {
      await ctx.requireDistrict("read", "district");
      return stores.workshopUserLinks.list();
    },
    // An administrator confirms that a Workshop account is a person (ADR-0003: never by email
    // match). `confirmWorkshopUserLink` refuses anyone but a district administrator.
    "admin.linkWorkshopUser": async (ctx, { body }) => {
      await ctx.requireDistrict("read", "district");
      if (body.workshopUser.startsWith("principal:") && body.workshopUser !== `principal:${body.principalId}`) {
        throw new EducateOsError("validation-failed", "The Workshop principal key must name the linked principal.");
      }
      const link = confirmWorkshopUserLink(ctx.snapshot, await stores.workshopUserLinks.list(), {
        workshopUser: body.workshopUser, principalId: body.principalId,
        confirmedBy: ctx.principal.principalId, confirmedAt: now().toISOString(),
      });
      await stores.workshopUserLinks.add(link);
      return link;
    },
    "admin.listStandards": async (ctx) => {
      await ctx.requireDistrict("list", "standards-release");
      return listStandards(catalog);
    },
    "admin.approveStandards": async (ctx, { params }) => {
      await ctx.requireDistrict("approve", "standards-release");
      return approveStandards(catalog, params.frameworkKey, { by: ctx.principal.principalId, at: now().toISOString() });
    },
    "admin.withdrawStandards": async (ctx, { params }) => {
      await ctx.requireDistrict("approve", "standards-release");
      return withdrawStandards(catalog, params.frameworkKey, { by: ctx.principal.principalId, at: now().toISOString() });
    },
    // Marketplace packs (SCHO-209)
    "admin.listMarketplacePacks": async (ctx) => {
      await ctx.requireDistrict("list", "marketplace-pack");
      return (await stores.marketplacePacks.list()).map(packBody);
    },
    "admin.installMarketplacePack": async (ctx, { body }) => {
      await ctx.requireDistrict("create", "marketplace-pack");
      return packBody(await installListing(stores.marketplacePacks, options.marketplaceTrust, body, { by: ctx.principal.principalId, at: now().toISOString() }));
    },
    // Course library (SCHO-331)
    "admin.listLibraryCourses": async (ctx) => {
      await ctx.requireDistrict("list", "course-package");
      return stores.courseLibrary.listCourses();
    },
    "admin.importCourseBundle": async (ctx, { body }) => {
      await ctx.requireDistrict("create", "course-package");
      return importCourseBundle(stores.courseLibrary, options.courseLibraryTrust, body, { by: ctx.principal.principalId, at: now().toISOString() });
    },
    "admin.previewRoster": async (ctx, { body }) => {
      await ctx.requireDistrict("update", "enrollment");
      const { snapshot } = await stores.directory.load();
      return oneroster.previewOneRosterImport({
        current: { snapshot, sources: await stores.rosterSources.load() },
        files: body.files,
        config: ctx.rosterConfig(),
        now: now(),
      });
    },
    "admin.applyRoster": async (ctx, { body }) => {
      await ctx.requireDistrict("update", "enrollment");
      return applyRosterImport({
        directory: stores.directory,
        sources: stores.rosterSources,
        authority,
        workspaces: ctx.workspaces(),
        caller: ctx.caller,
        files: body.files,
        config: ctx.rosterConfig(),
        now: now(),
      });
    },
    // Scheduled roster sync (SCHO-203)
    "admin.rosterSyncStatus": async (ctx) => {
      await ctx.requireDistrict("read", "district");
      const setup = await rosterSyncSetup();
      const [runs, record] = await Promise.all([stores.rosterSync.runs(50), stores.rosterSync.load()]);
      const schedule = setup.settings?.schedule;
      return {
        provider: setup.provider,
        runnable: setup.source !== undefined,
        ...(setup.reason === undefined ? {} : { reason: setup.reason }),
        runs,
        ...(schedule === undefined ? {} : { health: integrationHealth(runs, { maxStalenessMinutes: 2 * schedule.completeEveryHours * 60 }, now()) }),
        ...(record.approvedRemoval === undefined ? {} : { approvedRemoval: record.approvedRemoval }),
      };
    },
    "admin.runRosterSync": async (ctx, { body }) => {
      await ctx.requireDistrict("update", "enrollment");
      const setup = await rosterSyncSetup();
      const { source, settings } = setup;
      if (source === undefined || settings === undefined) throw new EducateOsError("unavailable", `The roster cannot sync: ${setup.reason}.`);
      // With no mode, rerun what the latest run held, so an approval matches the removal it names.
      const latest = (await stores.rosterSync.runs(1)).at(-1);
      const mode = body.mode ?? (latest?.errorCode === "removal-held" ? latest.mode : "complete");
      const outcome = await exclusiveRosterSync(
        () => { throw new EducateOsError("conflict", "A roster sync is already running; try again when it finishes."); },
        () => runRosterSyncOver({
          directory: stores.directory,
          sources: stores.rosterSources,
          sync: stores.rosterSync,
          authority,
          workspaces: ctx.workspaces(),
          caller: ctx.caller,
          source,
          settings,
          mode,
          runId: `admin-${ctx.correlationId}`,
          now,
        }),
      );
      if (!outcome.ran) return { ran: false, grantsRevoked: 0 };
      return { ran: true, run: outcome.run, ...(outcome.preview === undefined ? {} : { preview: outcome.preview }), grantsRevoked: outcome.grantsRevoked };
    },
    "admin.approveRosterRemoval": async (ctx, { body }) => {
      await ctx.requireDistrict("update", "enrollment");
      const latest = (await stores.rosterSync.runs(1)).at(-1);
      if (latest?.errorCode !== "removal-held" || latest.held?.fingerprint !== body.fingerprint) {
        throw new EducateOsError("conflict", "That is not the removal the latest roster sync held; review the latest sync again.");
      }
      await stores.rosterSync.save({ ...(await stores.rosterSync.load()), approvedRemoval: body.fingerprint });
      return { approvedRemoval: body.fingerprint };
    },
    "admin.getConfig": async (ctx) => {
      await ctx.requireDistrict("read", "capability-config");
      const revisions = await stores.config.list();
      const head = revisions.at(-1);
      return {
        ...(head === undefined ? {} : { head }),
        revisions: revisions.length,
        districtPolicy: await policySource.effectivePolicy({ level: "district", districtId }),
      };
    },
    "admin.planConfig": async (ctx, { body }) => {
      await ctx.requireDistrict("read", "capability-config");
      const head = (await stores.config.list()).at(-1);
      const draft = await createDraftRevision({
        document: body.document,
        registry,
        actorPrincipalId: ctx.principal.principalId,
        ...(head === undefined ? {} : { previous: head }),
      });
      if (!draft.ok) return { ok: false, problems: draft.problems };
      const plan = planConfigurationChange({ ...(head === undefined ? {} : { current: head }), next: draft.revision, directory: ctx.snapshot, registry });
      return { ok: true, revision: draft.revision, plan };
    },
    "admin.applyConfig": async (ctx, { body }) => {
      await ctx.requireDistrict("configure", "capability-config");
      const head = (await stores.config.list()).at(-1);
      if (body.expectedHeadRevisionId !== undefined && body.expectedHeadRevisionId !== head?.id) {
        throw new EducateOsError("conflict", "The configuration changed since this plan was made; plan it again.");
      }
      const draft = await createDraftRevision({
        document: body.document,
        registry,
        actorPrincipalId: ctx.principal.principalId,
        ...(head === undefined ? {} : { previous: head }),
      });
      if (!draft.ok) throw new EducateOsError("validation-failed", "The configuration does not compile; plan it to see why.");
      if (draft.revision.id === head?.id) return head;
      const plan = planConfigurationChange({ ...(head === undefined ? {} : { current: head }), next: draft.revision, directory: ctx.snapshot, registry });
      if (plan.problems.length > 0 || plan.policyViolations.length > 0) {
        throw new EducateOsError("conflict", "The plan has problems that block applying it; plan it to see them.");
      }
      if (plan.approvals.length > 0 && !body.acknowledgeApprovals) {
        throw new EducateOsError("conflict", "The plan requires approvals; review them and apply again acknowledging them.");
      }
      const applied = { ...draft.revision, status: "applied" as const };
      await stores.config.append(applied, head?.id);
      return applied;
    },
    "admin.aiUsage": async (ctx) => {
      await ctx.requireDistrict("read", "ai-budget");
      const [own, guard, refused] = await Promise.all([ledger.report(), options.guardLedger?.usageReport(), options.guardLedger?.refusals()]);
      const usage = guard === undefined || guard.districtId !== districtId ? own : mergeUsageReports(own, guard.report);
      // Only the guard refuses calls; the district's own ledger records none.
      return refused === undefined || refused.districtId !== districtId ? usage : { ...usage, refusals: refused.refusals };
    },
    "admin.aiFunding": async (ctx) => {
      await ctx.requireDistrict("read", "ai-budget");
      const [body, guard] = await Promise.all([fundingBody(), options.guardLedger?.fundingPools()]);
      // The guard's pools stand beside the district's rather than among them: they are other pools,
      // with their own allocations, set in the guard's configuration. Like the cost summary, they
      // are left out at the turn of a month when the two disagree on which month it is.
      if (guard === undefined || guard.districtId !== districtId || guard.funding.period !== body.report.period) return body;
      return { ...body, guard: guard.funding };
    },
    "admin.aiCostSummary": async (ctx) => {
      await ctx.requireDistrict("read", "ai-budget");
      const [own, guard] = await Promise.all([ledger.costSummary(options.cloudflareAccount), options.guardLedger?.costSummary()]);
      // At the turn of a month the two can disagree on which month it is; the district's wins.
      if (guard === undefined || guard.districtId !== districtId || guard.summary.period !== own.period) return own;
      return mergeCostSummaries(own, guard.summary);
    },
    "admin.aiProjection": async (ctx) => {
      await ctx.requireDistrict("read", "ai-budget");
      const [own, guard] = await Promise.all([ledger.projection(), options.guardLedger?.projection()]);
      if (guard === undefined || guard.districtId !== districtId || guard.projection.period !== own.period) return own;
      return { ...own, guard: guard.projection };
    },
    "admin.updateFundingPools": async (ctx, { body }) => {
      await ctx.requireDistrict("configure", "ai-budget");
      const { changed, warnings } = await changeAllocations({
        store: stores.fundingAllocations,
        configured: options.fundingPools ?? [],
        requests: body.allocations,
        expectedRevisionId: body.expectedRevisionId,
        actorPrincipalId: ctx.principal.principalId,
        districtCapUsdNano: options.aiMonthlyDistrictCapUsdNano,
        before: (await fundingBody()).report,
        now: now(),
      });
      return { ...(await fundingBody()), changed, warnings };
    },
    "admin.termRollover": (ctx, { params }) => ctx.workspaces().previewTermRollover(ctx.caller, params.termId),
    "admin.closeTerm": (ctx, { params }) => ctx.workspaces().closeTerm(ctx.caller, params.termId),

    // Course authoring (SCHO-186). Kept in one block, apart from the handlers above.
    "student.listModules": (ctx, { params }) => ctx.courseContent().outline(ctx.subject, params.offeringId),
    "teacher.listModules": (ctx, { params }) => ctx.courseContent().outline(ctx.subject, params.offeringId),
    "teacher.createModule": (ctx, { params, body }) => ctx.courseContent().createModule(ctx.subject, params.offeringId, body),
    "teacher.updateModule": (ctx, { params, body }) => ctx.courseContent().updateModule(ctx.subject, params.offeringId, params.moduleId, body),
    "teacher.deleteModule": async (ctx, { params }) => {
      await ctx.courseContent().deleteModule(ctx.subject, params.offeringId, params.moduleId);
      return { deleted: true as const };
    },
    "teacher.reorderModules": (ctx, { params, body }) => ctx.courseContent().reorderModules(ctx.subject, params.offeringId, body),
    "teacher.addPage": (ctx, { params, body }) => ctx.courseContent().addPage(ctx.subject, params.offeringId, params.moduleId, body),
    "teacher.updatePage": (ctx, { params, body }) => ctx.courseContent().updatePage(ctx.subject, params.offeringId, params.pageId, body),
    "teacher.placeActivity": (ctx, { params, body }) => ctx.courseContent().placeActivity(ctx.subject, params.offeringId, params.moduleId, body),
    "teacher.removeModuleItem": async (ctx, { params }) => {
      await ctx.courseContent().removeItem(ctx.subject, params.offeringId, params.moduleId, params.itemId);
      return { removed: true as const };
    },
    "teacher.reorderModuleItems": (ctx, { params, body }) => ctx.courseContent().reorderItems(ctx.subject, params.offeringId, params.moduleId, body),
    "teacher.previewCartridge": (ctx, { params, body }) => previewCourseCartridge(ctx.courseContent(), ctx.subject, params.offeringId, body.base64),
    "teacher.importCartridge": (ctx, { params, body }) => importCourseCartridge(ctx.courseContent(), ctx.subject, { offeringId: params.offeringId, ...body }, ctx.discussions(), ctx.quizzes()),
    "teacher.exportCartridge": async (ctx, { params }) => {
      const { view, outline } = await ctx.courseContent().outline(ctx.subject, params.offeringId);
      if (view !== "teacher") throw new EducateOsError("forbidden", "Only the class's teachers can export its content.");
      const offering = ctx.snapshot.offerings.find((o) => o.id === params.offeringId)!;
      const course = ctx.snapshot.courses.find((c) => c.id === offering.courseId);
      const { topics } = await ctx.discussions().listTopics(ctx.subject, params.offeringId);
      const quizzes = await ctx.quizzes().listQuizzes(ctx.subject, params.offeringId);
      return exportCourseCartridge(outline, course?.title ?? "Course", offering.sectionName, topics.map((t) => t.topic), quizzes.view === "staff" ? quizzes.quizzes.map((q) => q.quiz) : []);
    },
    "admin.authoring": async (ctx) => {
      await ctx.requireDistrict("list", "principal");
      const academics = ctx.academics();
      const [schools, terms, courses, offerings] = await Promise.all([
        academics.listSchools(ctx.caller),
        academics.listTerms(ctx.caller),
        academics.listCourses(ctx.caller),
        academics.listOfferings(ctx.caller),
      ]);
      const principals = ctx.snapshot.principals
        .filter((p) => p.kind === "student" || p.kind === "staff")
        .map((p) => authoringPrincipal(ctx.snapshot, p, now()));
      return { authority, trustedIssuers: ctx.snapshot.district.trustedIssuers, schools, terms, courses, offerings, principals };
    },
    "admin.offeringRoster": (ctx, { params }) => ctx.rosterWithNames(params.offeringId),
    "admin.unenroll": async (ctx, { params }) => {
      const enrollment = await ctx.academics().deactivateEnrollment(ctx.caller, params.enrollmentId);
      // A dropped student keeps their course workspace and work, but not live access to it.
      const { revoked } = await ctx.workspaces().reconcileCourseGrants(ctx.caller);
      return { enrollment, grantsRevoked: revoked };
    },
    "admin.createPrincipal": async (ctx, { body }) => {
      const principal = await ctx.academics().createPrincipal(ctx.caller, body);
      return authoringPrincipal(ctx.snapshot, principal, now());
    },
    // Managing people (SCHO-212). Each answers from the directory as it is after the change.
    "admin.updatePrincipal": async (ctx, { params, body }) => {
      const principal = await ctx.academics().updatePrincipal(ctx.caller, params.principalId, body);
      return authoringPrincipal((await stores.directory.load()).snapshot, principal, now());
    },
    "admin.setPrincipalStatus": async (ctx, { params, body }) => {
      const services = { academics: ctx.academics(), workspaces: ctx.workspaces() };
      // Leaving ends their class access; returning restores the course grants their kept enrollments carry.
      let principal: Principal, grantsRevoked: number;
      if (body.status === "active") {
        principal = await services.academics.reactivatePrincipal(ctx.caller, params.principalId);
        grantsRevoked = (await services.workspaces.reconcileCourseGrants(ctx.caller)).revoked;
      } else {
        ({ principal, grantsRevoked } = await transitionPrincipal(services, ctx.caller, params.principalId, body.status));
        // Devices (SCHO-261): leaving signs out their phones too. A roster sync that deactivates
        // someone does not pass here; their devices are revoked on their next request instead.
        await devices.revokePrincipal(params.principalId, { by: ctx.subject.principalId, reason: "principal-inactive" });
      }
      return { principal: authoringPrincipal((await stores.directory.load()).snapshot, principal, now()), grantsRevoked };
    },
    "admin.grantDistrictAdmin": async (ctx, { params }) => {
      await ctx.academics().grantDistrictAdmin(ctx.caller, params.principalId);
      return authoringPrincipalById((await stores.directory.load()).snapshot, params.principalId, now());
    },
    "admin.revokeDistrictAdmin": async (ctx, { params }) => {
      await ctx.academics().revokeDistrictAdmin(ctx.caller, params.principalId);
      return authoringPrincipalById((await stores.directory.load()).snapshot, params.principalId, now());
    },
    "admin.renameDistrict": (ctx, { body }) => ctx.academics().renameDistrict(ctx.caller, body),
    // District export (SCHO-364): decided on the district as a restricted resource, so only the
    // export rule can allow it.
    "admin.studentLearningPreview": async (ctx, { params }) => {
      await requireStudentLearning(ctx, params.studentId, "read");
      return stores.studentLearningLifecycle.preview(params.studentId, now().toISOString());
    },
    "admin.studentLearningDisposition": async (ctx, { params, body }) => {
      await requireStudentLearning(ctx, params.studentId, "configure");
      const { revision, ...disposition } = body;
      return stores.studentLearningLifecycle.configure(params.studentId, disposition, revision);
    },
    "admin.purgeStudentLearning": async (ctx, { params, body }) => {
      await requireStudentLearning(ctx, params.studentId, "delete");
      if (body.confirmStudentId !== params.studentId) throw new EducateOsError("conflict", "Confirm the exact student ID before erasing learning records.");
      const receipt = stores.studentLearningLifecycle.purge(params.studentId, ctx.principal.principalId, now().toISOString(), body.revision);
      // The receipt is atomic with erasure. Await the existing audit sink; if it fails, a retry
      // reuses the original receipt and can finish recording without re-erasing anything.
      await stores.audit.record({
        correlationId: ctx.correlationId, decidedAt: receipt.at, principalId: receipt.actorId,
        districtId, action: "delete", resourceKind: "learning-guidance", resourceId: params.studentId,
        channel: "http", effect: "allow", ruleId: "admin.student-learning.erased",
        studentLearningDeletion: { receiptId: receipt.id, ...receipt.counts },
      });
      return receipt;
    },
    // Comprehensive Learner Record revocation (ADR-0009): only `admin.district.credentials` allows it.
    "admin.revokeClr": async (ctx, { body }) => {
      await ctx.require("configure", { kind: "district", scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can revoke a credential.");
      if (options.clr === undefined) throw new EducateOsError("unavailable", "The district has not configured a credential issuer.");
      const { alreadyRevoked } = await options.clr.revoke(body.credentialId);
      // The revocation itself, by the credential's ID alone: nothing about the learner.
      await stores.audit.record({
        correlationId: ctx.correlationId, decidedAt: now().toISOString(), principalId: ctx.principal.principalId,
        districtId, action: "configure", resourceKind: "district", resourceId: body.credentialId,
        channel: "http", effect: "allow", ruleId: "admin.clr.revoked",
      });
      return { credentialId: body.credentialId, alreadyRevoked };
    },
    "admin.exportDistrict": async (ctx) => {
      await ctx.require("export", { kind: "district", scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can export the district.");
      const exportedAt = now();
      const { body, manifest } = await buildDistrictExport(stores, lms.recordsFor(ctx.principal.principalId), options.gradeRoutes, ctx.snapshot, ctx.principal.principalId, exportedAt);
      // Told once the whole ZIP has been sent, with its size; a failed or abandoned export tells nothing.
      let bytes = 0;
      const counted = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          bytes += chunk.byteLength;
          controller.enqueue(chunk);
        },
        flush() {
          options.onDistrictExported?.({ counts: manifest.counts, bytes });
        },
      }));
      return { fileName: `${districtId}-${exportedAt.toISOString().slice(0, 10)}.zip`, body: counted };
    },
    // OneRoster export for Apple School Manager: every active student and staff member, so decided
    // as the district export is (`admin.district.export`), and audited by that decision.
    "admin.exportProductRoster": async (ctx, { params }) => {
      await ctx.require("export", { kind: "district", scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can export a product roster.");
      const directory = ctx.snapshot;
      const offering = directory.offerings.find(o => o.id === params.offeringId && o.districtId === districtId);
      if (!offering) throw new EducateOsError("not-found", "The course offering does not exist in this district.");
      const live = !offering.archivedAt && directory.terms.some(t =>
        t.id === offering.termId && (t.state === "planned" || t.state === "active"));
      const enrollments = live ? directory.enrollments.filter(e => e.offeringId === offering.id && e.status === "active") : [];
      const members = new Set(enrollments.map(e => e.principalId));
      const exported = oneroster.directoryToOneRoster({
        district: directory.district,
        offerings: [offering],
        enrollments,
        principals: directory.principals.filter(p => members.has(p.id) && p.status === "active"),
        schools: directory.schools.filter(s => s.id === offering.schoolId),
        terms: directory.terms.filter(t => t.id === offering.termId),
        courses: directory.courses.filter(c => c.id === offering.courseId),
        roleAssignments: [],
      }, { now: now(), version: "1.2", productSnapshot: true });
      const zip = await oneroster.oneRosterZip(exported);
      return { fileName: `${params.product}-${offering.id}.zip`, body: new Blob([zip]).stream() };
    },
    "admin.exportOneRoster": async (ctx) => {
      const exported = await oneRosterExport(ctx);
      const zip = await oneroster.oneRosterZip(exported);
      return { fileName: "oneroster-apple-school-manager.zip", body: new Blob([zip]).stream() };
    },
    "admin.oneRosterExportSummary": async (ctx) => {
      const { version, counts, warnings } = await oneRosterExport(ctx);
      return { version, counts, warnings };
    },
    // Product analytics (SCHO-350): read like the district's health; changed like its name.
    "admin.productAnalytics": async (ctx) => {
      await ctx.requireDistrict("read", "district");
      return productAnalyticsForAdmin(ctx.snapshot.district, options.productAnalytics);
    },
    "admin.setProductAnalytics": async (ctx, { body }) => {
      if (body.enabled && options.productAnalytics === undefined) {
        // Decided first, so a non-administrator learns nothing about the deployment.
        await ctx.requireDistrict("update", "district");
        throw new EducateOsError("conflict", "This deployment names no analytics service, so product analytics cannot be turned on.");
      }
      const district = await ctx.academics().setProductAnalytics(ctx.caller, body);
      return productAnalyticsForAdmin(district, options.productAnalytics);
    },

    // Gradebook (SCHO-187). Kept in one block, apart from the handlers above.
    "teacher.gradebook": (ctx, { params }) => ctx.gradebook().grid(ctx.caller, params.offeringId),
    "teacher.updateGradebookSettings": (ctx, { params, body }) => ctx.gradebook().updateSettings(ctx.caller, params.offeringId, body),
    "teacher.setGradeMarker": (ctx, { params, body }) => ctx.gradebook().setMarker(ctx.caller, params.offeringId, body),
    "teacher.exportGradebookCsv": (ctx, { params }) => ctx.gradebook().exportCsv(ctx.caller, params.offeringId),
    "student.gradeSummary": (ctx, { params }) => ctx.gradebook().studentSummary(ctx.caller, params.offeringId),
    // From Google Classroom (SCHO-403): authorized as the gradebook is, then read live.
    "student.classroomGrades": async (ctx, { params }) => {
      await ctx.gradebook().authorizeRead(ctx.caller, params.offeringId, "own-row");
      return studentClassroomGrades(await classroomGradesInput(), params.offeringId, ctx.caller.principal.principalId);
    },
    "teacher.classroomGrades": async (ctx, { params }) => {
      await ctx.gradebook().authorizeRead(ctx.caller, params.offeringId, "grid");
      return teacherClassroomGrades(await classroomGradesInput(), params.offeringId, ctx.snapshot);
    },

    // Communication (SCHO-189). Kept in one block, apart from the handlers above.
    "student.announcements": async (ctx) => (await communicationFor(ctx.decider, ctx.assessment()).studentAnnouncements(ctx.caller)),
    "student.courseAnnouncements": async (ctx, { params }) =>
      (await communicationFor(ctx.decider, ctx.assessment()).listAnnouncements(ctx.caller, params.offeringId)).announcements,
    "teacher.listAnnouncements": async (ctx, { params }) =>
      (await communicationFor(ctx.decider, ctx.assessment()).listAnnouncements(ctx.caller, params.offeringId)).announcements,
    "teacher.createAnnouncement": (ctx, { params, body }) => communicationFor(ctx.decider, ctx.assessment()).createAnnouncement(ctx.caller, params.offeringId, body),
    "teacher.updateAnnouncement": (ctx, { params, body }) => communicationFor(ctx.decider, ctx.assessment()).updateAnnouncement(ctx.caller, params.announcementId, body),
    "teacher.deleteAnnouncement": (ctx, { params }) => communicationFor(ctx.decider, ctx.assessment()).deleteAnnouncement(ctx.caller, params.announcementId),
    "teacher.weeklyNote": async (ctx, { params, query }) => {
      const week = query.week ?? digestWeekOf(now());
      return { week, note: await communicationFor(ctx.decider, ctx.assessment()).weeklyNote(ctx.caller, params.offeringId, week) };
    },
    "teacher.setWeeklyNote": async (ctx, { params, body }) => {
      const week = body.week ?? digestWeekOf(now());
      return { week, note: await communicationFor(ctx.decider, ctx.assessment()).setWeeklyNote(ctx.caller, params.offeringId, week, body.text) };
    },
    // Delegations (SCHO-175)
    "teacher.listDelegations": (ctx) => new Delegations({ store: stores.delegations, policy: ctx.decider, now }).list(ctx.caller),
    "teacher.issueDelegation": (ctx, { body }) => new Delegations({ store: stores.delegations, policy: ctx.decider, now }).issue(ctx.caller, body),
    "teacher.revokeDelegation": (ctx, { params }) =>
      new Delegations({ store: stores.delegations, policy: ctx.decider, now }).revoke(ctx.caller, params.delegationId),
    // MCP management, scoped personal bearer tokens, and human tool-approval queue.
    "teacher.mcpOverview": (ctx) => mcpOverviewFor(ctx, false),
    "admin.mcpOverview": (ctx) => mcpOverviewFor(ctx, true),
    "teacher.createMcpToken": async (ctx, { body }) => {
      if (ctx.caller.channel !== "http") {
        throw new EducateOsError("forbidden", "Personal MCP tokens can only be minted directly in EducateOS.");
      }
      const tokenId = McpBearerTokenId.parse(`mkt_${crypto.randomUUID()}`);
      // Always the district's own origin: these delegations belong to the built-in authenticator,
      // never to an external issuer whose tokens could otherwise name a `token:` client ID.
      const endpoint = mcpHooks?.status.endpoint;
      const issuer = endpoint ? new URL(endpoint).origin : ctx.origin;
      const actions = body.access === "read-only"
        ? (["read", "list", "invoke-tool"] as const)
        : (["read", "list", "create", "update", "review", "invoke-tool"] as const);
      const delegation = await new Delegations({ store: stores.delegations, policy: ctx.decider, now }).issue(ctx.caller, {
        client: { issuer, clientId: `token:${tokenId}` },
        ceiling: {
          scope: body.scope,
          actions: [...actions],
          kinds: [...DelegableKind.options],
          classifications: ["public", "district-internal", "course", "teacher-only"],
        },
        durationHours: body.durationHours,
      });
      const { secret, digest, prefix } = await mintMcpBearerSecret();
      const record = McpBearerTokenRecord.parse({
        id: tokenId,
        districtId,
        principalId: ctx.subject.principalId,
        delegationId: delegation.id,
        label: body.label,
        prefix,
        digest,
        createdAt: delegation.issuedAt,
        expiresAt: delegation.expiresAt,
      });
      await stores.mcpTokens.put(record);
      return { token: secret, record: toMcpBearerTokenView(record), delegation };
    },
    "teacher.revokeMcpToken": async (ctx, { params }) => {
      if (ctx.caller.channel !== "http") {
        throw new EducateOsError("forbidden", "Personal MCP tokens can only be revoked directly in EducateOS.");
      }
      const record = await stores.mcpTokens.get(params.tokenId);
      const admin = isDistrictAdmin(ctx.snapshot, ctx.subject.principalId, now());
      if (record === undefined || (record.principalId !== ctx.subject.principalId && !admin)) {
        throw new EducateOsError("not-found", `token ${params.tokenId} was not found.`);
      }
      if (record.revoked === undefined) {
        const updated = { ...record, revoked: { by: ctx.subject.principalId, at: now().toISOString() } };
        await stores.mcpTokens.put(updated);
        await new Delegations({ store: stores.delegations, policy: ctx.decider, now }).revoke(ctx.caller, record.delegationId).catch(() => undefined);
        return toMcpBearerTokenView(updated);
      }
      return toMcpBearerTokenView(record);
    },
    "teacher.revokeAgentMandate": async (ctx, { body }) => {
      const { mandate, digest } = await agentMandateOf(body.mandate);
      return revokeAgentMandate(ctx, digest, PrincipalId.safeParse(mandate.subject).data, "subject");
    },
    "admin.revokeAgentMandate": async (ctx, { body }) => {
      if ("digest" in body) return revokeAgentMandate(ctx, body.digest, undefined, "admin");
      const { mandate, digest } = await agentMandateOf(body.mandate);
      // A subject may show their own mandate here too; the record says on which authority it ended.
      const via = isDistrictAdmin(ctx.snapshot, ctx.subject.principalId, now()) ? "admin" : "subject";
      return revokeAgentMandate(ctx, digest, PrincipalId.safeParse(mandate.subject).data, via);
    },
    "admin.agentMandateRevocations": async (ctx) => {
      await ctx.require("list", { kind: "agent-mandate", scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can list agent mandate revocations.");
      return stores.agentMandateRevocations.list();
    },
    "teacher.listToolApprovals": (ctx) => approvalListsFor(ctx, isDistrictAdmin(ctx.snapshot, ctx.subject.principalId, now())),
    "teacher.approveToolAction": async (ctx, { params, body }) => {
      if (ctx.caller.channel !== "http") {
        throw new EducateOsError("forbidden", "Queued MCP actions can only be decided directly in EducateOS.");
      }
      const runner = mcpHooks?.runner();
      if (runner === undefined) throw new EducateOsError("unavailable", "No MCP tool approval queue is active.");
      const outcome = await runner.approve({ principal: ctx.subject, channel: ctx.caller.channel }, params.approvalId, body);
      if (outcome.status === "error") throw new EducateOsError(outcome.error.code, outcome.error.message, outcome.error.correlationId);
      return outcome;
    },
    "teacher.declineToolAction": async (ctx, { params, body }) => {
      if (ctx.caller.channel !== "http") {
        throw new EducateOsError("forbidden", "Queued MCP actions can only be decided directly in EducateOS.");
      }
      const runner = mcpHooks?.runner();
      if (runner === undefined) throw new EducateOsError("unavailable", "No MCP tool approval queue is active.");
      const outcome = await runner.decline({ principal: ctx.subject, channel: ctx.caller.channel }, params.approvalId, body.reason);
      if (outcome.status === "error") throw new EducateOsError(outcome.error.code, outcome.error.message, outcome.error.correlationId);
      return outcome;
    },
    "me.calendar": async (ctx, { query }) => {
      const at = now().getTime();
      const from = new Date(query.from ?? at - 7 * 86_400_000);
      const to = new Date(query.to ?? at + 56 * 86_400_000);
      const events = await communicationFor(ctx.decider, ctx.assessment()).calendar(ctx.caller, from, to);
      return { from: from.toISOString(), to: to.toISOString(), events };
    },
    "me.calendarFeed": (ctx) => communicationFor(ctx.decider).feedStatus(ctx.caller),
    "me.rotateCalendarFeed": async (ctx) => {
      const { token, createdAt } = await communicationFor(ctx.decider).rotateFeed(ctx.caller);
      return { token, path: calendarFeedPath(token), createdAt };
    },
    "me.revokeCalendarFeed": (ctx) => communicationFor(ctx.decider).revokeFeed(ctx.caller),
    "me.notifications": (ctx) => communicationFor(ctx.decider, ctx.assessment()).listNotifications(ctx.caller),
    "me.markNotificationsRead": (ctx, { body }) => communicationFor(ctx.decider).markRead(ctx.caller, body),
    "me.preferences": (ctx) => communicationFor(ctx.decider).preferences(ctx.caller),
    "me.updatePreferences": (ctx, { body }) => communicationFor(ctx.decider).setPreferences(ctx.caller, body.email),
    // Devices (SCHO-261): a person's own devices only. Another's is not-found, as if it did not exist.
    "me.devices": async (ctx) => ({ devices: (await devices.store.list(ctx.subject.principalId)).map(deviceBody) }),
    "me.revokeDevice": async (ctx, { params }) => {
      const device = await devices.store.get(params.deviceId);
      if (device === undefined || device.principalId !== ctx.subject.principalId) throw new EducateOsError("not-found", "No such device.");
      await devices.revoke(device.id, { by: ctx.subject.principalId, reason: "signed-out" });
      return deviceBody((await devices.store.get(device.id))!);
    },
    "me.revokeAllDevices": async (ctx) => ({
      revoked: await devices.revokePrincipal(ctx.subject.principalId, { by: ctx.subject.principalId, reason: "signed-out-everywhere" }),
    }),
    // Operations (SCHO-263): only a district administrator decides who may operate the district.
    "admin.opsKeys": async (ctx) => {
      await ctx.requireDistrict("configure", "capability-config");
      return { keys: await ops.keys(ctx.snapshot) };
    },
    "admin.enrollOpsKey": async (ctx, { body }) => {
      await ctx.requireDistrict("configure", "capability-config");
      return ops.enroll(body, ctx.subject.principalId, ctx.snapshot);
    },
    "admin.setOpsKeyScopes": async (ctx, { params, body }) => {
      await ctx.requireDistrict("configure", "capability-config");
      return ops.setScopes(params.keyId, body.scopes, ctx.snapshot);
    },
    "admin.removeOpsKey": async (ctx, { params }) => {
      await ctx.requireDistrict("configure", "capability-config");
      return ops.remove(params.keyId, ctx.subject.principalId, ctx.snapshot);
    },
    "admin.opsAudit": async (ctx) => {
      await ctx.requireDistrict("configure", "capability-config");
      return { entries: await ops.audit() };
    },
    "admin.simulatePolicy": async (ctx, { body }) => {
      // Explaining any principal's access reads what the audit trail would: a district administrator's.
      await ctx.require("read", { kind: "audit-event", scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can simulate decisions.");
      const { decision, ruleId, grantId } = await simulator.decide({
        subject: { principalId: body.principalId, districtId, ...(body.delegationId === undefined ? {} : { delegationId: body.delegationId }) },
        action: body.action,
        resource: body.resource,
        context: { channel: body.channel, ...(body.termState === undefined ? {} : { termState: body.termState }) },
      });
      return {
        verdict: decision.effect === "require-approval" ? "approval-required" as const : decision.effect,
        ...(decision.effect === "allow" ? {} : { reason: decision.reason }),
        ruleId,
        ...(grantId === undefined ? {} : { grantId }),
      };
    },
    // IT review (SCHO-376): each a district administrator's alone, as a person (see the rules).
    "admin.decisionLog": async (ctx, { query }) => {
      await ctx.require("list", { kind: "audit-event", scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can read the decision log.");
      const effects = OUTCOME_EFFECTS[query.outcome ?? "all"];
      return decisionPage(await stores.audit.search({
        limit: AUDIT_PAGE,
        ...(query.before === undefined ? {} : { before: query.before }),
        ...(effects === undefined ? {} : { effects: [...effects] }),
        ...(query.rule === undefined ? {} : { rule: query.rule }),
        ...(query.principalId === undefined ? {} : { principalId: query.principalId }),
        ...(query.resourceKind === undefined ? {} : { resourceKind: query.resourceKind }),
      }), ctx.snapshot);
    },
    "admin.auditLog": async (ctx, { query }) => {
      await ctx.require("list", { kind: "audit-event", scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can read the audit log.");
      return decisionPage(await stores.audit.search({
        limit: AUDIT_PAGE,
        effects: ["allow"],
        rule: "admin.",
        actions: [...ADMIN_CHANGES],
        ...(query.before === undefined ? {} : { before: query.before }),
        ...(query.principalId === undefined ? {} : { principalId: query.principalId }),
        ...(query.resourceKind === undefined ? {} : { resourceKind: query.resourceKind }),
      }), ctx.snapshot);
    },
    // The decision ledger (ADR-0017): the decision log's readers, and nobody else, read its proofs.
    "admin.decisionLedger": async (ctx, { query }) => {
      await ctx.require("list", { kind: "audit-event", scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can read the decision ledger.");
      const ledger = decisionLedgerOf(stores);
      const latest = await ledger.latestEpoch();
      return {
        latestEpoch: latest === undefined ? null : sealedEpochBody(latest),
        ...(query.correlationId === undefined ? {} : {
          decisionIds: await ledger.decisionIdsWithPrefix(ledgerDecisionIdPrefix(query.correlationId), MAX_LEDGER_DECISION_IDS),
        }),
      };
    },
    "admin.decisionProof": async (ctx, { params }) => {
      await ctx.require("list", { kind: "audit-event", scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can read the decision ledger.");
      const ledger = decisionLedgerOf(stores);
      const proof = await ledger.proofForDecision(params.decisionId);
      const latest = await ledger.latestEpoch();
      if (proof === undefined || latest === undefined) {
        throw new EducateOsError("not-found", "No proof for that decision: it is unknown, not sealed into an epoch yet, or redacted after its retention period.");
      }
      return {
        proof: {
          ...proof,
          decision: { ...proof.decision, obligations: [...proof.decision.obligations] },
          epoch: { ...proof.epoch, anchor: proof.epoch.anchor === null ? null : { ...proof.epoch.anchor } },
          path: [...proof.path],
        },
        latestEpoch: sealedEpochBody(latest),
      };
    },
    "admin.screeningLog": async (ctx) => {
      await ctx.require("list", { kind: "audit-event", scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can read Hall Monitor's decisions.");
      const boards = await lms.recordsFor(ctx.principal.principalId).discussionBoards(ctx.snapshot.offerings.map((o) => o.id));
      const entries = screeningEntries(boards, ctx.snapshot);
      return {
        screening: options.discussionScreening !== undefined ? "hall-monitor" as const
          : options.unscreenedStudentPosts === "publish" ? "published-unscreened" as const : "held-for-teachers" as const,
        entries: entries.slice(0, MAX_SCREENING_ENTRIES),
        truncated: entries.length > MAX_SCREENING_ENTRIES,
      };
    },
    "admin.signInSettings": async (ctx) => {
      await ctx.require("read", { kind: "district", scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can read the sign-in settings.");
      const head = (await stores.config.list()).at(-1);
      const desired = head === undefined ? undefined : DesiredState.safeParse(head.desired);
      const identity = desired?.success === true ? desired.data.identity : undefined;
      const pendingLinks = (await stores.identityLinks.read()).open().filter((request) => request.status === "pending").length;
      return {
        ...(identity === undefined ? {} : { provider: identity.provider }),
        ...(identity?.classlink === undefined ? {} : {
          classlink: { tenantId: identity.classlink.tenantId, issuer: identity.classlink.issuer, clientId: identity.classlink.clientId, subjectClaim: identity.classlink.subjectClaim },
        }),
        ...signInCoverage(ctx.snapshot),
        pendingLinks,
        ...(options.signIn === undefined ? {} : { deployment: options.signIn }),
      };
    },
    "admin.previewDigest": async (ctx, { params }) => {
      // The preview shows what a guardian would be told about a child, so it is the decision of the
      // one who decides guardian relationships: a district administrator.
      await ctx.require("read", { kind: "guardian-relationship", scope: { level: "district", districtId }, classification: "restricted" }, "Only a district administrator can preview a family digest.");
      const digest = await familyDigest(communicationFor(ctx.decider, ctx.assessment())).build(params.guardianPrincipalId);
      if (digest === undefined) throw new EducateOsError("not-found", `guardian ${params.guardianPrincipalId} was not found.`);
      return { digest, ...renderDigest(digest, options.appUrl), empty: isEmpty(digest) };
    },

    // Discussions (SCHO-190). Kept in one block, apart from the handlers above.
    "student.listDiscussions": (ctx, { params }) => ctx.discussions().listTopics(ctx.subject, params.offeringId),
    "student.discussionThread": async (ctx, { params }) => {
      const thread = await ctx.discussions().thread(ctx.subject, params.offeringId, params.topicId);
      // The student surface answers students only, who always get the student view.
      if (thread.view !== "student") throw new EducateOsError("not-found", "no such discussion");
      return { topic: thread.topic, posts: thread.posts, authors: ctx.discussionAuthors(thread.posts) };
    },
    "student.createPost": async (ctx, { params, body }) =>
      studentPostView(await ctx.discussions().createPost(ctx.subject, params.offeringId, params.topicId, body), ctx.subject.principalId),
    "student.editPost": async (ctx, { params, body }) =>
      studentPostView(await ctx.discussions().editPost(ctx.subject, params.offeringId, params.postId, body), ctx.subject.principalId),
    "student.deletePost": async (ctx, { params }) => {
      await ctx.discussions().deletePost(ctx.subject, params.offeringId, params.postId);
      return { deleted: true as const };
    },
    "student.reportPost": async (ctx, { params, body }) => {
      await ctx.discussions().report(ctx.subject, params.offeringId, params.postId, body);
      return { reported: true as const };
    },
    "teacher.listDiscussions": (ctx, { params }) => ctx.discussions().listTopics(ctx.subject, params.offeringId),
    "teacher.discussionThread": async (ctx, { params }) => {
      const thread = await ctx.discussions().thread(ctx.subject, params.offeringId, params.topicId);
      if (thread.view !== "staff") throw new EducateOsError("not-found", "no such discussion");
      return { topic: thread.topic, posts: thread.posts, authors: ctx.discussionAuthors(thread.posts) };
    },
    "teacher.createTopic": (ctx, { params, body }) => ctx.discussions().createTopic(ctx.subject, params.offeringId, body),
    "teacher.updateTopic": (ctx, { params, body }) => ctx.discussions().updateTopic(ctx.subject, params.offeringId, params.topicId, body),
    "teacher.deleteTopic": async (ctx, { params }) => {
      await ctx.discussions().deleteTopic(ctx.subject, params.offeringId, params.topicId);
      return { deleted: true as const };
    },
    "teacher.createPost": (ctx, { params, body }) => ctx.discussions().createPost(ctx.subject, params.offeringId, params.topicId, body),
    "teacher.editPost": (ctx, { params, body }) => ctx.discussions().editPost(ctx.subject, params.offeringId, params.postId, body),
    "teacher.deletePost": async (ctx, { params }) => {
      await ctx.discussions().deletePost(ctx.subject, params.offeringId, params.postId);
      return { deleted: true as const };
    },
    "teacher.moderatePost": (ctx, { params, body }) => ctx.discussions().moderate(ctx.subject, params.offeringId, params.postId, body),
    "teacher.moderationQueue": async (ctx, { params }) => {
      const queue = await ctx.discussions().moderationQueue(ctx.subject, params.offeringId);
      return { ...queue, authors: ctx.discussionAuthors([...queue.pending, ...queue.flagged]) };
    },
    "teacher.discussionSettings": (ctx, { params, body }) => ctx.discussions().updateSettings(ctx.subject, params.offeringId, body),
    "teacher.discussionParticipation": async (ctx, { params }) => {
      // Reading the assignment is the teacher's check that it is theirs, and names its offering.
      const { assignment } = await ctx.assessment().getAssignment(ctx.caller, params.assignmentId);
      return ctx.discussions().participation(ctx.subject, assignment.offeringId, assignment.id, params.principalId);
    },

    // Quizzes (SCHO-191). Kept in one block, apart from the handlers above.
    "student.listQuizzes": async (ctx, { params }) => {
      const listing = await ctx.quizzes().listQuizzes(ctx.subject, params.offeringId);
      // The student surface answers students only, who always get the student view.
      if (listing.view !== "student") throw new EducateOsError("not-found", "no such quiz");
      return listing.quizzes;
    },
    "student.getQuiz": (ctx, { params }) => ctx.quizzes().studentQuiz(ctx.subject, params.offeringId, params.quizId),
    "student.startQuizAttempt": (ctx, { params }) => ctx.quizzes().startAttempt(ctx.subject, params.offeringId, params.quizId),
    "student.quizAttempt": (ctx, { params }) => ctx.quizzes().attempt(ctx.subject, params.offeringId, params.attemptId),
    "student.saveQuizAnswers": (ctx, { params, body }) => ctx.quizzes().saveAnswers(ctx.subject, params.offeringId, params.attemptId, body),
    "student.submitQuizAttempt": (ctx, { params, body }) => ctx.quizzes().submitAttempt(ctx.subject, params.offeringId, params.attemptId, body),
    "student.quizAttemptResult": (ctx, { params }) => ctx.quizzes().attemptResult(ctx.subject, params.offeringId, params.attemptId),
    "teacher.listQuizzes": async (ctx, { params }) => {
      const listing = await ctx.quizzes().listQuizzes(ctx.subject, params.offeringId);
      if (listing.view !== "staff") throw new EducateOsError("not-found", "no such quiz");
      return { canManage: listing.canManage, quizzes: listing.quizzes };
    },
    "teacher.getQuiz": (ctx, { params }) => ctx.quizzes().getQuiz(ctx.subject, params.offeringId, params.quizId),
    "teacher.createQuiz": (ctx, { params, body }) => ctx.quizzes().createQuiz(ctx.subject, params.offeringId, body),
    "teacher.updateQuiz": (ctx, { params, body }) => ctx.quizzes().updateQuiz(ctx.subject, params.offeringId, params.quizId, body),
    "teacher.publishQuiz": (ctx, { params, body }) => ctx.quizzes().setPublished(ctx.subject, params.offeringId, params.quizId, body),
    "teacher.deleteQuiz": async (ctx, { params }) => {
      await ctx.quizzes().deleteQuiz(ctx.subject, params.offeringId, params.quizId);
      return { deleted: true as const };
    },
    "teacher.quizResults": async (ctx, { params }) => {
      const results = await ctx.quizzes().results(ctx.subject, params.offeringId, params.quizId);
      return { ...results, names: ctx.namesOf(results.students.map((row) => row.studentId)) };
    },
    "teacher.releaseQuizScores": (ctx, { params }) => ctx.quizzes().release(ctx.subject, params.offeringId, params.quizId),
    "teacher.quizAccommodations": async (ctx, { params }) => {
      const view = await ctx.quizzes().accommodations(ctx.subject, params.offeringId, params.quizId);
      return { ...view, names: ctx.namesOf(view.accommodations.map((a) => a.studentId)) };
    },
    "teacher.setQuizAccommodation": async (ctx, { params, body }) => {
      const view = await ctx.quizzes().setAccommodation(ctx.subject, params.offeringId, params.quizId, body);
      return { ...view, names: ctx.namesOf(view.accommodations.map((a) => a.studentId)) };
    },
    "teacher.quizAttempt": async (ctx, { params }) => {
      const view = await ctx.quizzes().staffAttempt(ctx.subject, params.offeringId, params.attemptId);
      return { ...view, studentName: ctx.namesOf([view.attempt.studentId])[0]?.displayName ?? "" };
    },
    "teacher.gradeQuizItem": async (ctx, { params, body }) => {
      const view = await ctx.quizzes().gradeItem(ctx.subject, params.offeringId, params.attemptId, params.itemId, body);
      return { ...view, studentName: ctx.namesOf([view.attempt.studentId])[0]?.displayName ?? "" };
    },
  };

  // Pairing (SCHO-261): the browser side resolves its caller exactly as `handle` does for `/api/me`.
  const pairing = new PairingRelay({
    store: stores.pairRooms,
    devices,
    now,
    async resolveWeb(request): Promise<WebPrincipal | undefined> {
      const identity = await options.verifyRequest(request);
      if (identity === undefined) return undefined;
      const { snapshot } = await stores.directory.load();
      const resolved = await resolverFor(snapshot).resolve(identity).catch(async (error: unknown) => {
        throw await withLinkRequest(error);
      });
      const displayName = snapshot.principals.find((p) => p.id === resolved.principalId)?.displayName ?? "";
      return { principalId: resolved.principalId, kind: resolved.kind, displayName };
    },
  });

  // Guardians (ADR-0012, SCHO-188)
  const guardianRoutes = guardianHandlers<RequestContext>({ stores, invitationPage: options.guardianInvitationPage, now });
  // Home learning (ADR-0016)
  const homeLearningRoutes = homeLearningHandlers<RequestContext>();
  // Guidance and Evidence: one mount point; the handlers and the policy grant live in their own modules.
  const guidanceRoutes = guidanceHandlers<RequestContext>({ stores, catalog, now });
  function homeLearningRetention() {
    const days = options.homeLearning?.retentionDays;
    return days === undefined ? {} : { retentionDays: days };
  }

  /**
   * Serves one `/api` request. Without `servedAs`, the caller is whoever the request's credential
   * proves; with it, the caller is that already-verified principal (see `DistrictApp.serveAs`).
   */
  async function handle(request: Request, correlationId: string, servedAs?: VerifiedPrincipal): Promise<Response> {
    const url = new URL(request.url);
    const matched = matchRoute(request.method, url.pathname);
    if (matched === undefined) throw new EducateOsError("not-found", "No such route.");

    const { spec } = matched;
    const parseInput = async () => ({
      params: spec.params === undefined ? undefined : parsePart("path", spec.params, matched.params),
      query: spec.query === undefined ? undefined : parsePart("query", spec.query, Object.fromEntries(url.searchParams)),
      body: spec.body === undefined ? undefined : parsePart("body", spec.body, await readJsonBody(request)),
    });

    let principal: RequestPrincipal;
    let snapshot: DistrictDirectorySnapshot;
    if (servedAs === undefined) {
      // A browser's sign-in rides along on any request a page makes, so a change must come from the
      // district's own pages: otherwise another site could post a bodiless form as an administrator
      // (SCHO-306). A request with neither header is no browser's, and carries no ambient sign-in.
      if (!SAFE_METHODS.has(request.method) && isCrossSite(request)) {
        await request.body?.cancel();
        throw new EducateOsError("forbidden", "Changes must come from this district's own pages.");
      }
      const identity = await options.verifyRequest(request);
      if (identity === undefined) throw new EducateOsError("unauthenticated", "Sign in with this district's identity provider.");
      // Onboarding answers a verified sign-in that is nobody's principal yet. Its one route only
      // starts a request an administrator decides, so it needs no principal and grants nothing.
      if (spec.surface === "onboarding") {
        if ((matched.name as OnboardingRouteName) === "onboarding.community") {
          const offered = options.homeLearning;
          const notice = offered === undefined ? null : familyNotice({
            operator: (await stores.directory.load()).snapshot.district.name,
            ...(offered.contact === undefined ? {} : { contact: offered.contact }),
            ...(offered.retentionDays === undefined ? {} : { retentionDays: offered.retentionDays }),
          });
          return jsonResponse({ homeLearning: offered !== undefined, signup: offered?.signup ?? null, notice }, 200, correlationId);
        }
        if ((matched.name as OnboardingRouteName) === "onboarding.joinCommunity") {
          const { body } = await parseInput() as { body: { displayName: string } };
          const answer = await joinCommunity({ directory: stores.directory, identityLinks: stores.identityLinks, options: options.homeLearning, now }, identity, body.displayName);
          return jsonResponse(answer, spec.status ?? 200, correlationId);
        }
        const { body } = await parseInput() as { body: { token: string } };
        const invitations = guardianInvitationsFor(engine);
        const answer = (matched.name as OnboardingRouteName) === "onboarding.previewGuardianInvitation"
          ? await invitations.preview(body.token)
          : await invitations.redeem(identity, body.token);
        return jsonResponse(answer, spec.status ?? 200, correlationId);
      }
      ({ snapshot } = await stores.directory.load());
      principal = await resolverFor(snapshot).resolve(identity).catch(async (error: unknown) => {
        throw await withLinkRequest(error);
      });
    } else {
      // Someone served as a principal already is one, so there is nothing for onboarding to start.
      if (spec.surface === "onboarding") throw new EducateOsError("forbidden", "This part of EducateOS is not available to your account.");
      ({ snapshot } = await stores.directory.load());
      principal = principalServedAs(snapshot, servedAs);
    }
    if (!SURFACE_KINDS[spec.surface].includes(principal.kind)) {
      throw new EducateOsError("forbidden", "This part of EducateOS is not available to your account.");
    }

    const input = await parseInput();
    const ctx = new RequestContext(correlationId, principal, snapshot, url.origin);
    // A browser in a child session (ADR-0016) may only practice, whatever route it asks for. Only a
    // browser carries the cookie: a device or service served as a principal never has one.
    if (options.homeLearning !== undefined && principal.kind === "guardian" && servedAs === undefined) {
      const token = childSessionToken(request);
      ctx.childSession = token === undefined ? undefined : await ctx.homeLearning().childSession(ctx.subject, token);
    }
    if (options.homeLearning === undefined && (spec.surface === "family" || spec.surface === "learner")) {
      throw new EducateOsError("not-found", "Home learning isn't offered here.");
    }
    enforceChildSession(matched.name, spec.surface, ctx.childSession);
    const { operation } = spec as RouteSpec;
    if (operation !== undefined) {
      return jsonResponse(await runOperation(ctx, operation, input as { params?: object; body?: object }), spec.status ?? 200, correlationId);
    }
    const handler = (handlers[matched.name as keyof Handlers]
      ?? guardianRoutes[matched.name as GuardianRouteName]
      ?? guidanceRoutes[matched.name as GuidanceRouteName]
      ?? homeLearningRoutes[matched.name as HomeLearningRouteName]) as (ctx: RequestContext, input: unknown) => Promise<unknown>;
    if (spec.download !== undefined) return fileResponse(await handler(ctx, input) as FileDownload, spec.download, correlationId);
    if ((spec as RouteSpec).cookie !== undefined) {
      const { body, setCookie } = await handler(ctx, input) as WithCookie<unknown>;
      const response = jsonResponse(body, spec.status ?? 200, correlationId);
      response.headers.set("set-cookie", setCookie);
      return response;
    }
    return jsonResponse(await handler(ctx, input), spec.status ?? 200, correlationId);
  }

  async function callForTool<N extends RouteName>(
    name: N,
    rawInput: { params?: unknown; query?: unknown; body?: unknown },
    context: { principal: VerifiedPrincipal; channel: RequestChannel; correlationId: string; origin?: string },
  ): Promise<RouteResponse<N>> {
    const spec = ROUTES[name] as RouteSpec;
    if (spec.surface === "onboarding" || spec.download !== undefined || spec.cookie !== undefined) {
      throw new EducateOsError("forbidden", "This route is not available to tool callers.");
    }
    const { snapshot } = await stores.directory.load();
    const principal = principalServedAs(snapshot, context.principal);
    if (!SURFACE_KINDS[spec.surface].includes(principal.kind)) {
      throw new EducateOsError("forbidden", "This part of EducateOS is not available to your account.");
    }
    const input = {
      params: spec.params === undefined ? undefined : parsePart("path", spec.params, rawInput.params ?? {}),
      query: spec.query === undefined ? undefined : parsePart("query", spec.query, rawInput.query ?? {}),
      body: spec.body === undefined ? undefined : parsePart("body", spec.body, rawInput.body ?? {}),
    };
    const ctx = new RequestContext(
      context.correlationId,
      principal,
      snapshot,
      context.origin ?? "https://district.invalid",
      context.channel,
      context.principal.delegationId,
    );
    if (options.homeLearning === undefined && (spec.surface === "family" || spec.surface === "learner")) {
      throw new EducateOsError("not-found", "Home learning isn't offered here.");
    }
    const { operation } = spec;
    if (operation !== undefined) {
      return await runOperation(ctx, operation, input as { params?: object; body?: object }) as RouteResponse<N>;
    }
    const handler = (handlers[name as keyof Handlers]
      ?? guardianRoutes[name as GuardianRouteName]
      ?? guidanceRoutes[name as GuidanceRouteName]
      ?? homeLearningRoutes[name as HomeLearningRouteName]) as (ctx: RequestContext, input: unknown) => Promise<unknown>;
    return await handler(ctx, input) as RouteResponse<N>;
  }

  async function serveAs(principal: VerifiedPrincipal, request: Request): Promise<Response> {
    try {
      return await respond(request, (correlationId) => handle(request, correlationId, principal));
    } finally {
      // A request refused before its body is read still holds the body open, and one that came
      // over RPC (as the connector's does) keeps its stream, and the caller, waiting until it closes.
      if (!request.bodyUsed) await request.body?.cancel();
    }
  }

  /** Runs `serve` under a fresh correlation ID, answering whatever it throws as an error response. */
  async function respond(request: Request, serve: (correlationId: string) => Promise<Response>): Promise<Response> {
    const correlationId = crypto.randomUUID();
    try {
      return await serve(correlationId);
    } catch (error) {
      return errorResponse(error, correlationId, new URL(request.url).pathname);
    }
  }

  // The gatekeeper alone supplies the verified principal. Resolve active membership and policy
  // afresh for each call, including after its approval queue delays a submission.
  async function gadgetAssessment(principal: VerifiedPrincipal, rawId: string, request?: unknown, checkpoint = false): Promise<GadgetAssessmentResponse> {
    const response = await respond(new Request("https://district.invalid/api/gadget-assessment"), async (correlationId) => {
      const assignmentId = parsePart("assignmentId", AssignmentId, rawId);
      const { snapshot } = await stores.directory.load();
      const person = principalServedAs(snapshot, principal);
      if (person.kind !== "student") throw new EducateOsError("forbidden", "This capability accepts only student evidence.");
      const ctx = new RequestContext(correlationId, person, snapshot, "https://district.invalid");
      const assessment = ctx.assessment();
      const { assignment } = await assessment.getAssignment(ctx.caller, assignmentId);
      const binding = await stores.gadgetAssessments.get(assignmentId);
      if (binding === undefined) throw new EducateOsError("unavailable", "No Gadget assessment is configured for this assignment.");
      if (JSON.stringify(binding.rubric) !== JSON.stringify(assignment.rubric)) throw new EducateOsError("conflict", "The assignment rubric no longer matches its Gadget assessment pin.");
      const rubric = await stores.rubrics.get(binding.rubric);
      if (rubric === undefined) throw new EducateOsError("unavailable", "The configured rubric release is unavailable.");
      await verifyRubricRelease(rubric);
      await assertRubricAuthority(rubric, assignment.offeringId, undefined);
      if (rubric.signature.digest !== binding.blueprint.definition.rubric.digest) throw new EducateOsError("conflict", "The configured rubric digest changed.");
      await verifyWorkshopAssessmentBlueprint(binding.blueprint, options.workshopReleases).catch(() => {
        throw new EducateOsError("unavailable", "The configured Workshop could not verify the pinned release.");
      });
      if (checkpoint) {
        const input = parsePart("checkpoint", GadgetCheckpointSubmission, request);
        const text = await checkpointContent(input, binding.blueprint);
        if (!assignment.permittedArtifactTypes.includes("interactive")) throw new EducateOsError("validation-failed", "This assignment does not accept Gadget source work.");
        await assessment.assertSubmissionOpen(ctx.caller, assignmentId, `gadget-checkpoint:${input.requestId}`);
        const workspace = await ctx.workspaces().ensureCourseWorkspace(ctx.caller, assignment.offeringId);
        const artifact = await ctx.artifacts().createArtifact(ctx.caller, {
          workspaceId: workspace.id, type: "interactive", title: "Workshop Gadget source checkpoint",
          content: { kind: "text", mediaType: GADGET_CHECKPOINT_MEDIA_TYPE, text },
          aiAssistance: { level: "undisclosed" },
        }, { idempotencyKey: `gadget-checkpoint:${assignmentId}:${input.requestId}`, sourceCheckpoint: {
          policy: input.checkpoint.policy, commitId: input.checkpoint.commitId,
          sourceDigest: input.checkpoint.sourceDigest, blueprint: input.checkpoint.blueprint,
        } });
        return jsonResponse(await assessment.submit(ctx.caller, assignmentId,
          [{ artifactId: artifact.artifact.id, revisionId: artifact.head.id }], `gadget-checkpoint:${input.requestId}`), 200, correlationId);
      }
      if (request === undefined) {
        return jsonResponse({ assignmentId, blueprint: binding.blueprint, rubric: binding.rubric, submissions: await assessment.listSubmissions(ctx.caller, assignmentId) }, 200, correlationId);
      }
      const input = parsePart("submission", GadgetAssessmentSubmission, request);
      if (JSON.stringify(input.blueprint) !== JSON.stringify(binding.blueprint.blueprint)) throw new EducateOsError("conflict", "The Gadget release does not match this assignment's pin.");
      return jsonResponse(await assessment.submit(ctx.caller, assignmentId, input.revisions), 200, correlationId);
    });
    return { status: response.status, body: await response.text(), correlationId: response.headers.get(CORRELATION_HEADER) };
  }

  return {
    districtId,
    engine,
    ledger,
    aiGovernor: ledgerGovernor(ledger),
    guardDirectory: guardDirectoryOver(async () => {
      const [directory, workspaces, workshopUserLinks] = await Promise.all([stores.directory.load(), stores.workspaces.load(), stores.workshopUserLinks.list()]);
      return { directory: directory.snapshot, workspaces: workspaces.state.workspaces, workshopUserLinks };
    }),
    catalog,
    stores,
    lms,
    recordApprovedLtiGrades: (grades, writeResult) => systemAssessment(jobDecider).recordApprovedLtiGrades(grades, writeResult),
    communication: {
      runNotificationJob: async () => communicationFor(jobDecider).runNotificationJob(await notificationScreen()),
      runWeeklyDigest: () => familyDigest(communicationFor(jobDecider)).runWeeklyJob(),
    },
    homeLearning: {
      // A system job: it deletes by age alone and reads nobody's records, so it asks no policy.
      purgeExpired: async () => {
        if (options.homeLearning === undefined) return { ran: false as const };
        const purge = await new HomeLearningService({ store: stores.homeLearning, authorizer: { authorize: async () => ({ effect: "deny", reason: "no-matching-grant" }) }, districtId, now, ...homeLearningRetention() }).purgeExpired();
        // Decisions about families age out with the practice they were about.
        const auditEvents = purge.practiceSessions === undefined ? 0 : await stores.audit.deleteFamilyDecisionsBefore(purge.practiceSessions.before);
        return { ran: true as const, auditEvents, ...purge };
      },
    },
    rostering: {
      async runScheduledSync() {
        const setup = await rosterSyncSetup();
        if (setup.source === undefined || setup.settings === undefined) return { ran: false, reason: setup.reason ?? "no roster source" };
        if (setup.settings.schedule === undefined) return { ran: false, reason: "the roster has no sync schedule" };
        const serviceId = options.rosterServicePrincipalId;
        if (serviceId === undefined) return { ran: false, reason: "no roster service principal is configured" };
        // Without authority over enrollments the run would commit, then fail to revoke dropped grants.
        if (!isDistrictAdmin((await stores.directory.load()).snapshot, serviceId, now())) {
          return { ran: false, reason: "the roster service principal is not an active district administrator" };
        }
        const { source, settings } = setup;
        const runId = `scheduled-${now().toISOString()}`;
        const decider: PolicyDecider = { decide: (request) => engine.decide(request, { correlationId: runId }) };
        return exclusiveRosterSync<RosterSyncOutcome | { ran: false; reason: string }>(
          () => ({ ran: false, reason: "a roster sync is already running" }),
          () => runRosterSyncOver({
            directory: stores.directory,
            sources: stores.rosterSources,
            sync: stores.rosterSync,
            authority,
            workspaces: new WorkspaceDirectory({ workspaces: stores.workspaces, directory: stores.directory, policy: decider, retention, now }),
            caller: { principal: { principalId: serviceId, districtId }, channel: "system", correlationId: runId },
            source,
            settings,
            runId,
            now,
          }),
        );
      },
    },
    devices,
    ops,
    fetch(request) {
      // Devices (SCHO-261): the device API answers only device credentials, never the request's own sign-in.
      const { pathname } = new URL(request.url);
      if (isDeviceApiPath(pathname)) {
        return respond(request, () => serveDeviceApi(request, { credentials: devices, serveAs }));
      }
      // Pairing (SCHO-261): the relay checks its own credentials, the room secret or the web sign-in.
      if (isPairApiPath(pathname)) return respond(request, () => pairing.serve(request));
      // Operations (SCHO-263): the ops API answers only a signature from an enrolled admin key.
      if (isOpsApiPath(pathname)) return respond(request, () => ops.serve(request));
      if (pathname === CONNECT_PHONE_PATH) return pairing.connectPhone(request);
      return respond(request, async (correlationId) => await serveCalendarFeed(request, correlationId) ?? await handle(request, correlationId));
    },
    gadgetAssessmentSubmitCheckpoint: (principal, assignmentId, request) => gadgetAssessment(principal, assignmentId, request, true),
    gadgetAssessmentRead: (principal, assignmentId) => gadgetAssessment(principal, assignmentId),
    gadgetAssessmentSubmit: (principal, assignmentId, request) => gadgetAssessment(principal, assignmentId, request),
    serveAs,
    callForTool,
    configureMcp: (hooks) => { mcpHooks = hooks; },
  };
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Whether a browser sent `request` from a page outside the district's origin: an `Origin` that is
 * not the district's own (an opaque `null` included), or `Sec-Fetch-Site` saying another site.
 */
function isCrossSite(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== new URL(request.url).origin) return true;
  const site = request.headers.get("sec-fetch-site");
  return site !== null && site !== "same-origin" && site !== "none";
}

/** An assignment and its starter material, without where the material's content is stored. */
/** A principal as the authoring screens list them (`AuthoringPrincipalBody`): never their sign-in identities. */
function authoringPrincipal(snapshot: DistrictDirectorySnapshot, principal: Principal, at: Date) {
  const { id, kind, status, displayName, email } = principal;
  return { id, kind, status, displayName, ...(email === undefined ? {} : { email }), districtAdmin: isDistrictAdmin(snapshot, id, at) };
}

/** {@link authoringPrincipal} for a principal known to be in `snapshot`. */
function authoringPrincipalById(snapshot: DistrictDirectorySnapshot, principalId: PrincipalId, at: Date) {
  const principal = snapshot.principals.find((p) => p.id === principalId);
  if (principal === undefined) throw new EducateOsError("not-found", `principal ${principalId} was not found.`);
  return authoringPrincipal(snapshot, principal, at);
}

async function assignmentView(assessment: AssessmentService, caller: Caller, assignmentId: AssignmentId): Promise<AssignmentViewBody> {
  const { assignment, starterMaterials } = await assessment.getAssignment(caller, assignmentId);
  return { assignment, starterMaterials: starterMaterials.map(({ content: _stored, ...material }) => material) };
}

/** A device as Your devices shows it (SCHO-261): never its key or push token. */
function deviceBody(device: DeviceRecord): DeviceBody {
  return {
    id: device.id,
    label: device.label,
    platform: device.platform,
    model: device.model,
    appVersion: device.appVersion,
    createdAt: device.createdAt,
    lastSeenAt: device.lastSeenAt,
    lastCountry: device.lastCountry,
    push: device.pushToken !== null,
    status: device.status,
    revokedAt: device.revokedAt,
    revokedReason: device.revokedReason,
  };
}

/**
 * `store`'s directory as read now: every load returns a copy of that one read, and nothing commits.
 * For a job that only reads, so its many decisions do not each read the whole directory again.
 */
async function directoryAsRead(store: AcademicStore): Promise<AcademicStore> {
  const read = await store.load();
  return {
    load: async () => structuredClone(read),
    commit: async () => {
      throw new EducateOsError("conflict", "This directory is a read for one job; it takes no commits.");
    },
  };
}
