import type { AssignmentBinding, FeedbackRecord, OfficialGradeVersion, SubmissionSnapshot } from "./model.ts";
import type { AssessmentRecordStore } from "./store.ts";

/**
 * Narrow reads of the assessment records for code outside the assessment service (ADR-0018). Each
 * query answers one caller's question and returns only what that caller reads, so the records can
 * later live in a remote LMS (CourseKeep) without handing anyone the whole state.
 *
 * These are reads, not decisions: callers authorize before they ask, as they did when they loaded
 * the store themselves.
 */
export interface AssessmentRecordQueries {
  /**
   * A student's live submissions (withdrawn ones are left out), each with the assignment fields a
   * learner record needs and its feedback, if any. Ordered as the records hold them.
   */
  studentSubmissions(studentId: string): Promise<StudentSubmissionRecord[]>;
  /** The student's official grade versions, every class, ordered as the records hold them. */
  studentGradeVersions(studentId: string): Promise<OfficialGradeVersion[]>;
  /**
   * One official grade version of an assignment, only if the assignment belongs to `districtId` and
   * `offeringId`. Grade return reads its teacher approval from here.
   */
  officialGradeVersion(key: OfficialGradeVersionKey): Promise<OfficialGradeVersion | undefined>;
  /** How many assignments and submissions (withdrawn included) the records hold. */
  counts(): Promise<{ assignments: number; submissions: number }>;
}

/** One live submission with what a learner record needs from its assignment and feedback. */
export interface StudentSubmissionRecord {
  /** The submission as stored. */
  readonly submission: SubmissionSnapshot;
  /** The assignment's title and when its feedback becomes visible to the student. */
  readonly assignment: Pick<AssignmentBinding, "title" | "feedbackVisibility">;
  /** The submission's feedback, or `undefined` if nobody has written any. */
  readonly feedback: FeedbackRecord | undefined;
}

/** Which official grade version {@link AssessmentRecordQueries.officialGradeVersion} finds. */
export interface OfficialGradeVersionKey {
  /** The district the assignment must belong to. */
  readonly districtId: string;
  /** The class the assignment must belong to. */
  readonly offeringId: string;
  /** The assignment. */
  readonly assignmentId: string;
  /** The student graded. */
  readonly studentId: string;
  /** The version number. */
  readonly version: number;
}

/** {@link AssessmentRecordQueries} over an {@link AssessmentRecordStore}, loading on every call. */
export function assessmentRecordQueries(records: Pick<AssessmentRecordStore, "load">): AssessmentRecordQueries {
  return {
    async studentSubmissions(studentId) {
      const { state } = await records.load();
      return state.submissions
        .filter((s) => s.studentPrincipalId === studentId && s.withdrawnAt === undefined)
        .map((submission) => {
          const assignment = state.assignments.find((a) => a.id === submission.assignmentId);
          if (assignment === undefined) throw new Error(`submission names a missing assignment ${submission.assignmentId}`);
          return {
            submission,
            assignment: { title: assignment.title, feedbackVisibility: assignment.feedbackVisibility },
            feedback: state.feedback.find((f) => f.submissionId === submission.id),
          };
        });
    },
    async studentGradeVersions(studentId) {
      const { state } = await records.load();
      return state.gradeVersions.filter((g) => g.studentPrincipalId === studentId);
    },
    async officialGradeVersion(key) {
      const { state } = await records.load();
      const assignment = state.assignments.find((a) => a.id === key.assignmentId);
      if (assignment === undefined || assignment.districtId !== key.districtId || assignment.offeringId !== key.offeringId) return undefined;
      return state.gradeVersions.find((v) =>
        v.districtId === key.districtId &&
        v.offeringId === key.offeringId &&
        v.assignmentId === key.assignmentId &&
        v.studentPrincipalId === key.studentId &&
        v.version === key.version);
    },
    async counts() {
      const { state } = await records.load();
      return { assignments: state.assignments.length, submissions: state.submissions.length };
    },
  };
}
