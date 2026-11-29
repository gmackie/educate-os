// Comprehensive Learner Record issuance (ADR-0009) over the district's own records: who the learner
// is in the credential, which achievements the district asserts about them, and who may request
// it. The issuer itself, its keys and its status list are the deployment's (`DistrictClr`, built by
// the district Worker).
import type { DistrictDirectorySnapshot, GuardianRelationship, OfferingId, PrincipalId } from "@educateos/contracts";
import type { OfficialGradeVersion } from "@educateos/lms-records";
import type { oneroster } from "@educateos/integrations";
import type { ClrAssertionInput, ClrIssuer, ClrLearnerIdentitySource, DistrictClrIssuerOptions } from "@educateos/portability";
import type { CompetencyAttainment } from "./competency-attainment.ts";

/** How the issuer finds the learner and the achievements behind one archive. */
export type ClrSubjectResolver = DistrictClrIssuerOptions["resolveSubject"];

/**
 * Who may request a learner's CLR themselves (ADR-0009: below the district's self-consent age, a
 * guardian requests and holds it):
 *
 * - `none` (the default): no learner requests their own; only a minor's guardian does. EducateOS
 *   holds no ages, so a minor whose guardian is not yet recorded looks like any other learner; by
 *   default no learner is served on the strength of a missing record.
 * - `eligible-learners`: every learner the district does not record as a minor, for a district that
 *   serves learners old enough to consent and records its minors' guardians. A learner is recorded
 *   as a minor while an active guardian relationship, within its dates, says their guardian needs no
 *   consent from them (`consent: not-required`, ADR-0012); that guardian requests it instead.
 */
export type ClrSelfService = "eligible-learners" | "none";

/**
 * The deployment's CLR issuance, when it configures an issuer (the Worker's `DISTRICT_CONFIG.clr`
 * and `CLR_SIGNING_KEY`). Without it, `student.exportClr` and `guardian.childClr` refuse with
 * `unavailable`, as `UNCONFIGURED_CLR_ISSUER` does.
 */
export interface DistrictClr {
  /** The district's issuer, finding each learner's identifier and achievements through `resolveSubject`. */
  issuer(resolveSubject: ClrSubjectResolver): ClrIssuer;
  /**
   * Sets the status list bit of the credential the district issued as `credentialId`. Rejects with
   * `not-found` for an ID it never issued.
   */
  revoke(credentialId: string): Promise<{ alreadyRevoked: boolean }>;
  /** Who may request their own CLR. Absent, `none`: only a minor's guardian requests one. */
  readonly selfService?: ClrSelfService;
}

/**
 * Whether `relationship` makes its guardian the holder of the student's CLR: it is `active`, within
 * its dates, and records the student as a minor (`consent: not-required`). A suspension stops the
 * guardian's reads but does not make the student an eligible learner, so it is not consulted here.
 */
export function holdsMinorsRights(relationship: GuardianRelationship, at: Date): boolean {
  const time = at.getTime();
  return relationship.status === "active"
    && relationship.consent === "not-required"
    && Date.parse(relationship.validFrom) <= time
    && (relationship.validUntil === undefined || time < Date.parse(relationship.validUntil));
}

/**
 * What the district asserts about `principalId` (ADR-0009 A1, A2, L3):
 *
 * - **Learner**: the roster's `sourcedId` for the student (`oneRosterSourcedId`: Clever and
 *   Classroom rosters are mapped into the same OneRoster source map). Never the principal ID or
 *   email. A student no roster imported has none, and gets no credential.
 * - **A1, course completion**: each class the student was enrolled in as a student whose term is
 *   `completed`. It is teacher-approved only when a teacher approved at least one official grade
 *   for the student in that class; otherwise it is offered unapproved, and the issuer leaves it out.
 *   The grade itself (A3) is never asserted.
 * - **A2, competency attainment**: each of the student's competency attainment records that is not
 *   withdrawn. It is teacher-approved only once a teacher of the class approved it; a suggestion (an
 *   agent's, a co-teacher's) is offered unapproved, and the issuer leaves it out.
 *
 * With `offerings`, only achievements in those classes are offered: what a guardian's relationship
 * lets them read.
 */
export function districtClrSubject(
  snapshot: DistrictDirectorySnapshot,
  sources: oneroster.OneRosterSourceMap,
  gradeVersions: readonly OfficialGradeVersion[],
  principalId: PrincipalId,
  attainments: readonly CompetencyAttainment[] = [],
  offerings?: ReadonlySet<OfferingId>,
): { learner: ClrLearnerIdentitySource; assertions: ClrAssertionInput[] } {
  const link = sources.principals[principalId];
  const learner: ClrLearnerIdentitySource = { identityType: "oneRosterSourcedId", sourcedId: link?.sourcedId ?? "" };
  const assertions: ClrAssertionInput[] = [];
  const included = (offeringId: OfferingId) => offerings === undefined || offerings.has(offeringId);
  const offeringIds = new Set(snapshot.enrollments.filter((e) => e.principalId === principalId && e.role === "student").map((e) => e.offeringId));
  for (const offeringId of offeringIds) {
    if (!included(offeringId)) continue;
    const offering = snapshot.offerings.find((o) => o.id === offeringId);
    const term = snapshot.terms.find((t) => t.id === offering?.termId);
    const course = snapshot.courses.find((c) => c.id === offering?.courseId);
    if (offering === undefined || term === undefined || course === undefined || term.state !== "completed") continue;
    const approvals = gradeVersions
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
  for (const attainment of attainments) {
    if (attainment.studentPrincipalId !== principalId || attainment.status === "withdrawn" || !included(attainment.offeringId)) continue;
    const { competency } = attainment;
    assertions.push({
      kind: "competency",
      // The achievement is the standards item, the same for every learner who attains it.
      id: competency.competencyUri,
      name: competency.code,
      description: competency.statement.slice(0, 1000),
      caseItemUri: competency.competencyUri,
      code: competency.code,
      attainedAt: attainment.approved?.at ?? attainment.proposed.at,
      teacherApproved: attainment.status === "approved",
    });
  }
  return { learner, assertions };
}
