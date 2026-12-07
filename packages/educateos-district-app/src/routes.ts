import { StudentLearningDisposition, StudentLearningPreview, StudentLearningState, StudentLearningReceipt } from "./student-learning-lifecycle.ts";
import { PlannerCoachAction } from "./planner-coaching.ts";
import { PlannerKnowledge } from "./planner-evidence.ts";
import { WorkshopAssessmentBlueprint } from "@educateos/assessment-sdk";
import { GadgetAssessmentBinding } from "./gadget-assessment.ts";
import { PlannerPlan, PlannerTeacherView, PlannerGoalInput, PlannerReviewInput, PlannerAssistance, PlannerSkill } from "./planner.ts";
import { RecipeDecisionInput, TeacherRecipesBody } from "./learning-recipe.ts";
import { AdminGuardianGuidanceBody, GuardianGuidanceBody, GuardianSuggestionInput, GuidancePractice, GuidancePriorityInput, GuidanceSuggestion, StudentGuidanceBody, TeacherEvidenceBody, TeacherGuidanceBody } from "./guidance.ts";
// The district application's HTTP contract: every route's method, path, surface and Zod schemas.
// The server validates requests with these schemas and the typed client (`@educateos/api-client`)
// is written against the same table, so the two cannot drift.
import { z } from "zod";
// Home learning (ADR-0016)
import {
  AddLearnerInput,
  CorrectionInput,
  CreateFamilyInput,
  NoticeAcceptance,
  Pin,
  QueueAddInput,
  QueueChangeInput,
  ResponseInput,
  ShelfAddInput,
  UpdateLearnerInput,
  ActivityKey,
  PackId,
  DisplayName,
  QueueEntryId,
  PracticeSessionId,
  ShelfItemId,
  AdultInvitationId,
  type Activity as HomeActivity,
  type FamilyExport,
  type FamilyView,
  type HomeView,
  type Learner,
  type LibraryView,
  type PracticeHome,
  type PracticeView,
  type ProgressView,
  type QueueEntryView,
  type ScoredResponse,
  type SessionDetail,
  type ShelfItem,
  type TodayLearner,
} from "@educateos/home-learning";
// Devices (SCHO-261)
import { DeviceId, DevicePlatform, DeviceRevocationReason, DeviceStatus } from "./devices.ts";
// Operations (SCHO-263)
import { KeyId } from "@educateos/fleet/ops";
import { EnrollOpsKeyInput, GrantedOpsScopes, OpsAuditBody, OpsKeyBody } from "./ops.ts";
// IT review (SCHO-376)
import { AdminAuditLogQuery, DecisionLedgerBody, DecisionLedgerQuery, DecisionLogQuery, DecisionPageBody, DecisionProofResponseBody, LedgerDecisionId, ScreeningLogBody, SignInSettingsBody } from "./admin-review.ts";
import {
  AcademicTerm,
  ActivityDefinitionId,
  ActivityId,
  ArtifactId,
  ArtifactType,
  AssessmentRunId,
  AuthorityMap,
  CatalogCourse,
  CourseId,
  ConfigRevisionId,
  ConfigurationRevision,
  ContentDigest,
  ContentItemId,
  CourseOffering,
  District,
  DistrictId,
  Enrollment,
  EnrollmentId,
  IntegrationSyncRun,
  OfferingId,
  PolicySettings,
  Principal,
  PrincipalId,
  PrincipalKind,
  RevisionId,
  RoleAssignment,
  RubricId,
  School,
  SchoolId,
  Subject,
  SubmissionId,
  SyncMode,
  TermId,
  TermState,
  WorkspaceId,
  LearnerId,
} from "@educateos/contracts";
import { CourseWorkspace, PersonalWorkspace, PromotionLink, WorkspaceLifecycle, type TermRolloverPreview } from "@educateos/workspaces";
import {
  AiAssistance,
  Artifact,
  ArtifactRevision,
  RevisionContentInput,
} from "@educateos/learning-artifacts";
import {
  AssignmentBinding,
  AssignmentId,
  CriterionId,
  FeedbackAnchor,
  FeedbackComment,
  FeedbackRecord,
  GradeProposal,
  GradeProposalId,
  GradeScore,
  CriterionScore,
  LatePolicy,
  FeedbackVisibility,
  OfficialGradeVersion,
  RecordedGradeScore,
  RubricReleaseRef,
  StarterMaterial,
  SubmissionItem,
  SubmissionReceipt,
  SubmissionSnapshot,
  GradebookCsvExport,
  GradebookRow,
  GradebookSettingsInput,
  GradebookView,
  GradeMarkerInput,
  StudentGradeSummary,
} from "@educateos/lms-records";
import { AlignmentInput, type ContentItem, type QueueEntry, type StudioRelease } from "@educateos/content-studio";
import {
  ActivityContent,
  ActivityDefinition,
  ActivityInstallation,
  ContentTitle,
  CourseModule,
  CourseModuleId,
  CourseOutline,
  CoursePage,
  CoursePageId,
  ModuleItem,
  ModuleItemId,
  ModulePatch,
  NewPage,
  PagePatch,
  ResourceReleaseRef,
  TemplateInput,
} from "@educateos/curriculum";
import {
  DiscussionPost,
  DiscussionPostId,
  DiscussionSettings,
  DiscussionTopic,
  DiscussionTopicId,
  ModerationDecision,
  ModerationQueue,
  NewPost,
  NewTopic,
  PostBody,
  PostReport,
  StudentPostView,
  TopicListing,
  TopicPatch,
} from "@educateos/discussions";
// Quizzes (SCHO-191)
import {
  AccommodationInput,
  ItemGradeInput,
  NewQuiz,
  Quiz,
  QuizAccommodations,
  QuizAnswer,
  QuizAttemptId,
  QuizId,
  QuizItemId,
  QuizPatch,
  QuizResults,
  QuizSummary,
  ReleaseOutcome,
  StaffAttemptView,
  StudentAttemptResult,
  StudentAttemptView,
  StudentQuizView,
} from "@educateos/quizzes";
import type { AcademicOperationName } from "@educateos/academics";
import { CoursePatch, DistrictRename, NewCourse, NewEnrollment, NewOffering, NewPrincipal, NewSchool, NewTerm, OfferingPatch, PrincipalPatch, ProductAnalyticsChange, SchoolPatch, TermPatch } from "@educateos/academics";
import { EvidenceContract } from "@educateos/registry";
import { AssessmentReport, IdempotencyKey, RubricDraft, RubricRelease, RunError, RunState } from "@educateos/assessment-ci";
import { FundingPoolId, UsdNano, type AiCostSummary, type AiFundingReport, type AiProjectionReport, type AiRefusalReport, type UsageReport } from "@educateos/ai-governance";
import type { GuardFundingPools } from "./guard-directory.ts";
import type { ConfigProblem, ConfigurationPlan } from "@educateos/config";
import type { IntegrationHealth, oneroster } from "@educateos/integrations";
// Guardians (ADR-0012, SCHO-188)
import { Action, DecisionReason, DelegationId, GuardianRelationship, GuardianRelationshipId, OpaqueCode, OperationEffect, PrincipalStatus, RequestChannel, ResourceRef, Scope } from "@educateos/contracts";
import { DeclineReason, Delegation, GuardianRelationshipAuditEvent, GuardianRelationshipScope, MAX_DELEGATION_HOURS, NewDelegation, PendingToolAction, ToolApprovalId } from "@educateos/policy";
import { McpBearerTokenId, McpBearerTokenView } from "./mcp-tokens.ts";
import { AgentMandateDigest, AgentMandateJws, AgentMandateRevocation } from "./mandate-revocations.ts";
import { GuardianInvitationId, GuardianInvitationRedemption, IdentityRequestId, NewGuardianInvitation } from "@educateos/identity-links";
import { WorkshopUserKey, WorkshopUserLink } from "@educateos/identity";
// Communication (SCHO-189). Imported from the model alone, which this browser-safe module can carry.
import {
  Announcement,
  AnnouncementId,
  AnnouncementText,
  AnnouncementTitle,
  EmailPreferences,
  IsoWeek,
  Notification,
  NotificationId,
  WeeklyNote,
} from "./communication/model.ts";
import type { GuardianDigest } from "./communication/digest.ts";
// Student archive (SCHO-371): the manifest's type only, so this browser-safe module carries no exporter.
import type { StudentArchiveManifest } from "@educateos/portability";
import { ProductAnalyticsAdminBody, ProductAnalyticsClientBody } from "./product-analytics.ts";
// From Google Classroom (SCHO-403)
import { StudentClassroomGrades, TeacherClassroomGrades } from "./classroom-grades.ts";
import { CompetencyAttainment, NewCompetencyAttainment } from "./competency-attainment.ts";

/**
 * Which part of EducateOS a route belongs to. Student routes answer only student principals,
 * teacher and admin routes only staff, and guardian routes only guardians; within a surface, every
 * decision is still the policy engine's. Onboarding routes answer a verified sign-in that may not
 * be anyone's principal yet, such as a guardian redeeming an invitation, and grant nothing.
 * Family routes are a family adult's home-learning management, refused while a child session is
 * on the browser; learner routes are a child's practice inside one (ADR-0016).
 */
export type Surface = "me" | "student" | "teacher" | "admin" | "guardian" | "onboarding" | "family" | "learner";

/** One route of the district API. */
export interface RouteSpec {
  /** The HTTP method. */
  readonly method: "GET" | "POST";
  /** The path, with `:name` segments for path parameters. */
  readonly path: `/api/${string}`;
  /** The surface the route belongs to. */
  readonly surface: Surface;
  /** The path parameters, one per `:name` segment. */
  readonly params?: z.ZodObject;
  /** The query string. */
  readonly query?: z.ZodObject;
  /** The JSON body. */
  readonly body?: z.ZodType;
  /** The JSON response on success. */
  readonly response: z.ZodType;
  /** The success status. Defaults to 200. */
  readonly status?: 200 | 201;
  /**
   * The route streams a file of this media type rather than answering JSON (SCHO-367). Its
   * handler returns a {@link FileDownload}, its response is {@link FileDownload}, and the client
   * reads it with `download`, not `call`.
   */
  readonly download?: "application/zip";
  /**
   * The academic operation the route runs (SCHO-173). Its path parameters and body together are
   * the operation's input, its response is the operation's output, and the server runs it through
   * `invokeOperation` exactly as an agent's tool call runs it, with no handler of its own.
   */
  readonly operation?: AcademicOperationName;
  /**
   * The route starts or ends the browser's child session (ADR-0016). Its handler returns a
   * {@link WithCookie}: the response body, and the `Set-Cookie` value the server sends with it.
   */
  readonly cookie?: "child-session";
}

/** What a {@link RouteSpec.cookie} route's handler returns. */
export interface WithCookie<T> {
  readonly body: T;
  readonly setCookie: string;
}

/** A response type the domain package declares as an interface rather than a schema. */
const declared = <T>() => z.custom<T>((value) => typeof value === "object" && value !== null);

// Shared shapes

/**
 * The file types a JSON client may upload as bytes. Text files are sent as `text` content instead.
 * The audio types are what browsers record (WebM or Ogg Opus, and MP4 on Safari) and the common
 * files a student might upload instead (SCHO-323).
 */
export const UPLOAD_MEDIA_TYPES = ["application/pdf", "image/png", "image/jpeg", "audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav"] as const;
/** An uploadable file type. */
export type UploadMediaType = (typeof UPLOAD_MEDIA_TYPES)[number];

/**
 * The largest file a JSON client may upload, in bytes. Its base64 form, about 6.7 MiB, fits the
 * district app's request body limit with room for the rest of the request.
 */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const at = (bytes: Uint8Array, offset: number, signature: readonly number[]) =>
  bytes.length >= offset + signature.length && signature.every((byte, i) => bytes[offset + i] === byte);

/** How each uploadable type's bytes begin, so a file is stored only if it is what it claims to be. */
const UPLOAD_SIGNATURES: Record<UploadMediaType, (bytes: Uint8Array) => boolean> = {
  "application/pdf": (b) => at(b, 0, ascii("%PDF-")),
  "image/png": (b) => at(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  "image/jpeg": (b) => at(b, 0, [0xff, 0xd8, 0xff]),
  // An EBML header, which every WebM file starts with.
  "audio/webm": (b) => at(b, 0, [0x1a, 0x45, 0xdf, 0xa3]),
  "audio/ogg": (b) => at(b, 0, ascii("OggS")),
  // An ISO media file's `ftyp` box, after its four-byte size.
  "audio/mp4": (b) => at(b, 4, ascii("ftyp")),
  // An ID3 tag, or an MPEG audio frame's sync bits.
  "audio/mpeg": (b) => at(b, 0, ascii("ID3")) || (b.length >= 2 && b[0] === 0xff && (b[1]! & 0xe0) === 0xe0),
  "audio/wav": (b) => at(b, 0, ascii("RIFF")) && at(b, 8, ascii("WAVE")),
};

/**
 * An uploaded file as a JSON client sends it: an allowed media type and its bytes as base64. It
 * parses to the `bytes` content the artifact service stores in R2, refusing a file over
 * {@link MAX_UPLOAD_BYTES} or one whose leading bytes do not match its media type.
 */
export const UploadedFileContent = z.strictObject({
  kind: z.literal("bytes"),
  mediaType: z.enum(UPLOAD_MEDIA_TYPES),
  base64: z.base64().min(1).max(Math.ceil(MAX_UPLOAD_BYTES / 3) * 4),
}).transform(({ mediaType, base64 }, ctx) => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    ctx.addIssue({ code: "too_big", origin: "file", maximum: MAX_UPLOAD_BYTES, inclusive: true, path: ["base64"], message: "the file is too large" });
    return z.NEVER;
  }
  if (!UPLOAD_SIGNATURES[mediaType](bytes)) {
    ctx.addIssue({ code: "custom", path: ["base64"], message: "the file's contents do not match its media type" });
    return z.NEVER;
  }
  return { kind: "bytes" as const, mediaType, bytes };
});

/**
 * Artifact content a JSON client can send: text, an uploaded file (see {@link UploadedFileContent}),
 * or a link to an approved external document.
 */
export const JsonRevisionContent = z.discriminatedUnion("kind", [RevisionContentInput.options[0], UploadedFileContent, RevisionContentInput.options[2]]);
/** JSON artifact content, as a client sends it. */
export type JsonRevisionContent = z.input<typeof JsonRevisionContent>;

/** A revision's content as the API returns it. Bytes travel as base64. */
export const RevisionContentBody = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("text"), text: z.string() }),
  z.strictObject({ kind: z.literal("bytes"), base64: z.string() }),
  z.strictObject({ kind: z.literal("external"), url: z.string(), snapshotDigest: ContentDigest.optional() }),
]);
/** Revision content in a response. */
export type RevisionContentBody = z.infer<typeof RevisionContentBody>;

/** A workspace with its derived lifecycle. The storage handle is present only for its owner. */
export const WorkspaceViewBody = z.discriminatedUnion("kind", [
  PersonalWorkspace.extend({ lifecycle: WorkspaceLifecycle }),
  CourseWorkspace.extend({ lifecycle: WorkspaceLifecycle }),
]);
/** A workspace view. */
export type WorkspaceViewBody = z.infer<typeof WorkspaceViewBody>;

/** An artifact and its latest revision. */
export const ArtifactViewBody = z.strictObject({ artifact: Artifact, head: ArtifactRevision });
/** An artifact view. */
export type ArtifactViewBody = z.infer<typeof ArtifactViewBody>;

/** One revision of an artifact with its verified content. */
export const ArtifactReadBody = z.strictObject({ artifact: Artifact, revision: ArtifactRevision, content: RevisionContentBody });
/** A read artifact revision. */
export type ArtifactReadBody = z.infer<typeof ArtifactReadBody>;

/** An installed activity as one reader may see it: staff in full, students without teacher-only material. */
export const ActivityViewBody = z.strictObject({
  view: z.enum(["teacher", "student"]),
  installation: ActivityInstallation,
  content: ActivityContent,
  evidenceContract: EvidenceContract,
  /** Each resource's release title, in `content.resources` order; one the district cannot resolve is absent. */
  resources: z.array(z.strictObject({ ...ResourceReleaseRef.shape, title: z.string() })),
});
/** An activity view. */
export type ActivityViewBody = z.infer<typeof ActivityViewBody>;

/** An activity assigned in a class, with what the reader may see of it. */
export const AssignedActivityBody = z.strictObject({ assignment: AssignmentBinding, activity: ActivityViewBody });
/** An assigned activity. */
export type AssignedActivityBody = z.infer<typeof AssignedActivityBody>;

/**
 * A project's working tree as a JSON client sends it: text files only. The project service checks
 * each path and the tree's limits.
 */
export const ProjectFilesInput = z.array(z.strictObject({ path: z.string().min(1).max(1024), text: z.string() })).min(1).max(500);

/** One saved version of a project. No Git term appears in it. */
export const ProjectVersionBody = z.strictObject({
  revisionId: RevisionId,
  number: z.int().positive(),
  message: z.string(),
  savedAt: z.string(),
  savedBy: z.string(),
  contentDigest: ContentDigest,
  revisionDigest: ContentDigest,
  fileCount: z.int().nonnegative(),
});
/** A project version. */
export type ProjectVersionBody = z.infer<typeof ProjectVersionBody>;

/** What the signed-in principal is, from the district directory only. */
export const MeBody = z.strictObject({
  principalId: PrincipalId,
  districtId: DistrictId,
  kind: PrincipalKind,
  displayName: z.string(),
  /** The roles in force, as the policy engine sees them. */
  roles: z.array(RoleAssignment.pick({ role: true, scope: true })),
  /** Active enrollments. */
  enrollments: z.array(Enrollment.pick({ offeringId: true, role: true })),
  /**
   * Present for a guardian where the installation offers home learning (ADR-0016): whether they have
   * a family yet, and the child practicing on this browser, if a child session is open.
   */
  homeLearning: z.strictObject({
    hasFamily: z.boolean(),
    childSession: z.strictObject({ learnerId: LearnerId, displayName: z.string(), avatar: z.string() }).nullable(),
  }).optional(),
});
/** The signed-in principal. */
export type MeBody = z.infer<typeof MeBody>;

/** An offering a teacher teaches, with its course and the teacher's role in it. */
export const TeachingOfferingBody = z.strictObject({
  offering: CourseOffering,
  course: CatalogCourse,
  role: z.enum(["teacher", "co-teacher"]),
});
/** A teaching offering. */
export type TeachingOfferingBody = z.infer<typeof TeachingOfferingBody>;

/** A class a student is or was enrolled in, with its course and term, so a screen can name it (SCHO-222). */
export const StudentOfferingBody = z.strictObject({ offering: CourseOffering, course: CatalogCourse, term: AcademicTerm });
/** A student's class. */
export type StudentOfferingBody = z.infer<typeof StudentOfferingBody>;

/** One roster row: an enrollment and the enrolled principal's display name. */
export const RosterEntryBody = z.strictObject({ enrollment: Enrollment, displayName: z.string() });
/** A roster entry. */
export type RosterEntryBody = z.infer<typeof RosterEntryBody>;

/** The assignment settings a teacher chooses when installing an activity into a class. */
export const AssignmentSettingsInput = z.strictObject({
  /** Defaults to the activity's title. */
  title: z.string().trim().min(1).max(200).optional(),
  /** Used when the activity has no due date of its own; defaults to the end of the term. */
  dueAt: z.iso.datetime({ offset: true }).optional(),
  latePolicy: LatePolicy.default({ kind: "accept" }),
  attemptsAllowed: z.int().min(1).max(100).default(3),
  feedbackVisibility: FeedbackVisibility.default("when-shared"),
  rubric: RubricReleaseRef.optional(),
});
/** Assignment settings. */
export type AssignmentSettingsInput = z.input<typeof AssignmentSettingsInput>;

/**
 * A change to an assignment's settings while it is open. An omitted field is unchanged. Its rubric
 * and permitted artifact types are fixed by the activity it was installed from.
 */
export const AssignmentUpdateInput = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  /** Stored in UTC. */
  dueAt: z.iso.datetime({ offset: true }).optional(),
  latePolicy: LatePolicy.optional(),
  attemptsAllowed: z.int().min(1).max(100).optional(),
  feedbackVisibility: FeedbackVisibility.optional(),
}).refine((patch) => Object.keys(patch).length > 0, "change at least one setting");
/** An assignment update. */
export type AssignmentUpdateInput = z.input<typeof AssignmentUpdateInput>;

/**
 * Starter material as the API returns it: everything but where its content is stored, which is
 * read through the starter material route.
 */
export const StarterMaterialBody = StarterMaterial.omit({ content: true });
/** Starter material in a response. */
export type StarterMaterialBody = z.infer<typeof StarterMaterialBody>;

/** An assignment with the starter material published to it. */
export const AssignmentViewBody = z.strictObject({ assignment: AssignmentBinding, starterMaterials: z.array(StarterMaterialBody) });
/** An assignment view. */
export type AssignmentViewBody = z.infer<typeof AssignmentViewBody>;

/** A class in the district, as its administrators see it: who teaches it and how many it reaches. */
export const AdminOfferingBody = z.strictObject({
  offering: CourseOffering,
  course: CatalogCourse,
  /** The display names of its actively enrolled teachers and co-teachers. */
  teachers: z.array(z.string()),
  /** Students actively enrolled. */
  students: z.int().nonnegative(),
});
/** An administrator's class row. */
export type AdminOfferingBody = z.infer<typeof AdminOfferingBody>;

/**
 * The names of the district's schools, terms and classes, so a screen that reports by ID can say
 * which one it means (SCHO-221). It names no person, so the count-and-total screens may read it.
 */
export const DirectoryNamesBody = z.strictObject({
  schools: z.array(z.strictObject({ id: SchoolId, name: z.string() })),
  terms: z.array(z.strictObject({ id: TermId, name: z.string() })),
  /** Each class named by its course and section, such as "Biology · Period 2". */
  offerings: z.array(z.strictObject({ id: OfferingId, name: z.string() })),
});
/** Directory names. */
export type DirectoryNamesBody = z.infer<typeof DirectoryNamesBody>;

/** An Assessment CI run as a teacher sees it, and the suggested scores it posted to the submission's feedback. */
export const CiRunBody = z.strictObject({
  run: z.strictObject({
    view: z.literal("teacher"),
    runId: AssessmentRunId,
    state: RunState,
    report: AssessmentReport.optional(),
    error: RunError.optional(),
  }),
  /** Empty unless the run completed. */
  suggestions: z.array(CriterionScore),
});
/** A CI run. */
export type CiRunBody = z.infer<typeof CiRunBody>;

/** District health for administrators: counts and states only, never people's names or content. */
export const DistrictHealthBody = z.strictObject({
  districtId: DistrictId,
  /** The district's own name, which `admin.renameDistrict` changes (SCHO-344). */
  districtName: District.shape.name,
  directory: z.strictObject({
    schools: z.int(),
    terms: z.int(),
    offerings: z.int(),
    students: z.int(),
    staff: z.int(),
    activeEnrollments: z.int(),
  }),
  work: z.strictObject({ workspaces: z.int(), artifacts: z.int(), submissions: z.int(), installedActivities: z.int() }),
  content: z.strictObject({ awaitingReview: z.int(), releases: z.int() }),
  config: z.strictObject({ headRevisionId: ConfigRevisionId.optional(), revisions: z.int() }),
  aiRequests: z.int(),
  /** Which system owns each directory record type, so the console can say whether a roster integration is set up. */
  authority: AuthorityMap,
});
/** District health. */
export type DistrictHealthBody = z.infer<typeof DistrictHealthBody>;

/** A OneRoster bulk export: file name to CSV text. */
export const RosterFilesInput = z.strictObject({
  files: z.record(z.string().regex(/^[A-Za-z]+\.csv$/, "expected a OneRoster CSV file name"), z.string().max(5 * 1024 * 1024)),
});
/** A roster import request. */
export type RosterFilesInput = z.infer<typeof RosterFilesInput>;

/** A roster integration's sync (SCHO-203): how it is set up, its latest runs and its health. */
export const RosterSyncStatusBody = z.strictObject({
  /** The head configuration revision's roster provider, or `none` before any revision. */
  provider: z.string(),
  /** Whether this district can run a sync now: a provider with a source, an identity mapping and credentials. */
  runnable: z.boolean(),
  /** Why it cannot, when it cannot. */
  reason: z.string().optional(),
  /** The most recent runs, oldest first. Counts and codes only. */
  runs: z.array(IntegrationSyncRun),
  /** Health against the schedule: a sync is stale after two complete-sync intervals. Absent without a schedule. */
  health: declared<IntegrationHealth>().optional(),
  /** A held removal an administrator approved, which the next sync will apply if it still matches. */
  approvedRemoval: z.string().optional(),
});
/** A roster sync status. */
export type RosterSyncStatusBody = z.infer<typeof RosterSyncStatusBody>;

/** What running a roster sync did. */
export const RosterSyncRunBody = z.strictObject({
  /** Whether a sync ran. */
  ran: z.boolean(),
  /** The run, when one ran. */
  run: IntegrationSyncRun.optional(),
  /** The import's preview, when the run got as far as mapping the feed. */
  preview: declared<oneroster.OneRosterPreview>().optional(),
  /** Course grants revoked from people the roster dropped. */
  grantsRevoked: z.int().nonnegative(),
});

/** A configuration document to plan or apply. */
export const ConfigDocumentInput = z.strictObject({
  /** A `educateos.io/v1alpha1` district document, as JSON. */
  document: z.record(z.string(), z.unknown()),
});

/** A configuration plan, or why the document does not compile. */
export const ConfigPlanBody = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), revision: ConfigurationRevision, plan: declared<ConfigurationPlan>() }),
  z.strictObject({ ok: z.literal(false), problems: z.array(declared<ConfigProblem>()) }),
]);
/** A configuration plan. */
export type ConfigPlanBody = z.infer<typeof ConfigPlanBody>;

/**
 * One revision of the district's funding pool allocations: every pool's monthly allocation after
 * the change, who made it and when. Revisions are append-only (see `FundingAllocationStore`).
 */
export const FundingAllocationRevision = z.strictObject({
  id: z.string().regex(/^far_[a-z0-9-]{1,64}$/),
  /** 1 for the district's first revision. */
  number: z.int().positive(),
  /** Each pool's monthly allocation, by pool ID. */
  allocations: z.record(FundingPoolId, UsdNano),
  actorPrincipalId: PrincipalId,
  appliedAt: z.iso.datetime(),
  previousRevisionId: z.string().optional(),
});
/** A funding allocation revision. */
export type FundingAllocationRevision = z.infer<typeof FundingAllocationRevision>;

/** The most one pool may be allocated a month, in cents: $1,000,000. */
export const MAX_POOL_ALLOCATION_CENTS = 100_000_000;

/** Where the district's funding stands this month, and the allocation revision in force. */
export const AiFundingBody = z.strictObject({
  /** The district's own pools (`DISTRICT_CONFIG.fundingPools` and its allocation revisions). */
  report: declared<AiFundingReport>(),
  /** The allocation revision in force; absent while the deployment's configured allocations apply. */
  revision: FundingAllocationRevision.optional(),
  /**
   * The AI call guard's own pools, which pay for the Workshop's model calls, with their spend this
   * month on the guard's ledger. Present only when the guard runs for this district, in the same
   * month. They are set in the guard's configuration; `admin.updateFundingPools` cannot change them.
   */
  guard: declared<GuardFundingPools>().optional(),
});
/** The funding report. */
export type AiFundingBody = z.infer<typeof AiFundingBody>;

/**
 * The administrator's AI usage: both ledgers' usage merged (see `mergeUsageReports`) and, when the
 * AI call guard runs for this district, the calls and responses it refused this month, counted by
 * reason code and principal. Counts only: no prompt or response.
 */
export type AiUsageBody = UsageReport & { refusals?: AiRefusalReport };

/**
 * The month-end projection of the district's own pools and, when the AI call guard runs for this
 * district in the same month, `guard`: its own pools' projection, made the same way from its ledger.
 */
export type AiProjectionBody = AiProjectionReport & { guard?: AiProjectionReport };


// Course authoring (SCHO-186): local directory records, modules and pages, Common Cartridge.

/**
 * A principal as the authoring screens list them: who they are, never their sign-in identities,
 * and whether they are a district administrator now (SCHO-212).
 */
export const AuthoringPrincipalBody = Principal.pick({ id: true, kind: true, status: true, displayName: true, email: true })
  .extend({ districtAdmin: z.boolean() });
/** An authoring principal. */
export type AuthoringPrincipalBody = z.infer<typeof AuthoringPrincipalBody>;

/**
 * The directory as an administrator authors it: which system owns each record type, and the
 * records they may read. Writes to a type another system owns are refused, naming the owner.
 */
export const AuthoringDirectoryBody = z.strictObject({
  authority: AuthorityMap,
  /** The sign-in issuers the district trusts: a local principal's identity must come from one. */
  trustedIssuers: z.array(z.string()),
  schools: z.array(School),
  terms: z.array(AcademicTerm),
  courses: z.array(CatalogCourse),
  offerings: z.array(CourseOffering),
  principals: z.array(AuthoringPrincipalBody),
});
/** The authoring directory. */
export type AuthoringDirectoryBody = z.infer<typeof AuthoringDirectoryBody>;

/** An offering's course content as one reader may see it: staff in full, students published modules only. */
export const CourseOutlineBody = z.strictObject({ view: z.enum(["teacher", "student"]), outline: CourseOutline });
/** A course outline view. */
export type CourseOutlineBody = z.infer<typeof CourseOutlineBody>;

/** The largest Common Cartridge a teacher may upload, in bytes: it travels as base64 inside the JSON body. */
export const MAX_CARTRIDGE_UPLOAD_BYTES = 5 * 1024 * 1024;

/** An uploaded `.imscc` package. */
export const CartridgeUploadInput = z.strictObject({
  fileName: z.string().trim().min(1).max(255),
  /** The package bytes, base64-encoded. */
  base64: z.base64().max(Math.ceil(MAX_CARTRIDGE_UPLOAD_BYTES / 3) * 4),
});
/** A cartridge upload. */
export type CartridgeUploadInput = z.infer<typeof CartridgeUploadInput>;

/** What importing a cartridge would add: modules of pages and links, and what it would leave behind. Nothing is stored. */
export const CartridgePreviewBody = z.strictObject({
  packageDigest: z.string(),
  title: z.string(),
  modules: z.array(z.strictObject({
    title: z.string(),
    items: z.array(z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("page"), title: z.string(), characters: z.int().nonnegative() }),
      z.strictObject({ kind: z.literal("link"), title: z.string(), url: z.string() }),
    ])),
    /** The discussion topics that would be opened in the module, drafts with it (SCHO-190). */
    discussions: z.array(z.strictObject({ title: z.string(), characters: z.int().nonnegative() })).optional(),
    /** The quizzes, from QTI assessments, that would be added to the module as drafts (SCHO-191). */
    quizzes: z.array(z.strictObject({ title: z.string(), questions: z.int().nonnegative() })).optional(),
  })),
  /** Placements not carried, with why: tools, refused links, other resource types, unacceptable text. */
  skipped: z.array(z.strictObject({ identifier: z.string(), reason: z.string(), type: z.string().optional() })),
  /** Nested modules whose items were flattened into their top-level module. */
  flattened: z.array(z.string()),
  /** Pages cut to the page length limit. */
  truncated: z.array(z.string()),
});
/** A cartridge preview. */
export type CartridgePreviewBody = z.infer<typeof CartridgePreviewBody>;

/** A course exported as a Common Cartridge 1.3 package, and what it could not carry. */
export const CartridgeExportBody = z.strictObject({
  fileName: z.string(),
  base64: z.string(),
  /**
   * Items a cartridge cannot carry, such as EducateOS activities, by module and item. Teacher-only
   * notes (SCHO-331) are left out too: a cartridge has no teacher-only page, so an importer would
   * show them to students.
   */
  losses: z.array(z.strictObject({ kind: z.enum(["activity", "quiz", "teacher-note"]), module: z.string(), item: z.string() })),
});
/** A cartridge export. */
export type CartridgeExportBody = z.infer<typeof CartridgeExportBody>;
// District export (SCHO-364)

/**
 * The format tag in every district export's `manifest.json`. Version 2 (SCHO-367) adds the
 * Content Studio, activities, rubric releases, course library, marketplace packs and weekly notes,
 * and their counts; version 1 (SCHO-364) was answered as base64 inside JSON and is no longer made.
 */
export const DISTRICT_EXPORT_FORMAT = "educateos.district-export/v2";

/**
 * What a district export leaves out, and why. Fixed, so the manifest says the same thing every
 * time and a reader never mistakes an absent file for an empty store.
 */
export const DISTRICT_EXPORT_EXCLUSIONS = [
  "personal workspaces and their artifacts, which belong to their owners alone: each student takes them with the student archive (.educateos)",
  "credentials and sign-in state: device tokens, phone pairing rooms, ops keys, guardian invitation tokens and pending identity links",
  "the policy decision audit trail, the ops audit log and the Content Studio's review trail",
  "AI usage ledger, funding allocations and Workshop user links",
  "Assessment CI runs, which their store cannot list yet, and the framework catalog mirror, which is published catalog data",
  "the course library's signed course packages themselves: each course's index entry and every class's installs are in course-library.json",
  "notifications, calendar feeds, email preferences and the digest ledger",
  "roster sync mirror and run history",
  "student archive export mappings, which the district keeps to reconcile a later import",
  "families' home learning (ADR-0016), which is each family's own: its adults export it themselves; and child-session tokens",
  "the bytes of content held outside the district's storage: external links and registered providers (listed in notCopied)",
] as const;

const exportCount = z.int().nonnegative();

/** The `manifest.json` of a district export. */
export const DistrictExportManifest = z.strictObject({
  format: z.literal(DISTRICT_EXPORT_FORMAT),
  districtId: DistrictId,
  districtName: z.string(),
  exportedAt: z.iso.datetime(),
  /** The administrator who exported it. */
  exportedBy: PrincipalId,
  /** How many records of each kind the archive holds. */
  counts: z.strictObject({
    schools: exportCount,
    terms: exportCount,
    courses: exportCount,
    offerings: exportCount,
    principals: exportCount,
    enrollments: exportCount,
    courseWorkspaces: exportCount,
    artifacts: exportCount,
    revisions: exportCount,
    contentFiles: exportCount,
    assignments: exportCount,
    submissions: exportCount,
    feedback: exportCount,
    gradeVersions: exportCount,
    guardianRelationships: exportCount,
    configRevisions: exportCount,
    offeringFiles: exportCount,
    studioItems: exportCount,
    studioReleases: exportCount,
    activityDefinitions: exportCount,
    activityInstallations: exportCount,
    rubricReleases: exportCount,
    libraryCourses: exportCount,
    marketplacePacks: exportCount,
    weeklyNotes: exportCount,
    /** Grade routes: where each class's approved grades go (ADR-0018). */
    gradeRoutes: exportCount,
  }),
  /** Every file in the archive but this one, in path order. */
  files: z.array(z.string()),
  /** Content the records name but whose bytes the district does not hold, by digest. */
  notCopied: z.array(z.strictObject({ digest: z.string(), backend: z.enum(["external", "registered"]), reference: z.string() })),
  /** What is not in the archive. See {@link DISTRICT_EXPORT_EXCLUSIONS}. */
  excluded: z.array(z.string()),
});
/** A district export's manifest. */
export type DistrictExportManifest = z.infer<typeof DistrictExportManifest>;

/**
 * A file a {@link RouteSpec.download} route answers (SCHO-367): its name, for `Content-Disposition`
 * (ASCII letters, digits, `.`, `_` and `-` only), and its bytes as a stream.
 */
export interface FileDownload {
  fileName: string;
  body: ReadableStream<Uint8Array>;
}
/** A streamed file, as a route's response type. Never parsed: the client reads the stream itself. */
export const FileDownload = z.custom<FileDownload>((value) => typeof value === "object" && value !== null && "body" in value);
// Student archive (SCHO-371)

/** The media type of a `.educateos` student archive (`ARCHIVE_MEDIA_TYPE` in `@educateos/portability`). */
export const STUDENT_ARCHIVE_MEDIA_TYPE = "application/vnd.educateos.student-archive+zip";

/**
 * A student's `.educateos` archive as the route answers it: the file, base64-encoded, its manifest,
 * and what was left out because it held text shaped like a password, key or token, which the
 * student can remove and export again.
 */
export const StudentArchiveBody = z.strictObject({
  fileName: z.string(),
  mediaType: z.literal(STUDENT_ARCHIVE_MEDIA_TYPE),
  base64: z.string(),
  /** The archive's `manifest.json`: its export ID, subject reference and items. */
  manifest: declared<StudentArchiveManifest>(),
  withheld: z.array(z.strictObject({
    kind: z.enum(["artifact", "submission", "feedback", "resource"]),
    label: z.string(),
    found: z.array(z.string()),
  })),
});
/** A student archive. */
export type StudentArchiveBody = z.infer<typeof StudentArchiveBody>;

// Comprehensive Learner Record (ADR-0009)

/** The media type of a CLR 2.0 credential secured as a compact VC-JWT, the default format. */
export const CLR_MEDIA_TYPE = "application/vc+jwt";

/** The media type of a CLR 2.0 credential secured with an embedded `eddsa-rdfc-2022` Data Integrity proof. */
export const CLR_LD_MEDIA_TYPE = "application/vc+ld+json";

/** What a CLR request asks for: the proof format, a compact VC-JWT unless it asks for an embedded proof. */
export const ClrRequestBody = z.strictObject({
  mediaType: z.enum([CLR_MEDIA_TYPE, CLR_LD_MEDIA_TYPE]).default(CLR_MEDIA_TYPE),
});

/**
 * A CLR 2.0 credential as the route answers it, signed by the district over the teacher-approved
 * achievements of the learner it is about: the compact VC-JWT, or the JSON-LD credential with its
 * embedded proof, as the request asked.
 */
export const StudentClrBody = z.strictObject({
  fileName: z.string(),
  mediaType: z.enum([CLR_MEDIA_TYPE, CLR_LD_MEDIA_TYPE]),
  /** The compact VC-JWT, or the JSON text of the credential with its proof. */
  credential: z.string(),
});
/** A student's CLR. */
export type StudentClrBody = z.infer<typeof StudentClrBody>;

/** A credential the district issued, by the `id` (its VC-JWT `jti`) it carries. */
export const ClrCredentialRef = z.strictObject({ credentialId: z.string().min(1).max(512) });

/** What revoking a credential did: its status list bit is set, now or already. */
export const ClrRevocationBody = z.strictObject({ credentialId: z.string(), alreadyRevoked: z.boolean() });
/** A credential revocation. */
export type ClrRevocationBody = z.infer<typeof ClrRevocationBody>;

// Guardians (ADR-0012, SCHO-188): shapes

/** One of a guardian's children, through a relationship in force. */
export const GuardianChildBody = z.strictObject({ studentPrincipalId: PrincipalId, displayName: z.string() });
/** A guardian's child. */
export type GuardianChildBody = z.infer<typeof GuardianChildBody>;

/** One of a child's classes, as their guardian may see it, with its term (a completed term's class is past). */
export const GuardianOfferingBody = z.strictObject({ offering: CourseOffering, course: CatalogCourse, term: AcademicTerm });
/** A child's class. */
export type GuardianOfferingBody = z.infer<typeof GuardianOfferingBody>;

/**
 * One assignment in a child's class, with what the child has been given on it: the feedback
 * released to the child, as the child sees it, and their official grades. Never the submission.
 */
export const GuardianAssignmentBody = z.strictObject({
  assignment: z.strictObject({
    id: AssignmentId,
    offeringId: OfferingId,
    title: z.string(),
    dueAt: z.string(),
    /** A quiz's assignment is scored automatically, so it carries a grade and no written feedback (SCHO-222). */
    kind: z.enum(["activity", "quiz"]),
  }),
  feedback: z.array(FeedbackRecord),
  grades: z.array(OfficialGradeVersion),
});
/** A child's assignment. */
export type GuardianAssignmentBody = z.infer<typeof GuardianAssignmentBody>;

/** A child's class with its assignments. */
export const GuardianCourseBody = GuardianOfferingBody.extend({
  assignments: z.array(GuardianAssignmentBody),
  /** Approved scores for work graded by an LTI tool. */
  toolGrades: z.array(z.strictObject({
    assignmentId: AssignmentId,
    title: z.string(),
    score: RecordedGradeScore,
    approvedAt: z.iso.datetime(),
  })).optional(),
  /** The class's published announcements, newest first, where the relationship's scope covers them (SCHO-222). */
  announcements: z.array(Announcement),
});
/** A child's class in full. */
export type GuardianCourseBody = z.infer<typeof GuardianCourseBody>;

/** A guardian invitation as an administrator reviews it: never its token. */
export const GuardianInvitationBody = z.strictObject({
  id: GuardianInvitationId,
  districtId: DistrictId,
  studentPrincipalId: PrincipalId,
  relationshipId: GuardianRelationshipId,
  reservedGuardianPrincipalId: PrincipalId,
  guardianDisplayName: z.string(),
  created: z.strictObject({ by: PrincipalId, at: z.string() }),
  expiresAt: z.string(),
  redeemed: GuardianInvitationRedemption.optional(),
});
/** A guardian invitation. */
export type GuardianInvitationBody = z.infer<typeof GuardianInvitationBody>;

/** A student's guardians, invitations and waiting sign-ins, for a district administrator. */
export const StudentGuardiansBody = z.strictObject({
  student: z.strictObject({ principalId: PrincipalId, displayName: z.string() }),
  relationships: z.array(z.strictObject({
    relationship: GuardianRelationship,
    /** The guardian's name, once their sign-in has been approved. */
    guardianDisplayName: z.string().optional(),
    /** Whether the guardian's principal exists and is active, which confirming needs. */
    guardianActive: z.boolean(),
    history: z.array(GuardianRelationshipAuditEvent),
  })),
  invitations: z.array(GuardianInvitationBody),
  /** Redeemed invitations' sign-ins awaiting a district admin's approval. */
  pendingSignIns: z.array(z.strictObject({
    requestId: IdentityRequestId,
    invitationId: GuardianInvitationId,
    /** The name the administrator invited them under, not one the guardian chose. */
    guardianDisplayName: z.string(),
    /**
     * The sign-in that redeemed the link, which is what approving links to the new guardian, so
     * the administrator can tell who actually used it. No email is kept: the verified sign-in
     * carries none.
     */
    signIn: z.strictObject({ issuer: z.string(), subject: z.string() }),
    /** When the link was redeemed. */
    requestedAt: z.string(),
  })),
});
/** A student's guardians. */
export type StudentGuardiansBody = z.infer<typeof StudentGuardiansBody>;

// Communication (SCHO-189): announcements, weekly notes, calendar, notifications, email preferences,
// and the family digest preview.

/** An announcement with the course it was posted to, and whether students can see it yet. */
export const AnnouncementBody = z.strictObject({ announcement: Announcement, courseLabel: z.string(), published: z.boolean() });
/** An announcement in a response. */
export type AnnouncementBody = z.infer<typeof AnnouncementBody>;

/** A new announcement. Without `publishAt` it is published at once; a time in the past means now. */
export const AnnouncementInput = z.strictObject({
  title: AnnouncementTitle,
  body: AnnouncementText,
  publishAt: z.iso.datetime({ offset: true }).optional(),
});

/** A change to an announcement. `publishAt` reschedules one that is not yet published. */
export const AnnouncementPatchInput = z.strictObject({
  title: AnnouncementTitle.optional(),
  body: AnnouncementText.optional(),
  publishAt: z.iso.datetime({ offset: true }).optional(),
}).refine((patch) => Object.keys(patch).length > 0, "change at least one field");

/** An offering's weekly note to families for one week; `note` is null when there is none. */
export const WeeklyNoteBody = z.strictObject({ week: IsoWeek, note: WeeklyNote.nullable() });
/** A weekly note in a response. */
export type WeeklyNoteBody = z.infer<typeof WeeklyNoteBody>;

/** One calendar event. Term dates are all-day `YYYY-MM-DD`; everything else is a UTC timestamp. */
export const CalendarEventBody = z.strictObject({
  uid: z.string(),
  kind: z.enum(["assignment-due", "announcement", "term-start", "term-end"]),
  title: z.string(),
  start: z.string(),
  allDay: z.boolean(),
  offeringId: OfferingId.optional(),
  assignmentId: AssignmentId.optional(),
  announcementId: AnnouncementId.optional(),
});
/** A calendar event. */
export type CalendarEventBody = z.infer<typeof CalendarEventBody>;

/** A principal's calendar feed, without its token, which is shown only when it is made. */
export const CalendarFeedBody = z.strictObject({ active: z.boolean(), createdAt: z.iso.datetime().optional() });

/** The path a calendar feed token is subscribed at. The token is its only authority. */
export const calendarFeedPath = (token: string): `/api/calendar/${string}.ics` => `/api/calendar/${token}.ics`;

/** The principal's email preferences, whether the district has an address for them, and whether it sends email at all. */
export const PreferencesBody = z.strictObject({ email: EmailPreferences, hasEmailAddress: z.boolean(), emailEnabled: z.boolean() });
/** Email preferences in a response. */
export type PreferencesBody = z.infer<typeof PreferencesBody>;

// Devices (SCHO-261)
/**
 * One of a person's signed-in phones, as Your devices lists it. Never its key, its push token or
 * its refresh tokens.
 */
export const DeviceBody = z.strictObject({
  id: DeviceId,
  label: z.string(),
  platform: DevicePlatform,
  model: z.string(),
  appVersion: z.string(),
  createdAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime(),
  lastCountry: z.string().nullable(),
  /** Whether the device registered for push notifications. */
  push: z.boolean(),
  status: DeviceStatus,
  revokedAt: z.iso.datetime().nullable(),
  revokedReason: DeviceRevocationReason.nullable(),
});
/** A device in a response. */
export type DeviceBody = z.infer<typeof DeviceBody>;

/** A guardian's digest for the coming week, as it would be emailed. */
export const DigestPreviewBody = z.strictObject({
  digest: declared<GuardianDigest>(),
  subject: z.string(),
  text: z.string(),
  html: z.string(),
  /** Whether the weekly job would skip it for having nothing to say. */
  empty: z.boolean(),
});
/** A digest preview. */
export type DigestPreviewBody = z.infer<typeof DigestPreviewBody>;


// Discussions (SCHO-190): topics, threaded posts and their moderation.

/** The display name of each author a thread names, so a reader sees who wrote what. */
export const DiscussionAuthorsBody = z.array(z.strictObject({ principalId: PrincipalId, displayName: z.string() }));
/** Discussion authors. */
export type DiscussionAuthorsBody = z.infer<typeof DiscussionAuthorsBody>;

/** A topic and its posts as a student reads them, with their authors' names. */
export const StudentThreadBody = z.strictObject({ topic: DiscussionTopic, posts: z.array(StudentPostView), authors: DiscussionAuthorsBody });
/** A student thread. */
export type StudentThreadBody = z.infer<typeof StudentThreadBody>;

/** A topic and every post in it as its staff read them, flags and moderation status included, with their authors' names. */
export const StaffThreadBody = z.strictObject({ topic: DiscussionTopic, posts: z.array(DiscussionPost), authors: DiscussionAuthorsBody });
/** A staff thread. */
export type StaffThreadBody = z.infer<typeof StaffThreadBody>;

/** A teacher's moderation queue, with the names of the authors it lists. */
export const ModerationQueueBody = ModerationQueue.extend({ authors: DiscussionAuthorsBody });
/** A moderation queue body. */
export type ModerationQueueBody = z.infer<typeof ModerationQueueBody>;

/** One student's posts in the topics graded under an assignment, for the teacher grading it. */
export const DiscussionParticipationBody = z.strictObject({ topics: z.array(DiscussionTopic), posts: z.array(DiscussionPost) });
/** Discussion participation. */
export type DiscussionParticipationBody = z.infer<typeof DiscussionParticipationBody>;


// Quizzes (SCHO-191): quizzes, attempts on the server's clock, grading and score release.

/** An offering's quizzes as its staff see them. */
export const StaffQuizListingBody = z.strictObject({ canManage: z.boolean(), quizzes: z.array(QuizSummary) });
/** A staff quiz listing. */
export type StaffQuizListingBody = z.infer<typeof StaffQuizListingBody>;

/** Answers a student saves or submits; each replaces any earlier answer to the same question. */
export const QuizAnswersInput = z.strictObject({ answers: z.array(QuizAnswer).max(500) });
/** Quiz answers. */
export type QuizAnswersInput = z.infer<typeof QuizAnswersInput>;

/** What saving answers did, with the server's clock so the student's timer stays honest. */
export const QuizSaveBody = z.strictObject({ savedAt: z.string(), deadline: z.string().optional(), serverNow: z.string() });
/** A quiz save. */
export type QuizSaveBody = z.infer<typeof QuizSaveBody>;

/** The display name of each student a quiz's results name. */
export const QuizStudentsBody = z.array(z.strictObject({ principalId: PrincipalId, displayName: z.string() }));

/** A quiz's results, with its students' names. */
export const QuizResultsBody = QuizResults.extend({ names: QuizStudentsBody });
/** Quiz results. */
export type QuizResultsBody = z.infer<typeof QuizResultsBody>;

/** A quiz's students' extended time (SCHO-383), with their names. */
export const QuizAccommodationsBody = QuizAccommodations.extend({ names: QuizStudentsBody });
/** Quiz accommodations. */
export type QuizAccommodationsBody = z.infer<typeof QuizAccommodationsBody>;

/** A student's attempt as staff grade it, with the student's name. */
export const StaffAttemptBody = StaffAttemptView.extend({ studentName: z.string() });
/** A staff attempt. */
export type StaffAttemptBody = z.infer<typeof StaffAttemptBody>;

const params = <S extends z.core.$ZodLooseShape>(shape: S) => z.strictObject(shape);
const NoBody = z.strictObject({});

// Learning standards (SCHO-220). Plain schemas, so the browser bundle never carries the catalog itself.
/** A catalog framework key, such as `ccss-ela`. */
const StandardsKey = z.string().regex(/^[a-z][a-z0-9-]{1,62}$/);

/**
 * A standards framework that ships with EducateOS, as the Learning standards page lists it: what it
 * covers, and whether the district approved its built-in release for its activities' learning goals.
 */
export const StandardsReleaseBody = z.strictObject({
  frameworkKey: StandardsKey,
  title: z.string(),
  publisher: z.string(),
  /** The catalog's subjects it covers, such as `english-language-arts`. */
  subjects: z.array(z.string()),
  /** The catalog grade bands (`PK`, `K-2`, `3-5`, `6-8`, `9-12`) it ships items for. */
  gradeBands: z.array(z.string()),
  /** The built-in release's version. */
  version: z.string(),
  license: z.strictObject({ name: z.string(), termsUrl: z.string(), attribution: z.string().optional() }),
  /** `approved` while the district uses the built-in release; activities may then align to its items. */
  status: z.enum(["approved", "not-approved"]),
  /** Who last approved or withdrew it, and when. Absent until someone does. */
  decided: z.strictObject({ by: PrincipalId, at: z.string() }).optional(),
});
/** A standards release listing entry. */
export type StandardsReleaseBody = z.infer<typeof StandardsReleaseBody>;

/** One learning goal a teacher may choose for an activity: an item of an approved standards release. */
export const LearningGoalBody = z.strictObject({
  frameworkKey: StandardsKey,
  competencyUri: z.string(),
  /** The publisher's code, such as `W.9-10.1`, or the district's local label for it. */
  code: z.string(),
  statement: z.string(),
});
/** A learning goal. */
export type LearningGoalBody = z.infer<typeof LearningGoalBody>;

/**
 * The learning goals offered for a class: items of the district's approved standards releases that
 * match the course's subject and grade band. `approvedReleases` counts every approved release, so a
 * class with no goals can say whether none is approved or none fits.
 */
export const LearningGoalsBody = z.strictObject({ goals: z.array(LearningGoalBody), approvedReleases: z.int().nonnegative() });
/** Learning goals for a class. */
export type LearningGoalsBody = z.infer<typeof LearningGoalsBody>;

// Marketplace packs (SCHO-209). Plain schemas, so the browser bundle never carries the verifier.
const MarketplaceLicense = z.strictObject({ name: z.string(), url: z.string().optional(), attribution: z.string().optional() });

/** A curriculum pack the district installed from a marketplace listing, as the admin console lists it. */
export const MarketplacePackBody = z.strictObject({
  publisher: z.strictObject({ publisherId: z.string(), displayName: z.string(), website: z.string().optional() }),
  listingId: z.string(),
  version: z.string(),
  title: z.string(),
  summary: z.string(),
  license: MarketplaceLicense,
  /** Always `free` today: a district refuses any other pricing. */
  pricing: z.strictObject({ model: z.literal("free") }),
  /** The digest the publisher signed, naming the exact content installed. */
  contentDigest: z.string(),
  subjects: z.array(z.string()),
  gradeBands: z.array(z.string()),
  activities: z.array(z.strictObject({ key: z.string(), template: z.string(), title: z.string() })),
  installed: z.strictObject({ by: PrincipalId, at: z.string() }),
});
/** An installed marketplace pack. */
export type MarketplacePackBody = z.infer<typeof MarketplacePackBody>;

/**
 * An installed pack's activity templates, as a teacher sees them: each is a `TemplateInput` the
 * teacher may pass, as it is or edited, to `teacher.createActivity` for one of their classes.
 */
export const MarketplacePackTemplatesBody = z.strictObject({
  publisher: z.strictObject({ publisherId: z.string(), displayName: z.string() }),
  listingId: z.string(),
  version: z.string(),
  title: z.string(),
  license: MarketplaceLicense,
  activities: z.array(z.strictObject({ key: z.string(), template: TemplateInput })),
});
/** An installed pack's templates. */
export type MarketplacePackTemplatesBody = z.infer<typeof MarketplacePackTemplatesBody>;

/** A listing bundle as downloaded from the marketplace. Only its shape is checked here; the district verifies it. */
const MarketplaceBundleInput = z.record(z.string(), z.json());

// Course library (SCHO-331). Plain schemas, so the browser bundle never carries the OCS verifier.

/** An OCS course package ID, `<publisher domain>/<name>`, such as `educateos.io/grade-1-reading-foundations`. */
export const CoursePackageId = z.string().regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+\/[a-z0-9][a-z0-9-]{0,99}$/, "expected <publisher domain>/<name>");
/** A course package ID. */
export type CoursePackageId = z.infer<typeof CoursePackageId>;

/** A course package version, `MAJOR.MINOR.PATCH`. */
export const CoursePackageVersion = z.string().regex(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/, "expected MAJOR.MINOR.PATCH");

/** A learning goal a course names: by CASE competency URI, with the code a teacher reads. */
export const CourseStandardBody = z.strictObject({
  frameworkKey: z.string(),
  competencyUri: z.string(),
  /** The goal's code, such as `RF.1.3`: the last part of its URI. */
  code: z.string(),
});
/** A course standard. */
export type CourseStandardBody = z.infer<typeof CourseStandardBody>;

/** One unit of a library course: what installing it adds as one module. */
export const LibraryUnitBody = z.strictObject({
  /** The unit's place in the composed course. */
  key: z.string(),
  title: z.string(),
  summary: z.string().optional(),
  standards: z.array(CourseStandardBody),
  activities: z.int().nonnegative(),
  /** Student-visible Codex notes, installed as pages. */
  pages: z.int().nonnegative(),
  /** Teacher guides and answer keys, installed as teacher-only notes. */
  teacherNotes: z.int().nonnegative(),
  /** District-local resources, which a course from another district cannot carry. */
  resources: z.int().nonnegative(),
});
/** A library course's unit. */
export type LibraryUnitBody = z.infer<typeof LibraryUnitBody>;

/** One course version in the district's course library, as imported from a signed bundle. */
export const LibraryCourseBody = z.strictObject({
  packageId: CoursePackageId,
  version: CoursePackageVersion,
  /** The package digest the publisher signed. */
  digest: z.string(),
  title: z.string(),
  summary: z.string().optional(),
  subject: Subject.optional(),
  gradeBand: z.string().optional(),
  language: z.string(),
  /** The publisher domain, and whether the course came signed (false only for the district's own domains). */
  publisher: z.strictObject({ domain: z.string(), signed: z.boolean() }),
  standards: z.array(CourseStandardBody),
  units: z.array(LibraryUnitBody),
  /** Distinct activities the course installs. */
  activities: z.int().nonnegative(),
  imported: z.strictObject({ by: PrincipalId, at: z.string() }),
});
/** A library course version. */
export type LibraryCourseBody = z.infer<typeof LibraryCourseBody>;

/** One MCP tool entry advertised to the Management UI catalog browser. */
export const McpToolCatalogEntry = z.strictObject({
  name: z.string(),
  description: z.string(),
  domain: z.string(),
  action: Action,
  effect: OperationEffect,
  /** True when calls wait in the human approval queue under the district's current MCP policy. */
  requiresApproval: z.boolean(),
});
/** An MCP tool catalog entry. */
export type McpToolCatalogEntry = z.infer<typeof McpToolCatalogEntry>;

/** Current MCP server status as the district Management UI displays it. */
export const McpStatusBody = z.strictObject({
  enabled: z.boolean(),
  endpoint: z.string().nullable(),
  authMode: z.enum(["builtin", "external", "off"]),
  issuer: z.string().nullable(),
  allowDrafts: z.boolean(),
  allowedOrigins: z.array(z.string()),
  toolCount: z.int().nonnegative(),
});
/** Current MCP server status. */
export type McpStatusBody = z.infer<typeof McpStatusBody>;

/** One scope option the caller holds a staff role over and may delegate to an MCP client or token. */
export const McpDelegationScopeOption = z.strictObject({
  label: z.string(),
  scope: Scope,
});
/** A delegable scope option. */
export type McpDelegationScopeOption = z.infer<typeof McpDelegationScopeOption>;

/** One OAuth client registered with the built-in MCP authorization server. */
export const McpRegisteredClientView = z.strictObject({
  clientId: z.string(),
  clientName: z.string(),
  redirectUris: z.array(z.string()),
  createdAt: z.string(),
});
/** A registered OAuth MCP client. */
export type McpRegisteredClientView = z.infer<typeof McpRegisteredClientView>;

/** A delegation annotated with its grantor's display name for management screens. */
export const DelegationWithNames = Delegation.extend({ grantorName: z.string() });
/** A delegation with grantor name. */
export type DelegationWithNames = z.infer<typeof DelegationWithNames>;

/** A scoped personal bearer token annotated with its owner's display name. */
export const McpBearerTokenWithNames = McpBearerTokenView.extend({ principalName: z.string() });
/** A bearer token with owner name. */
export type McpBearerTokenWithNames = z.infer<typeof McpBearerTokenWithNames>;

/** A queued or decided tool action annotated with display names for the approval queue UI. */
export const ToolApprovalWithNames = PendingToolAction.extend({
  requesterName: z.string(),
  decidedByName: z.string().optional(),
});
/** A tool approval with display names. */
export type ToolApprovalWithNames = z.infer<typeof ToolApprovalWithNames>;

/** Everything the Admin or Teacher MCP Management UI displays on load. */
export const McpOverviewBody = z.strictObject({
  status: McpStatusBody,
  delegations: z.array(DelegationWithNames),
  tokens: z.array(McpBearerTokenWithNames),
  pendingApprovals: z.array(ToolApprovalWithNames),
  recentApprovals: z.array(ToolApprovalWithNames),
  registeredClients: z.array(McpRegisteredClientView),
  scopes: z.array(McpDelegationScopeOption),
  tools: z.array(McpToolCatalogEntry),
});
/** MCP overview payload. */
export type McpOverviewBody = z.infer<typeof McpOverviewBody>;

/** Input to mint a new scoped MCP personal bearer token bound to a fresh delegation. */
export const CreateMcpTokenInput = z.strictObject({
  label: z.string().trim().min(1).max(120),
  scope: Scope,
  access: z.enum(["read-only", "read-drafts", "read-write"]),
  durationHours: z.int().min(1).max(MAX_DELEGATION_HOURS),
});
/** Input to mint a scoped MCP bearer token. */
export type CreateMcpTokenInput = z.infer<typeof CreateMcpTokenInput>;

/** Response when a scoped MCP bearer token is minted; `token` is shown once and never stored plaintext. */
export const CreatedMcpTokenBody = z.strictObject({
  token: z.string(),
  record: McpBearerTokenView,
  delegation: Delegation,
});
/** Created MCP bearer token payload. */
export type CreatedMcpTokenBody = z.infer<typeof CreatedMcpTokenBody>;

/** Response from approving or declining a queued tool call over HTTP. */
export const ToolApprovalDecisionBody = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("applied"), approvalId: ToolApprovalId, value: z.unknown(), correlationId: z.string() }),
  z.strictObject({ status: z.literal("already-applied"), approvalId: ToolApprovalId, correlationId: z.string() }),
  z.strictObject({ status: z.literal("declined"), approvalId: ToolApprovalId, correlationId: z.string() }),
]);
/** Tool approval decision response. */
export type ToolApprovalDecisionBody = z.infer<typeof ToolApprovalDecisionBody>;

/** Pending and recent tool approvals visible to the caller. */
export const ToolApprovalListBody = z.strictObject({
  pending: z.array(ToolApprovalWithNames),
  recent: z.array(ToolApprovalWithNames),
});
/** Tool approval list response. */
export type ToolApprovalListBody = z.infer<typeof ToolApprovalListBody>;

/**
 * A library course as a teacher browses it for one class: the latest version of each course, and
 * whether it fits the class's subject and grade band.
 */
export const TeacherLibraryCourseBody = LibraryCourseBody.extend({
  /** Whether the course's subject and grade band are the class's. */
  matchesClass: z.boolean(),
  /** What of this course the class already has, from an earlier install. */
  installed: z.strictObject({ version: CoursePackageVersion, done: z.boolean() }).optional(),
});
/** A library course for a teacher. */
export type TeacherLibraryCourseBody = z.infer<typeof TeacherLibraryCourseBody>;

/** A course bundle (`educateos.ocs-bundle.v1`) as an administrator uploads it. Only its shape is checked here; the district verifies it. */
const CourseBundleInput = z.record(z.string(), z.json());

/** Which course version a teacher previews or installs in a class. */
export const CourseInstallInput = z.strictObject({ packageId: CoursePackageId, version: CoursePackageVersion });

/** One item of a unit, as installing it adds it. */
export const CourseInstallItemBody = z.strictObject({
  key: z.string(),
  title: z.string(),
  /** An activity (installed and assigned), a student page, a teacher-only note, or a district-local resource (not carried). */
  kind: z.enum(["activity", "page", "teacher-note", "resource"]),
  /** An activity's role in the unit. */
  role: z.enum(["lesson", "assignment", "assessment"]).optional(),
  /** An activity's template. */
  template: z.string().optional(),
  /** A teacher-only note's purpose. */
  purpose: z.enum(["context", "answer-key"]).optional(),
  /** Whether an earlier install already added it. */
  done: z.boolean(),
});
/** An item of a course install. */
export type CourseInstallItemBody = z.infer<typeof CourseInstallItemBody>;

/**
 * One unit of a course install. `new` is still to add; `exists` means the class already has a
 * module with the unit's title, so the unit is skipped; `installing` was begun by an earlier
 * request; `installed` is complete.
 */
export const CourseInstallUnitBody = z.strictObject({
  key: z.string(),
  title: z.string(),
  summary: z.string().optional(),
  status: z.enum(["new", "exists", "installing", "installed"]),
  /** The class's module the unit is (or became). */
  moduleId: CourseModuleId.optional(),
  standards: z.array(CourseStandardBody),
  items: z.array(CourseInstallItemBody),
});
/** A unit of a course install. */
export type CourseInstallUnitBody = z.infer<typeof CourseInstallUnitBody>;

/**
 * What installing a course in a class does, or has done: its units with their items, which of the
 * course's standards the district has approved, and whether it can go ahead. Installing only adds:
 * it never edits or removes anything the class has.
 */
export const CourseInstallPlanBody = z.strictObject({
  offeringId: OfferingId,
  packageId: CoursePackageId,
  version: CoursePackageVersion,
  title: z.string(),
  standards: z.array(CourseStandardBody.extend({ approved: z.boolean() })),
  units: z.array(CourseInstallUnitBody),
  /** Activities the class already holds a local definition of, from an earlier install, which are reused. */
  reusedDefinitions: z.int().nonnegative(),
  /** Why it cannot be installed yet, such as a standard the district has not approved. Empty when it can. */
  problems: z.array(z.string()),
  /** Whether every unit is installed or skipped. */
  done: z.boolean(),
});
/** A course install plan or progress. */
export type CourseInstallPlanBody = z.infer<typeof CourseInstallPlanBody>;

/** Defines a route, keeping its literal types. */
function route<const S extends RouteSpec>(spec: S): S {
  return spec;
}

/**
 * Educator-reviewed learning recipes. Teacher-only: students meet an approved recipe as an
 * ordinary, skippable planner opportunity that shows where it came from, and guardians have no route here.
 */
export const RECIPE_ROUTES = {
  "teacher.recipes": route({ method: "GET", path: "/api/teacher/offerings/:offeringId/recipes", surface: "teacher", params: params({ offeringId: OfferingId }), response: TeacherRecipesBody }),
  "teacher.recipeDecision": route({ method: "POST", path: "/api/teacher/offerings/:offeringId/recipes/decision", surface: "teacher", params: params({ offeringId: OfferingId }), body: RecipeDecisionInput, response: TeacherRecipesBody, status: 201 }),
  "teacher.recipeSettings": route({ method: "POST", path: "/api/teacher/offerings/:offeringId/recipes/settings", surface: "teacher", params: params({ offeringId: OfferingId }), body: z.strictObject({ revision: z.number().int().nonnegative(), paused: z.boolean() }), response: TeacherRecipesBody }),
} as const;

// Guidance and Evidence. Kept as one block so the feature mounts with one spread into ROUTES.
const GuidanceId = z.string().uuid();
const Revision = z.number().int().positive();
/**
 * Teacher, student, guardian and administrator routes for standards priorities, coverage,
 * learning invitations and the explicit guardian opt-in. Guardian writes are this block's only
 * guardian POSTs: they create a suggestion (never an assignment) and are decided by the policy
 * engine through a separate administrator grant, not through the relationship's `readableKinds`.
 */
export const GUIDANCE_ROUTES = {
  "teacher.guidance": route({ method: "GET", path: "/api/teacher/offerings/:offeringId/guidance", surface: "teacher", params: params({ offeringId: OfferingId }), response: TeacherGuidanceBody }),
  "teacher.guidanceAgenda": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/guidance/agenda", surface: "teacher", params: params({ offeringId: OfferingId }),
    body: z.strictObject({ revision: z.number().int().nonnegative(), priorities: z.array(GuidancePriorityInput).max(30) }), response: TeacherGuidanceBody,
  }),
  "teacher.guidanceEvidence": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/guidance/standards/:frameworkKey/:code/evidence", surface: "teacher",
    params: params({ offeringId: OfferingId, frameworkKey: z.string().min(1).max(100), code: z.string().min(1).max(100) }), response: TeacherEvidenceBody,
  }),
  "teacher.guidanceSuggestionReview": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/guidance/suggestions/:suggestionId/review", surface: "teacher",
    params: params({ offeringId: OfferingId, suggestionId: GuidanceId }),
    body: z.strictObject({ revision: Revision, decision: z.enum(["share", "decline"]), note: GuidanceSuggestion.shape.note }), response: TeacherGuidanceBody,
  }),
  "teacher.guidancePracticeInvite": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/guidance/practice", surface: "teacher", params: params({ offeringId: OfferingId }),
    body: z.strictObject({ studentIds: z.array(PrincipalId).min(1).max(40), skill: PlannerSkill, note: GuidancePractice.shape.note }), response: TeacherGuidanceBody, status: 201,
  }),
  "student.guidance": route({ method: "GET", path: "/api/student/offerings/:offeringId/guidance", surface: "student", params: params({ offeringId: OfferingId }), response: StudentGuidanceBody }),
  "student.guidanceRespond": route({
    method: "POST", path: "/api/student/offerings/:offeringId/guidance/:invitationId/respond", surface: "student",
    params: params({ offeringId: OfferingId, invitationId: GuidanceId }), body: z.strictObject({ revision: Revision, decision: z.enum(["accepted", "declined"]) }), response: StudentGuidanceBody,
  }),
  "student.guidancePreference": route({
    method: "POST", path: "/api/student/guidance/preferences", surface: "student",
    body: z.strictObject({ revision: z.number().int().nonnegative(), guardianSuggestions: z.enum(["on", "off"]) }),
    response: z.strictObject({ guardianSuggestions: z.enum(["on", "off"]), revision: Revision }),
  }),
  "guardian.guidance": route({ method: "GET", path: "/api/guardian/children/:studentId/guidance", surface: "guardian", params: params({ studentId: PrincipalId }), response: GuardianGuidanceBody }),
  "guardian.guidanceSuggest": route({
    method: "POST", path: "/api/guardian/children/:studentId/offerings/:offeringId/guidance/suggestions", surface: "guardian",
    params: params({ studentId: PrincipalId, offeringId: OfferingId }), body: GuardianSuggestionInput, response: GuardianGuidanceBody, status: 201,
  }),
  "guardian.guidanceWithdraw": route({
    method: "POST", path: "/api/guardian/children/:studentId/offerings/:offeringId/guidance/suggestions/:suggestionId/withdraw", surface: "guardian",
    params: params({ studentId: PrincipalId, offeringId: OfferingId, suggestionId: GuidanceId }), body: NoBody, response: GuardianGuidanceBody,
  }),
  "admin.studentLearningPreview": route({ method: "GET", path: "/api/admin/students/:studentId/learning-records", surface: "admin", params: params({ studentId: PrincipalId }), response: StudentLearningPreview }),
  "admin.studentLearningDisposition": route({ method: "POST", path: "/api/admin/students/:studentId/learning-records/disposition", surface: "admin", params: params({ studentId: PrincipalId }), body: StudentLearningDisposition.extend({ revision: z.int().nonnegative() }), response: StudentLearningState }),
  "admin.purgeStudentLearning": route({ method: "POST", path: "/api/admin/students/:studentId/learning-records/purge", surface: "admin", params: params({ studentId: PrincipalId }), body: z.strictObject({ revision: z.int().nonnegative(), confirmStudentId: PrincipalId }), response: StudentLearningReceipt }),
  "admin.guardianGuidance": route({ method: "GET", path: "/api/admin/students/:studentId/guardian-guidance", surface: "admin", params: params({ studentId: PrincipalId }), response: AdminGuardianGuidanceBody }),
  "admin.setGuardianGuidance": route({
    method: "POST", path: "/api/admin/guardian-relationships/:relationshipId/guidance", surface: "admin", params: params({ relationshipId: GuardianRelationshipId }),
    body: z.strictObject({ revision: z.number().int().nonnegative(), capabilities: z.array(z.enum(["suggest", "progress"])).max(2) }), response: AdminGuardianGuidanceBody,
  }),
} as const;

/**
 * Every route of the district API, keyed by a stable name. Route names, not paths, are what the
 * typed client calls.
 */
export const ROUTES = {
  "student.plannerKnowledge": route({ method: "GET", path: "/api/student/offerings/:offeringId/planner/knowledge", surface: "student", params: params({ offeringId: OfferingId }), response: PlannerKnowledge }),
  "student.plannerCoach": route({ method: "POST", path: "/api/student/offerings/:offeringId/planner/:planId/:opportunityId/coach", surface: "student", params: params({ offeringId: OfferingId, planId: z.string().uuid(), opportunityId: z.string().uuid() }), body: z.strictObject({ revision: z.number().int().positive(), action: PlannerCoachAction, allowAi: z.boolean().default(false) }), response: PlannerPlan }),
  "student.plannerChallenge": route({ method: "POST", path: "/api/student/offerings/:offeringId/planner/:planId/:opportunityId/challenge", surface: "student", params: params({ offeringId: OfferingId, planId: z.string().uuid(), opportunityId: z.string().uuid() }), body: z.strictObject({ revision: z.number().int().positive(), text: z.string().trim().min(1).max(10000), reflection: z.string().trim().min(1).max(2000), assistance: PlannerAssistance }), response: PlannerPlan }),
  ...GUIDANCE_ROUTES,
  ...RECIPE_ROUTES,
  "student.planner": route({ method: "GET", path: "/api/student/offerings/:offeringId/planner", surface: "student", params: params({ offeringId: OfferingId }), response: z.array(PlannerPlan) }),
  "student.planGoal": route({ method: "POST", path: "/api/student/offerings/:offeringId/planner", surface: "student", params: params({ offeringId: OfferingId }), body: PlannerGoalInput, response: PlannerPlan, status: 201 }),
  "student.plannerDecision": route({ method: "POST", path: "/api/student/offerings/:offeringId/planner/:planId/:opportunityId/decision", surface: "student", params: params({ offeringId: OfferingId, planId: z.string().uuid(), opportunityId: z.string().uuid() }), body: z.strictObject({ revision: z.number().int().positive(), decision: z.enum(["accepted", "skipped"]) }), response: PlannerPlan }),
  "student.plannerShare": route({ method: "POST", path: "/api/student/offerings/:offeringId/planner/:planId/:opportunityId/share", surface: "student", params: params({ offeringId: OfferingId, planId: z.string().uuid(), opportunityId: z.string().uuid() }), body: z.strictObject({ revision: z.number().int().positive(), text: z.string().trim().min(1).max(10000), assistance: PlannerAssistance, activityEvidenceId: z.string().trim().min(1).max(200).optional() }), response: PlannerPlan }),
  "teacher.planner": route({ method: "GET", path: "/api/teacher/offerings/:offeringId/planner", surface: "teacher", params: params({ offeringId: OfferingId }), response: z.array(PlannerTeacherView) }),
  "teacher.plannerInvite": route({ method: "POST", path: "/api/teacher/offerings/:offeringId/planner", surface: "teacher", params: params({ offeringId: OfferingId }), body: PlannerGoalInput.extend({ studentId: PrincipalId }), response: PlannerTeacherView, status: 201 }),
  "teacher.plannerReview": route({ method: "POST", path: "/api/teacher/offerings/:offeringId/planner/:planId/:opportunityId/review", surface: "teacher", params: params({ offeringId: OfferingId, planId: z.string().uuid(), opportunityId: z.string().uuid() }), body: PlannerReviewInput.extend({ revision: z.number().int().positive() }), response: PlannerTeacherView }),
  // Me
  "me.get": route({ method: "GET", path: "/api/me", surface: "me", response: MeBody }),
  /**
   * Whether the caller's pages may send usage events, and where (SCHO-350): on only when the
   * deployment names an analytics service and a district administrator turned it on. Read by
   * `@educateos/shell` after sign-in; the public school manifest never carries it.
   */
  "me.productAnalytics": route({ method: "GET", path: "/api/me/product-analytics", surface: "me", response: ProductAnalyticsClientBody }),

  // Student: workspaces
  "student.listWorkspaces": route({ method: "GET", path: "/api/student/workspaces", surface: "student", response: z.array(WorkspaceViewBody) }),
  "student.openPersonalWorkspace": route({
    method: "POST", path: "/api/student/workspaces/personal", surface: "student", body: NoBody, response: WorkspaceViewBody,
  }),
  "student.openCourseWorkspace": route({
    method: "POST", path: "/api/student/offerings/:offeringId/workspace", surface: "student",
    params: params({ offeringId: OfferingId }), body: NoBody, response: WorkspaceViewBody,
  }),
  "student.listOfferings": route({
    method: "GET", path: "/api/student/offerings", surface: "student", response: z.array(StudentOfferingBody),
  }),
  // Student: activities
  "student.listActivities": route({
    method: "GET", path: "/api/student/offerings/:offeringId/activities", surface: "student",
    params: params({ offeringId: OfferingId }), response: z.array(AssignedActivityBody),
  }),
  "student.getActivity": route({
    method: "GET", path: "/api/student/activities/:activityId", surface: "student",
    params: params({ activityId: ActivityId }), response: ActivityViewBody,
  }),
  "student.getAssignment": route({
    method: "GET", path: "/api/student/assignments/:assignmentId", surface: "student",
    params: params({ assignmentId: AssignmentId }), response: AssignmentViewBody,
  }),
  "student.readStarterMaterial": route({
    method: "GET", path: "/api/student/assignments/:assignmentId/starter-materials/:materialId", surface: "student",
    params: params({ assignmentId: AssignmentId, materialId: ArtifactId }),
    response: z.strictObject({ material: StarterMaterialBody, content: RevisionContentBody }),
  }),
  // Student: artifacts
  "student.listArtifacts": route({
    method: "GET", path: "/api/student/workspaces/:workspaceId/artifacts", surface: "student",
    params: params({ workspaceId: WorkspaceId }), response: z.array(ArtifactViewBody),
  }),
  "student.createArtifact": route({
    method: "POST", path: "/api/student/artifacts", surface: "student", status: 201,
    body: z.strictObject({
      workspaceId: WorkspaceId,
      type: ArtifactType,
      title: z.string().trim().min(1).max(200),
      content: JsonRevisionContent,
      aiAssistance: AiAssistance.default({ level: "none" }),
    }),
    response: ArtifactViewBody,
  }),
  "student.saveRevision": route({
    method: "POST", path: "/api/student/artifacts/:artifactId/revisions", surface: "student", status: 201,
    params: params({ artifactId: ArtifactId }),
    body: z.strictObject({ content: JsonRevisionContent, aiAssistance: AiAssistance.default({ level: "none" }) }),
    response: ArtifactViewBody,
  }),
  "student.getArtifact": route({
    method: "GET", path: "/api/student/artifacts/:artifactId", surface: "student",
    params: params({ artifactId: ArtifactId }), query: z.strictObject({ revisionId: RevisionId.optional() }), response: ArtifactReadBody,
  }),
  "student.artifactHistory": route({
    method: "GET", path: "/api/student/artifacts/:artifactId/history", surface: "student",
    params: params({ artifactId: ArtifactId }), response: z.array(ArtifactRevision),
  }),
  "student.keepArtifact": route({
    method: "POST", path: "/api/student/workspaces/:workspaceId/artifacts/:artifactId/keep", surface: "student",
    params: params({ workspaceId: WorkspaceId, artifactId: ArtifactId }), body: NoBody, response: PromotionLink,
  }),
  // Student: multi-file projects (W03), where the district enabled them
  "student.createProject": route({
    method: "POST", path: "/api/student/projects", surface: "student", status: 201,
    body: z.strictObject({
      workspaceId: WorkspaceId,
      type: z.enum(["notebook", "dataset", "interactive"]),
      title: z.string().trim().min(1).max(200),
      files: ProjectFilesInput,
      message: z.string().trim().min(1).max(500),
      aiAssistance: AiAssistance.default({ level: "none" }),
    }),
    response: z.strictObject({ artifact: Artifact, latest: ProjectVersionBody }),
  }),
  "student.saveProject": route({
    method: "POST", path: "/api/student/projects/:artifactId/versions", surface: "student", status: 201,
    params: params({ artifactId: ArtifactId }),
    body: z.strictObject({ files: ProjectFilesInput, message: z.string().trim().min(1).max(500), aiAssistance: AiAssistance.default({ level: "none" }) }),
    response: ProjectVersionBody,
  }),
  "student.projectHistory": route({
    method: "GET", path: "/api/student/projects/:artifactId/versions", surface: "student",
    params: params({ artifactId: ArtifactId }), response: z.array(ProjectVersionBody),
  }),
  // Student: submissions and feedback
  "student.submit": route({
    method: "POST", path: "/api/student/assignments/:assignmentId/submissions", surface: "student", status: 201,
    params: params({ assignmentId: AssignmentId }),
    body: z.strictObject({ revisions: z.array(z.strictObject({ artifactId: ArtifactId, revisionId: RevisionId })).min(1).max(50) }),
    response: SubmissionReceipt,
  }),
  "student.listSubmissions": route({
    method: "GET", path: "/api/student/assignments/:assignmentId/submissions", surface: "student",
    params: params({ assignmentId: AssignmentId }), response: z.array(SubmissionSnapshot),
  }),
  "student.getFeedback": route({
    method: "GET", path: "/api/student/submissions/:submissionId/feedback", surface: "student",
    params: params({ submissionId: SubmissionId }), response: FeedbackRecord,
  }),
  "student.assignmentFeedback": route({
    method: "GET", path: "/api/student/assignments/:assignmentId/feedback", surface: "student",
    params: params({ assignmentId: AssignmentId }), response: z.array(FeedbackRecord),
  }),
  "student.withdrawSubmission": route({
    method: "POST", path: "/api/student/submissions/:submissionId/withdraw", surface: "student",
    params: params({ submissionId: SubmissionId }), body: NoBody, response: SubmissionSnapshot,
  }),
  "student.officialGrades": route({
    method: "GET", path: "/api/student/assignments/:assignmentId/grades", surface: "student",
    params: params({ assignmentId: AssignmentId }), response: z.array(OfficialGradeVersion),
  }),
  /**
   * The caller's own `.educateos` archive (SCHO-371): their personal workspaces, the course work of
   * terms that are over, their submissions, the feedback shared with them and the resources their
   * classes used, each item let in only by a policy decision on `export`, every one audited. Only
   * ever the caller's: there is nothing to name another student by.
   */
  "student.exportArchive": route({ method: "GET", path: "/api/student/archive", surface: "student", response: StudentArchiveBody }),
  /**
   * The caller's own Comprehensive Learner Record (ADR-0009): their archive is exported exactly as
   * `student.exportArchive` exports it, as themselves, and the district's configured issuer signs
   * a CLR 2.0 credential over the teacher-approved achievements of the learner it is about. Only
   * ever the caller's. `unavailable` when the district has configured no issuer.
   */
  "student.exportClr": route({ method: "POST", path: "/api/student/archive/clr", surface: "student", body: ClrRequestBody, response: StudentClrBody, status: 201 }),

  // Teacher: classes
  "teacher.listOfferings": route({ method: "GET", path: "/api/teacher/offerings", surface: "teacher", response: z.array(TeachingOfferingBody) }),
  "teacher.roster": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/roster", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: z.array(RosterEntryBody),
  }),
  "teacher.listWorkspaces": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/workspaces", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: z.array(WorkspaceViewBody),
  }),
  "teacher.listWorkspaceArtifacts": route({
    method: "GET", path: "/api/teacher/workspaces/:workspaceId/artifacts", surface: "teacher",
    params: params({ workspaceId: WorkspaceId }), response: z.array(ArtifactViewBody),
  }),
  // Teacher: resources
  "teacher.importResource": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/resources", surface: "teacher", status: 201,
    params: params({ offeringId: OfferingId }), body: z.strictObject({ url: z.string().min(1).max(2048) }), response: declared<ContentItem>(),
  }),
  "teacher.reviewQueue": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/resources/queue", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: z.array(declared<QueueEntry>()),
  }),
  "teacher.listReleases": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/resources/releases", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: z.array(declared<StudioRelease>()),
  }),
  "teacher.resourceReport": route({
    method: "GET", path: "/api/teacher/resources/:itemId", surface: "teacher",
    params: params({ itemId: ContentItemId }), response: declared<ContentItem>(),
  }),
  "teacher.approveResource": route({
    method: "POST", path: "/api/teacher/resources/:itemId/approve", surface: "teacher",
    params: params({ itemId: ContentItemId }), body: z.strictObject({ alignments: z.array(AlignmentInput).max(50).default([]) }),
    response: declared<StudioRelease>(),
  }),
  // Teacher: activities
  "teacher.createActivity": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/activities", surface: "teacher", status: 201,
    params: params({ offeringId: OfferingId }), body: z.strictObject({ activity: TemplateInput }), response: ActivityDefinition,
  }),
  "teacher.learningGoals": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/learning-goals", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: LearningGoalsBody,
  }),
  // Competency attainment (ADR-0009 A2): the CLR's only `Competency` source. Recorded by a teacher of
  // the class acting directly; anyone or anything else only suggests, and a suggestion counts once
  // a teacher approves it. See competency-attainment.ts.
  "teacher.competencyAttainments": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/competency-attainments", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: z.array(CompetencyAttainment),
  }),
  "teacher.recordCompetencyAttainment": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/competency-attainments", surface: "teacher", status: 201,
    params: params({ offeringId: OfferingId }), body: NewCompetencyAttainment, response: CompetencyAttainment,
  }),
  "teacher.approveCompetencyAttainment": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/competency-attainments/:attainmentId/approve", surface: "teacher",
    params: params({ offeringId: OfferingId, attainmentId: z.uuid() }), body: NoBody, response: CompetencyAttainment,
  }),
  "teacher.withdrawCompetencyAttainment": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/competency-attainments/:attainmentId/withdraw", surface: "teacher",
    params: params({ offeringId: OfferingId, attainmentId: z.uuid() }), body: NoBody, response: CompetencyAttainment,
  }),
  "teacher.marketplacePacks": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/marketplace-packs", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: z.array(MarketplacePackTemplatesBody),
  }),
  // Course library (SCHO-331)
  "teacher.libraryCourses": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/course-library", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: z.array(TeacherLibraryCourseBody),
  }),
  "teacher.previewCourseInstall": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/course-install/preview", surface: "teacher",
    params: params({ offeringId: OfferingId }), body: CourseInstallInput, response: CourseInstallPlanBody,
  }),
  "teacher.installCourse": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/course-install", surface: "teacher",
    params: params({ offeringId: OfferingId }),
    body: CourseInstallInput.extend({
      /**
       * The most units to install in this request, for a client that shows progress unit by unit
       * or a course too large for one request. Without it, every remaining unit. Call again until
       * `done`; each call resumes where the last stopped.
       */
      maxUnits: z.int().min(1).max(50).optional(),
    }),
    response: CourseInstallPlanBody,
  }),
  "teacher.publishActivity": route({
    method: "POST", path: "/api/teacher/activity-definitions/:definitionId/publish", surface: "teacher",
    params: params({ definitionId: ActivityDefinitionId }), body: NoBody, response: ActivityDefinition,
  }),
  "teacher.installActivity": route({
    method: "POST", path: "/api/teacher/activity-definitions/:definitionId/install", surface: "teacher", status: 201,
    params: params({ definitionId: ActivityDefinitionId }),
    body: z.strictObject({ offeringId: OfferingId, version: z.int().positive().optional(), assignment: AssignmentSettingsInput.prefault({}) }),
    response: z.strictObject({ installation: ActivityInstallation, assignment: AssignmentBinding }),
  }),
  "teacher.bindGadgetAssessment": route({
    method: "POST", path: "/api/teacher/assignments/:assignmentId/gadget-assessment", surface: "teacher",
    params: params({ assignmentId: AssignmentId }), body: z.strictObject({ blueprint: WorkshopAssessmentBlueprint }), response: GadgetAssessmentBinding,
  }),
  "teacher.getGadgetAssessment": route({
    method: "GET", path: "/api/teacher/assignments/:assignmentId/gadget-assessment", surface: "teacher",
    params: params({ assignmentId: AssignmentId }), response: GadgetAssessmentBinding.nullable(),
  }),
  "teacher.listAssignments": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/assignments", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: z.array(AssignmentBinding),
  }),
  "teacher.getAssignment": route({
    method: "GET", path: "/api/teacher/assignments/:assignmentId", surface: "teacher",
    params: params({ assignmentId: AssignmentId }), response: AssignmentViewBody,
  }),
  "teacher.updateAssignment": route({
    method: "POST", path: "/api/teacher/assignments/:assignmentId", surface: "teacher",
    params: params({ assignmentId: AssignmentId }), body: AssignmentUpdateInput, response: AssignmentBinding,
  }),
  "teacher.publishStarterMaterial": route({
    method: "POST", path: "/api/teacher/assignments/:assignmentId/starter-materials", surface: "teacher", status: 201,
    params: params({ assignmentId: AssignmentId }),
    body: z.strictObject({ title: z.string().trim().min(1).max(200), content: JsonRevisionContent }),
    response: StarterMaterialBody,
  }),
  "teacher.getActivity": route({
    method: "GET", path: "/api/teacher/activities/:activityId", surface: "teacher",
    params: params({ activityId: ActivityId }), response: ActivityViewBody,
  }),
  // Teacher: submissions, feedback and grades
  "teacher.listSubmissions": route({
    method: "GET", path: "/api/teacher/assignments/:assignmentId/submissions", surface: "teacher",
    params: params({ assignmentId: AssignmentId }), response: z.array(SubmissionSnapshot),
  }),
  "teacher.submittedContent": route({
    method: "GET", path: "/api/teacher/submissions/:submissionId/artifacts/:artifactId", surface: "teacher",
    params: params({ submissionId: SubmissionId, artifactId: ArtifactId }),
    response: z.strictObject({
      item: SubmissionItem,
      content: RevisionContentBody,
      /** The submitted work's title, which names the activity step it answers. Absent once the student deleted it. */
      title: z.string().optional(),
    }),
  }),
  "teacher.getFeedback": route({
    method: "GET", path: "/api/teacher/submissions/:submissionId/feedback", surface: "teacher",
    params: params({ submissionId: SubmissionId }), response: FeedbackRecord,
  }),
  "teacher.addComment": route({
    method: "POST", path: "/api/teacher/submissions/:submissionId/comments", surface: "teacher", status: 201,
    params: params({ submissionId: SubmissionId }),
    body: z.strictObject({ anchor: FeedbackAnchor.optional(), body: z.string().trim().min(1).max(5000) }),
    response: FeedbackComment,
  }),
  "teacher.scoreCriterion": route({
    method: "POST", path: "/api/teacher/submissions/:submissionId/scores", surface: "teacher",
    params: params({ submissionId: SubmissionId }),
    body: z.strictObject({ criterionId: CriterionId, points: z.number().nonnegative().max(1000), maxPoints: z.number().positive().max(1000).optional() }),
    response: CriterionScore,
  }),
  "teacher.releaseFeedback": route({
    method: "POST", path: "/api/teacher/submissions/:submissionId/feedback/release", surface: "teacher",
    params: params({ submissionId: SubmissionId }), body: z.strictObject({ state: z.enum(["shared-with-student", "final"]) }),
    response: FeedbackRecord,
  }),
  "teacher.signRubric": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/rubrics", surface: "teacher", status: 201,
    params: params({ offeringId: OfferingId }), body: z.strictObject({ rubric: RubricDraft }), response: RubricRelease,
  }),
  "teacher.getRubric": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/rubrics/:rubricId/versions/:version", surface: "teacher",
    params: params({
      offeringId: OfferingId,
      rubricId: RubricId,
      version: z.string().regex(/^[1-9][0-9]{0,15}$/, "a release version").transform(Number).pipe(RubricReleaseRef.shape.version),
    }),
    response: RubricRelease,
  }),
  "teacher.runCi": route({
    method: "POST", path: "/api/teacher/submissions/:submissionId/ci", surface: "teacher",
    params: params({ submissionId: SubmissionId }),
    body: z.strictObject({
      /** Retrying with the same key returns the same run. Defaults to one run per submission and rubric release. */
      idempotencyKey: IdempotencyKey.default("teacher-ci"),
    }),
    response: CiRunBody,
  }),
  "teacher.recordGrade": route({
    method: "POST", path: "/api/teacher/submissions/:submissionId/grade", surface: "teacher",
    params: params({ submissionId: SubmissionId }), body: z.strictObject({ score: GradeScore }),
    response: z.discriminatedUnion("status", [
      z.strictObject({ status: z.literal("official"), version: OfficialGradeVersion }),
      z.strictObject({ status: z.literal("pending-approval"), proposal: GradeProposal }),
    ]),
  }),
  "teacher.pendingGrades": route({
    method: "GET", path: "/api/teacher/assignments/:assignmentId/grade-proposals", surface: "teacher",
    params: params({ assignmentId: AssignmentId }), response: z.array(GradeProposal),
  }),
  "teacher.officialGrades": route({
    method: "GET", path: "/api/teacher/assignments/:assignmentId/students/:studentId/grades", surface: "teacher",
    params: params({ assignmentId: AssignmentId, studentId: PrincipalId }), response: z.array(OfficialGradeVersion),
  }),
  "teacher.approveGrade": route({
    method: "POST", path: "/api/teacher/grade-proposals/:proposalId/approve", surface: "teacher",
    params: params({ proposalId: GradeProposalId }), body: NoBody, response: OfficialGradeVersion,
  }),
  "teacher.declineGradeProposal": route({
    method: "POST", path: "/api/teacher/grade-proposals/:proposalId/decline", surface: "teacher",
    params: params({ proposalId: GradeProposalId }), body: z.strictObject({ reason: z.string().trim().min(1).max(1000) }), response: GradeProposal,
  }),

  // Admin
  "admin.health": route({ method: "GET", path: "/api/admin/health", surface: "admin", response: DistrictHealthBody }),
  "admin.listOfferings": route({ method: "GET", path: "/api/admin/offerings", surface: "admin", response: z.array(AdminOfferingBody) }),
  "admin.directoryNames": route({ method: "GET", path: "/api/admin/directory-names", surface: "admin", response: DirectoryNamesBody }),
  // Workshop user links (SCHO-283): which Workshop accounts are which people, for the AI call guard.
  "admin.workshopUserLinks": route({
    method: "GET", path: "/api/admin/workshop-user-links", surface: "admin", response: z.array(WorkshopUserLink),
  }),
  "admin.linkWorkshopUser": route({
    method: "POST", path: "/api/admin/workshop-user-links", surface: "admin", status: 201,
    body: z.strictObject({ workshopUser: WorkshopUserKey, principalId: PrincipalId }), response: WorkshopUserLink,
  }),
  // Learning standards (SCHO-220)
  "admin.listStandards": route({ method: "GET", path: "/api/admin/standards", surface: "admin", response: z.array(StandardsReleaseBody) }),
  "admin.approveStandards": route({
    method: "POST", path: "/api/admin/standards/:frameworkKey/approve", surface: "admin",
    params: params({ frameworkKey: StandardsKey }), body: NoBody, response: StandardsReleaseBody,
  }),
  "admin.withdrawStandards": route({
    method: "POST", path: "/api/admin/standards/:frameworkKey/withdraw", surface: "admin",
    params: params({ frameworkKey: StandardsKey }), body: NoBody, response: StandardsReleaseBody,
  }),
  // Marketplace packs (SCHO-209)
  "admin.listMarketplacePacks": route({
    method: "GET", path: "/api/admin/marketplace/packs", surface: "admin", response: z.array(MarketplacePackBody),
  }),
  "admin.installMarketplacePack": route({
    method: "POST", path: "/api/admin/marketplace/packs", surface: "admin", body: MarketplaceBundleInput, response: MarketplacePackBody,
  }),
  // Course library (SCHO-331)
  "admin.listLibraryCourses": route({
    method: "GET", path: "/api/admin/course-library", surface: "admin", response: z.array(LibraryCourseBody),
  }),
  "admin.importCourseBundle": route({
    method: "POST", path: "/api/admin/course-library", surface: "admin", body: CourseBundleInput, response: LibraryCourseBody,
  }),
  "admin.previewRoster": route({
    method: "POST", path: "/api/admin/roster/preview", surface: "admin", body: RosterFilesInput, response: declared<oneroster.OneRosterPreview>(),
  }),
  "admin.applyRoster": route({
    method: "POST", path: "/api/admin/roster/apply", surface: "admin", body: RosterFilesInput,
    response: z.strictObject({ applied: z.boolean(), preview: declared<oneroster.OneRosterPreview>(), grantsRevoked: z.int().nonnegative() }),
  }),
  // Scheduled roster sync (SCHO-203)
  "admin.rosterSyncStatus": route({ method: "GET", path: "/api/admin/roster/sync", surface: "admin", response: RosterSyncStatusBody }),
  "admin.runRosterSync": route({
    method: "POST", path: "/api/admin/roster/sync", surface: "admin",
    body: z.strictObject({ mode: SyncMode.optional() }), response: RosterSyncRunBody,
  }),
  "admin.approveRosterRemoval": route({
    method: "POST", path: "/api/admin/roster/sync/approve", surface: "admin",
    body: z.strictObject({ fingerprint: z.string().regex(/^[0-9a-f]{64}$/) }),
    response: z.strictObject({ approvedRemoval: z.string() }),
  }),
  "admin.getConfig": route({
    method: "GET", path: "/api/admin/config", surface: "admin",
    response: z.strictObject({ head: ConfigurationRevision.optional(), revisions: z.int(), districtPolicy: PolicySettings }),
  }),
  "admin.planConfig": route({ method: "POST", path: "/api/admin/config/plan", surface: "admin", body: ConfigDocumentInput, response: ConfigPlanBody }),
  "admin.applyConfig": route({
    method: "POST", path: "/api/admin/config/apply", surface: "admin",
    body: ConfigDocumentInput.extend({
      /** The head the plan was made against; the apply is refused if another revision landed since. */
      expectedHeadRevisionId: ConfigRevisionId.optional(),
      /** That the administrator reviewed the approvals the plan requires. */
      acknowledgeApprovals: z.boolean().default(false),
    }),
    response: ConfigurationRevision,
  }),
  "admin.aiUsage": route({ method: "GET", path: "/api/admin/ai/usage", surface: "admin", response: declared<AiUsageBody>() }),
  "admin.aiFunding": route({ method: "GET", path: "/api/admin/ai/funding", surface: "admin", response: AiFundingBody }),
  "admin.aiCostSummary": route({ method: "GET", path: "/api/admin/ai/cost-summary", surface: "admin", response: declared<AiCostSummary>() }),
  "admin.aiProjection": route({ method: "GET", path: "/api/admin/ai/projection", surface: "admin", response: declared<AiProjectionBody>() }),
  "admin.updateFundingPools": route({
    method: "POST", path: "/api/admin/ai/funding", surface: "admin",
    body: z.strictObject({
      /** The pools to change. A pool not listed keeps its allocation. */
      allocations: z.array(z.strictObject({
        poolId: FundingPoolId,
        monthlyAllocationCents: z.int().nonnegative().max(MAX_POOL_ALLOCATION_CENTS),
      })).min(1).max(100),
      /** The revision the administrator reviewed; the change is refused if another landed since. */
      expectedRevisionId: z.string().optional(),
    }),
    response: AiFundingBody.extend({
      /** Whether a new revision was recorded; false when nothing changed. */
      changed: z.boolean(),
      /** Advisories the change was accepted with, such as a safety reserve below its recommendation. */
      warnings: z.array(z.string()),
    }),
  }),
  "admin.termRollover": route({
    method: "GET", path: "/api/admin/terms/:termId/rollover", surface: "admin",
    params: params({ termId: TermId }), response: declared<TermRolloverPreview>(),
  }),
  "admin.closeTerm": route({
    method: "POST", path: "/api/admin/terms/:termId/close", surface: "admin",
    params: params({ termId: TermId }), body: NoBody,
    response: z.strictObject({ retained: z.int(), grantsRevoked: z.int(), fundingCancellations: z.int() }),
  }),

  // Course authoring (SCHO-186). Kept in one block, apart from the routes above.
  "student.listModules": route({
    method: "GET", path: "/api/student/offerings/:offeringId/modules", surface: "student",
    params: params({ offeringId: OfferingId }), response: CourseOutlineBody,
  }),
  "teacher.listModules": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/modules", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: CourseOutlineBody,
  }),
  "teacher.createModule": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/modules", surface: "teacher", status: 201,
    params: params({ offeringId: OfferingId }), body: z.strictObject({ title: ContentTitle }), response: CourseModule,
  }),
  "teacher.updateModule": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/modules/:moduleId", surface: "teacher",
    params: params({ offeringId: OfferingId, moduleId: CourseModuleId }), body: ModulePatch, response: CourseModule,
  }),
  "teacher.deleteModule": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/modules/:moduleId/delete", surface: "teacher",
    params: params({ offeringId: OfferingId, moduleId: CourseModuleId }), body: NoBody, response: z.strictObject({ deleted: z.literal(true) }),
  }),
  "teacher.reorderModules": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/module-order", surface: "teacher",
    params: params({ offeringId: OfferingId }), body: z.strictObject({ moduleIds: z.array(CourseModuleId).max(100) }), response: CourseOutline,
  }),
  "teacher.addPage": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/modules/:moduleId/pages", surface: "teacher", status: 201,
    params: params({ offeringId: OfferingId, moduleId: CourseModuleId }), body: NewPage,
    response: z.strictObject({ page: CoursePage, item: ModuleItem }),
  }),
  "teacher.updatePage": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/pages/:pageId", surface: "teacher",
    params: params({ offeringId: OfferingId, pageId: CoursePageId }), body: PagePatch, response: CoursePage,
  }),
  "teacher.placeActivity": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/modules/:moduleId/activities", surface: "teacher", status: 201,
    params: params({ offeringId: OfferingId, moduleId: CourseModuleId }), body: z.strictObject({ activityId: ActivityId }), response: ModuleItem,
  }),
  "teacher.removeModuleItem": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/modules/:moduleId/items/:itemId/remove", surface: "teacher",
    params: params({ offeringId: OfferingId, moduleId: CourseModuleId, itemId: ModuleItemId }), body: NoBody,
    response: z.strictObject({ removed: z.literal(true) }),
  }),
  "teacher.reorderModuleItems": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/modules/:moduleId/item-order", surface: "teacher",
    params: params({ offeringId: OfferingId, moduleId: CourseModuleId }), body: z.strictObject({ itemIds: z.array(ModuleItemId).max(100) }),
    response: CourseModule,
  }),
  "teacher.previewCartridge": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/cartridge/preview", surface: "teacher",
    params: params({ offeringId: OfferingId }), body: CartridgeUploadInput, response: CartridgePreviewBody,
  }),
  "teacher.importCartridge": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/cartridge/import", surface: "teacher", status: 201,
    params: params({ offeringId: OfferingId }),
    body: CartridgeUploadInput.extend({
      /** The digest the preview reported; the import is refused if the package is not the one previewed. */
      packageDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    }),
    response: z.strictObject({
      modules: z.array(CourseModule),
      /** The discussion topics opened in the imported modules (SCHO-190). */
      topics: z.array(DiscussionTopic).optional(),
      /** The draft quizzes added to the imported modules, from their QTI assessments (SCHO-191). */
      quizzes: z.array(Quiz).optional(),
      preview: CartridgePreviewBody,
    }),
  }),
  "teacher.exportCartridge": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/cartridge/export", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: CartridgeExportBody,
  }),
  "admin.authoring": route({ method: "GET", path: "/api/admin/authoring", surface: "admin", response: AuthoringDirectoryBody }),
  "admin.createSchool": route({ operation: "create_school", method: "POST", path: "/api/admin/schools", surface: "admin", status: 201, body: NewSchool, response: School }),
  "admin.updateSchool": route({
    operation: "update_school", method: "POST", path: "/api/admin/schools/:schoolId", surface: "admin", params: params({ schoolId: SchoolId }), body: SchoolPatch, response: School,
  }),
  "admin.createTerm": route({ operation: "create_term", method: "POST", path: "/api/admin/terms", surface: "admin", status: 201, body: NewTerm, response: AcademicTerm }),
  "admin.updateTerm": route({
    operation: "update_term", method: "POST", path: "/api/admin/terms/:termId", surface: "admin", params: params({ termId: TermId }), body: TermPatch, response: AcademicTerm,
  }),
  "admin.transitionTerm": route({
    operation: "transition_term", method: "POST", path: "/api/admin/terms/:termId/transition", surface: "admin",
    params: params({ termId: TermId }), body: z.strictObject({ to: TermState }), response: AcademicTerm,
  }),
  "admin.createCourse": route({ operation: "create_course", method: "POST", path: "/api/admin/courses", surface: "admin", status: 201, body: NewCourse, response: CatalogCourse }),
  "admin.updateCourse": route({
    operation: "update_course", method: "POST", path: "/api/admin/courses/:courseId", surface: "admin", params: params({ courseId: CourseId }), body: CoursePatch, response: CatalogCourse,
  }),
  "admin.archiveCourse": route({
    operation: "set_course_archived", method: "POST", path: "/api/admin/courses/:courseId/archived", surface: "admin",
    params: params({ courseId: CourseId }), body: z.strictObject({ archived: z.boolean() }), response: CatalogCourse,
  }),
  "admin.createOffering": route({ operation: "create_offering", method: "POST", path: "/api/admin/offerings", surface: "admin", status: 201, body: NewOffering, response: CourseOffering }),
  "admin.updateOffering": route({
    operation: "update_offering", method: "POST", path: "/api/admin/offerings/:offeringId", surface: "admin",
    params: params({ offeringId: OfferingId }), body: OfferingPatch, response: CourseOffering,
  }),
  "admin.archiveOffering": route({
    operation: "set_offering_archived", method: "POST", path: "/api/admin/offerings/:offeringId/archived", surface: "admin",
    params: params({ offeringId: OfferingId }), body: z.strictObject({ archived: z.boolean() }), response: CourseOffering,
  }),
  "admin.offeringRoster": route({
    method: "GET", path: "/api/admin/offerings/:offeringId/roster", surface: "admin",
    params: params({ offeringId: OfferingId }), response: z.array(RosterEntryBody),
  }),
  "admin.enroll": route({
    operation: "create_enrollment", method: "POST", path: "/api/admin/offerings/:offeringId/enrollments", surface: "admin", status: 201,
    params: params({ offeringId: OfferingId }), body: NewEnrollment.omit({ offeringId: true }), response: Enrollment,
  }),
  "admin.unenroll": route({
    method: "POST", path: "/api/admin/enrollments/:enrollmentId/deactivate", surface: "admin",
    params: params({ enrollmentId: EnrollmentId }), body: NoBody,
    response: z.strictObject({ enrollment: Enrollment, grantsRevoked: z.int().nonnegative() }),
  }),
  "admin.createPrincipal": route({
    method: "POST", path: "/api/admin/principals", surface: "admin", status: 201, body: NewPrincipal, response: AuthoringPrincipalBody,
  }),
  // Managing people (SCHO-212). Each returns the person as the authoring screens list them.
  "admin.updatePrincipal": route({
    method: "POST", path: "/api/admin/principals/:principalId", surface: "admin",
    params: params({ principalId: PrincipalId }), body: PrincipalPatch, response: AuthoringPrincipalBody,
  }),
  "admin.setPrincipalStatus": route({
    method: "POST", path: "/api/admin/principals/:principalId/status", surface: "admin",
    params: params({ principalId: PrincipalId }), body: z.strictObject({ status: PrincipalStatus }),
    response: z.strictObject({ principal: AuthoringPrincipalBody, grantsRevoked: z.int().nonnegative() }),
  }),
  "admin.grantDistrictAdmin": route({
    method: "POST", path: "/api/admin/principals/:principalId/district-admin", surface: "admin",
    params: params({ principalId: PrincipalId }), body: NoBody, response: AuthoringPrincipalBody,
  }),
  "admin.revokeDistrictAdmin": route({
    method: "POST", path: "/api/admin/principals/:principalId/district-admin/revoke", surface: "admin",
    params: params({ principalId: PrincipalId }), body: NoBody, response: AuthoringPrincipalBody,
  }),
  /**
   * Renames the district (SCHO-344): the name the LMS, the family and admin screens, the school
   * manifest the phone app reads, and the calendar feed show. District administrators only; the
   * policy decision is audited. Answers the district as it now stands.
   */
  "admin.renameDistrict": route({ method: "POST", path: "/api/admin/district", surface: "admin", body: DistrictRename, response: District }),
  /**
   * Product analytics as a district administrator sees it (SCHO-350): whether this deployment names
   * an analytics service, whether it is on, and who last turned it on or off, when.
   */
  "admin.productAnalytics": route({ method: "GET", path: "/api/admin/district/product-analytics", surface: "admin", response: ProductAnalyticsAdminBody }),
  /**
   * Turns product analytics on or off (SCHO-350). District administrators only; the policy
   * decision is audited. Turning it on where the deployment names no analytics service is a
   * `conflict`; turning it off always works.
   */
  "admin.setProductAnalytics": route({
    method: "POST", path: "/api/admin/district/product-analytics", surface: "admin", body: ProductAnalyticsChange, response: ProductAnalyticsAdminBody,
  }),
  /**
   * The whole district as one streamed ZIP (SCHO-364, streamed since SCHO-367), for a district that
   * keeps its own copy or leaves EducateOS: the directory, course workspaces, course artifacts and
   * every revision a student submitted, with their held content, assignments, submissions, feedback
   * and grades, each class's modules, discussions, quizzes, gradebook, announcements and weekly
   * notes, guardian relationships, configuration revisions, the Content Studio, activities, rubric
   * releases, the course library and marketplace packs, as JSON. Personal workspaces are not in it.
   * District administrators only, as people; the policy decision (`admin.district.export`) is
   * audited. The path moved from `/api/admin/district/export`, whose base64-in-JSON answer it
   * replaces, so an old caller is told 404 rather than handed a ZIP it reads as JSON.
   */
  "admin.exportDistrict": route({ method: "GET", path: "/api/admin/district/export.zip", surface: "admin", download: "application/zip", response: FileDownload }),
  /**
   * Revokes a Comprehensive Learner Record the district issued (ADR-0009): sets its bit on the
   * district's published status list, so it and the achievements nested in it stop verifying.
   * District administrators only; the decision and the revocation are audited by the credential's
   * ID alone, never anything about the learner. `unavailable` when no issuer is configured.
   */
  "admin.revokeClr": route({ method: "POST", path: "/api/admin/credentials/revoke", surface: "admin", body: ClrCredentialRef, response: ClrRevocationBody }),
  /**
   * The directory as a OneRoster 1.1 bulk CSV export for Apple School Manager: one ZIP, named
   * `oneroster-apple-school-manager.zip`, of `manifest.csv`, `orgs.csv`, `academicSessions.csv`,
   * `courses.csv`, `classes.csv`, `users.csv` and `enrollments.csv` at its root
   * (`oneroster.directoryToOneRoster`), for a school with no SIS to upload to ASM over SFTP. It
   * names every active student and staff member, so it is decided exactly as the district export
   * is: `export` on the district as a `restricted` resource, which only `admin.district.export`
   * allows, to a district administrator over HTTP, and audited. It is never an agent or MCP tool.
   */
  "admin.exportProductRoster": route({
    method: "GET", path: "/api/admin/roster-export/:product/offerings/:offeringId", surface: "admin",
    params: params({ product: z.enum(["classcheck", "playtrek"]), offeringId: OfferingId }),
    download: "application/zip", response: FileDownload,
  }),
  "admin.exportOneRoster": route({ method: "GET", path: "/api/admin/roster-export/oneroster", surface: "admin", download: "application/zip", response: FileDownload }),
  /**
   * What `admin.exportOneRoster` would hold, without its rows: how many records of each kind, and
   * what ASM may refuse or an administrator should fix first, such as a person with no email
   * address. Decided as the export is.
   */
  "admin.oneRosterExportSummary": route({
    method: "GET", path: "/api/admin/roster-export/oneroster/summary", surface: "admin",
    response: declared<Pick<oneroster.OneRosterExport, "version" | "counts" | "warnings">>(),
  }),
  // Guardians (ADR-0012, SCHO-188). Guardian routes are read-only; every read is decided by the
  // policy engine with the guardian as subject, and built from the child's own view.
  "guardian.listChildren": route({ method: "GET", path: "/api/guardian/children", surface: "guardian", response: z.array(GuardianChildBody) }),
  "guardian.childOfferings": route({
    method: "GET", path: "/api/guardian/children/:studentId/offerings", surface: "guardian",
    params: params({ studentId: PrincipalId }), response: z.array(GuardianOfferingBody),
  }),
  "guardian.childCourse": route({
    method: "GET", path: "/api/guardian/children/:studentId/offerings/:offeringId", surface: "guardian",
    params: params({ studentId: PrincipalId, offeringId: OfferingId }), response: GuardianCourseBody,
  }),
  /**
   * A minor child's Comprehensive Learner Record, which their guardian requests and holds (ADR-0009):
   * only through a guardian relationship in force that records the child as a minor (`consent:
   * not-required`), and only with the achievements of classes whose official grades that
   * relationship lets the guardian read, each decided and audited by the policy engine. It holds
   * none of the child's work. `unavailable` when the district has configured no issuer.
   */
  "guardian.childClr": route({
    method: "POST", path: "/api/guardian/children/:studentId/clr", surface: "guardian", status: 201,
    params: params({ studentId: PrincipalId }), body: ClrRequestBody, response: StudentClrBody,
  }),
  "onboarding.previewGuardianInvitation": route({
    method: "POST", path: "/api/onboarding/guardian-invitations/preview", surface: "onboarding",
    body: z.strictObject({ token: z.string().min(1).max(100) }),
    response: z.strictObject({ studentDisplayName: z.string(), schoolName: z.string() }),
  }),
  "onboarding.redeemGuardianInvitation": route({
    method: "POST", path: "/api/onboarding/guardian-invitations/redeem", surface: "onboarding",
    body: z.strictObject({ token: z.string().min(1).max(100) }),
    response: z.strictObject({ outcome: GuardianInvitationRedemption.shape.outcome }),
  }),
  // Home learning (ADR-0016): a family adult manages their family and their children's practice.
  // Every family route is refused while a child session is on the browser.
  /** Whether this installation offers home learning, and how a newcomer joins: asked before they are anyone's principal. */
  "onboarding.community": route({
    method: "GET", path: "/api/onboarding/community", surface: "onboarding",
    response: z.strictObject({
      homeLearning: z.boolean(),
      signup: z.enum(["open", "approval", "invite-only"]).nullable(),
      /** The family notice a newcomer reads before joining, where home learning is offered (ADR-0016). */
      notice: z.strictObject({ version: z.string(), title: z.string(), paragraphs: z.array(z.string()) }).nullable(),
    }),
  }),
  "onboarding.joinCommunity": route({
    method: "POST", path: "/api/onboarding/community/join", surface: "onboarding",
    body: z.strictObject({ displayName: DisplayName }),
    response: z.strictObject({ outcome: z.enum(["joined", "awaiting-approval"]) }),
  }),
  "family.home": route({ method: "GET", path: "/api/family/home", surface: "family", response: declared<HomeView>() }),
  "family.create": route({ method: "POST", path: "/api/family/create", surface: "family", status: 201, body: CreateFamilyInput, response: declared<FamilyView>() }),
  "family.rename": route({ method: "POST", path: "/api/family/rename", surface: "family", body: z.strictObject({ name: DisplayName }), response: declared<FamilyView>() }),
  "family.changePin": route({ method: "POST", path: "/api/family/pin", surface: "family", body: z.strictObject({ pin: Pin }), response: declared<FamilyView>() }),
  "family.delete": route({ method: "POST", path: "/api/family/delete", surface: "family", body: z.strictObject({ confirm: z.literal("delete") }), response: z.strictObject({ deleted: z.literal(true) }) }),
  "family.export": route({ method: "GET", path: "/api/family/export", surface: "family", response: declared<FamilyExport>() }),
  "family.addLearner": route({ method: "POST", path: "/api/family/learners", surface: "family", status: 201, body: AddLearnerInput, response: declared<Learner>() }),
  "family.updateLearner": route({
    method: "POST", path: "/api/family/learners/:learnerId", surface: "family",
    params: params({ learnerId: LearnerId }), body: UpdateLearnerInput, response: declared<Learner>(),
  }),
  "family.removeLearner": route({
    method: "POST", path: "/api/family/learners/:learnerId/remove", surface: "family",
    params: params({ learnerId: LearnerId }), body: NoBody, response: z.strictObject({ removed: z.literal(true) }),
  }),
  "family.library": route({ method: "GET", path: "/api/family/library", surface: "family", response: declared<LibraryView>() }),
  "family.previewActivity": route({
    method: "GET", path: "/api/family/library/:pack/:version/:activity", surface: "family",
    params: params({ pack: PackId, version: z.string().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/), activity: ActivityKey }), response: declared<HomeActivity>(),
  }),
  "family.today": route({ method: "GET", path: "/api/family/today", surface: "family", response: declared<TodayLearner[]>() }),
  "family.queueAdd": route({
    method: "POST", path: "/api/family/learners/:learnerId/queue", surface: "family",
    params: params({ learnerId: LearnerId }), body: QueueAddInput, response: declared<QueueEntryView[]>(),
  }),
  "family.queueChange": route({
    method: "POST", path: "/api/family/learners/:learnerId/queue/:entryId", surface: "family",
    params: params({ learnerId: LearnerId, entryId: QueueEntryId }), body: QueueChangeInput, response: declared<QueueEntryView[]>(),
  }),
  "family.queueRemove": route({
    method: "POST", path: "/api/family/learners/:learnerId/queue/:entryId/remove", surface: "family",
    params: params({ learnerId: LearnerId, entryId: QueueEntryId }), body: NoBody, response: declared<QueueEntryView[]>(),
  }),
  "family.progress": route({
    method: "GET", path: "/api/family/learners/:learnerId/progress", surface: "family",
    params: params({ learnerId: LearnerId }), response: declared<ProgressView>(),
  }),
  "family.session": route({
    method: "GET", path: "/api/family/learners/:learnerId/sessions/:sessionId", surface: "family",
    params: params({ learnerId: LearnerId, sessionId: PracticeSessionId }), response: declared<SessionDetail>(),
  }),
  "family.correct": route({
    method: "POST", path: "/api/family/learners/:learnerId/sessions/:sessionId/corrections", surface: "family",
    params: params({ learnerId: LearnerId, sessionId: PracticeSessionId }), body: CorrectionInput, response: declared<SessionDetail>(),
  }),
  "family.shelfAdd": route({ method: "POST", path: "/api/family/shelf", surface: "family", status: 201, body: ShelfAddInput, response: declared<ShelfItem>() }),
  "family.shelfRemove": route({
    method: "POST", path: "/api/family/shelf/:itemId/remove", surface: "family",
    params: params({ itemId: ShelfItemId }), body: NoBody, response: z.strictObject({ removed: z.literal(true) }),
  }),
  /** Hands this browser to a child: sets the child-session cookie, after which only learner routes answer. */
  "family.startChildSession": route({
    method: "POST", path: "/api/family/learners/:learnerId/child-session", surface: "family", cookie: "child-session",
    params: params({ learnerId: LearnerId }), body: NoBody, response: z.strictObject({ learnerId: LearnerId, displayName: z.string() }),
  }),
  /** Invites another grown-up: a single-use link, valid for a week, whose token is in its fragment. */
  "family.inviteAdult": route({
    method: "POST", path: "/api/family/adults/invitations", surface: "family", status: 201, body: NoBody,
    response: z.strictObject({ id: z.string(), expiresAt: z.string(), link: z.url() }),
  }),
  "family.revokeInvitation": route({
    method: "POST", path: "/api/family/adults/invitations/:invitationId/revoke", surface: "family",
    params: params({ invitationId: AdultInvitationId }), body: NoBody, response: declared<FamilyView>(),
  }),
  /** Joins the family an invitation names, as a guardian with no family yet. */
  "family.acceptInvitation": route({
    method: "POST", path: "/api/family/join", surface: "family",
    body: z.strictObject({ token: z.string().min(1).max(200), acceptNotice: NoticeAcceptance }), response: declared<FamilyView>(),
  }),
  /** Records that the caller accepted the current family notice. */
  "family.acceptNotice": route({
    method: "POST", path: "/api/family/notice/accept", surface: "family",
    body: z.strictObject({ version: NoticeAcceptance }), response: declared<HomeView>(),
  }),
  /** Dismisses, for the caller, the news of grown-ups who joined the family. */
  "family.acknowledgeNewAdults": route({
    method: "POST", path: "/api/family/adults/news/dismiss", surface: "family", body: NoBody, response: declared<FamilyView>(),
  }),
  /** Turns the practice screen's reading aloud on or off for the whole family. */
  "family.readAloud": route({
    method: "POST", path: "/api/family/read-aloud", surface: "family",
    body: z.strictObject({ on: z.boolean() }), response: declared<FamilyView>(),
  }),
  /**
   * Deletes the caller's account: they leave their family (or, as its last grown-up, delete it), and
   * their sign-in is removed from the installation. Signing in again starts over as a newcomer.
   */
  "family.deleteAccount": route({
    method: "POST", path: "/api/family/account/delete", surface: "family",
    body: z.strictObject({ confirm: z.literal("delete") }), response: z.strictObject({ deleted: z.literal(true), familyDeleted: z.boolean() }),
  }),
  /** Removes a grown-up from the family: oneself (leaving) or another. Never the last one. */
  "family.removeAdult": route({
    method: "POST", path: "/api/family/adults/:principalId/remove", surface: "family",
    params: params({ principalId: PrincipalId }), body: NoBody, response: declared<HomeView>(),
  }),
  /** Ends every child session of the family, from a device that isn't in one (a forgotten or locked PIN). */
  "family.endChildSessions": route({ method: "POST", path: "/api/family/child-sessions/end", surface: "family", body: NoBody, response: z.strictObject({ ended: z.int() }) }),
  // A child's practice, inside a child session.
  "learner.session": route({
    method: "GET", path: "/api/learner/session", surface: "learner",
    response: z.discriminatedUnion("active", [
      z.strictObject({ active: z.literal(false) }),
      z.strictObject({ active: z.literal(true), learnerId: LearnerId, displayName: z.string(), avatar: z.string() }),
    ]),
  }),
  "learner.home": route({ method: "GET", path: "/api/learner/home", surface: "learner", response: declared<PracticeHome>() }),
  "learner.start": route({
    method: "POST", path: "/api/learner/queue/:entryId/start", surface: "learner",
    params: params({ entryId: QueueEntryId }), body: NoBody, response: declared<PracticeView>(),
  }),
  "learner.save": route({
    method: "POST", path: "/api/learner/sessions/:sessionId/responses", surface: "learner",
    params: params({ sessionId: PracticeSessionId }), body: ResponseInput, response: declared<{ response: ScoredResponse; completed: boolean }>(),
  }),
  /** Ends this browser's child session with the family PIN and clears its cookie. */
  "learner.exit": route({ method: "POST", path: "/api/learner/exit", surface: "learner", cookie: "child-session", body: z.strictObject({ pin: z.string().max(16) }), response: z.strictObject({ ended: z.literal(true) }) }),
  /** Community sign-ups awaiting an administrator (ADR-0016): approve or reject each as an identity request. */
  "admin.familySignups": route({
    method: "GET", path: "/api/admin/family-signups", surface: "admin",
    response: z.array(z.strictObject({ requestId: IdentityRequestId, displayName: z.string(), signIn: z.strictObject({ issuer: z.string(), subject: z.string() }), requestedAt: z.string() })),
  }),
  "admin.guardianStudents": route({
    method: "GET", path: "/api/admin/guardians/students", surface: "admin",
    response: z.array(z.strictObject({ principalId: PrincipalId, displayName: z.string(), status: PrincipalStatus })),
  }),
  "admin.studentGuardians": route({
    method: "GET", path: "/api/admin/students/:studentId/guardians", surface: "admin",
    params: params({ studentId: PrincipalId }), response: StudentGuardiansBody,
  }),
  "admin.inviteGuardian": route({
    method: "POST", path: "/api/admin/students/:studentId/guardians/invitations", surface: "admin", status: 201,
    params: params({ studentId: PrincipalId }), body: NewGuardianInvitation.omit({ studentPrincipalId: true }),
    response: z.strictObject({
      invitation: GuardianInvitationBody,
      relationship: GuardianRelationship,
      /** The single-use link to hand the guardian. It is shown once and never stored. */
      invitationUrl: z.string(),
      /**
       * How the link reaches the guardian: `share-link`, the administrator hands it over. Email
       * delivery (L5) will add a value.
       */
      delivery: z.literal("share-link"),
    }),
  }),
  "admin.confirmGuardian": route({
    method: "POST", path: "/api/admin/guardian-relationships/:relationshipId/confirm", surface: "admin",
    params: params({ relationshipId: GuardianRelationshipId }), body: NoBody, response: GuardianRelationship,
  }),
  "admin.updateGuardianScope": route({
    method: "POST", path: "/api/admin/guardian-relationships/:relationshipId/scope", surface: "admin",
    params: params({ relationshipId: GuardianRelationshipId }), body: GuardianRelationshipScope, response: GuardianRelationship,
  }),
  "admin.suspendGuardian": route({
    method: "POST", path: "/api/admin/guardian-relationships/:relationshipId/suspend", surface: "admin",
    params: params({ relationshipId: GuardianRelationshipId }), body: z.strictObject({ reason: OpaqueCode }), response: GuardianRelationship,
  }),
  "admin.resumeGuardian": route({
    method: "POST", path: "/api/admin/guardian-relationships/:relationshipId/resume", surface: "admin",
    params: params({ relationshipId: GuardianRelationshipId }), body: NoBody, response: GuardianRelationship,
  }),
  "admin.revokeGuardian": route({
    method: "POST", path: "/api/admin/guardian-relationships/:relationshipId/revoke", surface: "admin",
    params: params({ relationshipId: GuardianRelationshipId }), body: NoBody, response: GuardianRelationship,
  }),
  "admin.approveIdentityRequest": route({
    method: "POST", path: "/api/admin/identity-requests/:requestId/approve", surface: "admin",
    params: params({ requestId: IdentityRequestId }), body: NoBody,
    response: z.strictObject({ requestId: IdentityRequestId, status: z.enum(["approved", "rejected"]) }),
  }),
  "admin.rejectIdentityRequest": route({
    method: "POST", path: "/api/admin/identity-requests/:requestId/reject", surface: "admin",
    params: params({ requestId: IdentityRequestId }), body: NoBody,
    response: z.strictObject({ requestId: IdentityRequestId, status: z.enum(["approved", "rejected"]) }),
  }),
  // End guardians.

  // Gradebook (SCHO-187). Kept in one block, apart from the routes above.
  "teacher.gradebook": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/gradebook", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: GradebookView,
  }),
  "teacher.updateGradebookSettings": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/gradebook/settings", surface: "teacher",
    params: params({ offeringId: OfferingId }), body: GradebookSettingsInput, response: GradebookView,
  }),
  "teacher.setGradeMarker": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/gradebook/markers", surface: "teacher",
    params: params({ offeringId: OfferingId }), body: GradeMarkerInput, response: GradebookRow,
  }),
  /** The grid as CSV text, in a JSON envelope like every other route. */
  "teacher.exportGradebookCsv": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/gradebook/export", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: GradebookCsvExport,
  }),
  "student.gradeSummary": route({
    method: "GET", path: "/api/student/offerings/:offeringId/grade-summary", surface: "student",
    params: params({ offeringId: OfferingId }), response: StudentGradeSummary,
  }),

  // From Google Classroom (SCHO-403): grades read live from Classroom, never stored or written.
  /** The student's own returned Classroom grades in a class; `not-connected` where there is no Classroom. */
  "student.classroomGrades": route({
    method: "GET", path: "/api/student/offerings/:offeringId/classroom-grades", surface: "student",
    params: params({ offeringId: OfferingId }), response: StudentClassroomGrades,
  }),
  /** The class's Classroom grades, for those who may read its gradebook; `not-connected` where there is no Classroom. */
  "teacher.classroomGrades": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/classroom-grades", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: TeacherClassroomGrades,
  }),

  // Communication (SCHO-189). Kept in one block, apart from the routes above.
  "student.announcements": route({
    method: "GET", path: "/api/student/announcements", surface: "student", response: z.array(AnnouncementBody),
  }),
  "student.courseAnnouncements": route({
    method: "GET", path: "/api/student/offerings/:offeringId/announcements", surface: "student",
    params: params({ offeringId: OfferingId }), response: z.array(AnnouncementBody),
  }),
  "teacher.listAnnouncements": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/announcements", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: z.array(AnnouncementBody),
  }),
  "teacher.createAnnouncement": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/announcements", surface: "teacher", status: 201,
    params: params({ offeringId: OfferingId }), body: AnnouncementInput, response: AnnouncementBody,
  }),
  "teacher.updateAnnouncement": route({
    method: "POST", path: "/api/teacher/announcements/:announcementId", surface: "teacher",
    params: params({ announcementId: AnnouncementId }), body: AnnouncementPatchInput, response: AnnouncementBody,
  }),
  "teacher.deleteAnnouncement": route({
    method: "POST", path: "/api/teacher/announcements/:announcementId/delete", surface: "teacher",
    params: params({ announcementId: AnnouncementId }), body: NoBody, response: z.strictObject({ deleted: z.literal(true) }),
  }),
  "teacher.weeklyNote": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/weekly-note", surface: "teacher",
    params: params({ offeringId: OfferingId }),
    /** Defaults to the week the next family digest covers. */
    query: z.strictObject({ week: IsoWeek.optional() }),
    response: WeeklyNoteBody,
  }),
  "teacher.setWeeklyNote": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/weekly-note", surface: "teacher",
    params: params({ offeringId: OfferingId }),
    /** Empty text removes the note. `week` defaults to the week the next family digest covers. */
    body: z.strictObject({ week: IsoWeek.optional(), text: z.string().max(2_000) }),
    response: WeeklyNoteBody,
  }),
  // Delegations (SCHO-175). A staff member lets a registered client act for them within a ceiling;
  // the list is their own, or the district's for a district admin.
  "teacher.listDelegations": route({ method: "GET", path: "/api/teacher/delegations", surface: "teacher", response: z.array(Delegation) }),
  "teacher.issueDelegation": route({
    method: "POST", path: "/api/teacher/delegations", surface: "teacher", status: 201, body: NewDelegation, response: Delegation,
  }),
  "teacher.revokeDelegation": route({
    method: "POST", path: "/api/teacher/delegations/:delegationId/revoke", surface: "teacher",
    params: params({ delegationId: DelegationId }), body: NoBody, response: Delegation,
  }),
  // MCP management, scoped personal bearer tokens, and human tool-approval queue.
  "teacher.mcpOverview": route({
    method: "GET", path: "/api/teacher/mcp", surface: "teacher", response: McpOverviewBody,
  }),
  "admin.mcpOverview": route({
    method: "GET", path: "/api/admin/mcp", surface: "admin", response: McpOverviewBody,
  }),
  "teacher.createMcpToken": route({
    method: "POST", path: "/api/teacher/mcp/tokens", surface: "teacher", status: 201,
    body: CreateMcpTokenInput, response: CreatedMcpTokenBody,
  }),
  "teacher.revokeMcpToken": route({
    method: "POST", path: "/api/teacher/mcp/tokens/:tokenId/revoke", surface: "teacher",
    params: params({ tokenId: McpBearerTokenId }), body: NoBody, response: McpBearerTokenView,
  }),
  // Attest agent mandate revocation (ADR-0017). Only a digest, who and when are stored.
  "teacher.revokeAgentMandate": route({
    method: "POST", path: "/api/teacher/mcp/mandates/revoke", surface: "teacher",
    /** The mandate itself, as sent in `_meta["attest.mandates"]`: its subject must be the caller. */
    body: z.strictObject({ mandate: AgentMandateJws }), response: AgentMandateRevocation,
  }),
  "admin.revokeAgentMandate": route({
    method: "POST", path: "/api/admin/mcp/mandates/revoke", surface: "admin",
    /** A district admin names the mandate by its payload digest, or shows the mandate itself. */
    body: z.union([z.strictObject({ digest: AgentMandateDigest }), z.strictObject({ mandate: AgentMandateJws })]),
    response: AgentMandateRevocation,
  }),
  "admin.agentMandateRevocations": route({
    method: "GET", path: "/api/admin/mcp/mandates/revocations", surface: "admin", response: z.array(AgentMandateRevocation),
  }),
  "teacher.listToolApprovals": route({
    method: "GET", path: "/api/teacher/tool-approvals", surface: "teacher", response: ToolApprovalListBody,
  }),
  "teacher.approveToolAction": route({
    method: "POST", path: "/api/teacher/tool-approvals/:approvalId/approve", surface: "teacher",
    params: params({ approvalId: ToolApprovalId }),
    body: z.strictObject({ digest: z.string().regex(/^[0-9a-f]{64}$/).optional() }),
    response: ToolApprovalDecisionBody,
  }),
  "teacher.declineToolAction": route({
    method: "POST", path: "/api/teacher/tool-approvals/:approvalId/decline", surface: "teacher",
    params: params({ approvalId: ToolApprovalId }),
    body: z.strictObject({ reason: DeclineReason }),
    response: ToolApprovalDecisionBody,
  }),
  "me.calendar": route({
    method: "GET", path: "/api/me/calendar", surface: "me",
    /** Defaults to the week before now through eight weeks after. */
    query: z.strictObject({ from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional() }),
    response: z.strictObject({ from: z.iso.datetime(), to: z.iso.datetime(), events: z.array(CalendarEventBody) }),
  }),
  "me.calendarFeed": route({ method: "GET", path: "/api/me/calendar-feed", surface: "me", response: CalendarFeedBody }),
  "me.rotateCalendarFeed": route({
    method: "POST", path: "/api/me/calendar-feed/rotate", surface: "me", body: NoBody,
    /** The token and its path, shown this once. Any earlier feed URL stops working. */
    response: z.strictObject({ token: z.string(), path: z.string(), createdAt: z.iso.datetime() }),
  }),
  "me.revokeCalendarFeed": route({
    method: "POST", path: "/api/me/calendar-feed/revoke", surface: "me", body: NoBody, response: CalendarFeedBody,
  }),
  "me.notifications": route({
    method: "GET", path: "/api/me/notifications", surface: "me",
    response: z.strictObject({ notifications: z.array(Notification), unread: z.int().nonnegative() }),
  }),
  "me.markNotificationsRead": route({
    method: "POST", path: "/api/me/notifications/read", surface: "me",
    body: z.strictObject({ ids: z.array(NotificationId).max(200).optional(), all: z.boolean().optional() })
      .refine((body) => body.all === true || (body.ids?.length ?? 0) > 0, "name notifications or set all"),
    response: z.strictObject({ unread: z.int().nonnegative() }),
  }),
  "me.preferences": route({ method: "GET", path: "/api/me/preferences", surface: "me", response: PreferencesBody }),
  "me.updatePreferences": route({
    method: "POST", path: "/api/me/preferences", surface: "me",
    body: z.strictObject({ email: EmailPreferences.partial() }).refine((body) => Object.keys(body.email).length > 0, "change at least one preference"),
    response: PreferencesBody,
  }),
  // Devices (SCHO-261): Your devices. Reachable from a phone too, as /api/m/me/devices.
  "me.devices": route({
    method: "GET", path: "/api/me/devices", surface: "me",
    /** The caller's devices, newest first, revoked ones included. */
    response: z.strictObject({ devices: z.array(DeviceBody) }),
  }),
  "me.revokeDevice": route({
    method: "POST", path: "/api/me/devices/:deviceId/revoke", surface: "me",
    params: params({ deviceId: DeviceId }), body: NoBody, response: DeviceBody,
  }),
  "me.revokeAllDevices": route({
    method: "POST", path: "/api/me/devices/revoke-all", surface: "me", body: NoBody,
    /** Sign out everywhere: how many active devices were signed out. */
    response: z.strictObject({ revoked: z.int().nonnegative() }),
  }),
  "admin.previewDigest": route({
    method: "GET", path: "/api/admin/guardians/:guardianPrincipalId/digest-preview", surface: "admin",
    params: params({ guardianPrincipalId: PrincipalId }), response: DigestPreviewBody,
  }),

  // Discussions (SCHO-190). Kept in one block, apart from the routes above.
  "student.listDiscussions": route({
    method: "GET", path: "/api/student/offerings/:offeringId/discussions", surface: "student",
    params: params({ offeringId: OfferingId }), response: TopicListing,
  }),
  "student.discussionThread": route({
    method: "GET", path: "/api/student/offerings/:offeringId/discussions/:topicId", surface: "student",
    params: params({ offeringId: OfferingId, topicId: DiscussionTopicId }), response: StudentThreadBody,
  }),
  "student.createPost": route({
    method: "POST", path: "/api/student/offerings/:offeringId/discussions/:topicId/posts", surface: "student", status: 201,
    params: params({ offeringId: OfferingId, topicId: DiscussionTopicId }), body: NewPost, response: StudentPostView,
  }),
  "student.editPost": route({
    method: "POST", path: "/api/student/offerings/:offeringId/posts/:postId", surface: "student",
    params: params({ offeringId: OfferingId, postId: DiscussionPostId }), body: z.strictObject({ body: PostBody }), response: StudentPostView,
  }),
  "student.deletePost": route({
    method: "POST", path: "/api/student/offerings/:offeringId/posts/:postId/delete", surface: "student",
    params: params({ offeringId: OfferingId, postId: DiscussionPostId }), body: NoBody, response: z.strictObject({ deleted: z.literal(true) }),
  }),
  "student.reportPost": route({
    method: "POST", path: "/api/student/offerings/:offeringId/posts/:postId/report", surface: "student",
    params: params({ offeringId: OfferingId, postId: DiscussionPostId }), body: PostReport, response: z.strictObject({ reported: z.literal(true) }),
  }),
  "teacher.listDiscussions": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/discussions", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: TopicListing,
  }),
  "teacher.discussionThread": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/discussions/:topicId", surface: "teacher",
    params: params({ offeringId: OfferingId, topicId: DiscussionTopicId }), response: StaffThreadBody,
  }),
  "teacher.createTopic": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/discussions", surface: "teacher", status: 201,
    params: params({ offeringId: OfferingId }), body: NewTopic, response: DiscussionTopic,
  }),
  "teacher.updateTopic": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/discussions/:topicId", surface: "teacher",
    params: params({ offeringId: OfferingId, topicId: DiscussionTopicId }), body: TopicPatch, response: DiscussionTopic,
  }),
  "teacher.deleteTopic": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/discussions/:topicId/delete", surface: "teacher",
    params: params({ offeringId: OfferingId, topicId: DiscussionTopicId }), body: NoBody, response: z.strictObject({ deleted: z.literal(true) }),
  }),
  "teacher.createPost": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/discussions/:topicId/posts", surface: "teacher", status: 201,
    params: params({ offeringId: OfferingId, topicId: DiscussionTopicId }), body: NewPost, response: DiscussionPost,
  }),
  "teacher.editPost": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/posts/:postId", surface: "teacher",
    params: params({ offeringId: OfferingId, postId: DiscussionPostId }), body: z.strictObject({ body: PostBody }), response: DiscussionPost,
  }),
  "teacher.deletePost": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/posts/:postId/delete", surface: "teacher",
    params: params({ offeringId: OfferingId, postId: DiscussionPostId }), body: NoBody, response: z.strictObject({ deleted: z.literal(true) }),
  }),
  "teacher.moderatePost": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/posts/:postId/moderation", surface: "teacher",
    params: params({ offeringId: OfferingId, postId: DiscussionPostId }), body: z.strictObject({ decision: ModerationDecision }), response: DiscussionPost,
  }),
  "teacher.moderationQueue": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/discussion-moderation", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: ModerationQueueBody,
  }),
  "teacher.discussionSettings": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/discussion-settings", surface: "teacher",
    params: params({ offeringId: OfferingId }), body: DiscussionSettings, response: DiscussionSettings,
  }),
  "teacher.discussionParticipation": route({
    method: "GET", path: "/api/teacher/assignments/:assignmentId/discussion-posts/:principalId", surface: "teacher",
    params: params({ assignmentId: AssignmentId, principalId: PrincipalId }), response: DiscussionParticipationBody,
  }),

  // Quizzes (SCHO-191). Kept in one block, apart from the routes above.
  "student.listQuizzes": route({
    method: "GET", path: "/api/student/offerings/:offeringId/quizzes", surface: "student",
    params: params({ offeringId: OfferingId }), response: z.array(StudentQuizView),
  }),
  "student.getQuiz": route({
    method: "GET", path: "/api/student/offerings/:offeringId/quizzes/:quizId", surface: "student",
    params: params({ offeringId: OfferingId, quizId: QuizId }), response: StudentQuizView,
  }),
  "student.startQuizAttempt": route({
    method: "POST", path: "/api/student/offerings/:offeringId/quizzes/:quizId/attempts", surface: "student", status: 201,
    params: params({ offeringId: OfferingId, quizId: QuizId }), body: NoBody, response: StudentAttemptView,
  }),
  "student.quizAttempt": route({
    method: "GET", path: "/api/student/offerings/:offeringId/quiz-attempts/:attemptId", surface: "student",
    params: params({ offeringId: OfferingId, attemptId: QuizAttemptId }), response: StudentAttemptView,
  }),
  "student.saveQuizAnswers": route({
    method: "POST", path: "/api/student/offerings/:offeringId/quiz-attempts/:attemptId/answers", surface: "student",
    params: params({ offeringId: OfferingId, attemptId: QuizAttemptId }), body: QuizAnswersInput, response: QuizSaveBody,
  }),
  "student.submitQuizAttempt": route({
    method: "POST", path: "/api/student/offerings/:offeringId/quiz-attempts/:attemptId/submit", surface: "student",
    params: params({ offeringId: OfferingId, attemptId: QuizAttemptId }), body: QuizAnswersInput, response: StudentAttemptResult,
  }),
  "student.quizAttemptResult": route({
    method: "GET", path: "/api/student/offerings/:offeringId/quiz-attempts/:attemptId/result", surface: "student",
    params: params({ offeringId: OfferingId, attemptId: QuizAttemptId }), response: StudentAttemptResult,
  }),
  "teacher.listQuizzes": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/quizzes", surface: "teacher",
    params: params({ offeringId: OfferingId }), response: StaffQuizListingBody,
  }),
  "teacher.getQuiz": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/quizzes/:quizId", surface: "teacher",
    params: params({ offeringId: OfferingId, quizId: QuizId }), response: Quiz,
  }),
  "teacher.createQuiz": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/quizzes", surface: "teacher", status: 201,
    params: params({ offeringId: OfferingId }), body: NewQuiz, response: Quiz,
  }),
  "teacher.updateQuiz": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/quizzes/:quizId", surface: "teacher",
    params: params({ offeringId: OfferingId, quizId: QuizId }), body: QuizPatch, response: Quiz,
  }),
  "teacher.publishQuiz": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/quizzes/:quizId/publish", surface: "teacher",
    params: params({ offeringId: OfferingId, quizId: QuizId }), body: z.strictObject({ published: z.boolean() }), response: Quiz,
  }),
  "teacher.deleteQuiz": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/quizzes/:quizId/delete", surface: "teacher",
    params: params({ offeringId: OfferingId, quizId: QuizId }), body: NoBody, response: z.strictObject({ deleted: z.literal(true) }),
  }),
  "teacher.quizResults": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/quizzes/:quizId/results", surface: "teacher",
    params: params({ offeringId: OfferingId, quizId: QuizId }), response: QuizResultsBody,
  }),
  "teacher.releaseQuizScores": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/quizzes/:quizId/release", surface: "teacher",
    params: params({ offeringId: OfferingId, quizId: QuizId }), body: NoBody, response: ReleaseOutcome,
  }),
  // Extended time (SCHO-383): restricted, so only the class's staff and district administrators.
  "teacher.quizAccommodations": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/quizzes/:quizId/accommodations", surface: "teacher",
    params: params({ offeringId: OfferingId, quizId: QuizId }), response: QuizAccommodationsBody,
  }),
  "teacher.setQuizAccommodation": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/quizzes/:quizId/accommodations", surface: "teacher",
    params: params({ offeringId: OfferingId, quizId: QuizId }), body: AccommodationInput, response: QuizAccommodationsBody,
  }),
  "teacher.quizAttempt": route({
    method: "GET", path: "/api/teacher/offerings/:offeringId/quiz-attempts/:attemptId", surface: "teacher",
    params: params({ offeringId: OfferingId, attemptId: QuizAttemptId }), response: StaffAttemptBody,
  }),
  "teacher.gradeQuizItem": route({
    method: "POST", path: "/api/teacher/offerings/:offeringId/quiz-attempts/:attemptId/items/:itemId/grade", surface: "teacher",
    params: params({ offeringId: OfferingId, attemptId: QuizAttemptId, itemId: QuizItemId }), body: ItemGradeInput, response: StaffAttemptBody,
  }),

  // Operations (SCHO-263): district /admin → Operations, where a district administrator enrolls an
  // admin edition's ops key, chooses its scopes, removes it, and reads the district's ops audit log.
  // Kept in one block, apart from the routes above.
  "admin.opsKeys": route({
    method: "GET", path: "/api/admin/ops/keys", surface: "admin",
    response: z.strictObject({ keys: z.array(OpsKeyBody) }),
  }),
  "admin.enrollOpsKey": route({
    method: "POST", path: "/api/admin/ops/keys", surface: "admin", status: 201,
    body: EnrollOpsKeyInput, response: OpsKeyBody,
  }),
  "admin.setOpsKeyScopes": route({
    method: "POST", path: "/api/admin/ops/keys/:keyId/scopes", surface: "admin",
    params: params({ keyId: KeyId }), body: z.strictObject({ scopes: GrantedOpsScopes }), response: OpsKeyBody,
  }),
  "admin.removeOpsKey": route({
    method: "POST", path: "/api/admin/ops/keys/:keyId/remove", surface: "admin",
    params: params({ keyId: KeyId }), body: NoBody, response: OpsKeyBody,
  }),
  "admin.opsAudit": route({
    method: "GET", path: "/api/admin/ops/audit", surface: "admin",
    response: z.strictObject({ entries: z.array(OpsAuditBody) }),
  }),
  // Explain and simulate (SCHO-175): what the policy engine would decide for a principal of this
  // district, and why, without recording a decision or changing anything.
  "admin.simulatePolicy": route({
    method: "POST", path: "/api/admin/policy/simulate", surface: "admin",
    body: z.strictObject({
      /** The principal to decide for, in this district. */
      principalId: PrincipalId,
      action: Action,
      resource: ResourceRef,
      /** The surface the request would arrive through. */
      channel: RequestChannel,
      /** The state of the term the resource belongs to, when it belongs to one. */
      termState: TermState.optional(),
      /**
       * A delegation the principal would act under, as a client's verified session carries it. The
       * decision is bounded by it exactly as live, including its `delegation.*` refusals.
       */
      delegationId: DelegationId.optional(),
    }),
    response: z.strictObject({
      /** What the engine would decide. */
      verdict: z.enum(["allow", "deny", "approval-required"]),
      /** Why it would not simply allow. */
      reason: DecisionReason.optional(),
      /** The rule that would decide, or a `precheck.*` / `subject.*` / `scope.*` / `default.*` pseudo-rule. */
      ruleId: z.string(),
      /** The record the deciding rule would rely on, such as a guardian relationship. */
      grantId: z.string().optional(),
    }),
  }),
  // IT review (SCHO-376): what a district technology director reads before signing off, each a
  // district administrator's alone (`admin.district.audit-log`, `admin.district.sign-in`). Read-only.
  /** The safety decision log: the policy engine's decisions, newest first, filtered. */
  "admin.decisionLog": route({ method: "GET", path: "/api/admin/audit/decisions", surface: "admin", query: DecisionLogQuery, response: DecisionPageBody }),
  /**
   * The admin audit log: the changes administrators were allowed to make (an `admin.*` rule's
   * allowed writes and exports), newest first. It records each authorization, so a change that then
   * failed validation is listed too.
   */
  "admin.auditLog": route({ method: "GET", path: "/api/admin/audit/admin-actions", surface: "admin", query: AdminAuditLogQuery, response: DecisionPageBody }),
  /**
   * The GATE-12 decision ledger's latest sealed epoch (ADR-0017), and the ledger IDs of one
   * request's decisions. `not-found` unless the district keeps a ledger.
   */
  "admin.decisionLedger": route({ method: "GET", path: "/api/admin/audit/ledger", surface: "admin", query: DecisionLedgerQuery, response: DecisionLedgerBody }),
  /**
   * One ledger decision's third-party inclusion proof (`gatekeeper.decision-proof/v1`) and the
   * latest sealed epoch. `not-found` until the decision's epoch is sealed, and once it is redacted.
   */
  "admin.decisionProof": route({ method: "GET", path: "/api/admin/audit/ledger/proofs/:decisionId", surface: "admin", params: params({ decisionId: LedgerDecisionId }), response: DecisionProofResponseBody }),
  /** Hall Monitor's decisions on students' discussion posts, across the district's classes. */
  "admin.screeningLog": route({ method: "GET", path: "/api/admin/audit/screening", surface: "admin", response: ScreeningLogBody }),
  /** How the district signs people in, read-only. */
  "admin.signInSettings": route({ method: "GET", path: "/api/admin/sign-in", surface: "admin", response: SignInSettingsBody }),
} as const satisfies Record<string, RouteSpec>;

/** The routes. */
export type Routes = typeof ROUTES;
/** A route name. */
export type RouteName = keyof Routes;
/** The routes that run an academic operation and have no handler of their own (SCHO-173). */
export type OperationRouteName = { [N in RouteName]: Routes[N] extends { operation: AcademicOperationName } ? N : never }[RouteName];

type SchemaOutput<S> = S extends z.ZodType ? z.output<S> : undefined;
/** A part the caller may omit when every one of its fields is optional. */
type Part<K extends string, S extends z.ZodType> = {} extends z.input<S> ? { [P in K]?: z.input<S> } : { [P in K]: z.input<S> };

/**
 * What a caller sends to a route: its path parameters, query and body, each as the schema accepts
 * it. A query or body whose fields are all optional may be omitted.
 */
export type RouteInput<N extends RouteName> =
  & (Routes[N] extends { params: infer P extends z.ZodType } ? { params: z.input<P> } : {})
  & (Routes[N] extends { query: infer Q extends z.ZodType } ? Part<"query", Q> : {})
  & (Routes[N] extends { body: infer B extends z.ZodType } ? Part<"body", B> : {});

/** What a route handler receives: the same parts, after parsing. */
export type ParsedRouteInput<N extends RouteName> = {
  [K in "params" | "query" | "body"]: Routes[N] extends Record<K, z.ZodType> ? SchemaOutput<Routes[N][K]> : undefined;
};

/** What a route returns on success. */
export type RouteResponse<N extends RouteName> = z.output<Routes[N]["response"]>;

/** The status a route answers on success. */
export function successStatus(spec: RouteSpec): number {
  return spec.status ?? 200;
}

/** The `:name` segments of a path, in order. */
export function pathParameterNames(path: string): string[] {
  return path.split("/").filter((segment) => segment.startsWith(":")).map((segment) => segment.slice(1));
}

/**
 * The path for a route with its parameters filled in, each encoded as one segment. Throws if a
 * parameter is missing.
 */
export function routePath(path: string, values: Readonly<Record<string, string>> = {}): string {
  return path.split("/").map((segment) => {
    if (!segment.startsWith(":")) return segment;
    const value = values[segment.slice(1)];
    if (value === undefined) throw new Error(`missing path parameter ${segment.slice(1)}`);
    return encodeURIComponent(value);
  }).join("/");
}
