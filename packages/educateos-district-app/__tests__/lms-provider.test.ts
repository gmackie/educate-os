import type { GradeRouteReader, GradeRouteSummary, OfferingId, PrincipalId } from "@educateos/contracts";
import { describe, expect, it } from "vitest";
import { exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet } from "jose";
import { NORTHFIELD } from "@educateos/fixtures";
import { DistrictGrantRefusedError, fakeCourseKeep, type FakeCourseKeep } from "@educateos/provider-fakes";
import { lmsLiteProvider, type LmsLiteStores, type LmsProvider, type LmsRecords } from "../src/lms-provider.ts";
import { DISTRICT_GRANT_SCOPE, DISTRICT_GRANT_TYPE, districtGrants, remoteLmsProvider, type DistrictSigningKey } from "../src/lms-provider-remote.ts";
import { inMemoryDistrictStores } from "../src/stores.ts";
import { bootDistrict, NF, studentSubmitsEssay, teacherSetsUpEssay } from "./support.ts";

const ISSUER = "https://school.northfield.example";
const COURSEKEEP_URL = "https://lms.northfield.example";
const DISTRICT = NORTHFIELD.district.id;

/** A district signing key and the JWKS CourseKeep trusts it under. */
async function districtKey(): Promise<{ key: DistrictSigningKey; jwks: JSONWebKeySet }> {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const kid = "eos-mcp-test";
  return { key: { kid, alg: "ES256", privateKey }, jwks: { keys: [{ ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" }] } };
}

/**
 * CourseKeep as a fake entrypoint over LMS-lite's records in `stores` (the records it would hold),
 * verifying each grant the district signs with `key`.
 */
function coursekeepOver(stores: LmsLiteStores, { key, jwks }: Awaited<ReturnType<typeof districtKey>>) {
  const service = fakeCourseKeep({ issuer: ISSUER, jwks, audience: COURSEKEEP_URL, district: DISTRICT, records: lmsLiteProvider(stores).records });
  const grants = districtGrants({ issuer: ISSUER, audience: COURSEKEEP_URL, districtId: DISTRICT, signingKey: async () => key });
  return { service, grants };
}

/** One implementation of the LMS seam: how to boot a district on it and build it over stores. */
interface Backend {
  readonly kind: LmsProvider["kind"];
  boot(): Promise<Awaited<ReturnType<typeof bootDistrict>> & { coursekeep?: FakeCourseKeep<LmsRecords> }>;
  provider(stores: LmsLiteStores, gradeRoutes?: GradeRouteReader): Promise<LmsProvider>;
}

const BACKENDS: readonly Backend[] = [
  {
    kind: "lms-lite",
    boot: () => bootDistrict(NORTHFIELD),
    provider: async (stores, gradeRoutes) => lmsLiteProvider(stores, gradeRoutes),
  },
  {
    kind: "coursekeep",
    async boot() {
      const key = await districtKey();
      let coursekeep: FakeCourseKeep<LmsRecords> | undefined;
      const district = await bootDistrict(NORTHFIELD, {
        coursekeep: (stores) => {
          const built = coursekeepOver(stores, key);
          coursekeep = built.service;
          return built;
        },
      });
      return { ...district, coursekeep: coursekeep! };
    },
    async provider(stores, gradeRoutes) {
      return remoteLmsProvider({ ...coursekeepOver(stores, await districtKey()), ...(gradeRoutes === undefined ? {} : { gradeRoutes }) });
    },
  },
];

describe.each(BACKENDS)("the LMS seam (ADR-0018) over $kind", (backend) => {
  it("resolves an assignment's and a submission's offering", async () => {
    const district = await backend.boot();
    const { assignment } = await teacherSetsUpEssay(district);
    const { receipt } = await studentSubmitsEssay(district, assignment.id);
    const offeringId = NF.eng9;

    expect(district.app.lms.kind).toBe(backend.kind);
    expect(await district.app.lms.records.assignmentOffering(assignment.id)).toBe(offeringId);
    expect(await district.app.lms.records.submissionOwner(receipt.submissionId)).toEqual({ offeringId, studentPrincipalId: NF.amara });
    expect((await district.app.lms.records.assignmentsIn(NORTHFIELD.district.id, offeringId)).map((a) => a.id)).toContain(assignment.id);
  });

  it("answers undefined or nothing for records it does not hold", async () => {
    const district = await backend.boot();
    expect(await district.app.lms.records.assignmentOffering("asg_missing")).toBeUndefined();
    expect(await district.app.lms.records.submissionOwner("sub_missing")).toBeUndefined();
    expect(await district.app.lms.records.assignmentsIn(NORTHFIELD.district.id, "off_missing")).toEqual([]);
  });

  it("answers the narrow record queries the archive, CLR, health and grade return use", async () => {
    const district = await backend.boot();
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

  it("answers the course outline, discussion boards and export queries", async () => {
    const district = await backend.boot();
    const { assignment } = await teacherSetsUpEssay(district);
    const local = lmsLiteProvider(district.stores).records;
    const eng9 = NF.eng9 as OfferingId;
    const records = district.app.lms.records;
    expect(await records.courseOutline(eng9)).toEqual(await local.courseOutline(eng9));
    expect(await records.discussionBoards([eng9])).toEqual(await local.discussionBoards([eng9]));
    expect((await records.exportAssessment()).assignments.map((a) => a.id)).toEqual([assignment.id]);
    expect(await records.exportOffering(eng9)).toEqual(await local.exportOffering(eng9));
  });

  it("reports where each offering's official grades go, keeping unset apart from kept", async () => {
    const routes: Record<string, GradeRouteSummary> = {
      off_kept: { authority: "local" },
      off_canvas: { authority: "lms:canvas", via: "lti-ags" },
      off_classroom: { authority: "lms:google-classroom", via: "google-classroom", courseId: "880000000001" },
    };
    const lms = await backend.provider(inMemoryDistrictStores(NORTHFIELD), { routeFor: async (id) => routes[id], list: async () => [] });
    const grades = async (id: string) => (await lms.bindingFor(id as OfferingId)).officialGrades;

    expect(await grades("off_none")).toEqual({ state: "unset" });
    expect(await grades("off_kept")).toEqual({ state: "kept", authority: "local" });
    expect(await grades("off_canvas")).toEqual({ state: "returned", authority: "lms:canvas", via: "lti-ags" });
    expect(await grades("off_classroom")).toEqual({ state: "returned", authority: "lms:google-classroom", via: "google-classroom", courseId: "880000000001" });
    expect((await lms.bindingFor("off_none" as OfferingId)).records).toBe(backend.kind);

    // Without grade routes at all, nothing is kept or returned: every offering is unset.
    expect((await (await backend.provider(inMemoryDistrictStores(NORTHFIELD))).bindingFor("off_kept" as OfferingId)).officialGrades).toEqual({ state: "unset" });
  });
});

describe("the remote LMS provider over CourseKeep (ADR-0018 amendment 3)", () => {
  it("names the person each call serves, and no one for a background read", async () => {
    const district = await BACKENDS[1]!.boot();
    const admin = NORTHFIELD.roleAssignments.find((r) => r.role === "district-admin")!.principalId;
    await district.ok(district.tokenFor(admin), "admin.health");
    expect(district.coursekeep!.calls.at(-1)).toMatchObject({ query: "counts", sub: admin });

    await district.app.lms.records.counts();
    expect(district.coursekeep!.calls.at(-1)).toMatchObject({ query: "counts", sub: undefined });

    // Every call carries a fresh grant.
    const jtis = district.coursekeep!.calls.map((c) => c.jti);
    expect(new Set(jtis).size).toBe(jtis.length);
  });

  it("refuses the whole-district import, which restores only into LMS-lite", async () => {
    const lms = await BACKENDS[1]!.provider(inMemoryDistrictStores(NORTHFIELD));
    await expect(lms.restore.importOffering(NF.eng9 as OfferingId, {})).rejects.toMatchObject({ code: "conflict" });
  });

  it("releases each RPC target after its call", async () => {
    let disposed = 0;
    const records = lmsLiteProvider(inMemoryDistrictStores(NORTHFIELD)).records;
    const lms = remoteLmsProvider({
      service: { forDistrict: () => ({ ...records, [Symbol.dispose]: () => void disposed++ }) },
      grants: async () => "grant",
    });
    await lms.recordsFor(NF.amara as PrincipalId).counts();
    await expect(remoteLmsProvider({
      service: { forDistrict: () => ({ ...records, counts: async () => { throw new Error("down"); }, [Symbol.dispose]: () => void disposed++ }) },
      grants: async () => "grant",
    }).records.counts()).rejects.toThrow("down");
    expect(disposed).toBe(2);
  });
});

describe("CourseKeep refuses grants that are not the district's own read grant", () => {
  async function world() {
    const key = await districtKey();
    const { service } = coursekeepOver(inMemoryDistrictStores(NORTHFIELD), key);
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: ISSUER, aud: COURSEKEEP_URL, district: DISTRICT, scope: DISTRICT_GRANT_SCOPE, sub: NF.amara, iat: now, exp: now + 60, jti: crypto.randomUUID() };
    const sign = (over: Record<string, unknown> = {}, header: Record<string, unknown> = {}, signer = key.key) =>
      new SignJWT(Object.fromEntries(Object.entries({ ...claims, ...over }).filter(([, v]) => v !== undefined)))
        .setProtectedHeader({ alg: "ES256", typ: DISTRICT_GRANT_TYPE, kid: signer.kid, ...header })
        .sign(signer.privateKey);
    const read = async (grant: string) => service.forDistrict(grant).counts();
    return { sign, read, now, service };
  }

  it("accepts the district's own grant, with or without a person", async () => {
    const { sign, read } = await world();
    await expect(read(await sign())).resolves.toEqual({ assignments: 0, submissions: 0 });
    await expect(read(await sign({ sub: undefined }))).resolves.toEqual({ assignments: 0, submissions: 0 });
  });

  it.each([
    ["for another district", { district: "dst_riverbend" }],
    ["with another scope", { scope: "lms:read" }],
    ["with no district", { district: undefined }],
    ["expired", { iat: -600, exp: -540 }],
    ["living longer than 300 s", { exp: 301 }],
    ["with no jti", { jti: undefined }],
    ["for another audience", { aud: "https://lms.elsewhere.example" }],
    ["for several audiences", { aud: [COURSEKEEP_URL, "https://lms.elsewhere.example"] }],
    ["from another issuer", { iss: "https://school.elsewhere.example" }],
  ])("refuses a grant %s", async (_, over) => {
    const { sign, read, now } = await world();
    // Times are given relative to now.
    const timed = Object.fromEntries(Object.entries(over).map(([k, v]) => [k, (k === "iat" || k === "exp") && typeof v === "number" ? now + v : v]));
    await expect(read(await sign(timed))).rejects.toBeInstanceOf(DistrictGrantRefusedError);
  });

  it("refuses an access token, an unnamed key and another key", async () => {
    const { sign, read } = await world();
    await expect(read(await sign({}, { typ: "at+jwt" }))).rejects.toBeInstanceOf(DistrictGrantRefusedError);
    await expect(read(await sign({}, { kid: undefined }))).rejects.toBeInstanceOf(DistrictGrantRefusedError);
    const other = await districtKey();
    await expect(read(await sign({}, {}, other.key))).rejects.toBeInstanceOf(DistrictGrantRefusedError);
  });

  it("opens only the record read queries", async () => {
    const { sign, service } = await world();
    const opened = service.forDistrict(await sign());
    expect(Object.keys(opened).toSorted()).toEqual([
      "assignmentOffering", "assignmentsIn", "counts", "courseOutline", "discussionBoards", "exportAssessment",
      "exportOffering", "officialGradeVersion", "studentGradeVersions", "studentSubmissions", "submissionOwner",
    ]);
  });
});
