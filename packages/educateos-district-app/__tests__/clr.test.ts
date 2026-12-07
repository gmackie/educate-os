// What the district asserts in a Comprehensive Learner Record (ADR-0009): the roster's sourcedId,
// and each completed class with a teacher-approved grade, as a completion and never as a grade.
import { describe, expect, it } from "vitest";
import type { AssessmentState } from "@educateos/lms-records";
import type { PrincipalId } from "@educateos/contracts";
import { NORTHFIELD } from "@educateos/fixtures";
import { oneroster } from "@educateos/integrations";
import { districtClrSubject } from "../src/index.ts";

const AMARA = "prn_nf-student-amara" as PrincipalId;
const EMPTY: AssessmentState = { assignments: [], starterMaterials: [], submissions: [], feedback: [], gradeProposals: [], gradeVersions: [] };

function graded(offeringId: string, studentPrincipalId: string = AMARA): AssessmentState {
  return {
    ...EMPTY,
    gradeVersions: [{
      format: "educateos.official-grade.v1",
      districtId: NORTHFIELD.district.id,
      offeringId,
      assignmentId: "asg_seed",
      studentPrincipalId,
      submissionId: "sub_seed",
      submissionDigest: `sha256:${"0".repeat(64)}`,
      version: 1,
      score: { points: 9, maxPoints: 10 },
      approval: { approvedBy: "prn_nf-morgan-lee", approvedAt: "2026-06-10T15:00:00.000Z", channel: "http" },
    }],
  } as unknown as AssessmentState;
}

const sources = {
  ...oneroster.EMPTY_SOURCE_MAP,
  principals: { [AMARA]: { system: "oneroster", sourcedId: "or-amara", lastSeenAt: "2026-06-01T00:00:00Z" } },
} as unknown as oneroster.OneRosterSourceMap;

describe("districtClrSubject (ADR-0009)", () => {
  it("asserts completed classes, approved only with a teacher-approved grade, and never the grade", () => {
    const unapproved = districtClrSubject(NORTHFIELD, sources, EMPTY.gradeVersions, AMARA);
    expect(unapproved.learner).toEqual({ identityType: "oneRosterSourcedId", sourcedId: "or-amara" });
    // Amara's only completed-term class is Spring Biology; her Fall classes are still active.
    expect(unapproved.assertions).toEqual([expect.objectContaining({ kind: "course-completion", courseTitle: "Biology I", termName: "Spring 2026", teacherApproved: false })]);

    const approved = districtClrSubject(NORTHFIELD, sources, graded("off_nf-bio-spring-p4").gradeVersions, AMARA);
    expect(approved.assertions).toEqual([expect.objectContaining({ id: "crs_nf-biology-1", teacherApproved: true, completedAt: "2026-06-10T15:00:00.000Z" })]);
    expect(JSON.stringify(approved)).not.toMatch(/points|prn_/);

    // Another student's grade approves nothing of Amara's, and a grade in an active class asserts nothing.
    expect(districtClrSubject(NORTHFIELD, sources, graded("off_nf-bio-spring-p4", "prn_nf-student-elena").gradeVersions, AMARA).assertions[0]!.teacherApproved).toBe(false);
    expect(districtClrSubject(NORTHFIELD, sources, graded("off_nf-eng9-fall-p3").gradeVersions, AMARA).assertions.every((a) => !a.teacherApproved)).toBe(true);
  });

  it("names no identifier for a student no roster imported", () => {
    expect(districtClrSubject(NORTHFIELD, oneroster.EMPTY_SOURCE_MAP, EMPTY.gradeVersions, AMARA).learner.sourcedId).toBe("");
  });
});
