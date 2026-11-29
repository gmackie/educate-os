import type { DistrictId } from "@educateos/contracts";
import type { AssessmentRecordQueries } from "@educateos/lms-records";
import { TeacherGradeApproval, type GradeApprovalKey, type GradeApprovalStore } from "@educateos/lti";
import type { GradeColumnStore } from "./columns.ts";

/** What {@link OfficialGradeApprovals} reads. */
export interface OfficialGradeApprovalsOptions {
  readonly districtId: DistrictId;
  /** Which assignment each gradebook column carries. */
  readonly columns: GradeColumnStore;
  /**
   * The assessment records (E01), where official grade versions are kept, read through the LMS seam
   * (ADR-0018).
   */
  readonly grades: Pick<AssessmentRecordQueries, "officialGradeVersion">;
}

/**
 * The passback gate's {@link GradeApprovalStore}, backed by E01's teacher-approved
 * `OfficialGradeVersion`s. A version exists only because a teacher of the offering approved it
 * directly (policy rule `grade.official.teacher-direct`), so an AI-suggested score, a proposal no
 * teacher approved, or a score from a column bound to another assignment finds no approval.
 *
 * The approval is read from the assessment records on every passback; nothing a caller passes is
 * taken as one.
 */
export class OfficialGradeApprovals implements GradeApprovalStore {
  readonly #options: OfficialGradeApprovalsOptions;

  constructor(options: OfficialGradeApprovalsOptions) {
    this.#options = options;
  }

  async find(key: GradeApprovalKey): Promise<TeacherGradeApproval | undefined> {
    const { districtId } = this.#options;
    const assignmentId = await this.#options.columns.assignmentFor(key.offeringId, key.column);
    if (assignmentId === undefined) return undefined;
    const version = await this.#options.grades.officialGradeVersion({
      districtId,
      offeringId: key.offeringId,
      assignmentId,
      studentId: key.studentId,
      version: key.gradeVersion,
    });
    if (version === undefined) return undefined;
    return TeacherGradeApproval.parse({
      offeringId: version.offeringId,
      studentId: version.studentPrincipalId,
      column: key.column,
      gradeVersion: version.version,
      scoreGiven: version.score.points,
      scoreMaximum: version.score.maxPoints,
      approverId: version.approval.approvedBy,
      approvedAt: version.approval.approvedAt,
    });
  }
}
