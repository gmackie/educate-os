// The Durable Object implementation of `AssessmentRecordStore`, published as its own entry point
// (`@educateos/lms-records/durable-object-store`). Like the AI ledger's store
// (`@educateos/ai-governance/durable-object-store`), it names the storage it needs structurally and
// imports nothing from `cloudflare:workers`, so the package's main entry stays runtime-agnostic and
// the Worker hosting a district's records chooses its own Durable Object class around it.
import { EducateOsError } from "@educateos/contracts";
import { mergeLegacyDocument, migrateLegacyTables, type LegacySql, type LegacyTablePlan } from "@educateos/contracts/legacy-tables";
import { AssessmentState, OfficialLtiGradeVersion } from "./model.ts";
import { assertAssessmentInvariants, type AssessmentRecordStore, type StoredAssessment } from "./store.ts";

/** A value SQLite stores in one column. */
export type SqlValue = string | number | null;

/**
 * The part of a SQLite-backed Durable Object's `ctx.storage` the EducateOS assessment stores use:
 * synchronous SQL and synchronous transactions. `DurableObjectStorage` satisfies it as it is.
 */
export interface DurableSqlStorage {
  /** The SQL API. */
  readonly sql: {
    /** Runs one statement, returning a cursor over its rows. */
    exec(query: string, ...bindings: SqlValue[]): { toArray(): Record<string, unknown>[] };
  };
  /** Runs `closure` in one transaction, rolled back if it throws. */
  transactionSync<T>(closure: () => T): T;
}

/** The table the district's assessment records are kept in. Exported so tests and migrations can name it. */
export const ASSESSMENT_RECORDS_TABLE = "educateos_assessment_records";
const LTI_GRADE_TABLE = "educateos_assessment_lti_grades";

// The version covers both tables. Keeping LTI grades separately leaves the assessment document
// readable by a district running the previous Worker during a rollback.
const SCHEMA = `CREATE TABLE IF NOT EXISTS ${ASSESSMENT_RECORDS_TABLE} (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL,
  state_json TEXT NOT NULL
)`;

const LTI_GRADE_SCHEMA = `CREATE TABLE IF NOT EXISTS ${LTI_GRADE_TABLE} (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  grades_json TEXT NOT NULL
)`;
const LtiGradeVersions = OfficialLtiGradeVersion.array();

const EMPTY: AssessmentState = { assignments: [], starterMaterials: [], submissions: [], feedback: [], gradeProposals: [], gradeVersions: [] };

/**
 * Recovers the records a district kept before the rename (SCHO-232): copied as they are when none
 * were written since, and otherwise merged with them, keeping every record of both. The merge must
 * be a state each side could have become (`assertAssessmentInvariants`), or it is refused and the
 * migration rolled back.
 */
const LEGACY_RECORDS: LegacyTablePlan = {
  tables: [ASSESSMENT_RECORDS_TABLE],
  migrate(sql: LegacySql, legacy: (table: string) => string) {
    const [before] = sql.exec(`SELECT version, state_json FROM ${legacy(ASSESSMENT_RECORDS_TABLE)} WHERE id = 1`).toArray();
    if (before === undefined) return;
    const [after] = sql.exec(`SELECT version, state_json FROM ${ASSESSMENT_RECORDS_TABLE} WHERE id = 1`).toArray();
    let version = Number(before.version);
    let state = parseState(before.state_json);
    if (after !== undefined) {
      const current = parseState(after.state_json);
      const merged = AssessmentState.parse(mergeLegacyDocument(state, current));
      assertAssessmentInvariants(state, merged);
      assertAssessmentInvariants(current, merged);
      version = Math.max(version, Number(after.version)) + 1;
      state = merged;
    }
    sql.exec(
      `INSERT INTO ${ASSESSMENT_RECORDS_TABLE} (id, version, state_json) VALUES (1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET version = excluded.version, state_json = excluded.state_json`,
      version,
      JSON.stringify(state),
    );
  },
};

/** Thrown when the stored records cannot be read. Nothing is decided on records that cannot be read. */
export class AssessmentRecordCorruptionError extends Error {
  override readonly name = "AssessmentRecordCorruptionError";
}

/**
 * An {@link AssessmentRecordStore} in a SQLite-backed Durable Object's storage: one object per
 * district. `commit` reads the stored version and state, checks the expected version and the
 * record invariants (`assertAssessmentInvariants`), and writes, all inside one `transactionSync`
 * with no `await` in between. Two commits from the same version therefore cannot both succeed: the
 * object runs one synchronous block at a time, so the second sees the first's version and answers
 * `conflict`.
 */
export class DurableObjectAssessmentRecordStore implements AssessmentRecordStore {
  readonly #storage: DurableSqlStorage;
  /** Whether the table is made and migrated: checked once, not on every read (SCHO-370). */
  #ready = false;

  constructor(storage: DurableSqlStorage) {
    this.#storage = storage;
  }

  async load(): Promise<StoredAssessment> {
    const loaded = this.#storage.transactionSync(() => this.#read());
    // Only once the transaction that made and migrated the table has committed.
    this.#ready = true;
    return loaded;
  }

  async commit(next: AssessmentState, expectedVersion: number, writeResult?: () => undefined): Promise<void> {
    const parsed = AssessmentState.parse(next);
    this.#storage.transactionSync(() => {
      const current = this.#read();
      if (current.version !== expectedVersion) {
        throw new EducateOsError("conflict", "The assessment records changed while this request was in progress; retry it.");
      }
      assertAssessmentInvariants(current.state, parsed);
      const ltiGrades = parsed.gradeVersions.filter((grade) => grade.lti !== undefined);
      this.#storage.sql.exec(
        `INSERT INTO ${ASSESSMENT_RECORDS_TABLE} (id, version, state_json) VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET version = excluded.version, state_json = excluded.state_json`,
        current.version + 1,
        JSON.stringify({ ...parsed, gradeVersions: parsed.gradeVersions.filter((grade) => grade.lti === undefined) }),
      );
      if (ltiGrades.length !== current.state.gradeVersions.filter((grade) => grade.lti !== undefined).length) {
        this.#storage.sql.exec(
          `INSERT INTO ${LTI_GRADE_TABLE} (id, grades_json) VALUES (1, ?)
           ON CONFLICT (id) DO UPDATE SET grades_json = excluded.grades_json`,
          JSON.stringify(ltiGrades),
        );
      }
      writeResult?.();
    });
    this.#ready = true;
  }

  #read(): StoredAssessment {
    if (!this.#ready) {
      this.#storage.sql.exec(SCHEMA);
      this.#storage.sql.exec(LTI_GRADE_SCHEMA);
      migrateLegacyTables(this.#storage.sql, [LEGACY_RECORDS]);
    }
    const [row] = this.#storage.sql.exec(
      `SELECT assessment.version, assessment.state_json, lti.grades_json
       FROM ${ASSESSMENT_RECORDS_TABLE} AS assessment
       LEFT JOIN ${LTI_GRADE_TABLE} AS lti ON lti.id = assessment.id
       WHERE assessment.id = 1`,
    ).toArray();
    if (row === undefined) return { version: 0, state: structuredClone(EMPTY) };
    if (typeof row.version !== "number") throw new AssessmentRecordCorruptionError("the assessment records row has an unexpected shape");
    const state = parseState(row.state_json);
    if (row.grades_json === null) return { version: row.version, state };
    const grades = LtiGradeVersions.safeParse(parseJson(row.grades_json));
    if (!grades.success) throw new AssessmentRecordCorruptionError("the LTI grade records do not match their schema");
    return { version: row.version, state: { ...state, gradeVersions: [...state.gradeVersions, ...grades.data] } };
  }
}

function parseJson(text: unknown): unknown {
  if (typeof text !== "string") throw new AssessmentRecordCorruptionError("the assessment records row has an unexpected shape");
  try {
    return JSON.parse(text);
  } catch {
    throw new AssessmentRecordCorruptionError("the assessment records are not JSON");
  }
}

function parseState(text: unknown): AssessmentState {
  const state = AssessmentState.safeParse(parseJson(text));
  if (!state.success) throw new AssessmentRecordCorruptionError("the assessment records do not match their schema");
  return state.data;
}
