// The staging district's seed (ADR-0017), built by scripts/staging-district-config.ts: its
// DISTRICT_CONFIG secret must parse, fit in one secret, run `/mcp` in Nathan mode against staging
// Nathan at the staging hostname, and link the test teacher only by their Nathan user id.

import { describe, expect, it } from "vitest";
import {
  ACCESS_ISSUER, STAGING_NATHAN_ISSUER, STAGING_NATHAN_ORIGIN, stagingDistrictConfig,
} from "../scripts/staging-district-config.ts";
import { STAGING_DISTRICT_DEPLOYMENTS } from "../../../scripts/production/staging-districts.ts";
import { readDistrictWorkerConfig } from "../src/config.ts";

describe("the staging district's config", () => {
  const text = JSON.stringify(stagingDistrictConfig({
    adminSubject: "00000000-0000-0000-0000-000000000000", teacherSubject: "u_TestTeacher123",
  }));
  const config = readDistrictWorkerConfig(text);

  it("fits in one Workers secret and trusts Access and staging Nathan", () => {
    expect(new TextEncoder().encode(text).byteLength).toBeLessThan(5000);
    expect(config.directory.district.trustedIssuers).toEqual([ACCESS_ISSUER, STAGING_NATHAN_ISSUER]);
  });

  it("serves /mcp in Nathan mode at the deployed hostname", () => {
    expect(config.mcp).toMatchObject({
      mode: "nathan", nathanOrigin: STAGING_NATHAN_ORIGIN, origin: `https://${STAGING_DISTRICT_DEPLOYMENTS[0]!.hostname}`,
    });
  });

  it("links the teacher by their Nathan user id and has them teach the one class", () => {
    const teacher = config.directory.principals.find((p) => p.id === "prn_staging-teacher")!;
    expect(teacher.externalIdentities).toEqual([{ districtId: "dst_staging", issuer: STAGING_NATHAN_ISSUER, subject: "u_TestTeacher123" }]);
    expect(config.directory.roleAssignments.filter((r) => r.principalId === teacher.id).map((r) => r.role)).toEqual(["teacher"]);
    expect(config.directory.enrollments.filter((e) => e.role === "student")).toHaveLength(2);
  });
});

it("refuses a subject that is not an id", () => {
  expect(() => stagingDistrictConfig({ adminSubject: "a b", teacherSubject: "t" })).toThrow(/adminSubject/);
});
