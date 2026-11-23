import { describe, expect, it } from "vitest";
import { NORTHFIELD } from "@educateos/fixtures";
import { bootDistrict, NF, studentSubmitsEssay, teacherSetsUpEssay } from "./support.ts";

describe("the LMS seam (ADR-0018)", () => {
  it("resolves an assignment's and a submission's offering through LMS-lite", async () => {
    const district = await bootDistrict(NORTHFIELD);
    const { assignment } = await teacherSetsUpEssay(district);
    const { receipt } = await studentSubmitsEssay(district, assignment.id);
    const offeringId = NF.eng9;

    expect(district.app.lms.kind).toBe("lms-lite");
    expect(await district.app.lms.assignmentOffering(assignment.id)).toBe(offeringId);
    expect(await district.app.lms.submissionOwner(receipt.submissionId)).toEqual({ offeringId, studentPrincipalId: NF.amara });
    expect((await district.app.lms.assignmentsIn(NORTHFIELD.district.id, offeringId)).map((a) => a.id)).toContain(assignment.id);
  });

  it("answers undefined or nothing for records it does not hold", async () => {
    const district = await bootDistrict(NORTHFIELD);
    expect(await district.app.lms.assignmentOffering("asg_missing")).toBeUndefined();
    expect(await district.app.lms.submissionOwner("sub_missing")).toBeUndefined();
    expect(await district.app.lms.assignmentsIn(NORTHFIELD.district.id, "off_missing")).toEqual([]);
  });
});
