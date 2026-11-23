import { assessmentRecordQueries, type AssessmentRecordQueries, type AssessmentRecordStore, type AssignmentBinding } from "@educateos/assessment";
import type { DistrictId, OfferingId, PrincipalId } from "@educateos/contracts";

/**
 * The LMS seam (ADR-0018). Code outside LMS-lite's own services reaches the LMS's course records
 * through this port, never through LMS-lite's stores, so that the built-in LMS-lite can later be
 * replaced by a remote baseLMS without changing its callers.
 */
export interface LmsProvider {
  /** Which implementation serves the records. Only the built-in LMS-lite exists so far. */
  readonly kind: "lms-lite";
  /** The LMS's course records: lookups and narrow queries. */
  readonly records: LmsRecords;
}

/**
 * Reads of the LMS's course records. These are lookups, not authorization: they resolve which
 * offering a record belongs to so the caller can authorize against it, and return records only to
 * code that has already authorized the read. Requests from people go through the district routes
 * and their services as before.
 */
export interface LmsRecords extends AssessmentRecordQueries {
  /** The offering an assignment belongs to, or `undefined` for an assignment the LMS does not hold. */
  assignmentOffering(assignmentId: string): Promise<OfferingId | undefined>;
  /** The offering and student a submission belongs to, or `undefined` for one the LMS does not hold. */
  submissionOwner(submissionId: string): Promise<{ offeringId: OfferingId; studentPrincipalId: PrincipalId } | undefined>;
  /** The assignments bound in one of the district's offerings, in the order the LMS holds them. */
  assignmentsIn(districtId: DistrictId, offeringId: string): Promise<readonly AssignmentBinding[]>;
}

/** The {@link LmsProvider} over the built-in LMS-lite's assessment records. */
export function lmsLiteProvider(store: Pick<AssessmentRecordStore, "load">): LmsProvider {
  return {
    kind: "lms-lite",
    records: {
      ...assessmentRecordQueries(store),
      async assignmentOffering(assignmentId) {
        const { state } = await store.load();
        return state.assignments.find((a) => a.id === assignmentId)?.offeringId;
      },
      async submissionOwner(submissionId) {
        const { state } = await store.load();
        const submission = state.submissions.find((s) => s.id === submissionId);
        if (submission === undefined) return undefined;
        const assignment = state.assignments.find((a) => a.id === submission.assignmentId);
        if (assignment === undefined) return undefined;
        return { offeringId: assignment.offeringId, studentPrincipalId: submission.studentPrincipalId };
      },
      async assignmentsIn(districtId, offeringId) {
        const { state } = await store.load();
        return state.assignments.filter((a) => a.districtId === districtId && a.offeringId === offeringId);
      },
    },
  };
}
