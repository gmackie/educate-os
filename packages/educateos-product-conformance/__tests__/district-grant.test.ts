// The district grant checks, run against the in-memory CourseKeep fake (provider-fakes) over LMS-lite's
// records: the reference for what CourseKeep's entrypoint must do with a district's grants.
import { describe, expect, it } from "vitest";
import { NORTHFIELD } from "@educateos/fixtures";
import { inMemoryDistrictStores, lmsLiteProvider } from "@educateos/district-app";
import { fakeCourseKeep } from "@educateos/provider-fakes";
import { createTestIssuer, DISTRICT_GRANT_CHECKS, runDistrictGrantConformance } from "../src/index.ts";

const ISSUER = "https://school.northfield.example";
const AUDIENCE = "https://lms.northfield.example";
const DISTRICT = NORTHFIELD.district.id;
const SUBJECT = "prn_nf-student-amara";

async function world() {
  const signer = await createTestIssuer(ISSUER);
  const untrusted = await createTestIssuer(ISSUER);
  const records = lmsLiteProvider(inMemoryDistrictStores(NORTHFIELD)).records;
  return { signer, untrusted, records };
}

describe("district grant conformance (ADR-0018 amendment 3)", () => {
  it("the CourseKeep fake passes every check", async () => {
    const { signer, untrusted, records } = await world();
    const target = fakeCourseKeep({ issuer: ISSUER, jwks: signer.jwks(), audience: AUDIENCE, district: DISTRICT, records });
    const report = await runDistrictGrantConformance({ target, signer, untrusted, audience: AUDIENCE, district: DISTRICT, subject: SUBJECT });
    expect(report.checks.filter((c) => c.status !== "pass")).toEqual([]);
    expect(report.checks.map((c) => c.id)).toEqual(Object.keys(DISTRICT_GRANT_CHECKS));
    expect(report.conformant).toBe(true);
  });

  it("fails a target that answers without checking the grant, or that takes writes", async () => {
    const { signer, untrusted, records } = await world();
    const target = { forDistrict: () => ({ ...records, importAssessment: async () => undefined }) };
    const report = await runDistrictGrantConformance({ target, signer, untrusted, audience: AUDIENCE, district: DISTRICT, subject: SUBJECT });
    expect(report.conformant).toBe(false);
    expect(report.checks.filter((c) => c.status === "fail").map((c) => c.id)).toEqual(
      Object.keys(DISTRICT_GRANT_CHECKS).filter((id) => !["grant.queries", "grant.background"].includes(id)),
    );
  });

  it("skips the refusals when the baseline grant is not answered", async () => {
    const { signer, untrusted, records } = await world();
    // Trusts another district's issuer only: nothing is answered.
    const target = fakeCourseKeep({ issuer: ISSUER, jwks: untrusted.jwks(), audience: AUDIENCE, district: DISTRICT, records });
    const report = await runDistrictGrantConformance({ target, signer, untrusted: signer, audience: AUDIENCE, district: DISTRICT, subject: SUBJECT });
    expect(report.checks.find((c) => c.id === "grant.queries")?.status).toBe("fail");
    expect(report.checks.find((c) => c.id === "grant.other-district")?.status).toBe("skip");
  });
});
