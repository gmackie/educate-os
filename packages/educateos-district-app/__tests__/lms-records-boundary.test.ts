import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * ADR-0018 ratchet (#545): the LMS's records package, `@educateos/lms-records`, is imported only by
 * the LMS and the code that composes or exercises it. Everything else reaches the LMS's records
 * through the `LmsProvider` port (`src/lms-provider.ts`) or `AssessmentRecordQueries`, so the
 * records can move to CourseKeep without changing their callers.
 */
const LMS_PACKAGES: ReadonlySet<string> = new Set([
  // The LMS itself.
  "educateos-lms-records",
  "educateos-quizzes",
  "educateos-discussions",
  "educateos-ocs",
  // Deployments, demos and gates that run the whole LMS.
  "educateos-district-worker",
  "educateos-demo",
  "educateos-pilot-gate",
  "educateos-harness",
  // Shared test data.
  "educateos-fixtures",
]);

/** In `educateos-district-app`, the composition root that builds the LMS and its `LmsProvider`. */
const DISTRICT_APP_ROOT: ReadonlySet<string> = new Set([
  "packages/educateos-district-app/src/app.ts",
  "packages/educateos-district-app/src/stores.ts",
  "packages/educateos-district-app/src/durable-stores.ts",
  "packages/educateos-district-app/src/lms-provider.ts",
]);

/**
 * Files outside the LMS that still import `@educateos/lms-records`. A new file fails. When a file
 * stops importing it, delete its row in the same change, so the list only shrinks.
 */
const PINNED_IMPORTERS: ReadonlySet<string> = new Set([
  // The deprecated re-exports, for code outside this repository. Removed after one release.
  "packages/educateos-assessment/src/durable-object-store.ts",
  "packages/educateos-assessment/src/index.ts",
  // EducateOS's assessment: record types it shares with the LMS (criterion and rubric release IDs,
  // submission items and digests), and `AssessmentService`, through which it writes suggestions.
  "packages/educateos-assessment-ai/src/ai-feedback.ts",
  "packages/educateos-assessment-ai/src/durable-object-store.ts",
  "packages/educateos-assessment-ai/src/model.ts",
  "packages/educateos-assessment-ai/src/sandbox.ts",
  "packages/educateos-assessment-ai/src/service.ts",
  "packages/educateos-assessment-ai/src/views.ts",
  "packages/educateos-assessment-ci/src/ci.ts",
  "packages/educateos-assessment-ci/src/durable-object-store.ts",
  "packages/educateos-assessment-ci/src/entry-points.ts",
  "packages/educateos-assessment-ci/src/model.ts",
  "packages/educateos-assessment-ci/src/rubric.ts",
  "packages/educateos-assessment-ci/src/runs.ts",
  "packages/educateos-assessment-ci/src/sdk.ts",
  "packages/educateos-assessment-sdk/src/assessmentCi.ts",
  "packages/educateos-assessment-sdk/src/educateos.ts",
  // District services and routes that take LMS record types or services.
  "packages/educateos-district-app/src/adapters.ts",
  "packages/educateos-district-app/src/clr.ts",
  "packages/educateos-district-app/src/communication/model.ts",
  "packages/educateos-district-app/src/communication/service.ts",
  "packages/educateos-district-app/src/course-install.ts",
  // Parses an imported export's records before restoring them through the port.
  "packages/educateos-district-app/src/district-import.ts",
  "packages/educateos-district-app/src/gadget-assessment.ts",
  "packages/educateos-district-app/src/guardians.ts",
  "packages/educateos-district-app/src/quizzes.ts",
  "packages/educateos-district-app/src/routes.ts",
  // LTI: assignment IDs for tool columns, and the record store for the admin services.
  "packages/educateos-lti-district/src/admin.ts",
  "packages/educateos-lti-district/src/approvals.ts",
  "packages/educateos-lti-district/src/classroom-admin.ts",
  "packages/educateos-lti-district/src/columns.ts",
  // Portability: feedback anchors and states in the archive format.
  "packages/educateos-portability/src/archive.ts",
  "packages/educateos-portability/src/records.ts",
  "packages/educateos-portability/src/sources.ts",
]);

const IMPORT = /\b(?:from|import)\s*\(?\s*["']@educateos\/lms-records(?:\/[\w-]+)?["']/;
const SKIPPED_DIRS: ReadonlySet<string> = new Set(["node_modules", "dist", ".wrangler", "__tests__"]);
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : sourceFiles(path);
    return /\.[cm]?tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** Every non-test file outside the LMS and the composition root that imports the package. */
function importers(): string[] {
  const packages = join(ROOT, "packages");
  const found: string[] = [];
  for (const pkg of readdirSync(packages, { withFileTypes: true })) {
    if (!pkg.isDirectory() || LMS_PACKAGES.has(pkg.name)) continue;
    for (const file of sourceFiles(join(packages, pkg.name))) {
      const path = relative(ROOT, file);
      if (!DISTRICT_APP_ROOT.has(path) && IMPORT.test(readFileSync(file, "utf8"))) found.push(path);
    }
  }
  return found.toSorted();
}

describe("LMS records package boundary (ADR-0018)", () => {
  it("only the LMS, its composition root and the pinned files import @educateos/lms-records", () => {
    const unpinned = importers().filter((path) => !PINNED_IMPORTERS.has(path));
    expect(unpinned, "Reach the LMS's records through the LmsProvider port or AssessmentRecordQueries instead").toEqual([]);
  });

  it("the pinned list only shrinks", () => {
    const current = new Set(importers());
    const stale = [...PINNED_IMPORTERS].filter((path) => !current.has(path));
    expect(stale, "Delete these rows from PINNED_IMPORTERS in lms-records-boundary.test.ts").toEqual([]);
  });
});
