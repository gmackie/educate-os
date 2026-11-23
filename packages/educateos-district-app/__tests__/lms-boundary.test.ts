import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * ADR-0018 ratchet: code outside LMS-lite's own services reaches its records only through those
 * services or the `LmsProvider` port (`DistrictApp.lms`, `src/lms-provider.ts`), never by reading
 * the stores directly.
 *
 * LMS-lite's records are the `assessment`, `gradebooks`, `courseContent`, `quizzes` and
 * `discussions` stores and the announcements in `communication`. Each file below still reads them
 * directly, up to the count shown. A new file, or a higher count, fails. When a file reads them less
 * often, lower its count (or delete its row) in the same change so the ratchet only tightens.
 */
const ALLOWED_DIRECT_READS: Readonly<Record<string, number>> = {
  // Composition root: builds the LMS-lite services (AssessmentService, GradebookService, quizzes,
  // discussions, course content) per request, which are LMS-lite itself.
  "packages/educateos-district-app/src/app.ts": 10,
  // The Classroom and LTI admin services take the store itself.
  "packages/educateos-district-worker/src/lti.ts": 2,
  // Public demo gradebooks.
  "packages/educateos-demo/src/grades/gradebooks.ts": 3,
};

/** LMS-lite's own implementation of the `LmsProvider` port, which reads its stores by design. */
const LMS_LITE_IMPLEMENTATION: ReadonlySet<string> = new Set(["packages/educateos-district-app/src/lms-provider.ts"]);

const DIRECT_READ = /stores\.(?:assessment|gradebooks|courseContent|quizzes|discussions)\b|communication\.announcements\b/g;
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function directReads(): Record<string, number> {
  const packages = join(ROOT, "packages");
  const counts: Record<string, number> = {};
  for (const pkg of readdirSync(packages, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const src = join(packages, pkg.name, "src");
    let files: string[];
    try {
      files = sourceFiles(src);
    } catch {
      continue;
    }
    for (const file of files) {
      const found = readFileSync(file, "utf8").match(DIRECT_READ)?.length ?? 0;
      const path = relative(ROOT, file);
      if (found > 0 && !LMS_LITE_IMPLEMENTATION.has(path)) counts[path] = found;
    }
  }
  return counts;
}

describe("LMS-lite store boundary (ADR-0018)", () => {
  it("no file reads LMS-lite stores more often than the ratchet allows", () => {
    const over = Object.entries(directReads())
      .filter(([file, count]) => count > (ALLOWED_DIRECT_READS[file] ?? 0))
      .map(([file, count]) => `${file}: ${count} direct reads (allowed ${ALLOWED_DIRECT_READS[file] ?? 0})`);
    expect(over, "Reach LMS-lite through its services or the LmsProvider port instead").toEqual([]);
  });

  it("the ratchet only tightens", () => {
    const counts = directReads();
    const slack = Object.entries(ALLOWED_DIRECT_READS)
      .filter(([file, allowed]) => (counts[file] ?? 0) < allowed)
      .map(([file, allowed]) => `${file}: allowed ${allowed}, now ${counts[file] ?? 0}`);
    expect(slack, "Lower these counts in lms-boundary.test.ts").toEqual([]);
  });
});
