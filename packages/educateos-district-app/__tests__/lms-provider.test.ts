import type { GradeRouteSummary, OfferingId } from "@educateos/contracts";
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
    expect(await district.app.lms.records.assignmentOffering(assignment.id)).toBe(offeringId);
    expect(await district.app.lms.records.submissionOwner(receipt.submissionId)).toEqual({ offeringId, studentPrincipalId: NF.amara });
    expect((await district.app.lms.records.assignmentsIn(NORTHFIELD.district.id, offeringId)).map((a) => a.id)).toContain(assignment.id);
  });

  it("answers undefined or nothing for records it does not hold", async () => {
    const district = await bootDistrict(NORTHFIELD);
    expect(await district.app.lms.records.assignmentOffering("asg_missing")).toBeUndefined();
    expect(await district.app.lms.records.submissionOwner("sub_missing")).toBeUndefined();
    expect(await district.app.lms.records.assignmentsIn(NORTHFIELD.district.id, "off_missing")).toEqual([]);
  });

  it("answers the narrow record queries the archive, CLR, health and grade return use", async () => {
    const district = await bootDistrict(NORTHFIELD);
    const records = district.app.lms.records;
    const { assignment } = await teacherSetsUpEssay(district);
    const kept = (await studentSubmitsEssay(district, assignment.id)).receipt;
    const graded = await district.ok(district.tokenFor(NF.rivera), "teacher.recordGrade", {
      params: { submissionId: kept.submissionId },
      body: { score: { points: 8, maxPoints: 10 } },
    });
    if (graded.status !== "official") throw new Error("expected a teacher-direct official grade");
    const withdrawn = (await studentSubmitsEssay(district, assignment.id)).receipt;
    await district.ok(district.tokenFor(NF.amara), "student.withdrawSubmission", { params: { submissionId: withdrawn.submissionId } });

    // The learner record leaves the withdrawn attempt out and carries the assignment's title.
    const live = await records.studentSubmissions(NF.amara);
    expect(live.map((r) => r.submission.id)).toEqual([kept.submissionId]);
    expect(live[0]!.assignment.title).toBe(assignment.title);
    expect(await records.studentSubmissions(NF.rivera)).toEqual([]);

    expect((await records.studentGradeVersions(NF.amara)).map((v) => v.version)).toEqual([graded.version.version]);

    const key = { districtId: NORTHFIELD.district.id, offeringId: NF.eng9, assignmentId: assignment.id, studentId: NF.amara, version: graded.version.version };
    expect(await records.officialGradeVersion(key)).toEqual(graded.version);
    // Grade return finds nothing when the assignment is not the named class's or district's.
    expect(await records.officialGradeVersion({ ...key, offeringId: "off_nf-bio-fall-p2" })).toBeUndefined();
    expect(await records.officialGradeVersion({ ...key, districtId: "dst_elsewhere" })).toBeUndefined();
    expect(await records.officialGradeVersion({ ...key, version: key.version + 1 })).toBeUndefined();

    // Health counts every submission, withdrawn included, as it did before.
    expect(await records.counts()).toEqual({ assignments: 1, submissions: 2 });
  });

  it("reports where each offering's official grades go, keeping unset apart from kept", async () => {
    const { lmsLiteProvider } = await import("../src/lms-provider.ts");
    const { inMemoryDistrictStores } = await import("../src/stores.ts");
    const routes: Record<string, GradeRouteSummary> = {
      off_kept: { authority: "local" },
      off_canvas: { authority: "lms:canvas", via: "lti-ags" },
      off_classroom: { authority: "lms:google-classroom", via: "google-classroom", courseId: "880000000001" },
    };
    const lms = lmsLiteProvider(inMemoryDistrictStores(NORTHFIELD), { routeFor: async (id) => routes[id], list: async () => [] });
    const grades = async (id: string) => (await lms.bindingFor(id as OfferingId)).officialGrades;

    expect(await grades("off_none")).toEqual({ state: "unset" });
    expect(await grades("off_kept")).toEqual({ state: "kept", authority: "local" });
    expect(await grades("off_canvas")).toEqual({ state: "returned", authority: "lms:canvas", via: "lti-ags" });
    expect(await grades("off_classroom")).toEqual({ state: "returned", authority: "lms:google-classroom", via: "google-classroom", courseId: "880000000001" });
    expect((await lms.bindingFor("off_none" as OfferingId)).records).toBe("lms-lite");

    // Without grade routes at all, nothing is kept or returned: every offering is unset.
    expect((await lmsLiteProvider(inMemoryDistrictStores(NORTHFIELD)).bindingFor("off_kept" as OfferingId)).officialGrades).toEqual({ state: "unset" });
  });
});
