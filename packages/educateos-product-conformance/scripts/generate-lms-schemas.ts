// Generates the CourseKeep MCP contract's input schemas from the real LMS-lite route schemas, and
// bundles every product contract into the conformance kit.
//
//   node scripts/generate-lms-schemas.ts          writes the files
//   node scripts/generate-lms-schemas.ts --check  fails if any committed file is stale
//
// The lms input schemas are `z.toJSONSchema` of each tool's own input schema, which LMS-lite builds
// with `routeInputSchema` (params, query and object body of the tool's route merged into one strict
// object). The tools are built from a seeded in-memory district, so what is written is exactly what
// LMS-lite's `tools/list` serves. The attendance and play contracts are written by hand; this script
// only copies them into the kit's bundle.
//
// This script imports EducateOS packages to read the routes. The kit's runtime code never does
// (ADR-0018 rule 5): it reads only the bundle written here.
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { NORTHFIELD } from "@educateos/fixtures";
import { AcademicDirectory } from "@educateos/academics";
import { authorityFor, createDistrictApp, inMemoryDistrictStores } from "@educateos/district-app";
import { describeMcpCatalog, lmsSchoolToolDescriptors, productOf } from "@educateos/external-mcp/lms-tools";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../..");
const CONTRACTS_DIR = join(REPO, "docs/educateos/product-contracts");
const SCHEMAS_DIR = join(CONTRACTS_DIR, "schemas");
const BUNDLE = join(REPO, "packages/educateos-product-conformance/src/contracts.json");
const JSON_SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";

/** The contract version every v1 document carries; bump per README's semver rules. */
const LMS_CONTRACT_VERSION = "1.1.0";

/**
 * What the route catalog does not say about each CourseKeep tool: the ADR-0005 resource it touches,
 * whether it reads or changes a student's data, and its Workshop `autoApprovable` verdict (null
 * for reads, which are observations, not actions). Kept in step with `lms-tools.ts` by hand; a
 * tool added there and not here fails generation.
 */
const LMS_TOOL_FACTS: Readonly<Record<string, { kind: string; classification: string; studentData: boolean; autoApprovable: boolean | null }>> = {
  get_my_calendar: { kind: "district", classification: "district-internal", studentData: false, autoApprovable: null },
  list_modules: { kind: "course-content", classification: "teacher-only", studentData: false, autoApprovable: null },
  create_module: { kind: "course-content", classification: "teacher-only", studentData: false, autoApprovable: true },
  // Publishing a module is a governance gate (write-gatekeeper opt-out rule 5).
  update_module: { kind: "course-content", classification: "course", studentData: false, autoApprovable: false },
  add_course_page: { kind: "course-content", classification: "teacher-only", studentData: false, autoApprovable: true },
  update_course_page: { kind: "course-content", classification: "teacher-only", studentData: false, autoApprovable: true },
  place_module_activity: { kind: "course-content", classification: "course", studentData: false, autoApprovable: true },
  list_assignments: { kind: "activity", classification: "course", studentData: false, autoApprovable: null },
  get_assignment: { kind: "activity", classification: "course", studentData: false, autoApprovable: null },
  update_assignment: { kind: "activity", classification: "course", studentData: false, autoApprovable: true },
  list_submissions: { kind: "submission", classification: "course", studentData: true, autoApprovable: null },
  get_submitted_work: { kind: "submission", classification: "course", studentData: true, autoApprovable: null },
  get_gradebook: { kind: "gradebook", classification: "teacher-only", studentData: true, autoApprovable: null },
  list_quizzes: { kind: "quiz", classification: "teacher-only", studentData: false, autoApprovable: null },
  get_quiz: { kind: "quiz", classification: "teacher-only", studentData: false, autoApprovable: null },
  create_quiz: { kind: "quiz", classification: "teacher-only", studentData: false, autoApprovable: true },
  update_quiz: { kind: "quiz", classification: "teacher-only", studentData: false, autoApprovable: true },
  // Publishing to students is a governance gate (rule 5).
  publish_quiz: { kind: "quiz", classification: "course", studentData: false, autoApprovable: false },
  get_quiz_results: { kind: "quiz-attempt", classification: "teacher-only", studentData: true, autoApprovable: null },
  get_quiz_attempt: { kind: "quiz-attempt", classification: "course", studentData: true, autoApprovable: null },
  grade_quiz_item: { kind: "quiz-attempt", classification: "course", studentData: true, autoApprovable: true },
  list_discussions: { kind: "discussion-topic", classification: "course", studentData: false, autoApprovable: null },
  get_discussion_thread: { kind: "discussion-post", classification: "course", studentData: true, autoApprovable: null },
  create_discussion_topic: { kind: "discussion-topic", classification: "course", studentData: false, autoApprovable: true },
  update_discussion_topic: { kind: "discussion-topic", classification: "course", studentData: false, autoApprovable: true },
  create_discussion_post: { kind: "discussion-post", classification: "course", studentData: false, autoApprovable: true },
  list_announcements: { kind: "announcement", classification: "course", studentData: false, autoApprovable: null },
  // An announcement reaches guardians, who are outside the bound class (rule 2).
  create_announcement: { kind: "announcement", classification: "course", studentData: false, autoApprovable: false },
};

/** The contract's three effects; LMS-lite's `publish` is a write that passes a governance gate. */
type ContractEffect = "read" | "draft" | "write";

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** The CourseKeep tools as LMS-lite builds them, from a seeded in-memory district. */
async function lmsTools() {
  const stores = inMemoryDistrictStores(NORTHFIELD);
  const app = await createDistrictApp({
    stores,
    authority: "local",
    verifyRequest: async () => undefined,
    importFetch: async () => {
      throw new Error("not used");
    },
  });
  const directory = new AcademicDirectory({ store: stores.directory, authority: authorityFor("local"), authorizer: app.engine });
  const descriptors = lmsSchoolToolDescriptors(app, stores.directory, directory).filter((d) => productOf(d.tool.name) === "lms");
  // `allowDrafts: true` is the contract's reading: a draft runs at once where the district allows
  // drafts, and queues for the teacher where it does not.
  const catalog = new Map(describeMcpCatalog(descriptors, true).map((entry) => [entry.name, entry]));
  return descriptors.map(({ tool }) => ({ tool, entry: catalog.get(tool.name)! }));
}

/** Every generated lms file, keyed by its path under `schemas/`. */
async function lmsFiles(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const tools = await lmsTools();
  const names = tools.map(({ tool }) => tool.name);
  const missing = names.filter((name) => LMS_TOOL_FACTS[name] === undefined);
  const extra = Object.keys(LMS_TOOL_FACTS).filter((name) => !names.includes(name));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(`LMS_TOOL_FACTS is out of step with lms-tools.ts: missing ${missing.join(", ") || "none"}, extra ${extra.join(", ") || "none"}`);
  }
  const manifest = [];
  for (const { tool, entry } of tools.toSorted((a, b) => a.tool.name.localeCompare(b.tool.name))) {
    const facts = LMS_TOOL_FACTS[tool.name]!;
    const effect: ContractEffect | undefined = entry.effect === "publish" ? "write" : entry.effect === "read" || entry.effect === "draft" || entry.effect === "write" ? entry.effect : undefined;
    if (effect === undefined) throw new Error(`${tool.name}: LMS-lite effect ${entry.effect} has no contract effect`);
    const scope = effect === "read" ? "lms:read" : effect === "draft" ? "lms:draft" : "lms:write";
    const input = z.toJSONSchema(tool.inputSchema) as Record<string, unknown>;
    // Exactly what `tools/list` serves, so the kit can compare a listing with it member for member.
    if (input.$schema !== JSON_SCHEMA_DIALECT) throw new Error(`${tool.name}: zod emitted ${String(input.$schema)}, not draft 2020-12`);
    files.set(`lms/${tool.name}.input.json`, json(input));
    files.set(`lms/${tool.name}.output.json`, json({
      $schema: JSON_SCHEMA_DIALECT,
      title: `${tool.name} output`,
      description: tool.name === "get_gradebook"
        ? "An offering's full gradebook when assignmentIds is omitted. With assignmentIds, returns offeringId, selected columns and student rows containing only those assignments' official scores, versions and markers."
        : "The `value` of an `ok` outcome: the LMS-lite route's response. Deliberately unconstrained in v1: the route responses are large and still moving, so only the input is pinned. A later minor version may narrow this.",
    }));
    manifest.push({
      name: tool.name,
      description: tool.description,
      scope,
      action: tool.action,
      effect,
      ...(entry.effect === "publish" ? { publishes: true } : {}),
      teacherApproval: effect === "read" ? "never" : effect === "draft" && !entry.requiresApproval ? "unless-drafts-allowed" : "always",
      autoApprovable: facts.autoApprovable,
      studentData: facts.studentData,
      resource: { kind: facts.kind, classification: facts.classification },
      readOnly: effect === "read",
      input: `lms/${tool.name}.input.json`,
      output: `lms/${tool.name}.output.json`,
    });
  }
  files.set("lms/tools.json", json({
    contract: "lms-mcp",
    version: LMS_CONTRACT_VERSION,
    product: "lms",
    transportScope: "mcp:tools",
    probes: { read: "list_assignments", studentData: "get_gradebook" },
    tools: manifest,
  }));
  return files;
}

/** Every file under `schemas/<product>/` on disk, keyed by path under `schemas/`. */
async function filesOnDisk(product: string): Promise<Map<string, string>> {
  const dir = join(SCHEMAS_DIR, product);
  const files = new Map<string, string>();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return files;
  }
  for (const name of names.filter((n) => n.endsWith(".json")).toSorted()) files.set(`${product}/${name}`, await readFile(join(dir, name), "utf8"));
  return files;
}

/** The kit's bundle: each product's manifest with its schemas inlined, and the outcome envelope. */
function bundle(schemaFiles: ReadonlyMap<string, string>): string {
  const read = (path: string) => {
    const text = schemaFiles.get(path);
    if (text === undefined) throw new Error(`The contract names ${path}, which does not exist`);
    return JSON.parse(text) as Record<string, unknown>;
  };
  const products: Record<string, unknown> = {};
  for (const product of ["lms", "attendance", "play"]) {
    const manifest = read(`${product}/tools.json`) as { tools: { input: string; output: string }[] } & Record<string, unknown>;
    products[product] = {
      ...manifest,
      tools: manifest.tools.map(({ input, output, ...tool }) => ({ ...tool, inputSchema: read(input), outputSchema: read(output) })),
    };
  }
  return json({ generatedBy: "packages/educateos-product-conformance/scripts/generate-lms-schemas.ts", outcome: read("outcome.json"), products });
}

/** Every file this script owns, keyed by absolute path, with the content it must have. */
export async function expectedFiles(): Promise<Map<string, string>> {
  const generated = await lmsFiles();
  const schemaFiles = new Map<string, string>([
    ["outcome.json", await readFile(join(SCHEMAS_DIR, "outcome.json"), "utf8")],
    ...generated,
    ...(await filesOnDisk("attendance")),
    ...(await filesOnDisk("play")),
  ]);
  const out = new Map<string, string>();
  for (const [path, content] of generated) out.set(join(SCHEMAS_DIR, path), content);
  out.set(BUNDLE, bundle(schemaFiles));
  return out;
}

/**
 * The files that differ from what generation would write, as repository-relative paths, including
 * a committed lms schema no tool produces any more.
 */
export async function staleFiles(): Promise<string[]> {
  const expected = await expectedFiles();
  const stale: string[] = [];
  for (const [path, content] of expected) {
    let current: string | undefined;
    try {
      current = await readFile(path, "utf8");
    } catch {
      current = undefined;
    }
    if (current !== content) stale.push(relative(REPO, path));
  }
  for (const path of (await filesOnDisk("lms")).keys()) {
    if (!expected.has(join(SCHEMAS_DIR, path))) stale.push(relative(REPO, join(SCHEMAS_DIR, path)));
  }
  return stale;
}

async function main(check: boolean): Promise<void> {
  if (check) {
    const stale = await staleFiles();
    if (stale.length > 0) {
      console.error(`Stale product contract files (run node scripts/generate-lms-schemas.ts):\n${stale.join("\n")}`);
      process.exitCode = 1;
    }
    return;
  }
  const expected = await expectedFiles();
  for (const path of (await filesOnDisk("lms")).keys()) {
    if (!expected.has(join(SCHEMAS_DIR, path))) throw new Error(`Remove ${path}: no lms tool produces it`);
  }
  for (const [path, content] of expected) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.includes("--check"));
}
