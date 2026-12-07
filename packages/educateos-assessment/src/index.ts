// EducateOS assessment. The code that produces evidence and suggestions lives in
// `@educateos/assessment-ci` (rubric releases, evaluators, criterion evidence) and
// `@educateos/assessment-ai` (AI feedback); this package keeps the record-format helper they use.
//
// The LMS's records (assignments, submissions, receipts, feedback records, grade proposals, official
// grade versions, the gradebook and the record store) moved to `@educateos/lms-records` (ADR-0018,
// #545); its README maps each one. The re-exports below keep this entry point working for one
// release, for code outside this repository. Code in this repository imports
// `@educateos/lms-records` directly.
export { recordFormat } from "./record-format.ts";

export {
  // model.ts
  /** @deprecated Moved to `@educateos/lms-records`. */
  AssignmentId,
  /** @deprecated Moved to `@educateos/lms-records`. */
  FeedbackCommentId,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradeProposalId,
  /** @deprecated Moved to `@educateos/lms-records`. */
  RubricReleaseRef,
  /** @deprecated Moved to `@educateos/lms-records`. */
  LatePolicy,
  /** @deprecated Moved to `@educateos/lms-records`. */
  FeedbackVisibility,
  /** @deprecated Moved to `@educateos/lms-records`. */
  AssignmentBinding,
  /** @deprecated Moved to `@educateos/lms-records`. */
  NewAssignment,
  /** @deprecated Moved to `@educateos/lms-records`. */
  AssignmentPatch,
  /** @deprecated Moved to `@educateos/lms-records`. */
  StarterMaterial,
  /** @deprecated Moved to `@educateos/lms-records`. */
  SubmissionItem,
  /** @deprecated Moved to `@educateos/lms-records`. */
  SubmissionTiming,
  /** @deprecated Moved to `@educateos/lms-records`. */
  SubmissionSnapshot,
  /** @deprecated Moved to `@educateos/lms-records`. */
  SubmissionReceipt,
  /** @deprecated Moved to `@educateos/lms-records`. */
  AnchorRegion,
  /** @deprecated Moved to `@educateos/lms-records`. */
  FeedbackAnchor,
  /** @deprecated Moved to `@educateos/lms-records`. */
  Suggester,
  /** @deprecated Moved to `@educateos/lms-records`. */
  FeedbackSource,
  /** @deprecated Moved to `@educateos/lms-records`. */
  FeedbackComment,
  /** @deprecated Moved to `@educateos/lms-records`. */
  CriterionId,
  /** @deprecated Moved to `@educateos/lms-records`. */
  CriterionScore,
  /** @deprecated Moved to `@educateos/lms-records`. */
  FeedbackState,
  /** @deprecated Moved to `@educateos/lms-records`. */
  FeedbackRecord,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradeScore,
  /** @deprecated Moved to `@educateos/lms-records`. */
  RecordedGradeScore,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradeProposalDecline,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradeProposalExpiry,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradeProposal,
  /** @deprecated Moved to `@educateos/lms-records`. */
  isPendingProposal,
  /** @deprecated Moved to `@educateos/lms-records`. */
  LtiGradeSource,
  /** @deprecated Moved to `@educateos/lms-records`. */
  OfficialLtiGradeVersion,
  /** @deprecated Moved to `@educateos/lms-records`. */
  OfficialGradeVersion,
  /** @deprecated Moved to `@educateos/lms-records`. */
  type ApprovedLtiGrade,
  /** @deprecated Moved to `@educateos/lms-records`. */
  AssessmentState,
  // digest.ts
  /** @deprecated Moved to `@educateos/lms-records`. */
  type DigestedItem,
  /** @deprecated Moved to `@educateos/lms-records`. */
  canonicalItems,
  /** @deprecated Moved to `@educateos/lms-records`. */
  submissionDigestBytes,
  /** @deprecated Moved to `@educateos/lms-records`. */
  submissionDigest,
  /** @deprecated Moved to `@educateos/lms-records`. */
  isSubmissionDigestOf,
  /** @deprecated Moved to `@educateos/lms-records`. */
  submissionIdFor,
  // store.ts
  /** @deprecated Moved to `@educateos/lms-records`. */
  type StoredAssessment,
  /** @deprecated Moved to `@educateos/lms-records`. */
  type AssessmentRecordStore,
  /** @deprecated Moved to `@educateos/lms-records`. */
  assertAssessmentInvariants,
  /** @deprecated Moved to `@educateos/lms-records`. */
  InMemoryAssessmentRecordStore,
  // queries.ts
  /** @deprecated Moved to `@educateos/lms-records`. */
  type AssessmentRecordQueries,
  /** @deprecated Moved to `@educateos/lms-records`. */
  type StudentSubmissionRecord,
  /** @deprecated Moved to `@educateos/lms-records`. */
  type OfficialGradeVersionKey,
  /** @deprecated Moved to `@educateos/lms-records`. */
  assessmentRecordQueries,
  // receipt.ts
  /** @deprecated Moved to `@educateos/lms-records`. */
  SignedSubmissionReceipt,
  /** @deprecated Moved to `@educateos/lms-records`. */
  signSubmissionReceipt,
  /** @deprecated Moved to `@educateos/lms-records`. */
  verifySubmissionReceipt,
  // assessment.ts
  /** @deprecated Moved to `@educateos/lms-records`. */
  SubmittedRevision,
  /** @deprecated Moved to `@educateos/lms-records`. */
  NewStarterMaterial,
  /** @deprecated Moved to `@educateos/lms-records`. */
  NewComment,
  /** @deprecated Moved to `@educateos/lms-records`. */
  NewCriterionScore,
  /** @deprecated Moved to `@educateos/lms-records`. */
  NewOfficialGrade,
  /** @deprecated Moved to `@educateos/lms-records`. */
  type AssignmentView,
  /** @deprecated Moved to `@educateos/lms-records`. */
  type GradeOutcome,
  /** @deprecated Moved to `@educateos/lms-records`. */
  type AssessmentServiceOptions,
  /** @deprecated Moved to `@educateos/lms-records`. */
  AssessmentService,
  /** @deprecated Moved to `@educateos/lms-records`. */
  receiptOf,
  // gradebook.ts
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradebookGroupId,
  /** @deprecated Moved to `@educateos/lms-records`. */
  AssignmentGroup,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradeCutoff,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradeScale,
  /** @deprecated Moved to `@educateos/lms-records`. */
  DEFAULT_GRADE_SCALE,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradebookSettings,
  /** @deprecated Moved to `@educateos/lms-records`. */
  DEFAULT_GRADEBOOK_SETTINGS,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradeMarker,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradeMarkerRecord,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradebookColumn,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradebookCell,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GroupTotal,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradebookTotals,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradebookRow,
  /** @deprecated Moved to `@educateos/lms-records`. */
  type GradebookStudent,
  /** @deprecated Moved to `@educateos/lms-records`. */
  type GradebookInput,
  /** @deprecated Moved to `@educateos/lms-records`. */
  type ComputedGradebook,
  /** @deprecated Moved to `@educateos/lms-records`. */
  gradebookAssignments,
  /** @deprecated Moved to `@educateos/lms-records`. */
  gradebookColumns,
  /** @deprecated Moved to `@educateos/lms-records`. */
  letterFor,
  /** @deprecated Moved to `@educateos/lms-records`. */
  computeGradebook,
  /** @deprecated Moved to `@educateos/lms-records`. */
  csvField,
  /** @deprecated Moved to `@educateos/lms-records`. */
  gradebookCsv,
  // gradebook-service.ts
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradebookUpdate,
  /** @deprecated Moved to `@educateos/lms-records`. */
  type StoredGradebook,
  /** @deprecated Moved to `@educateos/lms-records`. */
  type GradebookStore,
  /** @deprecated Moved to `@educateos/lms-records`. */
  InMemoryGradebookStore,
  /** @deprecated Moved to `@educateos/lms-records`. */
  settingsConflict,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradebookView,
  /** @deprecated Moved to `@educateos/lms-records`. */
  StudentGradeSummary,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradebookSettingsInput,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradeMarkerInput,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradebookCsvExport,
  /** @deprecated Moved to `@educateos/lms-records`. */
  type GradebookServiceOptions,
  /** @deprecated Moved to `@educateos/lms-records`. */
  GradebookService,
} from "@educateos/lms-records";
