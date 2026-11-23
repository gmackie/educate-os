import { assessmentRecordQueries, type AssessmentRecordQueries, type AssessmentRecordStore, type AssignmentBinding } from "@educateos/assessment";
import type { DistrictId, GradeAuthority, GradeRouteReader, GradeRouteSummary, OfferingId, PrincipalId } from "@educateos/contracts";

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
  /** Where one offering's course records live and where its teacher-approved grades go. */
  bindingFor(offeringId: OfferingId): Promise<LmsBinding>;
}

/** Where one offering's course records live and where its teacher-approved grades go (ADR-0018). */
export interface LmsBinding {
  /** The offering. */
  readonly offeringId: OfferingId;
  /** Which LMS holds the course records. Only the built-in LMS-lite exists so far. */
  readonly records: "lms-lite";
  /** Where official grades are kept or sent, from the offering's grade route. */
  readonly officialGrades: OfficialGradesBinding;
}

/**
 * Where an offering's official grades are kept or sent:
 * - `unset`: nobody has set a grade route, so nothing is sent anywhere. Never read as `kept`.
 * - `kept`: an administrator chose to keep them in EducateOS.
 * - `returned`: teacher-approved grades are returned to the named LMS through `via`.
 */
export type OfficialGradesBinding =
  | { readonly state: "unset" }
  | { readonly state: "kept"; readonly authority: "local" }
  | {
    readonly state: "returned";
    readonly authority: Exclude<GradeAuthority, "local">;
    readonly via: Extract<GradeRouteSummary, { via: string }>["via"];
    /** The Google Classroom course, when grades are returned to Classroom. */
    readonly courseId?: string;
  };

/** The binding a grade route gives, or `unset` without one. */
export function officialGradesBinding(route: GradeRouteSummary | undefined): OfficialGradesBinding {
  if (route === undefined) return { state: "unset" };
  if (route.authority === "local") return { state: "kept", authority: "local" };
  return {
    state: "returned",
    authority: route.authority,
    via: route.via,
    ...(route.courseId === undefined ? {} : { courseId: route.courseId }),
  };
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

/**
 * The {@link LmsProvider} over the built-in LMS-lite's assessment records. Without `gradeRoutes`
 * (a deployment with no grade routes), every offering's official grades are `unset`.
 */
export function lmsLiteProvider(store: Pick<AssessmentRecordStore, "load">, gradeRoutes?: GradeRouteReader): LmsProvider {
  return {
    kind: "lms-lite",
    async bindingFor(offeringId) {
      return { offeringId, records: "lms-lite", officialGrades: officialGradesBinding(await gradeRoutes?.routeFor(offeringId)) };
    },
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
