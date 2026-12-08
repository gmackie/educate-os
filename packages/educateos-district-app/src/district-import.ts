// The whole-district import (#547, ADR-0018 step 4a): a district export (district-export.ts,
// docs/educateos/educateos-archive-format.md "District export") written back into a district's
// stores, through each store's own interface, so a district can move to another installation, or to
// CourseKeep, and come back the same. It is not a route: an operator calls it from code that holds the
// target's stores (docs/educateos/runbooks/district-import.md), before the district serves anyone.
//
// What it guarantees:
// - It checks the whole archive before writing anything: the bounded ZIP reader, the manifest's
//   format and district, that the files are exactly the ones the manifest names, every record's
//   schema, every content file against its SHA-256 name and the records that name it, and every
//   count in the manifest against the records.
// - It writes only into an empty target. Each file is compared with what the target's own export
//   would write for it, and the target's records under every key the archive names are read: a
//   file the target already holds byte for byte is left alone, so the import can run again, and
//   any other record refuses the whole import before anything is written.
// - After writing, it reads the target back through the export: every file it restored must come
//   out byte for byte as it went in.
//
// What it cannot restore is listed in DISTRICT_IMPORT_NOT_RESTORED, with the reason.
import { z } from "zod";
import { AssessmentState } from "@educateos/lms-records";
import { RubricRelease } from "@educateos/assessment-ci";
import {
  ConfigurationRevision,
  ContentDigest,
  DistrictDirectorySnapshot,
  EducateOsError,
  GuardianRelationship,
  type DistrictId,
  type OfferingId,
} from "@educateos/contracts";
import { ActivityDefinition, ActivityInstallation } from "@educateos/curriculum";
import type { ContentItem, StudioRelease, ClassBinding } from "@educateos/content-studio";
import { ArtifactState, sha256Digest, type ContentRef } from "@educateos/learning-artifacts";
import { CourseGrant, TermClosure, Workspace, WorkspaceDeletionRecord } from "@educateos/workspaces";
import { readZip, type ZipLimits } from "@educateos/zip";
import { WeeklyNote } from "./communication/model.ts";
import { LibraryCourse, OfferingCourseInstalls } from "./course-library.ts";
import { collectDistrictExport, contentPath, type DistrictExportLms } from "./district-export.ts";
import { LMS_LITE_OFFERING_FILES, type LmsOfferingExport, type LmsRestore } from "./lms-provider.ts";
import { InstalledPack } from "./marketplace.ts";
import { DISTRICT_EXPORT_FORMAT, DistrictExportManifest } from "./routes.ts";
import type { DistrictAppStores } from "./stores.ts";

/**
 * What reading an export may cost, by default: the most entries a ZIP without ZIP64 records holds
 * (the bounded reader reads no ZIP64), and sizes within what one process can hold at once.
 */
export const DISTRICT_IMPORT_LIMITS: ZipLimits = {
  maxEntries: 65_534,
  maxEntryBytes: 512 * 1024 * 1024,
  maxTotalBytes: 0xffff_ffff,
  maxCompressionRatio: 1_000,
};

/**
 * The records a district export holds that the import does not write back, by file, and why. A
 * file listed here is checked like every other, and the target must hold none of it either.
 */
export const DISTRICT_IMPORT_NOT_RESTORED = [
  {
    path: "guardians.json",
    records: "guardian relationships",
    reason: "the store's only write records a relationship together with an audit event of what an administrator did to it, and the export holds none of a relationship's history: restoring one would write a history that did not happen. An administrator records them again",
  },
  {
    path: "course-library.json",
    records: "the course library's index (`courses`)",
    reason: "an index entry names a signed course package the export leaves out, so a restored entry would offer teachers a course that cannot be installed. Importing the signed bundles again writes the index; each class's installs (`installs`) are restored",
  },
  {
    path: "grade-routes.json",
    records: "grade routes",
    reason: "grade routes are kept by the district Worker's LTI stores, outside the district application's stores, and a route that returns grades to an LMS needs the platform services the export leaves out. The LMS's next launch, or an administrator, sets them again",
  },
] as const;

/** A file the import did not write back, with the reason. */
export interface NotRestored {
  path: string;
  /** Which of the file's records. */
  records: string;
  reason: string;
}

/** What an import did. */
export interface DistrictImportResult {
  /** The archive's manifest. */
  manifest: DistrictExportManifest;
  /** The record files written, in path order. */
  restored: string[];
  /** The record files the target already held exactly, so were left alone. */
  alreadyHeld: string[];
  /** How many content files were written (each write is a no-op if the bytes are already held). */
  contentFiles: number;
  /** The records the archive holds that were not written back, from {@link DISTRICT_IMPORT_NOT_RESTORED}. */
  notRestored: NotRestored[];
}

/**
 * An import refused, before anything was written: `validation-failed` for an archive that is not a
 * well-formed export of this district, `conflict` for a target that is not empty. `problems` lists
 * every reason found.
 */
export class DistrictImportRefusedError extends EducateOsError {
  /** Every reason the import was refused. */
  readonly problems: readonly string[];

  constructor(code: "validation-failed" | "conflict", problems: readonly string[]) {
    super(code, `The district import was refused: ${problems.slice(0, 20).join("; ")}${problems.length > 20 ? `; and ${problems.length - 20} more` : ""}`);
    this.name = "DistrictImportRefusedError";
    this.problems = problems;
  }
}

/** The LMS a district import reads the target through and restores into (ADR-0018). */
export interface DistrictImportLms {
  readonly records: DistrictExportLms;
  readonly restore: LmsRestore;
}

/** How to import. */
export interface DistrictImportOptions {
  /** The district the operator means to restore. The archive and the target must both be it. */
  districtId: DistrictId;
  /** What reading the archive may cost. {@link DISTRICT_IMPORT_LIMITS} by default. */
  limits?: ZipLimits;
}

const TOP_LEVEL = [
  "directory.json",
  "workspaces.json",
  "artifacts.json",
  "assessment.json",
  "guardians.json",
  "config.json",
  "content-studio.json",
  "activities.json",
  "rubrics.json",
  "course-library.json",
  "marketplace-packs.json",
  "grade-routes.json",
] as const;
type TopLevel = (typeof TOP_LEVEL)[number];

const LMS_FILES = ["course-content", "discussions", "quizzes", "gradebook", "announcements"] as const satisfies readonly (keyof LmsOfferingExport)[];
const OFFERING_FILES: readonly string[] = [...LMS_FILES, "weekly-notes"];
const OFFERING_PATH = /^offerings\/([^/]+)\/([a-z-]+)\.json$/;
const CONTENT_PATH = /^content\/([0-9a-f]{64})$/;

/** Content Studio records have no schema of their own: the fields the import relies on are checked. */
const StudioItem = z.looseObject({ id: z.string().min(1), revision: z.int().positive(), snapshotDigest: ContentDigest });

const FILE_SCHEMAS = {
  "directory.json": DistrictDirectorySnapshot,
  "workspaces.json": z.strictObject({ workspaces: z.array(Workspace), grants: z.array(CourseGrant), closures: z.array(TermClosure), deletions: z.array(WorkspaceDeletionRecord) }),
  "artifacts.json": ArtifactState.omit({ sweeping: true }),
  "assessment.json": AssessmentState,
  "guardians.json": z.strictObject({ relationships: z.array(GuardianRelationship) }),
  "config.json": z.strictObject({ revisions: z.array(ConfigurationRevision) }),
  "content-studio.json": z.strictObject({ items: z.array(StudioItem), releases: z.array(z.looseObject({ itemId: z.string() })), bindings: z.array(z.looseObject({ resourceId: z.string() })) }),
  "activities.json": z.strictObject({ definitions: z.array(ActivityDefinition), installations: z.array(ActivityInstallation) }),
  "rubrics.json": z.strictObject({ releases: z.array(RubricRelease) }),
  "course-library.json": z.strictObject({ courses: z.array(LibraryCourse), installs: z.array(OfferingCourseInstalls) }),
  "marketplace-packs.json": z.strictObject({ packs: z.array(InstalledPack) }),
  "grade-routes.json": z.strictObject({ routes: z.array(z.looseObject({ offeringId: z.string(), authority: z.string() })) }),
} satisfies Record<TopLevel, z.ZodType>;

/** The archive's records, each as it was written: checked against its schema, never rewritten by it. */
type Records = { [P in TopLevel]: z.infer<(typeof FILE_SCHEMAS)[P]> };

const decoder = new TextDecoder("utf-8", { fatal: true });
const sameBytes = (a: Uint8Array | undefined, b: Uint8Array | undefined) =>
  a !== undefined && b !== undefined && a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Whether a record file holds nothing: every list in it is empty. */
const holdsNothing = (value: unknown) =>
  typeof value === "object" && value !== null && Object.values(value).every((list) => Array.isArray(list) && list.length === 0);
const heldRef = (ref: ContentRef): ref is Extract<ContentRef, { backend: "text" | "r2" }> => ref.backend === "text" || ref.backend === "r2";

/**
 * Restores the district export `archive` into `stores` and `lms`, which must be empty (see the file
 * comment). Returns what was written; refuses with {@link DistrictImportRefusedError} before
 * writing anything, or with `ZipRefusedError` for a ZIP the bounded reader will not read.
 */
export async function importDistrictExport(
  stores: DistrictAppStores,
  lms: DistrictImportLms,
  archive: Uint8Array,
  options: DistrictImportOptions,
): Promise<DistrictImportResult> {
  const zip = await readZip(archive, options.limits ?? DISTRICT_IMPORT_LIMITS);
  const { manifest, records, offerings, content } = await checkArchive(zip.files, options.districtId);
  const directory = records["directory.json"];

  // The target: what its own export would write, under the archive's directory.
  const plan = await planImport(stores, lms, zip.files, records, offerings, options.districtId);

  // Content first, so no record is ever stored before the bytes it names.
  for (const [path, bytes] of content) {
    const digest = `sha256:${path.slice("content/".length)}` as ContentDigest;
    const owned = new Uint8Array(bytes);
    for (const ref of heldRefs(records).filter((r) => r.digest === digest)) {
      const written = await stores.artifactContent.write(ref.backend, owned, digest);
      if (written.key !== ref.key) throw new Error(`content ${digest} was stored under ${written.key}, not the ${ref.key} its records name`);
    }
    if (records["content-studio.json"].items.some((item) => item.snapshotDigest === digest)) await stores.contentStudio.putSnapshot(digest, owned);
  }

  const write = async (path: string, restore: () => Promise<void>) => {
    if (plan.writes.has(path)) await restore();
  };
  await write("directory.json", () => stores.directory.commit(directory, plan.directoryVersion));
  await write("workspaces.json", async () => {
    const { version } = await stores.workspaces.load();
    await stores.workspaces.commit({ ...records["workspaces.json"], promotions: [], events: [] }, version);
  });
  await write("artifacts.json", async () => {
    const { version } = await stores.artifactRecords.load();
    await stores.artifactRecords.commit(records["artifacts.json"], version);
  });
  await write("assessment.json", () => lms.restore.importAssessment(records["assessment.json"]));
  // Derived from the assignments and outlines, so always gone through: each record is written
  // unless the target holds it already, which the plan checked it does exactly or not at all.
  for (const definition of records["activities.json"].definitions) {
    const held = (await stores.curriculum.listVersions(definition.id))[definition.version - 1];
    if (held === undefined) await stores.curriculum.putVersion(definition);
  }
  for (const installation of records["activities.json"].installations) {
    if (await stores.curriculum.getInstallation(installation.id) === undefined) await stores.curriculum.addInstallation(installation);
  }
  for (const release of records["rubrics.json"].releases) await stores.rubrics.put(release);
  await write("content-studio.json", async () => {
    const studio = records["content-studio.json"];
    // The store takes each item only over its previous revision and keeps the latest alone, so the
    // item is stored at each revision up to the exported one, which is what it holds after.
    for (const item of studio.items as unknown as ContentItem[]) {
      for (let revision = 1; revision <= item.revision; revision++) await stores.contentStudio.putItem({ ...item, revision });
    }
    for (const release of studio.releases as unknown as StudioRelease[]) await stores.contentStudio.addRelease(release);
    for (const binding of studio.bindings as unknown as ClassBinding[]) await stores.contentStudio.addBinding(binding);
  });
  await write("course-library.json", async () => {
    for (const installs of records["course-library.json"].installs) await stores.courseLibrary.commitInstalls(installs, 0);
  });
  await write("marketplace-packs.json", async () => {
    for (const pack of records["marketplace-packs.json"].packs) await stores.marketplacePacks.add(pack);
  });
  await write("config.json", async () => {
    let head: ConfigurationRevision["id"] | undefined;
    for (const revision of records["config.json"].revisions) {
      await stores.config.append(revision, head);
      head = revision.id;
    }
  });
  for (const [offeringId, files] of offerings) {
    const lmsFiles = Object.fromEntries(LMS_FILES.flatMap((name) => {
      const path = `offerings/${offeringId}/${name}.json`;
      return plan.writes.has(path) ? [[name, files.get(name)]] : [];
    })) as LmsOfferingExport;
    if (Object.keys(lmsFiles).length > 0) await lms.restore.importOffering(offeringId, lmsFiles);
    await write(`offerings/${offeringId}/weekly-notes.json`, async () => {
      for (const note of files.get("weekly-notes") as WeeklyNote[]) await stores.communication.weeklyNotes.put(note);
    });
  }

  // Read back through the export: everything restored must come out as it went in.
  const after = await collectDistrictExport(stores, lms.records, undefined, directory);
  const directoryAfter = (await stores.directory.load()).snapshot;
  const differ = [...plan.restorable].filter((path) =>
    path === "directory.json" ? !same(directoryAfter, directory) : !sameBytes(after.records.get(path), zip.files.get(path)));
  const extra = [...after.records.keys()].filter((path) => !zip.files.has(path));
  if (differ.length + extra.length > 0) {
    throw new EducateOsError("unavailable", `The import wrote records that do not export back as they were: ${[...differ, ...extra].join(", ")}`);
  }

  return {
    manifest,
    restored: [...plan.writes].toSorted(),
    alreadyHeld: [...plan.restorable].filter((path) => !plan.writes.has(path)).toSorted(),
    contentFiles: content.size,
    notRestored: notRestored(records),
  };
}

/** The held content the records name, each reference once. */
function heldRefs(records: Records) {
  return [
    ...records["artifacts.json"].revisions.map((r) => r.content),
    ...records["assessment.json"].starterMaterials.map((m) => m.content),
  ].filter(heldRef);
}

/** The {@link DISTRICT_IMPORT_NOT_RESTORED} records the archive actually holds. */
function notRestored(records: Records): NotRestored[] {
  const holds: Record<(typeof DISTRICT_IMPORT_NOT_RESTORED)[number]["path"], boolean> = {
    "guardians.json": records["guardians.json"].relationships.length > 0,
    "course-library.json": records["course-library.json"].courses.length > 0,
    "grade-routes.json": records["grade-routes.json"].routes.length > 0,
  };
  return DISTRICT_IMPORT_NOT_RESTORED.filter((entry) => holds[entry.path]).map((entry) => ({ ...entry }));
}

/** Checks the archive is a whole, well-formed export of `districtId`, and parses its records. */
async function checkArchive(files: ReadonlyMap<string, Uint8Array>, districtId: DistrictId) {
  const problems: string[] = [];
  const refuse = (): never => {
    throw new DistrictImportRefusedError("validation-failed", problems);
  };
  const jsonOf = (path: string): unknown => {
    try {
      return JSON.parse(decoder.decode(files.get(path)!));
    } catch {
      problems.push(`${path} is not JSON`);
      return undefined;
    }
  };

  const fail = (problem: string): never => {
    problems.push(problem);
    return refuse();
  };

  if (!files.has("manifest.json")) fail("there is no manifest.json");
  const rawManifest = jsonOf("manifest.json");
  const format = (rawManifest as { format?: unknown } | undefined)?.format;
  if (format !== DISTRICT_EXPORT_FORMAT) fail(`the format is ${JSON.stringify(format)}, not ${DISTRICT_EXPORT_FORMAT}`);
  const parsedManifest = DistrictExportManifest.safeParse(rawManifest);
  if (!parsedManifest.success) return fail(`manifest.json is malformed: ${z.prettifyError(parsedManifest.error).slice(0, 1000)}`);
  const manifest = parsedManifest.data;
  if (manifest.districtId !== districtId) fail(`the archive is district ${manifest.districtId}'s, not ${districtId}'s`);

  // Exactly the files the manifest names.
  const named = new Set(manifest.files);
  const present = [...files.keys()].filter((path) => path !== "manifest.json");
  for (const path of manifest.files) if (!files.has(path)) problems.push(`${path} is named in the manifest but missing`);
  for (const path of present) if (!named.has(path)) problems.push(`${path} is in the archive but not named in the manifest`);
  for (const path of TOP_LEVEL) if (!named.has(path)) problems.push(`${path} is missing`);
  if (problems.length > 0) refuse();

  const parsed: Partial<Record<TopLevel, unknown>> = {};
  for (const path of TOP_LEVEL) {
    const value = jsonOf(path);
    const result = FILE_SCHEMAS[path].safeParse(value);
    if (result.success) parsed[path] = value;
    else problems.push(`${path} is malformed: ${z.prettifyError(result.error).slice(0, 1000)}`);
  }
  if (problems.length > 0) refuse();
  const records = parsed as Records;
  const directory = records["directory.json"];
  if (directory.district.id !== districtId) problems.push(`directory.json is district ${directory.district.id}'s, not ${districtId}'s`);

  // Each offering's files, against the schemas LMS-lite writes them in, and its weekly notes.
  const offeringIds = new Set<string>(directory.offerings.map((o) => o.id));
  const offerings = new Map<OfferingId, Map<string, unknown>>();
  const content = new Map<string, Uint8Array>();
  for (const path of present) {
    if ((TOP_LEVEL as readonly string[]).includes(path)) continue;
    const offering = OFFERING_PATH.exec(path);
    if (offering !== null) {
      const [, offeringId, name] = offering as unknown as [string, OfferingId, string];
      if (!offeringIds.has(offeringId)) problems.push(`${path} is for an offering the directory does not hold`);
      else if (!OFFERING_FILES.includes(name)) problems.push(`${path} is not a file an export writes`);
      else {
        const value = jsonOf(path);
        const schema = name === "weekly-notes" ? z.array(WeeklyNote) : LMS_LITE_OFFERING_FILES[name as keyof LmsOfferingExport];
        const result = schema.safeParse(value);
        const owners: readonly { offeringId: string }[] = !result.success ? [] : Array.isArray(result.data) ? result.data : "offeringId" in result.data ? [result.data] : [];
        if (!result.success) problems.push(`${path} is malformed: ${z.prettifyError(result.error).slice(0, 1000)}`);
        else if (owners.some((r) => r.offeringId !== offeringId)) problems.push(`${path} holds another offering's records`);
        offerings.set(offeringId, (offerings.get(offeringId) ?? new Map()).set(name, value));
      }
      continue;
    }
    const held = CONTENT_PATH.exec(path);
    if (held === null) {
      problems.push(`${path} is not a file an export writes`);
      continue;
    }
    const bytes = files.get(path)!;
    if ((await sha256Digest(new Uint8Array(bytes))) !== `sha256:${held[1]}`) problems.push(`${path} does not match its SHA-256 digest`);
    content.set(path, bytes);
  }

  // Every held content reference has its file, every file is named, and the rest are listed as not copied.
  const needed = new Set([
    ...heldRefs(records).map((ref) => contentPath(ref.digest)),
    ...records["content-studio.json"].items.map((item) => contentPath(item.snapshotDigest)),
  ]);
  for (const path of needed) if (!content.has(path)) problems.push(`${path} is named by the records but missing`);
  for (const path of content.keys()) if (!needed.has(path)) problems.push(`${path} is named by no record`);
  const notHeld = new Set([
    ...records["artifacts.json"].revisions.map((r) => r.content),
    ...records["assessment.json"].starterMaterials.map((m) => m.content),
  ].filter((ref) => !heldRef(ref)).map((ref) => ref.digest as string));
  const listed = new Set(manifest.notCopied.map((entry) => entry.digest));
  if (!same([...notHeld].toSorted(), [...listed].toSorted())) problems.push("the manifest's notCopied does not list exactly the content held outside the district");

  // Every count, from the records.
  const { assignments, submissions, feedback, gradeVersions } = records["assessment.json"];
  const studio = records["content-studio.json"];
  const counted: DistrictExportManifest["counts"] = {
    schools: directory.schools.length,
    terms: directory.terms.length,
    courses: directory.courses.length,
    offerings: directory.offerings.length,
    principals: directory.principals.length,
    enrollments: directory.enrollments.length,
    courseWorkspaces: records["workspaces.json"].workspaces.length,
    artifacts: records["artifacts.json"].artifacts.length,
    revisions: records["artifacts.json"].revisions.length,
    contentFiles: content.size,
    assignments: assignments.length,
    submissions: submissions.length,
    feedback: feedback.length,
    gradeVersions: gradeVersions.length,
    guardianRelationships: records["guardians.json"].relationships.length,
    configRevisions: records["config.json"].revisions.length,
    offeringFiles: [...offerings.values()].reduce((n, held) => n + held.size, 0),
    studioItems: studio.items.length,
    studioReleases: studio.releases.length,
    activityDefinitions: records["activities.json"].definitions.length,
    activityInstallations: records["activities.json"].installations.length,
    rubricReleases: records["rubrics.json"].releases.length,
    libraryCourses: records["course-library.json"].courses.length,
    marketplacePacks: records["marketplace-packs.json"].packs.length,
    weeklyNotes: [...offerings.values()].reduce((n, held) => n + ((held.get("weekly-notes") as unknown[] | undefined)?.length ?? 0), 0),
    gradeRoutes: records["grade-routes.json"].routes.length,
  };
  for (const [key, count] of Object.entries(counted)) {
    const declared = manifest.counts[key as keyof typeof counted];
    if (declared !== count) problems.push(`the manifest counts ${declared} ${key}, the records hold ${count}`);
  }
  if (problems.length > 0) refuse();
  return { manifest, records, offerings, content };
}

/**
 * Reads the target and decides, file by file, what to write: a file the target's export would
 * write identically is held already; one it would write empty (or not at all) is written; anything
 * else refuses the import. Records the export cannot list are read under the archive's keys.
 */
async function planImport(
  stores: DistrictAppStores,
  lms: DistrictImportLms,
  files: ReadonlyMap<string, Uint8Array>,
  records: Records,
  offerings: ReadonlyMap<OfferingId, ReadonlyMap<string, unknown>>,
  districtId: DistrictId,
) {
  const problems: string[] = [];
  const directory = records["directory.json"];
  const target = await stores.directory.load();
  if (target.snapshot.district.id !== districtId) {
    throw new DistrictImportRefusedError("conflict", [`the target holds district ${target.snapshot.district.id}, not ${districtId}`]);
  }
  const now = await collectDistrictExport(stores, lms.records, undefined, directory);
  const notRestoredPaths = new Set<string>(DISTRICT_IMPORT_NOT_RESTORED.map((entry) => entry.path));
  const writes = new Set<string>();
  const restorable = new Set<string>();

  // The directory: written unless the target's has been committed to since it was seeded.
  restorable.add("directory.json");
  if (!same(target.snapshot, directory)) {
    if (target.version === 0) writes.add("directory.json");
    else problems.push("the target's directory has changed since it was set up");
  }

  for (const path of [...files.keys()].filter((p) => p.endsWith(".json") && p !== "manifest.json" && p !== "directory.json")) {
    // The course library's file is restored for its installs; with index entries in it, it cannot
    // come back whole, so it is left out of the read-back.
    const restores = !notRestoredPaths.has(path) || (path === "course-library.json" && records["course-library.json"].courses.length === 0);
    if (restores) restorable.add(path);
    const held = now.records.get(path);
    if (sameBytes(held, files.get(path))) continue;
    // Activities and rubric releases are the ones the target's assignments and outlines name, so
    // the target's export shows none of them before its assessment is restored. They are checked
    // under the archive's keys below instead.
    const derived = path === "activities.json" || path === "rubrics.json";
    const empty = held === undefined || holdsNothing(JSON.parse(decoder.decode(held)));
    if (!empty && !derived) problems.push(`the target already holds ${path}`);
    else if (restores || path === "course-library.json") writes.add(path);
  }
  for (const path of now.records.keys()) {
    if (!files.has(path)) problems.push(`the target holds ${path}, which the archive does not`);
  }

  // Stores whose export shows only part of them must be empty whole.
  if (writes.has("workspaces.json")) {
    const { state } = await stores.workspaces.load();
    if (!holdsNothing(state)) problems.push("the target already holds workspaces (personal ones included)");
  }
  if (writes.has("artifacts.json")) {
    const { state } = await stores.artifactRecords.load();
    if (!holdsNothing(state)) problems.push("the target already holds artifacts (personal ones included)");
  }

  // Records the stores cannot list, under the keys the archive names.
  const definitions = new Map<string, ActivityDefinition[]>();
  for (const definition of records["activities.json"].definitions) definitions.set(definition.id, [...definitions.get(definition.id) ?? [], definition]);
  for (const [id, versions] of definitions) {
    const held = await stores.curriculum.listVersions(id as ActivityDefinition["id"]);
    if (held.length > 0 && !same(held, versions)) problems.push(`the target already holds activity definition ${id}`);
  }
  for (const installation of records["activities.json"].installations) {
    const held = await stores.curriculum.getInstallation(installation.id);
    if (held !== undefined && !same(held, installation)) problems.push(`the target already holds activity ${installation.id}`);
  }
  for (const release of records["rubrics.json"].releases) {
    const held = await stores.rubrics.get({ rubricId: release.rubricId, version: release.version });
    if (held !== undefined && !same(held, release)) problems.push(`the target already holds rubric release ${release.rubricId}@${release.version}`);
  }
  for (const [offeringId, offeringFiles] of offerings) {
    for (const note of (offeringFiles.get("weekly-notes") as WeeklyNote[] | undefined) ?? []) {
      const held = await stores.communication.weeklyNotes.get(offeringId, note.week);
      if (held !== undefined && !same(held, note)) problems.push(`the target already holds ${offeringId}'s weekly note for ${note.week}`);
    }
  }

  if (problems.length > 0) throw new DistrictImportRefusedError("conflict", problems);
  return { writes, restorable, directoryVersion: target.version };
}
