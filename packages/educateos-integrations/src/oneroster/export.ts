// OneRoster bulk CSV export of a district directory, for Apple School Manager (ASM) and any other
// consumer of OneRoster 1.1 or 1.2 CSV. New for EducateOS: a school with no student information
// system uses EducateOS as the roster source ASM reads over SFTP, and ASM puts the classes in
// Apple's Classroom and Schoolwork apps.
//
// Apple's rules, from its OneRoster templates and "Template information for importing data":
// - Files: orgs, courses, classes, users and enrollments (and the academic sessions classes name),
//   UTF-8, UNIX `\n` line endings, every column kept even when empty, all at the root of one ZIP.
// - Every sourcedId is unique across every file, and identifiers are alphanumeric plus `-`.
// - users.csv `role` is `student` or `teacher` in Apple's template, and enrollments.csv `role` is
//   `student` or `teacher`; only one teacher per class is `primary`.
// - users.csv `email` is required for a Managed Apple Account and must be unique.
// - Values holding spaces or commas are wrapped in straight double quotes.
//
// The 1.2 files use the importer's own headers (`ONEROSTER_HEADERS`), and the escaping is the RFC
// 4180 the importer's `parseCsv` reads, so an export imports back into the same directory.
import { roleAssignmentInForce } from "@educateos/contracts";
import type {
  CatalogCourse,
  CourseOffering,
  DistrictDirectorySnapshot,
  GradeBand,
  Principal,
  Subject,
} from "@educateos/contracts";
import { writeZip } from "@educateos/zip";
import { ONEROSTER_HEADERS } from "./spec.ts";
import type { OneRosterFile, OneRosterRole } from "./spec.ts";

/** The OneRoster version an export is written in. ASM reads either. */
export type OneRosterExportVersion = "1.1" | "1.2";

/** The files of a 1.1 export, in the order they are written. */
export const ONEROSTER_1_1_EXPORT_FILES = [
  "manifest.csv",
  "orgs.csv",
  "academicSessions.csv",
  "courses.csv",
  "classes.csv",
  "users.csv",
  "enrollments.csv",
] as const;

/** The files of a 1.2 export, in the order they are written: the 1.1 files and `roles.csv`. */
export const ONEROSTER_1_2_EXPORT_FILES = [...ONEROSTER_1_1_EXPORT_FILES, "roles.csv"] as const;

/** A file an export may hold. */
export type OneRosterExportFile = (typeof ONEROSTER_1_2_EXPORT_FILES)[number];

/**
 * The OneRoster 1.1 `users.csv` header, which is the column list of Apple's OneRoster users
 * template. 1.1 has no `roles.csv`: a user's role and organizations are columns here. Every other
 * 1.1 file has the same header as in 1.2 ({@link ONEROSTER_HEADERS}).
 */
export const ONEROSTER_1_1_USERS_HEADER = [
  "sourcedId", "status", "dateLastModified", "enabledUser", "orgSourcedIds", "role", "username", "userIds",
  "givenName", "familyName", "middleName", "identifier", "email", "sms", "phone", "agentSourcedIds", "grades",
  "password",
] as const;

/** How to export. */
export interface OneRosterExportOptions {
  /** The time of the export, which decides which dated role assignments are in force. */
  now: Date;
  /** The version to write. Defaults to 1.1, the version Apple's templates document. */
  version?: OneRosterExportVersion;
  /** Course-scoped product snapshot. Use canonical IDs, and keep the class row on roster closure
   * so a bulk consumer can revoke its remaining memberships. The caller supplies its active roster. */
  productSnapshot?: boolean;
  /**
   * The issuer whose subject becomes each user's `username`. Defaults to the district's first
   * trusted issuer; a principal with no identity from it uses its first identity.
   */
  issuer?: string;
  /** The manifest's `source.systemName`. Defaults to `EducateOS`. */
  systemName?: string;
}

/** Why a record was exported incompletely, or something an administrator should check in ASM. */
export type OneRosterExportWarningCode =
  /** A user has no email address, so ASM cannot make their Managed Apple Account from it. */
  | "missing-email"
  /** Several users share an email address, which ASM requires to be unique; it is left out for all of them. */
  | "shared-email"
  /** A student's grade cannot be told from their classes, so `grades` is blank. */
  | "unknown-grade"
  /** A display name is one word, so it is written as both the given and the family name. */
  | "single-name"
  /** A value is longer than ASM accepts for its column. It is written whole; ASM may refuse it. */
  | "too-long"
  /** A class has more than one teacher; only the first is marked primary. */
  | "several-primary-teachers"
  /** A class has no student, and ASM expects each class to have at least one. */
  | "class-without-students"
  /** Staff with an administrator role and no class are written as `administrator`, which Apple's template does not list. */
  | "administrator-role";

/** One warning about an export, safe to show a district administrator. */
export interface OneRosterExportWarning {
  code: OneRosterExportWarningCode;
  /** The file the record is in. */
  file: OneRosterExportFile;
  /** The record's sourcedId. */
  sourcedId: string;
  /** What is wrong, and what the administrator can do about it. */
  message: string;
}

/** How many records each kind of file holds. */
export interface OneRosterExportCounts {
  schools: number;
  terms: number;
  courses: number;
  classes: number;
  students: number;
  teachers: number;
  administrators: number;
  enrollments: number;
}

/** A bulk OneRoster export: its files as CSV text, and what an administrator should check. */
export interface OneRosterExport {
  version: OneRosterExportVersion;
  /** File contents keyed by file name, in the order they are written. */
  files: Partial<Record<OneRosterExportFile, string>>;
  counts: OneRosterExportCounts;
  warnings: OneRosterExportWarning[];
}

/**
 * The sourcedId of a EducateOS record: its ID with the `_` after the kind's prefix made a `-`, such
 * as `off-nf-bio-fall-p2` for `off_nf-bio-fall-p2`. Apple accepts only letters, digits and `-`.
 * Every ID is `<prefix>_<body>` with a prefix of letters naming its kind and a body of lowercase
 * letters, digits and `-`, so the first `-` still ends the prefix: the mapping is one-to-one, and a
 * record of one kind never shares a sourcedId with a record of another, in any file.
 */
export const sourcedIdOf = (id: string): string => id.replace("_", "-");

/** Apple's length limits, by file and column. */
const APPLE_LIMITS: readonly [OneRosterExportFile, string, number][] = [
  ["users.csv", "givenName", 32],
  ["users.csv", "familyName", 64],
  ["users.csv", "username", 256],
  ["users.csv", "identifier", 64],
  ["classes.csv", "title", 64],
  ["courses.csv", "title", 128],
  ["orgs.csv", "name", 256],
];

/** The free-text subject written for each EducateOS subject: one the importer reads back as it. */
const SUBJECT_TEXT: Readonly<Record<Subject, string>> = {
  "english-language-arts": "English Language Arts",
  "science": "Science",
  "history-social-studies": "Social Studies",
  "mathematics": "Mathematics",
  "arts": "Arts",
  "world-languages": "World Languages",
  "computer-science": "Computer Science",
  "health-physical-education": "Health",
  "social-emotional-learning": "Social Emotional Learning",
  "other": "",
};

type UserRole = "student" | "teacher" | "administrator";

interface ExportedUser {
  principal: Principal;
  sourcedId: string;
  role: UserRole;
  /** The orgs the user belongs to, the primary one first. */
  orgs: string[];
  /** For an administrator, the 1.2 role at each org. */
  adminRoles: [OneRosterRole, string][];
  username: string;
  givenName: string;
  familyName: string;
  email: string;
  grades: string[];
}

/**
 * Writes the directory as a bulk OneRoster export for Apple School Manager. Pure: the output depends
 * only on the snapshot and options, and every file lists its rows in sourcedId order.
 *
 * It holds:
 * - the district and every school (`orgs.csv`);
 * - every planned or active term (`academicSessions.csv`), as a `term`;
 * - the courses of the classes it holds (`courses.csv`), owned by the district;
 * - every offering that is not archived and whose term is planned or active (`classes.csv`);
 * - every active student and staff member (`users.csv`). Guardians, services, and inactive or
 *   graduated people are left out. A student is a `student`; staff are `teacher`s, except staff
 *   who hold a district or school administrator role and teach none of the classes, who are
 *   `administrator`s;
 * - every active enrollment of those people in those classes (`enrollments.csv`), as `student` or
 *   `teacher`, with one primary teacher a class;
 * - for 1.2, each user's roles (`roles.csv`).
 *
 * Nothing is invented: a missing email is left blank and reported in `warnings`, as is anything
 * else ASM may refuse. `demographics.csv` is never written: Apple does not ask for it.
 */
export function directoryToOneRoster(snapshot: DistrictDirectorySnapshot, options: OneRosterExportOptions): OneRosterExport {
  const version = options.version ?? "1.1";
  const warnings: OneRosterExportWarning[] = [];
  const warn = (code: OneRosterExportWarningCode, file: OneRosterExportFile, sourcedId: string, message: string) =>
    warnings.push({ code, file, sourcedId, message });
  const byId = <T extends { id: string }>(rows: readonly T[]) => new Map(rows.map((row) => [row.id as string, row]));

  const sourceId = options.productSnapshot ? (id: string) => id : sourcedIdOf;
  const districtOrg = sourceId(snapshot.district.id);
  const schools = [...snapshot.schools].toSorted(bySourcedId);
  const terms = snapshot.terms.filter((t) => options.productSnapshot || t.state === "planned" || t.state === "active").toSorted(bySourcedId);
  const termIds = new Set<string>(terms.map((t) => t.id));
  const schoolIds = new Set<string>(schools.map((s) => s.id));
  const courseById = byId(snapshot.courses);
  const offerings = snapshot.offerings
    .filter((o) => (options.productSnapshot || o.archivedAt === undefined) && termIds.has(o.termId) && schoolIds.has(o.schoolId) && courseById.has(o.courseId))
    .toSorted(bySourcedId);
  const offeringById = byId(offerings);
  const courses = [...new Set(offerings.map((o) => o.courseId as string))].map((id) => courseById.get(id)!).toSorted(bySourcedId);

  // People: active students and staff. Enrollments: active ones of those people in exported classes,
  // whose role agrees with the person's kind.
  const people = snapshot.principals
    .filter((p) => p.status === "active" && (p.kind === "student" || p.kind === "staff"))
    .toSorted(bySourcedId);
  const personById = byId(people);
  const enrollments = snapshot.enrollments
    .filter((e) => {
      const person = personById.get(e.principalId);
      return e.status === "active" && offeringById.has(e.offeringId) && person !== undefined
        && (e.role === "student") === (person.kind === "student");
    })
    .toSorted(bySourcedId);
  const enrollmentsOf = group(enrollments, (e) => e.principalId);

  const assignments = snapshot.roleAssignments.filter((a) => roleAssignmentInForce(a, options.now));
  const issuer = options.issuer ?? snapshot.district.trustedIssuers[0];

  const users: ExportedUser[] = people.map((principal) => {
    const sourcedId = sourceId(principal.id);
    const own = enrollmentsOf.get(principal.id) ?? [];
    const classSchools = own.map((e) => sourceId(offeringById.get(e.offeringId)!.schoolId));
    const held = assignments.filter((a) => a.principalId === principal.id);
    const adminRoles: [OneRosterRole, string][] = [];
    for (const a of held) {
      if (a.role === "district-admin") adminRoles.push(["districtAdministrator", districtOrg]);
      if (a.role === "school-admin" && a.scope.level === "school" && schoolIds.has(a.scope.schoolId)) {
        adminRoles.push(["siteAdministrator", sourceId(a.scope.schoolId)]);
      }
    }
    const role: UserRole = principal.kind === "student" ? "student" : own.length === 0 && adminRoles.length > 0 ? "administrator" : "teacher";
    const orgs = unique(role === "administrator" ? adminRoles.map(([, org]) => org) : classSchools).toSorted();
    if (orgs.length === 0) orgs.push(districtOrg);

    const [given, ...family] = principal.displayName.trim().split(/\s+/);
    const givenName = given ?? principal.displayName;
    let familyName = family.join(" ");
    if (familyName === "") {
      familyName = givenName;
      warn("single-name", "users.csv", sourcedId, `${principal.displayName} has a one-word name, so it is written as both the given and the family name.`);
    }

    const identity = principal.externalIdentities.find((i) => i.issuer === issuer) ?? principal.externalIdentities[0]!;
    let grades: string[] = [];
    if (role === "student") {
      grades = studentGrades(own.map((e) => courseById.get(offeringById.get(e.offeringId)!.courseId)!));
      if (grades.length === 0) {
        warn("unknown-grade", "users.csv", sourcedId, `${principal.displayName}'s grade cannot be told from their classes, so it is left blank.`);
      }
    }
    if (role === "administrator") {
      warn("administrator-role", "users.csv", sourcedId, `${principal.displayName} is an administrator who teaches no class. Apple's template lists only student and teacher roles: check how ASM shows them.`);
    }
    return {
      principal,
      sourcedId,
      role,
      orgs,
      adminRoles: uniqueBy(adminRoles, ([r, org]) => `${r}:${org}`),
      username: options.productSnapshot ? principal.id : identity.subject,
      givenName,
      familyName,
      email: principal.email ?? "",
      grades,
    };
  });

  // ASM requires a unique email. One that several people share (a family address) belongs to none
  // of them, so it is left out for all of them rather than given to one.
  const emailUsers = group(users.filter((u) => u.email !== ""), (u) => u.email.toLowerCase());
  for (const user of users) {
    if (user.email === "") {
      warn("missing-email", "users.csv", user.sourcedId, `${user.principal.displayName} has no email address, so ASM cannot make their Managed Apple Account from this file. Add one in EducateOS.`);
    } else if (emailUsers.get(user.email.toLowerCase())!.length > 1) {
      warn("shared-email", "users.csv", user.sourcedId, `${user.principal.displayName} shares the email address ${user.email} with another person, and ASM requires each to be unique, so it is left out.`);
      user.email = "";
    }
  }

  // One primary teacher a class: the first `teacher` enrollment. A co-teacher is never primary.
  const primary = new Map<string, string>();
  for (const e of enrollments) {
    if (e.role !== "teacher") continue;
    if (!primary.has(e.offeringId)) primary.set(e.offeringId, e.id);
    else warn("several-primary-teachers", "enrollments.csv", sourceId(e.id), `${personById.get(e.principalId)!.displayName} is one of several teachers of ${sourceId(e.offeringId)}; only one can be its primary teacher in ASM, so this one is not.`);
  }
  const enrolledStudents = new Set(enrollments.filter((e) => e.role === "student").map((e) => e.offeringId as string));
  for (const o of offerings) {
    if (!enrolledStudents.has(o.id)) warn("class-without-students", "classes.csv", sourceId(o.id), `${o.sectionName} has no students; ASM expects each class to have at least one.`);
  }

  const rows: Partial<Record<OneRosterExportFile, Record<string, string>[]>> = {};
  rows["orgs.csv"] = [
    { sourcedId: districtOrg, name: snapshot.district.name, type: "district" },
    ...schools.map((s) => ({ sourcedId: sourceId(s.id), name: s.name, type: "school", parentSourcedId: districtOrg })),
  ];
  rows["academicSessions.csv"] = terms.map((t) => ({
    sourcedId: sourceId(t.id),
    title: t.name,
    type: "term",
    startDate: t.startsOn,
    endDate: t.endsOn,
    schoolYear: t.endsOn.slice(0, 4),
  }));
  rows["courses.csv"] = courses.map((c) => ({
    sourcedId: sourceId(c.id),
    title: c.title,
    grades: list(gradeCodes(c.gradeBand)),
    orgSourcedId: districtOrg,
    subjects: SUBJECT_TEXT[c.subject],
  }));
  rows["classes.csv"] = offerings.map((o: CourseOffering) => ({
    sourcedId: sourceId(o.id),
    title: o.sectionName,
    grades: list(gradeCodes(courseById.get(o.courseId)!.gradeBand)),
    courseSourcedId: sourceId(o.courseId),
    classType: "scheduled",
    schoolSourcedId: sourceId(o.schoolId),
    termSourcedIds: sourceId(o.termId),
  }));
  rows["users.csv"] = users.map((u) => ({
    sourcedId: u.sourcedId,
    enabledUser: "true",
    username: u.username,
    givenName: u.givenName,
    familyName: u.familyName,
    identifier: u.sourcedId,
    email: u.email,
    grades: list(u.grades),
    ...(version === "1.1"
      ? { orgSourcedIds: list(u.orgs), role: u.role }
      : { primaryOrgSourcedId: u.orgs[0]! }),
  }));
  rows["enrollments.csv"] = enrollments.map((e) => ({
    sourcedId: sourceId(e.id),
    classSourcedId: sourceId(e.offeringId),
    schoolSourcedId: sourceId(offeringById.get(e.offeringId)!.schoolId),
    userSourcedId: sourceId(e.principalId),
    role: e.role === "student" ? "student" : "teacher",
    primary: e.role === "student" ? "" : String(primary.get(e.offeringId) === e.id),
  }));
  if (version === "1.2") {
    rows["roles.csv"] = users.flatMap((u) => {
      const held: [OneRosterRole, string][] = u.role === "administrator" ? u.adminRoles : u.orgs.map((org) => [u.role as OneRosterRole, org]);
      return held.map(([role, org], index) => ({
        sourcedId: `role-${u.sourcedId}-${index + 1}`,
        userSourcedId: u.sourcedId,
        roleType: index === 0 ? "primary" : "secondary",
        role,
        orgSourcedId: org,
      }));
    });
  }

  for (const [file, column, limit] of APPLE_LIMITS) {
    for (const row of rows[file] ?? []) {
      const value = row[column] ?? "";
      if (value.length > limit) warn("too-long", file, row["sourcedId"]!, `${column} "${value}" is longer than the ${limit} characters ASM accepts.`);
    }
  }

  const files: Partial<Record<OneRosterExportFile, string>> = { "manifest.csv": manifest(version, options.systemName ?? "EducateOS") };
  for (const file of version === "1.1" ? ONEROSTER_1_1_EXPORT_FILES : ONEROSTER_1_2_EXPORT_FILES) {
    if (file === "manifest.csv") continue;
    const header = file === "users.csv" && version === "1.1" ? ONEROSTER_1_1_USERS_HEADER : ONEROSTER_HEADERS[file as OneRosterFile];
    files[file] = writeCsv(header, rows[file]!);
  }

  return {
    version,
    files,
    counts: {
      schools: schools.length,
      terms: terms.length,
      courses: courses.length,
      classes: offerings.length,
      students: users.filter((u) => u.role === "student").length,
      teachers: users.filter((u) => u.role === "teacher").length,
      administrators: users.filter((u) => u.role === "administrator").length,
      enrollments: enrollments.length,
    },
    warnings,
  };
}

/** Zips an export's files at the root of the archive, as ASM requires, manifest first. */
export function oneRosterZip(exported: OneRosterExport): Promise<Uint8Array<ArrayBuffer>> {
  const encoder = new TextEncoder();
  return writeZip(Object.entries(exported.files).map(([path, text]) => ({ path, bytes: encoder.encode(text) })));
}

/**
 * Writes one CSV field. A field is quoted when it holds a quote, a delimiter (Apple accepts `,` or
 * `;`), a line break or any whitespace, as Apple asks for values with spaces, and a quote inside is
 * doubled (RFC 4180, as `parseCsv` reads it). Anything else is written as it is.
 */
export function csvField(value: string): string {
  return /[",;\s]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Writes a CSV document with `\n` line endings, as Apple asks. Columns a row lacks are blank. */
function writeCsv(header: readonly string[], rows: readonly Record<string, string>[]): string {
  const lines = [header.join(","), ...rows.map((row) => header.map((column) => csvField(row[column] ?? "")).join(","))];
  return `${lines.join("\n")}\n`;
}

/** A bulk manifest declaring the files `version` writes and every other file absent. */
function manifest(version: OneRosterExportVersion, systemName: string): string {
  const bulk = new Set(["academicSessions", "classes", "courses", "enrollments", "orgs", "users", ...(version === "1.2" ? ["roles"] : [])]);
  const declared = [
    "academicSessions", "categories", "classes", "classResources", "courses", "courseResources", "demographics",
    "enrollments", "lineItems", "orgs", "resources", "results", ...(version === "1.2" ? ["roles", "userProfiles"] : []), "users",
  ];
  return writeCsv(["propertyName", "value"], [
    { propertyName: "manifest.version", value: "1.0" },
    { propertyName: "oneroster.version", value: version },
    ...declared.map((name) => ({ propertyName: `file.${name}`, value: bulk.has(name) ? "bulk" : "absent" })),
    { propertyName: "source.systemName", value: systemName },
    { propertyName: "source.systemCode", value: "educateos" },
  ]);
}

/** The CEDS grade codes of a grade band, such as `09`, `10` for `9-10` and `KG` for `K`. */
export function gradeCodes(band: GradeBand): string[] {
  const [low, high = low] = band.split("-").map((g) => (g === "K" ? 0 : Number(g)));
  const codes: string[] = [];
  for (let grade = low!; grade <= high!; grade++) codes.push(grade === 0 ? "KG" : String(grade).padStart(2, "0"));
  return codes;
}

/** A student's grade: the one grade every course they take covers, if there is exactly one. */
function studentGrades(courses: readonly CatalogCourse[]): string[] {
  if (courses.length === 0) return [];
  let common = new Set(gradeCodes(courses[0]!.gradeBand));
  for (const course of courses.slice(1)) {
    const codes = new Set(gradeCodes(course.gradeBand));
    common = new Set([...common].filter((code) => codes.has(code)));
  }
  return common.size === 1 ? [...common] : [];
}

const list = (values: readonly string[]): string => values.join(",");
const unique = (values: readonly string[]): string[] => [...new Set(values)];
const uniqueBy = <T>(values: readonly T[], key: (value: T) => string): T[] =>
  [...new Map(values.map((value) => [key(value), value])).values()];
const bySourcedId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function group<T>(values: readonly T[], key: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const k = key(value);
    const existing = groups.get(k);
    if (existing === undefined) groups.set(k, [value]);
    else existing.push(value);
  }
  return groups;
}
