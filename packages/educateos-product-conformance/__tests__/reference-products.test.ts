// The attendance and play contracts, run against the in-test reference product: one that follows
// the profile passes every check, and each rule it breaks fails the check that names it.
import { describe, expect, it } from "vitest";
import { routeFetch } from "@educateos/provider-fakes";
import { CONFORMANCE_CHECKS, createTestIssuer, runConformance, type ProductName } from "../src/index.ts";
import { referenceProduct, type ReferenceFault } from "./reference-product.ts";

const ISSUER = "https://educateos.district.example";
const TEACHER = "prn_dst-teacher-one";
const STUDENT = "prn_dst-student-one";
const CLASS = "off_dst-class-one";
const DISTRICT = "dst_district";
const CLIENT = "https://agent.district.example/client.json";

const PRODUCTS: Record<"attendance" | "play", { url: string; answers: Record<string, unknown>; probes: { read: { tool: string; arguments: Record<string, unknown> }; studentData: { tool: string; arguments: Record<string, unknown> } } }> = {
  attendance: {
    url: "https://attendance.district.example/mcp",
    answers: {
      get_class_attendance: { classId: CLASS, from: "2026-11-02", to: "2026-11-02", records: [] },
      get_student_attendance: { studentId: STUDENT, records: [], totals: { present: 0, absent: 0, tardy: 0, excused: 0 } },
    },
    probes: {
      read: { tool: "get_class_attendance", arguments: { classId: CLASS, from: "2026-11-02" } },
      studentData: { tool: "get_student_attendance", arguments: { studentId: STUDENT, from: "2026-11-02", to: "2026-11-06" } },
    },
  },
  play: {
    url: "https://play.district.example/mcp",
    answers: {
      list_play_activities: { classId: CLASS, activities: [] },
      get_class_mastery: { classId: CLASS, students: [] },
    },
    probes: {
      read: { tool: "list_play_activities", arguments: { classId: CLASS } },
      studentData: { tool: "get_class_mastery", arguments: { classId: CLASS } },
    },
  },
};

async function run(product: "attendance" | "play", faults: ReferenceFault[] = [], senderBinding?: "dpop" | "bearer") {
  const issuer = await createTestIssuer(ISSUER);
  const spec = PRODUCTS[product];
  const fetch = routeFetch({
    [spec.url]: referenceProduct({
      product,
      mcpUrl: spec.url,
      district: DISTRICT,
      issuer: { issuer: ISSUER, jwks: issuer.jwks() },
      teachers: [TEACHER],
      answers: spec.answers,
      faults,
    }),
  });
  return runConformance({
    product: product satisfies ProductName,
    mcpUrl: spec.url,
    fetch,
    tokens: issuer,
    subject: { principal: TEACHER, district: DISTRICT, clientId: CLIENT },
    probes: spec.probes,
    ...(senderBinding === undefined ? {} : { senderBinding }),
  });
}

const failing = (report: Awaited<ReturnType<typeof run>>) => report.checks.filter((c) => c.status === "fail").map((c) => c.id).toSorted();

describe.each(["attendance", "play"] as const)("the %s contract against a profile-following product", (product) => {
  it("passes every check and is conformant", async () => {
    const report = await run(product);
    expect(report.checks.map((c) => c.id)).toEqual(Object.keys(CONFORMANCE_CHECKS));
    expect(report.checks.filter((c) => c.status !== "pass")).toEqual([]);
    expect(report).toMatchObject({ product, contractVersion: "1.0.0", passed: true, conformant: true });
  });

  it("is never conformant when run with bearer tokens", async () => {
    const report = await run(product, [], "bearer");
    expect(report.passed).toBe(false);
    expect(failing(report)).toEqual(["read.delegated", "tools.input-schemas", "tools.names", "tools.read-only-hints"]);
  });
});

describe("each check catches the rule it names", () => {
  it.each([
    ["accept-service-accounts", ["auth.service-account"]],
    ["ignore-district", ["auth.other-district"]],
    ["ignore-tool-scope", ["auth.missing-tool-scope"]],
    ["accept-bearer", ["auth.missing-proof", "auth.unbound-token"]],
    ["long-lifetimes", ["auth.overlong-lifetime"]],
  ] as const)("%s fails %j", async (fault, checks) => {
    const report = await run("attendance", [fault]);
    expect(failing(report)).toEqual([...checks].toSorted());
    expect(report).toMatchObject({ passed: false, conformant: false });
  });
});
