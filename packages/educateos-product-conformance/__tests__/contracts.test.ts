// The committed contracts are what generation writes, and they say what the documents say.
import { describe, expect, it } from "vitest";
import { TOOL_PRODUCTS } from "@educateos/external-mcp/lms-tools";
import { staleFiles } from "../scripts/generate-lms-schemas.ts";
import { PRODUCTS, productContract } from "../src/index.ts";

describe("the product contracts", () => {
  it("are not stale: run `node scripts/generate-lms-schemas.ts` after changing a route or a schema", async () => {
    expect(await staleFiles()).toEqual([]);
  });

  it("give CourseKeep exactly the 28 tools ADR-0018 classifies as lms", () => {
    const lms = Object.entries(TOOL_PRODUCTS).filter(([, product]) => product === "lms").map(([name]) => name).toSorted();
    expect(lms).toHaveLength(28);
    expect(productContract("lms").tools.map((t) => t.name)).toEqual(lms);
  });

  it("name the attendance and play tools of the v1 documents", () => {
    expect(productContract("attendance").tools.map((t) => t.name)).toEqual([
      "correct_attendance", "get_chronic_absence_report", "get_class_attendance", "get_student_attendance", "record_attendance",
    ]);
    expect(productContract("play").tools.map((t) => t.name)).toEqual([
      "get_class_mastery", "get_standards_coverage", "get_student_mastery", "list_play_activities", "list_students_needing_help",
    ]);
  });

  it.each(PRODUCTS)("keep %s's rules consistent", (product) => {
    const contract = productContract(product);
    const prefix = `${product}:`;
    for (const tool of contract.tools) {
      expect(tool.scope.startsWith(prefix), tool.name).toBe(true);
      expect(tool.readOnly, tool.name).toBe(tool.effect === "read");
      expect(tool.teacherApproval === "never", tool.name).toBe(tool.effect === "read");
      expect(tool.autoApprovable === null, tool.name).toBe(tool.effect === "read");
      expect(tool.inputSchema.$schema, tool.name).toBe("https://json-schema.org/draft/2020-12/schema");
      expect(tool.outputSchema.$schema, tool.name).toBe("https://json-schema.org/draft/2020-12/schema");
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    }
    for (const role of ["read", "studentData"] as const) {
      const probe = contract.tools.find((t) => t.name === contract.probes[role]);
      expect(probe?.effect).toBe("read");
    }
    expect(contract.tools.find((t) => t.name === contract.probes.studentData)?.studentData).toBe(true);
  });

  it("require a teacher's approval for every attendance write", () => {
    for (const tool of productContract("attendance").tools.filter((t) => t.effect !== "read")) expect(tool.teacherApproval).toBe("always");
  });
});
