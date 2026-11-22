// The OneRoster export for Apple School Manager: its files and headers follow Apple's templates,
// its sourcedIds are unique across files, it leaves out who ASM must not get, it escapes as the
// importer parses, and a 1.2 export imports back into the same schools, classes and enrollments.
import { DistrictDirectorySnapshot } from "@educateos/contracts";
import type { Principal } from "@educateos/contracts";
import { NORTHFIELD } from "@educateos/fixtures";
import { readZip } from "@educateos/zip";
import { describe, expect, it } from "vitest";
import { oneroster } from "../src/index.ts";

const NOW = new Date("2026-10-20T15:00:00Z");
const ISSUER = "https://idp.northfield.example";

/** Reads a CSV file the export wrote into header and rows of named fields. */
function table(text: string | undefined): { header: string[]; rows: Record<string, string>[] } {
  const parsed = oneroster.parseCsv(text ?? "", { maxRows: 10_000 });
  if (!parsed.ok) throw new Error(parsed.error.message);
  const [header, ...records] = parsed.records;
  return {
    header: header!.fields,
    rows: records.map((r) => Object.fromEntries(header!.fields.map((column, i) => [column, r.fields[i]!]))),
  };
}

const exportOf = (snapshot = NORTHFIELD, version: oneroster.OneRosterExportVersion = "1.1") =>
  oneroster.directoryToOneRoster(snapshot, { now: NOW, version });

/** Apple's OneRoster templates' columns, as its pages list them (they capitalize some `Id`s as `ID`). */
const APPLE_COLUMNS = {
  "orgs.csv": ["sourcedID", "status", "dateLastModified", "name", "type", "identifier", "parentSourceId"],
  "courses.csv": ["sourcedID", "status", "dateLastModified", "schoolYearsourcedID", "title", "courseCode", "grades", "orgSourcedID", "subjects", "subjectCodes"],
  "classes.csv": ["sourcedID", "status", "dateLastModified", "title", "grades", "courseSourcedID", "classCode", "classType", "location", "schoolSourcedID", "termSourceIds", "subjects", "subjectCodes", "periods"],
  "users.csv": ["sourcedId", "status", "dateLastModified", "enabledUser", "orgSourcedIDs", "role", "username", "userIDs", "givenName", "familyName", "middleName", "identifier", "email", "sms", "phone", "agentSourcedIDs", "grades", "password"],
  "enrollments.csv": ["sourcedID", "status", "dateLastModified", "classSourcedID", "schoolSourcedID", "userSourcedID", "role", "primary", "beginDate", "endDate"],
} as const;

// Apple's pages spell two columns differently from the OneRoster specification; these are the spec's.
const SPEC_SPELLING: Record<string, string> = { parentsourceid: "parentsourcedid", termsourceids: "termsourcedids" };
const normalized = (columns: readonly string[]) => columns.map((c) => SPEC_SPELLING[c.toLowerCase()] ?? c.toLowerCase());

describe("directoryToOneRoster for Apple School Manager", () => {
  it("writes OneRoster 1.1's files, with Apple's template columns in order", () => {
    const exported = exportOf();
    expect(Object.keys(exported.files)).toStrictEqual([...oneroster.ONEROSTER_1_1_EXPORT_FILES]);
    expect(exported.files).not.toHaveProperty("demographics.csv");
    expect(exported.files).not.toHaveProperty("roles.csv");
    for (const [file, columns] of Object.entries(APPLE_COLUMNS)) {
      expect(normalized(table(exported.files[file as oneroster.OneRosterExportFile]).header), file).toStrictEqual(normalized(columns));
    }
    expect(table(exported.files["academicSessions.csv"]).header).toStrictEqual(oneroster.ONEROSTER_HEADERS["academicSessions.csv"]);

    const manifest = Object.fromEntries(table(exported.files["manifest.csv"]).rows.map((r) => [r["propertyName"], r["value"]]));
    expect(manifest).toMatchObject({
      "manifest.version": "1.0",
      "oneroster.version": "1.1",
      "file.orgs": "bulk",
      "file.academicSessions": "bulk",
      "file.courses": "bulk",
      "file.classes": "bulk",
      "file.users": "bulk",
      "file.enrollments": "bulk",
      "file.demographics": "absent",
    });
    expect(manifest).not.toHaveProperty("file.roles");
    // UTF-8 text, UNIX line endings, no byte order mark.
    for (const text of Object.values(exported.files)) {
      expect(text).not.toContain("\r");
      expect(text.charCodeAt(0)).not.toBe(0xfeff);
      expect(text.endsWith("\n")).toBe(true);
    }
  });

  it("gives every record a sourcedId unique across every file, of letters, digits and hyphens", () => {
    for (const version of ["1.1", "1.2"] as const) {
      const exported = exportOf(NORTHFIELD, version);
      const ids = Object.entries(exported.files)
        .filter(([file]) => file !== "manifest.csv")
        .flatMap(([, text]) => table(text).rows.map((r) => r["sourcedId"]!));
      expect(ids.length).toBeGreaterThan(0);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9-]+$/);
      // Stable: the same directory exports the same files.
      expect(exportOf(NORTHFIELD, version).files).toStrictEqual(exported.files);
    }
    expect(oneroster.sourcedIdOf("off_nf-bio-fall-p2")).toBe("off-nf-bio-fall-p2");
  });

  it("holds only active people and active offerings in active or upcoming terms, and no guardians", () => {
    const status = (id: string, value: Principal["status"]) => (p: Principal) => (p.id === id ? { ...p, status: value } : p);
    const snapshot = DistrictDirectorySnapshot.parse({
      ...NORTHFIELD,
      principals: NORTHFIELD.principals
        .map(status("prn_nf-student-lucia", "graduated"))
        .map(status("prn_nf-student-felix", "inactive"))
        .map(status("prn_nf-teacher-ortega", "inactive")),
      terms: [...NORTHFIELD.terms, { id: "trm_nf-2027-spring", districtId: NORTHFIELD.district.id, name: "Spring 2027", startsOn: "2027-01-25", endsOn: "2027-06-11", state: "planned" }],
      offerings: [
        ...NORTHFIELD.offerings.map((o) => (o.id === "off_nf-g5sci-fall-lab" ? { ...o, archivedAt: "2026-10-01T00:00:00Z" } : o)),
        { id: "off_nf-bio-spring27-p2", districtId: NORTHFIELD.district.id, schoolId: "sch_nf-high", termId: "trm_nf-2027-spring", courseId: "crs_nf-biology-1", sectionName: "Period 2" },
      ],
    });
    const { files } = exportOf(snapshot);
    const users = table(files["users.csv"]).rows.map((r) => r["sourcedId"]);
    const classes = table(files["classes.csv"]).rows.map((r) => r["sourcedId"]);
    const enrollments = table(files["enrollments.csv"]).rows;
    const terms = table(files["academicSessions.csv"]).rows.map((r) => r["sourcedId"]);

    expect(users).toContain("prn-nf-student-amara");
    for (const gone of ["prn-nf-student-lucia", "prn-nf-student-felix", "prn-nf-teacher-ortega", "prn-nf-guardian-rosa", "prn-nf-guardian-kwame"]) {
      expect(users).not.toContain(gone);
      expect(enrollments.map((e) => e["userSourcedId"])).not.toContain(gone);
    }
    expect(terms).toStrictEqual(["trm-nf-2026-fall", "trm-nf-2027-spring"]);
    expect(classes).toContain("off-nf-bio-spring27-p2");
    expect(classes).not.toContain("off-nf-bio-spring-p4");
    expect(classes).not.toContain("off-nf-g5sci-fall-lab");
    // Dmitri was dropped from English 9: his inactive enrollment is not exported.
    expect(enrollments.map((e) => e["sourcedId"])).not.toContain("enr-nf-10");
    expect(enrollments.map((e) => e["sourcedId"])).toContain("enr-nf-14");
    // Nothing names a guardian, not even as an agent of a student.
    for (const text of Object.values(files)) expect(text).not.toMatch(/guardian/);
  });

  it("makes students students, teachers teachers and administrators who teach no class administrators", () => {
    const exported = exportOf();
    const users = new Map(table(exported.files["users.csv"]).rows.map((r) => [r["sourcedId"], r]));
    expect(users.get("prn-nf-student-amara")).toMatchObject({ role: "student", orgSourcedIds: "sch-nf-high", grades: "09", username: "nf-s-2001", givenName: "Amara", familyName: "Okafor", enabledUser: "true" });
    expect(users.get("prn-nf-teacher-chen")).toMatchObject({ role: "teacher", orgSourcedIds: "sch-nf-high", email: "riley.chen@northfield.example", grades: "" });
    expect(users.get("prn-nf-principal-high")).toMatchObject({ role: "administrator", orgSourcedIds: "sch-nf-high" });
    expect(users.get("prn-nf-district-admin")).toMatchObject({ role: "administrator", orgSourcedIds: "dst-northfield" });
    expect(new Set([...users.values()].map((u) => u["role"]))).toStrictEqual(new Set(["student", "teacher", "administrator"]));
    expect(exported.counts).toMatchObject({ schools: 3, terms: 1, classes: 12, administrators: 2 });

    // Enrollments are only students and teachers, with one primary teacher a class.
    const enrollments = table(exported.files["enrollments.csv"]).rows;
    expect(new Set(enrollments.map((e) => e["role"]))).toStrictEqual(new Set(["student", "teacher"]));
    const eng9 = enrollments.filter((e) => e["classSourcedId"] === "off-nf-eng9-fall-p3" && e["role"] === "teacher");
    expect(eng9.map((e) => [e["userSourcedId"], e["primary"]])).toStrictEqual([["prn-nf-teacher-rivera", "true"], ["prn-nf-teacher-chen", "false"]]);
    for (const e of enrollments.filter((r) => r["role"] === "student")) expect(e["primary"]).toBe("");
  });

  it("reports missing and shared emails rather than inventing them", () => {
    const exported = exportOf();
    const users = new Map(table(exported.files["users.csv"]).rows.map((r) => [r["sourcedId"], r]));
    const warned = (code: string) => exported.warnings.filter((w) => w.code === code).map((w) => w.sourcedId).toSorted();
    expect(users.get("prn-nf-student-dmitri")!["email"]).toBe("");
    expect(warned("missing-email")).toContain("prn-nf-student-dmitri");
    // The Okafor siblings share their family's address, which ASM needs to be unique.
    expect(users.get("prn-nf-student-amara")!["email"]).toBe("");
    expect(users.get("prn-nf-student-chidi")!["email"]).toBe("");
    expect(warned("shared-email")).toStrictEqual(["prn-nf-student-amara", "prn-nf-student-chidi"]);
    // Every exported email is unique.
    const emails = [...users.values()].map((u) => u["email"]).filter((e) => e !== "");
    expect(new Set(emails).size).toBe(emails.length);
    expect(emails.length).toBeGreaterThan(0);
    // Lucía takes only Biology I (grades 9-10), so her grade is unknown.
    expect(warned("unknown-grade")).toContain("prn-nf-student-lucia");
    expect(warned("administrator-role")).toStrictEqual(["prn-nf-district-admin", "prn-nf-principal-high"]);
  });

  it("quotes and escapes values as the importer's CSV reader reads them", () => {
    const tricky = 'Northfield "North", High; School';
    const snapshot = DistrictDirectorySnapshot.parse({
      ...NORTHFIELD,
      schools: NORTHFIELD.schools.map((s) => (s.id === "sch_nf-high" ? { ...s, name: tricky } : s)),
      principals: NORTHFIELD.principals.map((p) => (p.id === "prn_nf-teacher-ortega" ? { ...p, displayName: "Tomás  de la Ortega" } : p)),
    });
    const { files } = exportOf(snapshot);
    expect(files["orgs.csv"]).toContain('"Northfield ""North"", High; School"');
    expect(files["orgs.csv"]).toContain('"Northfield Public Schools (synthetic)"');
    expect(table(files["orgs.csv"]).rows.find((r) => r["sourcedId"] === "sch-nf-high")!["name"]).toBe(tricky);
    expect(oneroster.csvField("Period 2")).toBe('"Period 2"');
    expect(oneroster.csvField("plain")).toBe("plain");
    expect(oneroster.csvField("a\nb")).toBe('"a\nb"');
    const ortega = table(files["users.csv"]).rows.find((r) => r["sourcedId"] === "prn-nf-teacher-ortega")!;
    expect([ortega["givenName"], ortega["familyName"]]).toStrictEqual(["Tomás", "de la Ortega"]);
    // Grade lists are one quoted field.
    expect(files["courses.csv"]).toContain('"09,10"');
  });

  it("writes the same records in 1.1 and 1.2, and roles.csv only in 1.2", () => {
    const v11 = exportOf(NORTHFIELD, "1.1");
    const v12 = exportOf(NORTHFIELD, "1.2");
    for (const file of ["orgs.csv", "academicSessions.csv", "courses.csv", "classes.csv", "enrollments.csv"] as const) {
      expect(v12.files[file]).toBe(v11.files[file]);
    }
    expect(table(v12.files["users.csv"]).header).toStrictEqual(oneroster.ONEROSTER_HEADERS["users.csv"]);
    expect(table(v12.files["users.csv"]).rows.map((r) => r["sourcedId"])).toStrictEqual(table(v11.files["users.csv"]).rows.map((r) => r["sourcedId"]));
    const roles = table(v12.files["roles.csv"]).rows;
    expect(roles.find((r) => r["userSourcedId"] === "prn-nf-principal-high")).toMatchObject({ role: "siteAdministrator", orgSourcedId: "sch-nf-high", roleType: "primary" });
    expect(roles.find((r) => r["userSourcedId"] === "prn-nf-district-admin")).toMatchObject({ role: "districtAdministrator", orgSourcedId: "dst-northfield" });
  });

  it("round-trips: a 1.2 export imports back into the same schools, classes and enrollments", async () => {
    const exported = exportOf(NORTHFIELD, "1.2");
    const result = await oneroster.applyOneRosterImport({
      current: {
        snapshot: DistrictDirectorySnapshot.parse({ district: NORTHFIELD.district, schools: [], terms: [], courses: [], offerings: [], principals: [], enrollments: [], roleAssignments: [] }),
        sources: oneroster.EMPTY_SOURCE_MAP,
      },
      files: exported.files,
      config: { issuer: ISSUER, subject: { field: "username" } },
      now: NOW,
    });
    expect(result.preview.issues.filter((i) => i.severity === "error")).toStrictEqual([]);
    expect(result.preview.quarantined).toStrictEqual([]);
    if (!result.applied) throw new Error("the export did not import");
    const imported = result.next.snapshot;

    // What the export holds of Northfield: every school, the fall term's classes, and their active
    // enrollments of active people.
    const fall = new Set(NORTHFIELD.offerings.filter((o) => o.termId === "trm_nf-2026-fall").map((o) => o.id as string));
    const expected = {
      ...NORTHFIELD,
      offerings: NORTHFIELD.offerings.filter((o) => fall.has(o.id)),
      enrollments: NORTHFIELD.enrollments.filter((e) => e.status === "active" && fall.has(e.offeringId)),
    };

    const summary = (s: DistrictDirectorySnapshot) => {
      const name = (id: string) => s.principals.find((p) => p.id === id)!.displayName;
      const school = (id: string) => s.schools.find((x) => x.id === id)!.name;
      const course = (id: string) => s.courses.find((x) => x.id === id)!.title;
      const term = (id: string) => s.terms.find((x) => x.id === id)!.name;
      const offering = (id: string) => {
        const o = s.offerings.find((x) => x.id === id)!;
        return `${school(o.schoolId)} / ${course(o.courseId)} / ${term(o.termId)} / ${o.sectionName}`;
      };
      return {
        schools: s.schools.map((x) => x.name).toSorted(),
        classes: s.offerings.map((o) => offering(o.id)).toSorted(),
        enrollments: s.enrollments.filter((e) => e.status === "active").map((e) => `${offering(e.offeringId)} / ${name(e.principalId)} / ${e.role}`).toSorted(),
      };
    };
    expect(summary(imported)).toStrictEqual(summary(expected));
    expect(imported.offerings).toHaveLength(12);
    // Each imported record keeps the sourcedId the export gave it.
    expect(Object.values(result.next.sources.offerings).toSorted()).toStrictEqual([...fall].map(oneroster.sourcedIdOf).toSorted());
  });

  it("zips every file at the root of one archive", async () => {
    const exported = exportOf();
    const zip = await readZip(await oneroster.oneRosterZip(exported), { maxEntries: 16, maxEntryBytes: 1 << 20, maxTotalBytes: 1 << 22, maxCompressionRatio: 100 });
    expect([...zip.files.keys()]).toStrictEqual([...oneroster.ONEROSTER_1_1_EXPORT_FILES]);
    expect(new TextDecoder().decode(zip.files.get("users.csv")!)).toBe(exported.files["users.csv"]);
    // A 1.2 export's ZIP is one the importer reads.
    const files = await oneroster.readOneRosterZip(await oneroster.oneRosterZip(exportOf(NORTHFIELD, "1.2")));
    expect(oneroster.readOneRosterCsv(files).issues.filter((i) => i.severity === "error")).toStrictEqual([]);
  });
});
