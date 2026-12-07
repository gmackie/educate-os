// The deprecated re-exports (ADR-0018, #545): until they are removed, code outside this repository
// that imports the LMS's records from `@educateos/assessment` gets the `@educateos/lms-records`
// originals, not copies, so `instanceof` and schema identity keep working.
import { describe, expect, it } from "vitest";
import * as lmsDurable from "@educateos/lms-records/durable-object-store";
import * as lms from "@educateos/lms-records";
import * as durable from "../src/durable-object-store.ts";
import * as assessment from "../src/index.ts";

describe("@educateos/assessment", () => {
  it("re-exports every runtime export of @educateos/lms-records as the original", () => {
    const own = new Set(["recordFormat"]);
    for (const [name, value] of Object.entries(lms)) {
      if (own.has(name)) continue;
      expect((assessment as Record<string, unknown>)[name], name).toBe(value);
    }
    expect(Object.keys(assessment).toSorted()).toEqual(Object.keys(lms).toSorted());
  });

  it("re-exports the Durable Object store entry point", () => {
    expect(Object.keys(durable).toSorted()).toEqual(Object.keys(lmsDurable).toSorted());
    expect(durable.DurableObjectAssessmentRecordStore).toBe(lmsDurable.DurableObjectAssessmentRecordStore);
    expect(durable.ASSESSMENT_RECORDS_TABLE).toBe("educateos_assessment_records");
  });

  it("keeps its own recordFormat, which accepts both spellings and writes the new one", () => {
    const format = assessment.recordFormat("rubric-release.v1");
    expect(format.parse("educateos.rubric-release.v1")).toBe("educateos.rubric-release.v1");
    expect(format.parse("schoolos.rubric-release.v1")).toBe("schoolos.rubric-release.v1"); // rename-educateos: keep
    expect(format.safeParse("other.rubric-release.v1").success).toBe(false);
    expect(format.options).toEqual(lms.recordFormat("rubric-release.v1").options);
  });
});
