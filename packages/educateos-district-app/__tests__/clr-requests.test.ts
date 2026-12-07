// Who requests a Comprehensive Learner Record, and what it asserts (ADR-0009): teacher-approved
// competency attainments (A2) beside course completions, never an unapproved suggestion; a minor's
// guardian requests and holds it, within exactly what their relationship lets them read; and the
// request chooses a VC-JWT or an embedded `eddsa-rdfc-2022` proof.
import { describe, expect, it } from "vitest";
import type { AssessmentState } from "@educateos/lms-records";
import { oneroster } from "@educateos/integrations";
import {
  ClrBitstringStatusList,
  DistrictClrIssuer,
  CLR_JSONLD_CONTEXTS,
  ed25519PublicKeyFromMultibase,
  generateClrSigningKey,
  verifyClrVcJwt,
  verifyEddsaRdfc2022Proof,
  type JsonLdDocument,
} from "@educateos/portability";
import type { ClrSelfService, DistrictClr } from "../src/index.ts";
import { bootDistrict, expectError, NF, type TestDistrict } from "./support.ts";

const ORIGIN = "https://district.example";
const AMARA_SOURCED_ID = "or-amara-2041";

// Self-service on unless a test says otherwise: most tests are about the learner's own request.
// `null` leaves `selfService` unset, to test the default.
async function districtWithClr(selfService: ClrSelfService | null = "eligible-learners") {
  const key = await generateClrSigningKey("test-clr");
  const statusList = new ClrBitstringStatusList(`${ORIGIN}/credentials/status/1`);
  const issuerFor = (resolveSubject: ConstructorParameters<typeof DistrictClrIssuer>[0]["resolveSubject"]) =>
    new DistrictClrIssuer({ districtOrigin: ORIGIN, districtName: "Northfield", activeKey: key, statusList, resolveSubject });
  const clr: DistrictClr = {
    issuer: issuerFor,
    revoke: async () => ({ alreadyRevoked: false }),
    ...(selfService === null ? {} : { selfService }),
  };
  const d = await bootDistrict(undefined, { clr });
  // Amara's roster ID, and a teacher-approved grade in the completed Spring Biology class.
  await d.stores.rosterSources.save({
    ...oneroster.EMPTY_SOURCE_MAP,
    principals: { [NF.amara]: { system: "oneroster", sourcedId: AMARA_SOURCED_ID, lastSeenAt: "2026-06-01T00:00:00Z" } },
  } as unknown as oneroster.OneRosterSourceMap);
  const { state, version } = await d.stores.assessment.load();
  await d.stores.assessment.commit({
    ...state,
    gradeVersions: [...state.gradeVersions, {
      format: "educateos.official-grade.v1", districtId: d.directory.district.id, offeringId: NF.bioSpring,
      assignmentId: "asg_clr-seed", studentPrincipalId: NF.amara, submissionId: "sub_clr-seed",
      submissionDigest: `sha256:${"0".repeat(64)}`, version: 1, score: { points: 9, maxPoints: 10 },
      approval: { approvedBy: NF.morgan, approvedAt: "2026-06-10T15:00:00.000Z", channel: "http" },
    }],
  } as unknown as AssessmentState, version);
  const publisher = issuerFor(async () => { throw new Error("publishes only"); });
  return { d, publisher };
}

/** The names of the achievements a VC-JWT CLR asserts, each nested credential verified. */
async function achievementsOf(publisher: DistrictClrIssuer, credential: string): Promise<string[]> {
  const verified = await verifyClrVcJwt(credential, publisher.publicKeys());
  if (!verified.valid) throw new Error(verified.reason);
  const nested = (verified.payload.vc as { credentialSubject: { verifiableCredential: string[] } }).credentialSubject.verifiableCredential;
  const names: string[] = [];
  for (const jwt of nested) {
    const achievement = await verifyClrVcJwt(jwt, publisher.publicKeys());
    if (!achievement.valid) throw new Error(achievement.reason);
    names.push((achievement.payload.vc as { credentialSubject: { achievement: { name: string } } }).credentialSubject.achievement.name);
  }
  return names.toSorted();
}

/** The token in an invitation link's fragment. */
const tokenIn = (url: string) => new URLSearchParams(new URL(url).hash.slice(1)).get("invitation")!;

/** Onboards a confirmed guardian of `studentId` (ADR-0012), as guardians.test.ts does. */
async function onboard(d: TestDistrict, studentId: string, subject: string, terms: Record<string, unknown> = {}) {
  const admin = d.tokenFor(NF.admin);
  const invited = await d.ok(admin, "admin.inviteGuardian", { params: { studentId }, body: { guardianDisplayName: `Guardian ${subject}`, ...terms } });
  const guardian = d.idp.issue(subject);
  await d.ok(guardian, "onboarding.redeemGuardianInvitation", { body: { token: tokenIn(invited.invitationUrl) } });
  const { pendingSignIns } = await d.ok(admin, "admin.studentGuardians", { params: { studentId } });
  await d.ok(admin, "admin.approveIdentityRequest", { params: { requestId: pendingSignIns.find((p) => p.invitationId === invited.invitation.id)!.requestId } });
  await d.ok(admin, "admin.confirmGuardian", { params: { relationshipId: invited.relationship.id } });
  return { guardian, relationshipId: invited.relationship.id };
}

/** Two of English 9's approved learning goals. */
async function goals(d: TestDistrict) {
  const { goals: offered } = await d.ok(d.tokenFor(NF.rivera), "teacher.learningGoals", { params: { offeringId: NF.eng9 } });
  expect(offered.length).toBeGreaterThan(1);
  return [offered[0]!, offered[1]!] as const;
}

describe("competency attainment (ADR-0009 A2)", () => {
  it("counts a teacher's record at once, a co-teacher's only once a teacher approves it, and never a student's", async () => {
    const { d, publisher } = await districtWithClr();
    const [first, second] = await goals(d);
    const rivera = d.tokenFor(NF.rivera);
    const chen = d.tokenFor(NF.chen);
    const amara = d.tokenFor(NF.amara);
    const input = (goal: typeof first) => ({ studentId: NF.amara, frameworkKey: goal.frameworkKey, competencyUri: goal.competencyUri });

    const direct = await d.ok(rivera, "teacher.recordCompetencyAttainment", { params: { offeringId: NF.eng9 }, body: input(first) });
    expect(direct).toMatchObject({ status: "approved", proposed: { by: NF.rivera, channel: "http" }, approved: { by: NF.rivera }, competency: { code: first.code } });
    const suggested = await d.ok(chen, "teacher.recordCompetencyAttainment", { params: { offeringId: NF.eng9 }, body: input(second) });
    expect(suggested).toMatchObject({ status: "suggested", proposed: { by: NF.chen } });
    expect(suggested.approved).toBeUndefined();

    // Refused: a duplicate, a competency the district did not approve for the class, evidence that
    // is not the student's, a student asserting their own, and a co-teacher approving.
    expectError(await d.call(rivera, "teacher.recordCompetencyAttainment", { params: { offeringId: NF.eng9 }, body: input(first) }), 409, "conflict");
    expectError(await d.call(rivera, "teacher.recordCompetencyAttainment", { params: { offeringId: NF.eng9 }, body: { ...input(first), competencyUri: "urn:educateos:catalog:ccss-ela:NOT-AN-ITEM" } }), 400, "validation-failed");
    expectError(await d.call(rivera, "teacher.recordCompetencyAttainment", { params: { offeringId: NF.eng9 }, body: { ...input(second), studentId: NF.elena, evidenceSubmissionIds: ["sub_not-hers"] } }), 400, "validation-failed");
    expectError(await d.call(amara, "teacher.recordCompetencyAttainment", { params: { offeringId: NF.eng9 }, body: input(second) }), 403, "forbidden");
    expectError(await d.call(chen, "teacher.approveCompetencyAttainment", { params: { offeringId: NF.eng9, attainmentId: suggested.id } }), 403, "forbidden");

    // The CLR asserts the teacher's record and the completed class, never the suggestion.
    const before = await d.ok(amara, "student.exportClr", { body: {} });
    expect(before.mediaType).toBe("application/vc+jwt");
    expect(await achievementsOf(publisher, before.credential)).toEqual(["Biology I", first.code].toSorted());

    // Approved by a teacher, the suggestion counts; withdrawn, a record no longer does.
    expect(await d.ok(rivera, "teacher.approveCompetencyAttainment", { params: { offeringId: NF.eng9, attainmentId: suggested.id } })).toMatchObject({ status: "approved", approved: { by: NF.rivera } });
    expect(await d.ok(rivera, "teacher.withdrawCompetencyAttainment", { params: { offeringId: NF.eng9, attainmentId: direct.id } })).toMatchObject({ status: "withdrawn", withdrawn: { by: NF.rivera } });
    const after = await d.ok(amara, "student.exportClr", { body: {} });
    expect(await achievementsOf(publisher, after.credential)).toEqual(["Biology I", second.code].toSorted());
    expectError(await d.call(rivera, "teacher.approveCompetencyAttainment", { params: { offeringId: NF.eng9, attainmentId: direct.id } }), 409, "conflict");

    const listed = await d.ok(chen, "teacher.competencyAttainments", { params: { offeringId: NF.eng9 } });
    expect(listed.map((r) => r.status)).toEqual(["withdrawn", "approved"]);
    // Each decision is audited under the record, by the rule that made it.
    expect(d.audit.events()).toEqual(expect.arrayContaining([
      expect.objectContaining({ ruleId: "competency.attainment.teacher-direct", resourceId: direct.id, action: "create", effect: "allow" }),
      expect.objectContaining({ ruleId: "competency.attainment.needs-teacher-review", resourceId: suggested.id, effect: "require-approval" }),
      expect.objectContaining({ ruleId: "competency.attainment.teacher-direct", resourceId: suggested.id, action: "approve" }),
      expect.objectContaining({ ruleId: "competency.attainment.teacher-direct", resourceId: direct.id, action: "update" }),
    ]));
  });
});

describe("CLR proof formats (ADR-0009 P1)", () => {
  it("issues an embedded eddsa-rdfc-2022 proof on request, on the CLR and each nested achievement, against the published keys", async () => {
    const { d, publisher } = await districtWithClr();
    const [first] = await goals(d);
    await d.ok(d.tokenFor(NF.rivera), "teacher.recordCompetencyAttainment", { params: { offeringId: NF.eng9 }, body: { studentId: NF.amara, frameworkKey: first.frameworkKey, competencyUri: first.competencyUri } });
    const issued = await d.ok(d.tokenFor(NF.amara), "student.exportClr", { body: { mediaType: "application/vc+ld+json" } });
    expect(issued.mediaType).toBe("application/vc+ld+json");
    expect(issued.fileName).toMatch(/\.jsonld$/);
    const clr = JSON.parse(issued.credential) as JsonLdDocument & { proof: { verificationMethod: string }; credentialSubject: { verifiableCredential: JsonLdDocument[] } };

    // The key comes from the issuer profile the district publishes, as a Multikey it controls.
    const profile = publisher.issuerProfile() as { verificationMethod: { id: string; controller: string; publicKeyMultibase: string }[]; assertionMethod: string[] };
    const resolveKey = async (id: string) => {
      const method = profile.verificationMethod.find((m) => m.id === id && profile.assertionMethod.includes(id));
      return method === undefined ? undefined : ed25519PublicKeyFromMultibase(method.publicKeyMultibase);
    };
    expect(clr.proof.verificationMethod).toBe(`${ORIGIN}/credentials/issuer#test-clr`);
    expect(await verifyEddsaRdfc2022Proof(clr, resolveKey, CLR_JSONLD_CONTEXTS)).toMatchObject({ valid: true });
    expect(clr.credentialSubject.verifiableCredential).toHaveLength(2);
    for (const nested of clr.credentialSubject.verifiableCredential) {
      expect(await verifyEddsaRdfc2022Proof(nested, resolveKey, CLR_JSONLD_CONTEXTS)).toMatchObject({ valid: true });
    }
    expect(issued.credential).not.toContain(NF.amara);
    expect(issued.credential).not.toContain(AMARA_SOURCED_ID);

    // Any change to what was signed breaks it.
    const tampered = structuredClone(clr);
    (tampered as unknown as { partial: boolean }).partial = false;
    expect(await verifyEddsaRdfc2022Proof(tampered, resolveKey, CLR_JSONLD_CONTEXTS)).toMatchObject({ valid: false, reason: "invalid_signature" });
    expectError(await d.call(d.tokenFor(NF.amara), "student.exportClr", { body: { mediaType: "application/ld+json" } as never }), 400, "validation-failed");
  });
});

describe("a minor's CLR (ADR-0009)", () => {
  it("is requested by the guardian, within what their relationship reads, and refused to the minor", async () => {
    const { d, publisher } = await districtWithClr();
    const [first] = await goals(d);
    await d.ok(d.tokenFor(NF.rivera), "teacher.recordCompetencyAttainment", { params: { offeringId: NF.eng9 }, body: { studentId: NF.amara, frameworkKey: first.frameworkKey, competencyUri: first.competencyUri } });
    const amara = d.tokenFor(NF.amara);
    // Eligible until the district records a guardian who needs no consent from her.
    expect((await d.ok(amara, "student.exportClr", { body: {} })).mediaType).toBe("application/vc+jwt");

    const { guardian, relationshipId } = await onboard(d, NF.amara, "gina");
    expectError(await d.call(amara, "student.exportClr", { body: {} }), 403, "forbidden");
    const held = await d.ok(guardian, "guardian.childClr", { params: { studentId: NF.amara }, body: {} });
    expect(await achievementsOf(publisher, held.credential)).toEqual(["Biology I", first.code].toSorted());
    expect(d.audit.events()).toEqual(expect.arrayContaining([
      expect.objectContaining({ ruleId: "clr.learner.guardian-held", principalId: NF.amara, effect: "deny" }),
      expect.objectContaining({ ruleId: "guardian.child.read", grantId: relationshipId, resourceKind: "official-grade" }),
      expect.objectContaining({ ruleId: "clr.guardian.issued", resourceId: NF.amara, effect: "allow" }),
    ]));

    // The relationship's classes bound it: narrowed to English 9, Biology is left out.
    const admin = d.tokenFor(NF.admin);
    await d.ok(admin, "admin.updateGuardianScope", { params: { relationshipId }, body: { readableKinds: ["offering", "official-grade"], offeringIds: [NF.eng9] } });
    expect(await achievementsOf(publisher, (await d.ok(guardian, "guardian.childClr", { params: { studentId: NF.amara }, body: {} })).credential)).toEqual([first.code]);
    // Its kinds bound it: without official grades it opens nothing to assert.
    await d.ok(admin, "admin.updateGuardianScope", { params: { relationshipId }, body: { readableKinds: ["offering", "announcement"] } });
    expectError(await d.call(guardian, "guardian.childClr", { params: { studentId: NF.amara }, body: {} }), 404, "not-found");

    // Suspended, the guardian requests nothing, and she is still a minor.
    await d.ok(admin, "admin.updateGuardianScope", { params: { relationshipId }, body: { readableKinds: ["offering", "official-grade"] } });
    await d.ok(admin, "admin.suspendGuardian", { params: { relationshipId }, body: { reason: "court-order-review" } });
    expectError(await d.call(guardian, "guardian.childClr", { params: { studentId: NF.amara }, body: {} }), 404, "not-found");
    expectError(await d.call(amara, "student.exportClr", { body: {} }), 403, "forbidden");

    // No other guardian, and no guardian of another child, reaches her record.
    const other = await onboard(d, NF.elena, "omar");
    expectError(await d.call(other.guardian, "guardian.childClr", { params: { studentId: NF.amara }, body: {} }), 404, "not-found");
  });

  it("is the eligible learner's own once their rights are theirs: their guardian's relationship then needs their consent", async () => {
    const { d } = await districtWithClr();
    const { guardian } = await onboard(d, NF.amara, "gina", { consent: "granted" });
    expect((await d.ok(d.tokenFor(NF.amara), "student.exportClr", { body: {} })).mediaType).toBe("application/vc+jwt");
    expectError(await d.call(guardian, "guardian.childClr", { params: { studentId: NF.amara }, body: {} }), 404, "not-found");
  });

  it("is no learner's own by default, so a minor with no guardian recorded is never served as eligible", async () => {
    const { d } = await districtWithClr(null);
    const amara = d.tokenFor(NF.amara);
    expectError(await d.call(amara, "student.exportClr", { body: {} }), 403, "forbidden");
    expect(d.audit.events().at(-1)).toMatchObject({ effect: "deny", ruleId: "clr.learner.guardian-held", principalId: NF.amara });
    const { guardian } = await onboard(d, NF.amara, "gina");
    expect((await d.ok(guardian, "guardian.childClr", { params: { studentId: NF.amara }, body: {} })).mediaType).toBe("application/vc+jwt");
  });

  it("is never a learner's own in a district that offers no self-service", async () => {
    const { d } = await districtWithClr("none");
    expectError(await d.call(d.tokenFor(NF.amara), "student.exportClr", { body: {} }), 403, "forbidden");
    const { guardian } = await onboard(d, NF.amara, "gina");
    expect((await d.ok(guardian, "guardian.childClr", { params: { studentId: NF.amara }, body: { mediaType: "application/vc+ld+json" } })).mediaType).toBe("application/vc+ld+json");
  });
});
