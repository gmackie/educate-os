// Comprehensive Learner Record issuance (ADR-0009) over the district's own records: who the learner
// is in the credential, and which achievements the district asserts about them. The issuer itself,
// its keys and its status list are the deployment's (`DistrictClr`, built by the district Worker).
import type { DistrictDirectorySnapshot, PrincipalId } from "@educateos/contracts";
import type { AssessmentState } from "@educateos/assessment";
import type { oneroster } from "@educateos/integrations";
import type { ClrAssertionInput, ClrIssuer, ClrLearnerIdentitySource, DistrictClrIssuerOptions } from "@educateos/portability";

/** How the issuer finds the learner and the achievements behind one archive. */
export type ClrSubjectResolver = DistrictClrIssuerOptions["resolveSubject"];

/**
 * The deployment's CLR issuance, when it configures an issuer (the Worker's `DISTRICT_CONFIG.clr`
 * and `CLR_SIGNING_KEY`). Without it, `student.exportClr` refuses with `unavailable`, as
 * `UNCONFIGURED_CLR_ISSUER` does.
 */
export interface DistrictClr {
  /** The district's issuer, finding each learner's identifier and achievements through `resolveSubject`. */
  issuer(resolveSubject: ClrSubjectResolver): ClrIssuer;
  /**
   * Sets the status list bit of the credential the district issued as `credentialId`. Rejects with
   * `not-found` for an ID it never issued.
   */
  revoke(credentialId: string): Promise<{ alreadyRevoked: boolean }>;
}

/**
 * What the district asserts about `principalId` (ADR-0009 A1, L3):
 *
 * - **Learner**: the roster's `sourcedId` for the student (`oneRosterSourcedId`: Clever and
 *   Classroom rosters are mapped into the same OneRoster source map). Never the principal ID or
 *   email. A student no roster imported has none, and gets no credential.
 * - **A1, course completion**: each class the student was enrolled in as a student whose term is
 *   `completed`. It is teacher-approved only when a teacher approved at least one official grade
 *   for the student in that class; otherwise it is offered unapproved, and the issuer leaves it out.
 *   The grade itself (A3) is never asserted.
 * - **A2, competency attainment**: none. The district has no rule yet for when a teacher-approved
 *   competency is "attained" (ADR-0009), and AI-suggested evidence never counts.
 */
export function districtClrSubject(
  snapshot: DistrictDirectorySnapshot,
  sources: oneroster.OneRosterSourceMap,
  assessment: AssessmentState,
  principalId: PrincipalId,
): { learner: ClrLearnerIdentitySource; assertions: ClrAssertionInput[] } {
  const link = sources.principals[principalId];
  const learner: ClrLearnerIdentitySource = { identityType: "oneRosterSourcedId", sourcedId: link?.sourcedId ?? "" };
  const assertions: ClrAssertionInput[] = [];
  const offeringIds = new Set(snapshot.enrollments.filter((e) => e.principalId === principalId && e.role === "student").map((e) => e.offeringId));
  for (const offeringId of offeringIds) {
    const offering = snapshot.offerings.find((o) => o.id === offeringId);
    const term = snapshot.terms.find((t) => t.id === offering?.termId);
    const course = snapshot.courses.find((c) => c.id === offering?.courseId);
    if (offering === undefined || term === undefined || course === undefined || term.state !== "completed") continue;
    const approvals = assessment.gradeVersions
      .filter((g) => g.studentPrincipalId === principalId && g.offeringId === offeringId)
      .map((g) => g.approval.approvedAt)
      .toSorted();
    assertions.push({
      kind: "course-completion",
      // The achievement is the catalog course, the same for every learner who completes it.
      id: course.id,
      courseTitle: course.title,
      termName: term.name,
      completedAt: approvals.at(-1) ?? `${term.endsOn}T00:00:00.000Z`,
      teacherApproved: approvals.length > 0,
    });
  }
  return { learner, assertions };
}
