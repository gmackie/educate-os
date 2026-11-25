#!/usr/bin/env node

// The DISTRICT_CONFIG of the staging district at `staging.educateos.io` (ADR-0017), printed
// minified on stdout so it can be piped straight into its ForgeGraph secret:
//
//   node packages/educateos-district-worker/scripts/staging-district-config.ts \
//     --admin-subject <Access user_uuid> --teacher-subject <staging Nathan user id> |
//     FG_APP=educateos-staging forge secret set DISTRICT_CONFIG --stage staging --stdin
//
// The directory is one school, one active term, one course and one class: an administrator signed in
// through Access, and a test teacher who teaches the class and is known only by their staging Nathan
// user id (the plain `sub` Nathan's MCP tokens carry). Two synthetic students give the teacher's
// roster standing something to cover. `/mcp` runs in Nathan mode against staging Nathan.
// Read on the Durable Object's first start only, except `mcp`, read on every start.

import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

/** The Access team every owner-hosted installation trusts. */
export const ACCESS_ISSUER = "https://gmacko.cloudflareaccess.com";

/** Staging Nathan's origin. */
export const STAGING_NATHAN_ORIGIN = "https://nathan-stg.gmac.io";

/** Staging Nathan's token issuer, under which its MCP tokens' `sub` is the user's id. */
export const STAGING_NATHAN_ISSUER = `${STAGING_NATHAN_ORIGIN}/api/auth`;

/** The staging district's origin; its MCP resource is `<origin>/mcp`. */
export const STAGING_ORIGIN = "https://staging.educateos.io";

/** What the staging district's config is made from. */
export interface StagingDistrictConfigInput {
  /** The administrator's Access subject (user_uuid on the gmacko team). */
  adminSubject: string;
  /** The test teacher's staging Nathan user id. */
  teacherSubject: string;
  /** Optional operator-approved mailbox of the existing synthetic teacher. */
  teacherEmail?: string;
}

/** The staging district's `DISTRICT_CONFIG`, as a `DistrictWorkerConfig` document. */
export function stagingDistrictConfig(input: StagingDistrictConfigInput): Record<string, unknown> {
  for (const [name, value] of Object.entries({ adminSubject: input.adminSubject, teacherSubject: input.teacherSubject })) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error(`${name} is not a subject`);
  }
  const districtId = "dst_staging";
  const schoolId = "sch_staging-high";
  const termId = "trm_staging-current";
  const courseId = "crs_staging-biology";
  const offeringId = "off_staging-bio-p1";
  const admin = "prn_staging-admin";
  const teacher = "prn_staging-teacher";
  const students = ["prn_staging-student-a", "prn_staging-student-b"];
  const year = new Date().getUTCFullYear();
  const staff = (id: string, displayName: string, issuer: string, subject: string) => ({
    id, districtId, kind: "staff", status: "active", displayName, externalIdentities: [{ districtId, issuer, subject }],
  });
  return {
    directory: {
      district: { id: districtId, name: "EducateOS Staging (synthetic)", timeZone: "America/Chicago", trustedIssuers: [ACCESS_ISSUER, STAGING_NATHAN_ISSUER] },
      schools: [{ id: schoolId, districtId, name: "Staging High School", gradeBands: ["9-12"] }],
      terms: [{ id: termId, districtId, name: "Staging term", startsOn: `${year}-01-01`, endsOn: `${year + 1}-12-31`, state: "active" }],
      courses: [{ id: courseId, districtId, title: "Biology I", subject: "science", gradeBand: "9-10" }],
      offerings: [{ id: offeringId, districtId, schoolId, termId, courseId, sectionName: "Period 1" }],
      principals: [
        staff(admin, "Staging administrator", ACCESS_ISSUER, input.adminSubject),
        staff(teacher, "Staging test teacher", STAGING_NATHAN_ISSUER, input.teacherSubject),
        ...students.map((id, i) => ({
          id, districtId, kind: "student", status: "active", displayName: `Synthetic Student ${"AB"[i]}`,
          externalIdentities: [{ districtId, issuer: ACCESS_ISSUER, subject: `staging-student-${i + 1}` }],
        })),
      ],
      enrollments: [
        { id: "enr_staging-1", districtId, offeringId, principalId: teacher, role: "teacher", status: "active" },
        ...students.map((principalId, i) => ({ id: `enr_staging-${i + 2}`, districtId, offeringId, principalId, role: "student", status: "active" })),
      ],
      roleAssignments: [
        { principalId: admin, role: "district-admin", scope: { level: "district", districtId }, source: "local-grant" },
        { principalId: teacher, role: "teacher", scope: { level: "offering", districtId, schoolId, offeringId }, source: "local-grant" },
      ],
    },
    additionalTrustedIssuers: [STAGING_ORIGIN + "/api/auth"],
    ...(input.teacherEmail ? { browserAdmissions: [{ principalId: teacher, email: input.teacherEmail }] } : {}),
    authority: "local",
    mcp: { mode: "nathan", origin: STAGING_ORIGIN, nathanOrigin: STAGING_NATHAN_ORIGIN, allowDrafts: true },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { "admin-subject": { type: "string" }, "teacher-subject": { type: "string" }, "teacher-email": { type: "string" } } });
  if (!values["admin-subject"] || !values["teacher-subject"]) {
    console.error("usage: staging-district-config.ts --admin-subject <Access user_uuid> --teacher-subject <staging Nathan user id>");
    process.exitCode = 2;
  } else {
    process.stdout.write(JSON.stringify(stagingDistrictConfig({ adminSubject: values["admin-subject"], teacherSubject: values["teacher-subject"], ...(values["teacher-email"] ? { teacherEmail: values["teacher-email"] } : {}) })));
  }
}
