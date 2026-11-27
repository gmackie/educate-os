// The OneRoster export for Apple School Manager: a district administrator downloads it as one ZIP
// of OneRoster 1.1 CSV files, decided and audited as the district export is; a teacher or a student
// is refused, and so is anyone with no token.
import { describe, expect, it } from "vitest";
import { readZip } from "@educateos/zip";
import { bootDistrict, expectError, NF } from "./support.ts";

const LIMITS = { maxEntries: 16, maxEntryBytes: 1 << 20, maxTotalBytes: 1 << 22, maxCompressionRatio: 100 };
const PATH = "https://district.example/api/admin/roster-export/oneroster";

describe("the OneRoster export for Apple School Manager", () => {
  it("answers a district administrator the ZIP as a download, and audits the decision", async () => {
    const district = await bootDistrict();
    const response = await district.app.fetch(new Request(PATH, { headers: { authorization: `Bearer ${district.tokenFor(NF.admin)}` } }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="oneroster-apple-school-manager.zip"');
    const zip = await readZip(new Uint8Array(await response.arrayBuffer()), LIMITS);
    expect([...zip.files.keys()]).toStrictEqual([
      "manifest.csv", "orgs.csv", "academicSessions.csv", "courses.csv", "classes.csv", "users.csv", "enrollments.csv",
    ]);
    const users = new TextDecoder().decode(zip.files.get("users.csv")!);
    expect(users).toContain("prn-nf-student-amara");
    expect(users).not.toContain("guardian");
    const decision = district.audit.events().filter((e) => e.principalId === NF.admin && e.action === "export").at(-1);
    expect(decision).toMatchObject({ effect: "allow", ruleId: "admin.district.export" });
  });

  it("summarizes the export for an administrator, with what ASM may refuse", async () => {
    const district = await bootDistrict();
    const summary = await district.ok(district.tokenFor(NF.admin), "admin.oneRosterExportSummary");
    expect(summary.version).toBe("1.1");
    expect(summary.counts.classes).toBeGreaterThan(0);
    expect(summary.warnings.filter((w) => w.code === "missing-email").map((w) => w.sourcedId)).toContain("prn-nf-student-dmitri");
  });

  it("refuses teachers, students and callers with no token", async () => {
    const district = await bootDistrict();
    for (const who of [NF.rivera, NF.amara]) {
      const response = await district.app.fetch(new Request(PATH, { headers: { authorization: `Bearer ${district.tokenFor(who)}` } }));
      expect([403, 404]).toContain(response.status);
      expect(response.headers.get("content-type")).not.toBe("application/zip");
      expectError(await district.call(district.tokenFor(who), "admin.oneRosterExportSummary"), response.status, response.status === 403 ? "forbidden" : "not-found");
    }
    const anonymous = await district.app.fetch(new Request(PATH));
    expect(anonymous.status).toBe(401);
  });
});

describe("course-scoped SIS delivery", () => {
  it.each(["classcheck", "playtrek"])("exports the selected offering with canonical IDs for %s", async product => {
    const district = await bootDistrict();
    const path = `https://district.example/api/admin/roster-export/${product}/offerings/off_nf-bio-fall-p2`;
    const download = (who: Parameters<typeof district.tokenFor>[0]) => district.app.fetch(new Request(path, {
      headers: { authorization: `Bearer ${district.tokenFor(who)}` },
    }));
    const response = await download(NF.admin);
    expect(response.status).toBe(200);
    const zip = await readZip(new Uint8Array(await response.arrayBuffer()), LIMITS);
    const users = new TextDecoder().decode(zip.files.get("users.csv"));
    const classes = new TextDecoder().decode(zip.files.get("classes.csv"));
    const manifest = new TextDecoder().decode(zip.files.get("manifest.csv"));
    expect(manifest).toContain("manifest.version,1.0");
    expect(manifest).toContain("oneroster.version,1.2");
    expect(manifest).toContain("file.roles,bulk");
    expect(new TextDecoder().decode(zip.files.get("roles.csv"))).toContain(NF.amara);
    expect(users).toContain(NF.amara);
    expect(users).not.toContain(NF.rivera);
    expect(classes).toContain("off_nf-bio-fall-p2");
    expect(classes).not.toContain("off_nf-eng9-fall-p3");
    expect([403, 404]).toContain((await download(NF.rivera)).status);
  });
});
