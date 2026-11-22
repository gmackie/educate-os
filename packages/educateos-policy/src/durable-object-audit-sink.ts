// The Durable Object implementation of `PolicyAuditSink` (SCHO-48), published as its own entry
// point (`@educateos/policy/durable-object-audit-sink`). It names the storage it needs structurally
// and imports nothing from `cloudflare:workers`, so the package's main entry stays
// runtime-agnostic and the Worker that hosts a district's audit trail chooses its own Durable
// Object class around it.
import { z } from "zod";
import { migrateLegacyTables } from "@educateos/contracts/legacy-tables";
import {
  auditEventMatches,
  MAX_AUDIT_SEARCH_SCAN,
  RETENTION_PURGEABLE_KINDS,
  PolicyAuditEvent,
  PolicyAuditQuery,
  type PolicyAuditPage,
  type PolicyAuditReader,
  type PolicyAuditRetention,
  type PolicyAuditSink,
  type StoredPolicyAuditEvent,
} from "./audit.ts";
import {
  canonicalDecision,
  decisionCommitment,
  decisionProofFromSpan,
  LEDGER_GENESIS,
  ledgerLeafHash,
  merkleRoot,
  verifyDecisionChain,
  type DecisionLedger,
  type DecisionProof,
  type DecisionRootAnchor,
  type LedgerAnchorReceipt,
  type LedgerAppendOptions,
  type LedgerChainRow,
  type LedgerDecision,
  type LedgerRedaction,
  type SealedDecisionEpoch,
  type SyncPolicyAuditSink,
} from "./decision-ledger.ts";

export type { StoredPolicyAuditEvent } from "./audit.ts";

/** A value SQLite stores in one column. */
export type AuditSqlValue = string | number | null;

/**
 * The part of a SQLite-backed Durable Object's `ctx.storage` the sink uses. `DurableObjectStorage`
 * satisfies it as it is.
 */
export interface AuditSqlStorage {
  /** The SQL API. */
  readonly sql: {
    /** Runs one statement, returning a cursor over its rows. */
    exec(query: string, ...bindings: AuditSqlValue[]): { toArray(): Record<string, unknown>[] };
  };
  /** Runs `closure` in one transaction, rolled back if it throws. */
  transactionSync<T>(closure: () => T): T;
}

/** The table events are appended to. Exported so tests and migrations can name it. */
export const POLICY_AUDIT_TABLE = "educateos_policy_audit_events";

// `seq` keeps append order. The correlation ID, time and effect are copies of what the JSON holds,
// so the trail can be searched without parsing it; the JSON is what is trusted. The triggers make
// the table append-only at the storage layer, so no code path, this one included, can rewrite or
// remove a decision once recorded. The one exception is a decision about a family's own home
// learning records (ADR-0016), which a retention schedule deletes once it is old enough; the
// delete trigger names those kinds itself, so no other decision can be removed by any statement.
const PURGEABLE_SQL = RETENTION_PURGEABLE_KINDS.map((kind) => `'${kind}'`).join(", ");
const KIND_SQL = "json_extract(OLD.event_json, '$.resourceKind')";
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ${POLICY_AUDIT_TABLE} (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    correlation_id TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    effect TEXT NOT NULL,
    event_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ${POLICY_AUDIT_TABLE}_correlation ON ${POLICY_AUDIT_TABLE} (correlation_id)`,
  `CREATE TRIGGER IF NOT EXISTS ${POLICY_AUDIT_TABLE}_no_update BEFORE UPDATE ON ${POLICY_AUDIT_TABLE}
    BEGIN SELECT RAISE(ABORT, 'policy audit events are append-only'); END`,
  // Replaces the first trigger, which refused every delete, in the same transaction.
  `DROP TRIGGER IF EXISTS ${POLICY_AUDIT_TABLE}_no_delete`,
  `CREATE TRIGGER IF NOT EXISTS ${POLICY_AUDIT_TABLE}_no_delete_unless_family BEFORE DELETE ON ${POLICY_AUDIT_TABLE}
    WHEN ${KIND_SQL} IS NULL OR ${KIND_SQL} NOT IN (${PURGEABLE_SQL})
    BEGIN SELECT RAISE(ABORT, 'policy audit events are append-only'); END`,
];

const StoredRow = z.object({ seq: z.number(), event_json: z.string() });

/** The most events one {@link DurableObjectPolicyAuditSink.read} returns. */
export const MAX_AUDIT_PAGE = 500;

/** Thrown when a stored row cannot be read back as an event. */
export class PolicyAuditCorruptionError extends Error {
  override readonly name = "PolicyAuditCorruptionError";
}

function parseRow(raw: Record<string, unknown>): StoredPolicyAuditEvent {
  const row = StoredRow.safeParse(raw);
  if (!row.success) throw new PolicyAuditCorruptionError("an audit row has an unexpected shape");
  let json: unknown;
  try {
    json = JSON.parse(row.data.event_json);
  } catch {
    throw new PolicyAuditCorruptionError(`audit row ${row.data.seq} is not JSON`);
  }
  const event = PolicyAuditEvent.safeParse(json);
  if (!event.success) throw new PolicyAuditCorruptionError(`audit row ${row.data.seq} is not a policy audit event`);
  return { seq: row.data.seq, event: event.data };
}

/**
 * A durable {@link PolicyAuditSink}: one district's decision trail in a SQLite-backed Durable
 * Object, append-only. Every event is parsed with {@link PolicyAuditEvent} before it is written, so
 * nothing but identifiers and closed vocabulary reaches the table, and a malformed event fails the
 * decision that produced it rather than being stored. The engine awaits `record`, so a decision
 * takes effect only once its event is durable.
 *
 * Reads page through the trail in order, or fetch every decision of one invocation by the
 * correlation ID its error body carries.
 */
export class DurableObjectPolicyAuditSink implements PolicyAuditSink, SyncPolicyAuditSink, PolicyAuditReader, PolicyAuditRetention {
  readonly #storage: AuditSqlStorage;
  #ready = false;

  constructor(storage: AuditSqlStorage) {
    this.#storage = storage;
  }

  async record(event: PolicyAuditEvent): Promise<void> {
    this.recordSync(event);
  }

  /** {@link record}, synchronously: so a decision ledger can commit the row with its leaf (ADR-0017). */
  recordSync(event: PolicyAuditEvent): void {
    const parsed = PolicyAuditEvent.parse(event);
    this.#exec(
      `INSERT INTO ${POLICY_AUDIT_TABLE} (correlation_id, decided_at, effect, event_json) VALUES (?, ?, ?, ?)`,
      parsed.correlationId,
      parsed.decidedAt,
      parsed.effect,
      JSON.stringify(parsed),
    );
  }

  /** Up to `limit` events after position `afterSeq` (from the start when omitted), oldest first. */
  async read(options: { afterSeq?: number; limit: number }): Promise<StoredPolicyAuditEvent[]> {
    const limit = z.number().int().min(1).max(MAX_AUDIT_PAGE).parse(options.limit);
    const afterSeq = z.number().int().min(0).parse(options.afterSeq ?? 0);
    return this.#exec(
      `SELECT seq, event_json FROM ${POLICY_AUDIT_TABLE} WHERE seq > ? ORDER BY seq LIMIT ?`,
      afterSeq,
      limit,
    ).map(parseRow);
  }

  async search(query: PolicyAuditQuery): Promise<PolicyAuditPage> {
    const parsed = PolicyAuditQuery.parse(query);
    const entries: StoredPolicyAuditEvent[] = [];
    // Newest first, a batch at a time, filtered here by the same test the in-memory trail uses.
    let before = parsed.before ?? Number.MAX_SAFE_INTEGER;
    let scanned = 0;
    while (entries.length < parsed.limit && scanned < MAX_AUDIT_SEARCH_SCAN) {
      const batch = this.#exec(
        `SELECT seq, event_json FROM ${POLICY_AUDIT_TABLE} WHERE seq < ? ORDER BY seq DESC LIMIT ?`,
        before,
        Math.min(MAX_AUDIT_PAGE, MAX_AUDIT_SEARCH_SCAN - scanned),
      );
      if (batch.length === 0) return { entries };
      for (const raw of batch) {
        const stored = parseRow(raw);
        before = stored.seq;
        scanned += 1;
        if (auditEventMatches(stored.event, parsed)) entries.push(stored);
        if (entries.length === parsed.limit) break;
      }
    }
    const older = this.#exec(`SELECT seq FROM ${POLICY_AUDIT_TABLE} WHERE seq < ? LIMIT 1`, before);
    return older.length === 0 ? { entries } : { entries, nextBefore: before };
  }

  async deleteFamilyDecisionsBefore(before: string): Promise<number> {
    const at = z.iso.datetime().parse(before);
    const where = `decided_at < ? AND json_extract(event_json, '$.resourceKind') IN (${PURGEABLE_SQL})`;
    const [row] = this.#exec(`SELECT COUNT(*) AS n FROM ${POLICY_AUDIT_TABLE} WHERE ${where}`, at);
    this.#exec(`DELETE FROM ${POLICY_AUDIT_TABLE} WHERE ${where}`, at);
    return Number(row?.n ?? 0);
  }

  /** Every decision recorded under one correlation ID, in the order they were made. */
  async forCorrelation(correlationId: string): Promise<PolicyAuditEvent[]> {
    return this.#exec(
      `SELECT seq, event_json FROM ${POLICY_AUDIT_TABLE} WHERE correlation_id = ? ORDER BY seq`,
      correlationId,
    ).map((row) => parseRow(row).event);
  }

  #exec(query: string, ...bindings: AuditSqlValue[]): Record<string, unknown>[] {
    if (!this.#ready) {
      this.#storage.transactionSync(() => {
        for (const statement of SCHEMA) this.#storage.sql.exec(statement);
        // The decisions recorded before the rename (SCHO-232) come first, as they were made first.
        migrateLegacyTables(this.#storage.sql, [POLICY_AUDIT_TABLE]);
      });
      this.#ready = true;
    }
    return this.#storage.sql.exec(query, ...bindings).toArray();
  }
}

/** SQLite tables holding the GATE-12 hash-chained decision ledger inside a district Durable Object. */
export const DECISION_LEDGER_TABLE = "educateos_decision_ledger";
/** SQLite table holding sealed RFC 6962 Merkle epochs for the decision ledger. */
export const DECISION_EPOCHS_TABLE = "educateos_decision_epochs";

// Leaves are append-only at the storage layer: no delete, and only two updates, each of which keeps
// the hashes. Sealing sets a leaf's epoch once, to a sealed epoch that covers it. Redaction (once
// sealed, when its decision has aged past the audit trail's retention) nulls the salt and the
// canonical decision together: the chain links and the sealed Merkle roots still verify, but the
// identifiers the leaf committed to are gone. Epochs are never changed or removed.
// `salt` and `canonical` were NOT NULL before redaction existed; that schema was never deployed,
// as nothing outside the tests opened a ledger before the district wiring (ADR-0017).
const LEDGER_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ${DECISION_LEDGER_TABLE} (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    decision_id TEXT NOT NULL UNIQUE,
    prev_hash TEXT NOT NULL UNIQUE,
    leaf_hash TEXT NOT NULL,
    salt TEXT,
    canonical TEXT,
    epoch INTEGER,
    CHECK ((salt IS NULL) = (canonical IS NULL))
  )`,
  `CREATE TABLE IF NOT EXISTS ${DECISION_EPOCHS_TABLE} (
    epoch INTEGER PRIMARY KEY,
    first_seq INTEGER NOT NULL,
    last_seq INTEGER NOT NULL,
    size INTEGER NOT NULL,
    first_prev_hash TEXT NOT NULL,
    last_leaf_hash TEXT NOT NULL,
    root TEXT NOT NULL,
    sealed_at INTEGER NOT NULL,
    anchor_json TEXT
  )`,
  `CREATE TRIGGER IF NOT EXISTS ${DECISION_LEDGER_TABLE}_no_delete BEFORE DELETE ON ${DECISION_LEDGER_TABLE}
    BEGIN SELECT RAISE(ABORT, 'decision ledger rows are append-only'); END`,
  `CREATE TRIGGER IF NOT EXISTS ${DECISION_LEDGER_TABLE}_seal_or_redact_only BEFORE UPDATE ON ${DECISION_LEDGER_TABLE}
    WHEN NOT (
      NEW.seq IS OLD.seq AND NEW.decision_id IS OLD.decision_id
      AND NEW.prev_hash IS OLD.prev_hash AND NEW.leaf_hash IS OLD.leaf_hash
      AND (
        (OLD.epoch IS NULL AND NEW.salt IS OLD.salt AND NEW.canonical IS OLD.canonical
          AND EXISTS (SELECT 1 FROM ${DECISION_EPOCHS_TABLE} e WHERE e.epoch = NEW.epoch AND NEW.seq BETWEEN e.first_seq AND e.last_seq))
        OR (OLD.epoch IS NOT NULL AND NEW.epoch IS OLD.epoch AND NEW.salt IS NULL AND NEW.canonical IS NULL)
      )
    )
    BEGIN SELECT RAISE(ABORT, 'decision ledger rows are append-only'); END`,
  `CREATE TRIGGER IF NOT EXISTS ${DECISION_EPOCHS_TABLE}_no_delete BEFORE DELETE ON ${DECISION_EPOCHS_TABLE}
    BEGIN SELECT RAISE(ABORT, 'decision epochs are immutable'); END`,
  `CREATE TRIGGER IF NOT EXISTS ${DECISION_EPOCHS_TABLE}_no_update BEFORE UPDATE ON ${DECISION_EPOCHS_TABLE}
    BEGIN SELECT RAISE(ABORT, 'decision epochs are immutable'); END`,
];

function randomSaltHex(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function parseLedgerRow(raw: Record<string, unknown>): LedgerChainRow {
  return {
    seq: Number(raw.seq),
    decisionId: String(raw.decision_id),
    prevHash: String(raw.prev_hash),
    leafHash: String(raw.leaf_hash),
    salt: raw.salt === null || raw.salt === undefined ? null : String(raw.salt),
    canonical: raw.canonical === null || raw.canonical === undefined ? null : String(raw.canonical),
    epoch: raw.epoch === null || raw.epoch === undefined ? null : Number(raw.epoch),
  };
}

function parseEpochRow(raw: Record<string, unknown>): SealedDecisionEpoch {
  return {
    epoch: Number(raw.epoch),
    firstSeq: Number(raw.first_seq),
    lastSeq: Number(raw.last_seq),
    size: Number(raw.size),
    firstPrevHash: String(raw.first_prev_hash),
    lastLeafHash: String(raw.last_leaf_hash),
    root: String(raw.root),
    sealedAt: Number(raw.sealed_at),
    anchor: raw.anchor_json ? (JSON.parse(String(raw.anchor_json)) as LedgerAnchorReceipt) : null,
  };
}

/**
 * Durable Object SQLite implementation of the Gatekeeper GATE-12 write-ahead hash-chained decision
 * ledger (ADR-0017). Because a district's Durable Object is its single writer, every leaf append
 * computes against the exact committed head in one synchronous transaction without forks.
 */
export class DurableObjectDecisionLedger implements DecisionLedger {
  readonly #storage: AuditSqlStorage;
  readonly #now: () => number;
  #ready = false;

  constructor(storage: AuditSqlStorage, options: { now?: () => number } = {}) {
    this.#storage = storage;
    this.#now = options.now ?? Date.now;
  }

  #ensureReady(): void {
    if (this.#ready) return;
    this.#storage.transactionSync(() => {
      for (const statement of LEDGER_SCHEMA) this.#storage.sql.exec(statement);
    });
    this.#ready = true;
  }

  async append(decision: LedgerDecision, options: LedgerAppendOptions = {}): Promise<LedgerChainRow> {
    this.#ensureReady();
    const canonical = canonicalDecision(decision);
    const salt = randomSaltHex();
    const commitment = await decisionCommitment(canonical, salt);
    // Compute against the current head; if another concurrent async caller raced before the sync
    // transaction committed, retry with the updated head so `prev_hash` stays strictly chained.
    for (let attempt = 0; attempt < 4; attempt++) {
      const [head] = this.#storage.sql.exec(`SELECT seq, leaf_hash FROM ${DECISION_LEDGER_TABLE} ORDER BY seq DESC LIMIT 1`).toArray();
      const prevHash = head === undefined ? LEDGER_GENESIS : String(head.leaf_hash);
      const leafHash = await ledgerLeafHash(prevHash, commitment);
      try {
        return this.#storage.transactionSync(() => {
          const [latest] = this.#storage.sql.exec(`SELECT seq, leaf_hash FROM ${DECISION_LEDGER_TABLE} ORDER BY seq DESC LIMIT 1`).toArray();
          const currentPrev = latest === undefined ? LEDGER_GENESIS : String(latest.leaf_hash);
          if (currentPrev !== prevHash) throw new Error("ledger_head_moved");
          this.#storage.sql.exec(
            `INSERT INTO ${DECISION_LEDGER_TABLE} (decision_id, prev_hash, leaf_hash, salt, canonical, epoch) VALUES (?, ?, ?, ?, ?, NULL)`,
            decision.id,
            prevHash,
            leafHash,
            salt,
            canonical,
          );
          // In the same transaction: if it throws, the leaf is rolled back with it.
          options.alongside?.();
          const [inserted] = this.#storage.sql.exec(
            `SELECT seq, decision_id, prev_hash, leaf_hash, salt, canonical, epoch FROM ${DECISION_LEDGER_TABLE} WHERE decision_id = ?`,
            decision.id,
          ).toArray();
          return parseLedgerRow(inserted!);
        });
      } catch (error) {
        if (error instanceof Error && error.message === "ledger_head_moved" && attempt < 3) continue;
        throw error;
      }
    }
    throw new Error("ledger_contention");
  }

  async sealEpoch(options: { maxLeaves?: number; anchor?: DecisionRootAnchor } = {}): Promise<SealedDecisionEpoch | null> {
    this.#ensureReady();
    const maxLeaves = Math.min(Math.max(1, options.maxLeaves ?? 10_000), 10_000);
    const lastEpoch = await this.latestEpoch();
    const firstSeq = (lastEpoch?.lastSeq ?? 0) + 1;
    const expectedPrev = lastEpoch?.lastLeafHash ?? LEDGER_GENESIS;
    const rows = this.#storage.sql.exec(
      `SELECT seq, decision_id, prev_hash, leaf_hash, salt, canonical, epoch FROM ${DECISION_LEDGER_TABLE} WHERE seq >= ? ORDER BY seq LIMIT ?`,
      firstSeq,
      maxLeaves,
    ).toArray().map(parseLedgerRow);
    if (rows.length === 0) return null;
    const check = await verifyDecisionChain(rows, firstSeq, expectedPrev);
    if (!check.ok) throw new Error(`ledger_chain_broken:${check.problems[0]?.kind ?? "unknown"}@${check.problems[0]?.seq ?? firstSeq}`);
    const epochNumber = (lastEpoch?.epoch ?? 0) + 1;
    const root = await merkleRoot(rows.map((r) => r.leafHash));
    const base: Omit<SealedDecisionEpoch, "anchor"> = {
      epoch: epochNumber,
      firstSeq: rows[0]!.seq,
      lastSeq: rows[rows.length - 1]!.seq,
      size: rows.length,
      firstPrevHash: rows[0]!.prevHash,
      lastLeafHash: rows[rows.length - 1]!.leafHash,
      root,
      sealedAt: this.#now(),
    };
    let anchor: LedgerAnchorReceipt | null = null;
    if (options.anchor !== undefined) {
      try {
        anchor = await options.anchor.anchor(base);
      } catch {
        anchor = null;
      }
    }
    this.#storage.transactionSync(() => {
      this.#storage.sql.exec(
        `INSERT INTO ${DECISION_EPOCHS_TABLE} (epoch, first_seq, last_seq, size, first_prev_hash, last_leaf_hash, root, sealed_at, anchor_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        base.epoch,
        base.firstSeq,
        base.lastSeq,
        base.size,
        base.firstPrevHash,
        base.lastLeafHash,
        base.root,
        base.sealedAt,
        anchor === null ? null : JSON.stringify(anchor),
      );
      this.#storage.sql.exec(
        `UPDATE ${DECISION_LEDGER_TABLE} SET epoch = ? WHERE seq >= ? AND seq <= ?`,
        base.epoch,
        base.firstSeq,
        base.lastSeq,
      );
    });
    return { ...base, anchor };
  }

  async proofForDecision(decisionId: string): Promise<DecisionProof | undefined> {
    this.#ensureReady();
    const [raw] = this.#storage.sql.exec(
      `SELECT seq, decision_id, prev_hash, leaf_hash, salt, canonical, epoch FROM ${DECISION_LEDGER_TABLE} WHERE decision_id = ?`,
      decisionId,
    ).toArray();
    if (raw === undefined) return undefined;
    const row = parseLedgerRow(raw);
    if (row.epoch === null || row.canonical === null) return undefined;
    const epoch = await this.epoch(row.epoch);
    if (epoch === undefined) return undefined;
    const span = this.#storage.sql.exec(
      `SELECT seq, decision_id, prev_hash, leaf_hash, salt, canonical, epoch FROM ${DECISION_LEDGER_TABLE} WHERE seq >= ? AND seq <= ? ORDER BY seq`,
      epoch.firstSeq,
      epoch.lastSeq,
    ).toArray().map(parseLedgerRow);
    return decisionProofFromSpan(row, epoch, span);
  }

  async redact(redaction: LedgerRedaction): Promise<number> {
    this.#ensureReady();
    if (redaction.resourceKinds.length === 0) return 0;
    const before = z.number().int().parse(redaction.before);
    const kinds = redaction.resourceKinds.map(() => "?").join(", ");
    // The action is `<resourceKind>:<action>`; the trigger lets only this update through.
    const where = `epoch IS NOT NULL AND canonical IS NOT NULL
      AND json_extract(canonical, '$.at') < ?
      AND substr(json_extract(canonical, '$.action'), 1, instr(json_extract(canonical, '$.action'), ':') - 1) IN (${kinds})`;
    return this.#storage.transactionSync(() => {
      const [row] = this.#storage.sql.exec(`SELECT COUNT(*) AS n FROM ${DECISION_LEDGER_TABLE} WHERE ${where}`, before, ...redaction.resourceKinds).toArray();
      this.#storage.sql.exec(`UPDATE ${DECISION_LEDGER_TABLE} SET salt = NULL, canonical = NULL WHERE ${where}`, before, ...redaction.resourceKinds);
      return Number(row?.n ?? 0);
    });
  }

  async decisionIdsWithPrefix(prefix: string, limit: number): Promise<string[]> {
    this.#ensureReady();
    const n = z.number().int().min(1).max(MAX_AUDIT_PAGE).parse(limit);
    // A range over the unique index rather than LIKE, so an ID's `_` and `%` are never wildcards.
    return this.#storage.sql.exec(
      `SELECT decision_id FROM ${DECISION_LEDGER_TABLE} WHERE decision_id >= ? AND decision_id < ? ORDER BY seq LIMIT ?`,
      prefix,
      `${prefix}\u{10FFFF}`,
      n,
    ).toArray().map((r) => String(r.decision_id));
  }

  async epoch(epochNumber: number): Promise<SealedDecisionEpoch | undefined> {
    this.#ensureReady();
    const [row] = this.#storage.sql.exec(
      `SELECT epoch, first_seq, last_seq, size, first_prev_hash, last_leaf_hash, root, sealed_at, anchor_json FROM ${DECISION_EPOCHS_TABLE} WHERE epoch = ?`,
      epochNumber,
    ).toArray();
    return row === undefined ? undefined : parseEpochRow(row);
  }

  async latestEpoch(): Promise<SealedDecisionEpoch | undefined> {
    this.#ensureReady();
    const [row] = this.#storage.sql.exec(
      `SELECT epoch, first_seq, last_seq, size, first_prev_hash, last_leaf_hash, root, sealed_at, anchor_json FROM ${DECISION_EPOCHS_TABLE} ORDER BY epoch DESC LIMIT 1`,
    ).toArray();
    return row === undefined ? undefined : parseEpochRow(row);
  }
}
