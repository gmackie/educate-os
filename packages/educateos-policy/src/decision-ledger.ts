// Gatekeeper GATE-12 wire-compatible write-ahead hash-chained decision ledger and RFC 6962 /
// RFC 9162 Merkle epoch proofs (ADR-0017). Zero PII ever enters commitments, leaves, or roots:
// only opaque decision identifiers and closed-vocabulary outcomes.
import {
  PolicyAuditEvent,
  RETENTION_PURGEABLE_KINDS,
  type PolicyAuditPage,
  type PolicyAuditQuery,
  type PolicyAuditReader,
  type PolicyAuditRetention,
  type PolicyAuditSink,
} from "./audit.ts";
import { attestCanonicalJson, attestSha256Hex } from "./attest-mandates.ts";

/** Predecessor leaf hash of sequence 1. */
export const LEDGER_GENESIS = "0".repeat(64);
/** Schema identifier committed into every salted leaf (matches Gatekeeper GATE-12). */
export const LEDGER_DECISION_SCHEMA = "gatekeeper.decision/v1";
/** Schema identifier of an exported third-party decision inclusion proof. */
export const DECISION_PROOF_SCHEMA = "gatekeeper.decision-proof/v1";

/** What a ledger leaf commits to: the enforced decision, never PII or request bodies. */
export interface LedgerDecision {
  readonly schema: typeof LEDGER_DECISION_SCHEMA;
  readonly id: string;
  readonly at: number;
  readonly action: string;
  readonly outcome: string;
  readonly reason: string;
  readonly obligations: readonly string[];
  readonly principalId: string;
  readonly resourceId: string | null;
  readonly tenant: string | null;
  readonly releaseId: string | null;
  readonly policyRevision: string | null;
  readonly channel: string;
}

/**
 * One persisted hash-chain leaf row. `salt` and `canonical` are both null once the row is redacted
 * (a sealed leaf whose decision aged past the audit retention horizon): its `leafHash` and
 * `prevHash` stay, so the chain links and every sealed Merkle root still verify, but the decision
 * it committed to can no longer be opened or proven.
 */
export interface LedgerChainRow {
  readonly seq: number;
  readonly decisionId: string;
  readonly prevHash: string;
  readonly leafHash: string;
  readonly salt: string | null;
  readonly canonical: string | null;
  readonly epoch: number | null;
}

/** One detected hash-chain integrity problem. */
export interface LedgerChainProblem {
  readonly seq: number;
  readonly kind: "gap" | "link" | "leaf";
}

/** Optional external anchor receipt (e.g. local epoch receipt or Attest `DecisionLogAnchor`, ATTE-19). */
export interface LedgerAnchorReceipt {
  readonly kind: string;
  readonly anchoredAt: number;
  readonly ref: string;
}

/** One sealed Merkle epoch over a contiguous sequence span. */
export interface SealedDecisionEpoch {
  readonly epoch: number;
  readonly firstSeq: number;
  readonly lastSeq: number;
  readonly size: number;
  readonly firstPrevHash: string;
  readonly lastLeafHash: string;
  readonly root: string;
  readonly sealedAt: number;
  readonly anchor: LedgerAnchorReceipt | null;
}

/** Optional anchor publisher matching Gatekeeper's `RootAnchor` / Attest `DecisionLogAnchor` port. */
export interface DecisionRootAnchor {
  anchor(epoch: Omit<SealedDecisionEpoch, "anchor">): Promise<LedgerAnchorReceipt>;
}

/** Third-party inclusion proof bundle (`gatekeeper.decision-proof/v1`). */
export interface DecisionProof {
  readonly schema: typeof DECISION_PROOF_SCHEMA;
  readonly decision: LedgerDecision;
  readonly salt: string;
  readonly seq: number;
  readonly prevHash: string;
  readonly leafHash: string;
  readonly epoch: {
    readonly epoch: number;
    readonly firstSeq: number;
    readonly lastSeq: number;
    readonly size: number;
    readonly root: string;
    readonly anchor: LedgerAnchorReceipt | null;
  };
  readonly leafIndex: number;
  readonly path: readonly string[];
}

/** Trusted epoch metadata read independently from an anchor. */
export interface AnchoredEpoch {
  readonly epoch: number;
  readonly root: string;
  readonly firstSeq: number;
  readonly lastSeq: number;
  readonly size: number;
}

/** Outcome of verifying a {@link DecisionProof}. */
export type DecisionProofCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "malformed" | "commitment_mismatch" | "not_included" | "root_mismatch" };

/** Canonical JSON of a {@link LedgerDecision}, matching Attest/Gatekeeper. */
export const canonicalDecision = (decision: LedgerDecision): string => attestCanonicalJson(decision);

/** Salted hiding commitment: `SHA-256("gatekeeper.decision/v1\n" || salt || "\n" || canonical)`. */
export const decisionCommitment = (canonical: string, salt: string): Promise<string> =>
  attestSha256Hex(`${LEDGER_DECISION_SCHEMA}\n${salt}\n${canonical}`);

/** Chain leaf hash: `SHA-256("gatekeeper.leaf/v1\n" || prev || "\n" || commitment)`. */
export const ledgerLeafHash = (prev: string, commitment: string): Promise<string> =>
  attestSha256Hex(`gatekeeper.leaf/v1\n${prev}\n${commitment}`);

/**
 * Walks rows in sequence order from `firstSeq` with predecessor `prev`, reporting gaps or tampering.
 * A redacted row (null `salt` and `canonical`) is checked for its gap and link only: its leaf can no
 * longer be recomputed, which is what redaction is for. Ledgers redact sealed rows only, so a seal
 * always recomputes every leaf it commits to.
 */
export async function verifyDecisionChain(
  rows: readonly Pick<LedgerChainRow, "seq" | "prevHash" | "leafHash" | "salt" | "canonical">[],
  firstSeq: number,
  prev: string,
): Promise<{ ok: boolean; problems: LedgerChainProblem[] }> {
  const problems: LedgerChainProblem[] = [];
  let expectSeq = firstSeq;
  let expectPrev = prev;
  for (const row of rows) {
    if (row.seq !== expectSeq) problems.push({ seq: expectSeq, kind: "gap" });
    if (row.prevHash !== expectPrev) problems.push({ seq: row.seq, kind: "link" });
    if (row.canonical === null || row.salt === null) {
      // Half a redaction is tampering: both go together or neither does.
      if (row.canonical !== row.salt) problems.push({ seq: row.seq, kind: "leaf" });
    } else {
      const recomputed = await ledgerLeafHash(row.prevHash, await decisionCommitment(row.canonical, row.salt));
      if (recomputed !== row.leafHash) problems.push({ seq: row.seq, kind: "leaf" });
    }
    expectSeq = row.seq + 1;
    expectPrev = row.leafHash;
  }
  return { ok: problems.length === 0, problems };
}

// ---- RFC 6962 / RFC 9162 Merkle tree -----------------------------------------------------------

const LEAF_PREFIX = new Uint8Array([0]);
const NODE_PREFIX = new Uint8Array([1]);

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[0-9a-f]{2})*$/.test(hex)) throw new Error("invalid_hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Parts(...parts: Uint8Array[]): Promise<string> {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    buf.set(p, offset);
    offset += p.length;
  }
  return bytesToHex(await crypto.subtle.digest("SHA-256", buf));
}

/** RFC 6962 leaf node hash: `SHA-256(0x00 || leafBytes)`. */
export const merkleLeafNode = (leafHex: string): Promise<string> => sha256Parts(LEAF_PREFIX, hexToBytes(leafHex));
const merkleInnerNode = (left: string, right: string): Promise<string> => sha256Parts(NODE_PREFIX, hexToBytes(left), hexToBytes(right));
const splitPowerOfTwo = (n: number): number => {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
};

async function mth(nodes: readonly string[]): Promise<string> {
  if (nodes.length === 1) return nodes[0]!;
  const k = splitPowerOfTwo(nodes.length);
  return merkleInnerNode(await mth(nodes.slice(0, k)), await mth(nodes.slice(k)));
}

/** Computes the RFC 6962 Merkle Tree Hash over ordered hex leaf hashes. */
export async function merkleRoot(leaves: readonly string[]): Promise<string> {
  if (leaves.length === 0) return sha256Parts();
  return mth(await Promise.all(leaves.map(merkleLeafNode)));
}

/** Computes the RFC 6962 inclusion audit path for `index` (nearest sibling first). */
export async function merkleInclusionProof(leaves: readonly string[], index: number): Promise<string[]> {
  if (!Number.isSafeInteger(index) || index < 0 || index >= leaves.length) throw new Error("index_out_of_range");
  const nodes = await Promise.all(leaves.map(merkleLeafNode));
  const buildPath = async (m: number, d: readonly string[]): Promise<string[]> => {
    if (d.length === 1) return [];
    const k = splitPowerOfTwo(d.length);
    return m < k
      ? [...(await buildPath(m, d.slice(0, k))), await mth(d.slice(k))]
      : [...(await buildPath(m - k, d.slice(k))), await mth(d.slice(0, k))];
  };
  return buildPath(index, nodes);
}

/** Verifies an RFC 9162 §2.1.3.2 Merkle inclusion proof against `size` and `root`. */
export async function verifyMerkleInclusion(
  leafHex: string,
  index: number,
  size: number,
  path: readonly string[],
  root: string,
): Promise<boolean> {
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(size) || index < 0 || index >= size || path.length > 64) return false;
  if (![...path, root].every((h) => /^[0-9a-f]{64}$/.test(h))) return false;
  let fn = index;
  let sn = size - 1;
  let r = await merkleLeafNode(leafHex);
  for (const p of path) {
    if (sn === 0) return false;
    if (fn % 2 === 1 || fn === sn) {
      r = await merkleInnerNode(p, r);
      while (fn % 2 === 0 && fn !== 0) {
        fn = Math.floor(fn / 2);
        sn = Math.floor(sn / 2);
      }
    } else {
      r = await merkleInnerNode(r, p);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 && r === root;
}

const isNonNegInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/**
 * Verifies a `gatekeeper.decision-proof/v1` bundle independently of any database or signing key.
 * Pass `trusted` (the anchored epoch read from an anchor) to prove third-party tamper evidence.
 */
export async function verifyDecisionProof(proof: DecisionProof, trusted?: string | AnchoredEpoch): Promise<DecisionProofCheck> {
  if (
    proof?.schema !== DECISION_PROOF_SCHEMA ||
    typeof proof.salt !== "string" || !/^[0-9a-f]{64}$/.test(proof.salt) ||
    !isNonNegInt(proof.seq) ||
    !proof.epoch ||
    ![proof.epoch.epoch, proof.epoch.firstSeq, proof.epoch.lastSeq, proof.epoch.size, proof.leafIndex].every(isNonNegInt) ||
    ![proof.prevHash, proof.leafHash, proof.epoch.root].every((h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h)) ||
    proof.leafIndex !== proof.seq - proof.epoch.firstSeq ||
    proof.epoch.size !== proof.epoch.lastSeq - proof.epoch.firstSeq + 1 ||
    !Array.isArray(proof.path)
  ) {
    return { ok: false, reason: "malformed" };
  }
  let canonical: string;
  try {
    canonical = canonicalDecision(proof.decision);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if ((await ledgerLeafHash(proof.prevHash, await decisionCommitment(canonical, proof.salt))) !== proof.leafHash) {
    return { ok: false, reason: "commitment_mismatch" };
  }
  if (!(await verifyMerkleInclusion(proof.leafHash, proof.leafIndex, proof.epoch.size, proof.path, proof.epoch.root))) {
    return { ok: false, reason: "not_included" };
  }
  if (trusted !== undefined) {
    const expected = typeof trusted === "string" ? { root: trusted } : trusted;
    if (
      expected.root !== proof.epoch.root ||
      (typeof trusted === "object" && (
        trusted.epoch !== proof.epoch.epoch ||
        trusted.firstSeq !== proof.epoch.firstSeq ||
        trusted.lastSeq !== proof.epoch.lastSeq ||
        trusted.size !== proof.epoch.size
      ))
    ) {
      return { ok: false, reason: "root_mismatch" };
    }
  }
  return { ok: true };
}

/** Converts an EducateOS content-free {@link PolicyAuditEvent} into a Gatekeeper-compatible {@link LedgerDecision}. */
export function ledgerDecisionFromAuditEvent(
  event: PolicyAuditEvent,
  options: { id?: string; releaseId?: string | null; policyRevision?: string | null } = {},
): LedgerDecision {
  const obligations: string[] = [];
  if (event.effect === "require-approval") obligations.push("approval");
  if (event.delegationId !== undefined) obligations.push(`delegation:${event.delegationId}`);
  if (event.grantId !== undefined) obligations.push(`grant:${event.grantId}`);
  return {
    schema: LEDGER_DECISION_SCHEMA,
    id: options.id ?? `dec_${event.correlationId}`,
    at: Date.parse(event.decidedAt),
    action: `${event.resourceKind}:${event.action}`,
    outcome: event.effect === "require-approval" ? "challenge" : event.effect,
    reason: event.reason ?? event.ruleId,
    obligations,
    principalId: event.principalId ?? "anonymous",
    resourceId: event.resourceId ?? null,
    tenant: event.districtId ?? null,
    releaseId: options.releaseId ?? null,
    policyRevision: options.policyRevision ?? event.ruleId,
    channel: event.channel ?? "unknown",
  };
}

function randomSaltHex(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** What {@link DecisionLedger.redact} redacts: sealed leaves of these resource kinds decided before `before`. */
export interface LedgerRedaction {
  /** Epoch milliseconds: leaves whose decision `at` is earlier are redacted. */
  readonly before: number;
  /** The resource kinds (the part of a leaf's `action` before its first `:`) to redact. */
  readonly resourceKinds: readonly string[];
}

/** Options of {@link DecisionLedger.append}. */
export interface LedgerAppendOptions {
  /**
   * A synchronous write committed atomically with the leaf, such as the audit row of the same
   * decision on the same storage. If it throws, the leaf is not appended either.
   */
  readonly alongside?: () => void;
}

/** Contract implemented by in-memory and Durable Object decision ledgers. */
export interface DecisionLedger {
  /** Appends one decision as the next salted, hash-chained leaf. */
  append(decision: LedgerDecision, options?: LedgerAppendOptions): Promise<LedgerChainRow>;
  /** Seals the oldest unsealed leaves (up to `maxLeaves`) into the next Merkle epoch, or returns null when none wait. */
  sealEpoch(options?: { maxLeaves?: number; anchor?: DecisionRootAnchor }): Promise<SealedDecisionEpoch | null>;
  /** The inclusion proof of a sealed, unredacted decision, or undefined (unknown, not yet sealed, or redacted). */
  proofForDecision(decisionId: string): Promise<DecisionProof | undefined>;
  /** One sealed epoch. */
  epoch(epochNumber: number): Promise<SealedDecisionEpoch | undefined>;
  /** The most recently sealed epoch. */
  latestEpoch(): Promise<SealedDecisionEpoch | undefined>;
  /**
   * Redacts sealed leaves (nulls their salt and canonical decision, keeping their hashes) whose
   * decision matches `redaction`, so a ledger keeps no identifiers past the audit trail's own
   * retention. Unsealed leaves are left for a later run, after their epoch is sealed. Returns how
   * many leaves it redacted now.
   */
  redact(redaction: LedgerRedaction): Promise<number>;
  /** Up to `limit` decision IDs starting with `prefix`, oldest first. */
  decisionIdsWithPrefix(prefix: string, limit: number): Promise<string[]>;
}

/** The resource kind a leaf's canonical decision names (its `action` is `<resourceKind>:<action>`). */
export function leafResourceKind(canonical: string): string {
  const { action } = JSON.parse(canonical) as { action: string };
  return action.slice(0, Math.max(0, action.indexOf(":")));
}

/** What every ledger ID of a decision recorded under `correlationId` starts with. */
export const ledgerDecisionIdPrefix = (correlationId: string): string => `dec_${correlationId}_`;
/** The ledger ID of a decision recorded under `correlationId`: unique without any counter, and findable by its correlation. */
export const ledgerDecisionId = (correlationId: string): string => `${ledgerDecisionIdPrefix(correlationId)}${crypto.randomUUID()}`;

/**
 * Builds the inclusion proof of `row` in `epoch` from the epoch's leaf rows, after checking they
 * still hash to its sealed root. Undefined for a redacted row. Shared by both ledgers.
 */
export async function decisionProofFromSpan(
  row: LedgerChainRow,
  epoch: SealedDecisionEpoch,
  span: readonly LedgerChainRow[],
): Promise<DecisionProof | undefined> {
  if (row.salt === null || row.canonical === null) return undefined;
  const leaves = span.map((r) => r.leafHash);
  if ((await merkleRoot(leaves)) !== epoch.root) throw new Error("ledger_damaged");
  const leafIndex = row.seq - epoch.firstSeq;
  return {
    schema: DECISION_PROOF_SCHEMA,
    decision: JSON.parse(row.canonical) as LedgerDecision,
    salt: row.salt,
    seq: row.seq,
    prevHash: row.prevHash,
    leafHash: row.leafHash,
    epoch: {
      epoch: epoch.epoch,
      firstSeq: epoch.firstSeq,
      lastSeq: epoch.lastSeq,
      size: epoch.size,
      root: epoch.root,
      anchor: epoch.anchor,
    },
    leafIndex,
    path: await merkleInclusionProof(leaves, leafIndex),
  };
}

/** In-memory GATE-12 decision ledger for tests and embedded runners. */
export class InMemoryDecisionLedger implements DecisionLedger {
  readonly #rows: LedgerChainRow[] = [];
  readonly #epochs: SealedDecisionEpoch[] = [];
  readonly #now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.#now = options.now ?? Date.now;
  }

  async append(decision: LedgerDecision, options: LedgerAppendOptions = {}): Promise<LedgerChainRow> {
    if (this.#rows.some((r) => r.decisionId === decision.id)) throw new Error("ledger_duplicate_decision");
    const canonical = canonicalDecision(decision);
    const salt = randomSaltHex();
    const prev = this.#rows[this.#rows.length - 1];
    const seq = (prev?.seq ?? 0) + 1;
    const prevHash = prev?.leafHash ?? LEDGER_GENESIS;
    const leafHash = await ledgerLeafHash(prevHash, await decisionCommitment(canonical, salt));
    // The head may have moved while hashing; start again against it rather than fork the chain.
    if (this.#rows[this.#rows.length - 1] !== prev) return this.append(decision, options);
    const row: LedgerChainRow = { seq, decisionId: decision.id, prevHash, leafHash, salt, canonical, epoch: null };
    options.alongside?.();
    this.#rows.push(row);
    return row;
  }

  async sealEpoch(options: { maxLeaves?: number; anchor?: DecisionRootAnchor } = {}): Promise<SealedDecisionEpoch | null> {
    const maxLeaves = Math.min(Math.max(1, options.maxLeaves ?? 10_000), 10_000);
    const lastEpoch = this.#epochs[this.#epochs.length - 1];
    const firstSeq = (lastEpoch?.lastSeq ?? 0) + 1;
    const expectedPrev = lastEpoch?.lastLeafHash ?? LEDGER_GENESIS;
    const unsealed = this.#rows.filter((r) => r.seq >= firstSeq).slice(0, maxLeaves);
    if (unsealed.length === 0) return null;
    const check = await verifyDecisionChain(unsealed, firstSeq, expectedPrev);
    if (!check.ok) throw new Error(`ledger_chain_broken:${check.problems[0]?.kind ?? "unknown"}@${check.problems[0]?.seq ?? firstSeq}`);
    const epochNumber = (lastEpoch?.epoch ?? 0) + 1;
    const root = await merkleRoot(unsealed.map((r) => r.leafHash));
    const base: Omit<SealedDecisionEpoch, "anchor"> = {
      epoch: epochNumber,
      firstSeq: unsealed[0]!.seq,
      lastSeq: unsealed[unsealed.length - 1]!.seq,
      size: unsealed.length,
      firstPrevHash: unsealed[0]!.prevHash,
      lastLeafHash: unsealed[unsealed.length - 1]!.leafHash,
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
    const sealed: SealedDecisionEpoch = { ...base, anchor };
    this.#epochs.push(sealed);
    for (let i = 0; i < this.#rows.length; i++) {
      const row = this.#rows[i]!;
      if (row.seq >= sealed.firstSeq && row.seq <= sealed.lastSeq) {
        this.#rows[i] = { ...row, epoch: epochNumber };
      }
    }
    return sealed;
  }

  async proofForDecision(decisionId: string): Promise<DecisionProof | undefined> {
    const row = this.#rows.find((r) => r.decisionId === decisionId);
    if (row === undefined || row.epoch === null) return undefined;
    const epoch = this.#epochs.find((e) => e.epoch === row.epoch);
    if (epoch === undefined) return undefined;
    return decisionProofFromSpan(row, epoch, this.#rows.filter((r) => r.seq >= epoch.firstSeq && r.seq <= epoch.lastSeq));
  }

  async epoch(epochNumber: number): Promise<SealedDecisionEpoch | undefined> {
    return this.#epochs.find((e) => e.epoch === epochNumber);
  }

  async latestEpoch(): Promise<SealedDecisionEpoch | undefined> {
    return this.#epochs[this.#epochs.length - 1];
  }

  async redact(redaction: LedgerRedaction): Promise<number> {
    let redacted = 0;
    for (let i = 0; i < this.#rows.length; i++) {
      const row = this.#rows[i]!;
      if (row.epoch === null || row.canonical === null) continue;
      const { at } = JSON.parse(row.canonical) as { at: number };
      if (at < redaction.before && redaction.resourceKinds.includes(leafResourceKind(row.canonical))) {
        this.#rows[i] = { ...row, salt: null, canonical: null };
        redacted += 1;
      }
    }
    return redacted;
  }

  async decisionIdsWithPrefix(prefix: string, limit: number): Promise<string[]> {
    return this.#rows.filter((r) => r.decisionId.startsWith(prefix)).slice(0, limit).map((r) => r.decisionId);
  }

  /** Snapshot of all appended chain rows in sequence order. */
  rows(): readonly LedgerChainRow[] {
    return [...this.#rows];
  }
}

/** A {@link PolicyAuditSink} that can write an event synchronously, inside a transaction another store opened. */
export interface SyncPolicyAuditSink extends PolicyAuditSink {
  /** Validates and writes one event synchronously, throwing if it cannot. */
  recordSync(event: PolicyAuditEvent): void;
}

const isSyncSink = (sink: PolicyAuditSink): sink is SyncPolicyAuditSink =>
  typeof (sink as Partial<SyncPolicyAuditSink>).recordSync === "function";

/**
 * Wraps any {@link PolicyAuditSink} so every recorded policy decision is also appended write-ahead
 * to a {@link DecisionLedger}. If the ledger append fails, `record` rejects and the decision fails
 * closed. When the inner sink is a {@link SyncPolicyAuditSink} (the Durable Object trail), its audit
 * row is written in the same commit as the leaf; otherwise the leaf is appended first, once the
 * event has been validated.
 */
export class HashChainedAuditSink implements PolicyAuditSink {
  readonly #inner: PolicyAuditSink;
  readonly #ledger: DecisionLedger;
  readonly #releaseId: string | null;

  constructor(inner: PolicyAuditSink, ledger: DecisionLedger, options: { releaseId?: string | null } = {}) {
    this.#inner = inner;
    this.#ledger = ledger;
    this.#releaseId = options.releaseId ?? null;
  }

  async record(event: PolicyAuditEvent): Promise<void> {
    // A malformed event fails the decision before anything is appended, as the inner sink would.
    const parsed = PolicyAuditEvent.parse(event);
    // A random ID, never a counter: a Durable Object restarts with its storage but not its memory,
    // and the ledger refuses a repeated ID, so a counter would fail closed after the first restart.
    const decision = ledgerDecisionFromAuditEvent(parsed, { id: ledgerDecisionId(parsed.correlationId), releaseId: this.#releaseId });
    const inner = this.#inner;
    if (isSyncSink(inner)) {
      await this.#ledger.append(decision, { alongside: () => inner.recordSync(parsed) });
      return;
    }
    await this.#ledger.append(decision);
    await inner.record(parsed);
  }
}

/**
 * A {@link HashChainedAuditSink} over a full audit trail, which it still is: searches read the inner
 * trail, and a retention purge (ADR-0016) both deletes the inner trail's family decisions and
 * redacts the matching sealed ledger leaves, so neither keeps identifiers past the retention
 * horizon while every sealed root still verifies.
 */
export class HashChainedAuditTrail extends HashChainedAuditSink implements PolicyAuditReader, PolicyAuditRetention {
  readonly #trail: PolicyAuditSink & PolicyAuditReader & PolicyAuditRetention;
  /** The ledger every decision is appended to. */
  readonly ledger: DecisionLedger;

  constructor(trail: PolicyAuditSink & PolicyAuditReader & PolicyAuditRetention, ledger: DecisionLedger, options: { releaseId?: string | null } = {}) {
    super(trail, ledger, options);
    this.#trail = trail;
    this.ledger = ledger;
  }

  search(query: PolicyAuditQuery): Promise<PolicyAuditPage> {
    return this.#trail.search(query);
  }

  async deleteFamilyDecisionsBefore(before: string): Promise<number> {
    const deleted = await this.#trail.deleteFamilyDecisionsBefore(before);
    // By age and kind, not by the rows just deleted, so a leaf sealed since an earlier purge is redacted now.
    await this.ledger.redact({ before: Date.parse(before), resourceKinds: RETENTION_PURGEABLE_KINDS });
    return deleted;
  }
}

/** Schema of the body {@link createHttpDecisionRootAnchor} posts. */
export const DECISION_ROOT_ANCHOR_SCHEMA = "educateos.decision-root/v1";

/** Settings of {@link createHttpDecisionRootAnchor}. */
export interface HttpDecisionRootAnchorOptions {
  /** The district-owned HTTPS endpoint each sealed root is posted to. */
  readonly url: string;
  /** The fetch to post with (a same-account service binding's, say). Defaults to the global fetch. */
  readonly fetch?: typeof fetch;
  /** An `Authorization` header value to send, such as a bearer secret the endpoint checks. */
  readonly authorization?: string;
  /** Per-call timeout in milliseconds. Defaults to 5000. */
  readonly timeoutMs?: number;
  /** The receipt's clock. */
  readonly now?: () => number;
}

/**
 * A {@link DecisionRootAnchor} that posts each sealed epoch's root, as `{schema, epoch, root, size,
 * firstSeq, lastSeq, sealedAt}`, to a district-owned HTTPS endpoint (ATTE-19), and keeps what it
 * answers as the receipt: its `ref` when the 2xx JSON body names one, else `<origin>#<epoch>:<root>`.
 * Redirects and any other status reject, which the ledger records as an unanchored epoch
 * (`anchor: null`): anchoring never blocks a seal.
 */
export function createHttpDecisionRootAnchor(options: HttpDecisionRootAnchorOptions): DecisionRootAnchor {
  const url = new URL(options.url);
  if (url.protocol !== "https:") throw new Error("decision root anchor URL must be https");
  const send = options.fetch ?? fetch.bind(globalThis);
  const now = options.now ?? Date.now;
  return {
    async anchor(epoch) {
      const response = await send(url.href, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
        headers: {
          "content-type": "application/json",
          ...(options.authorization === undefined ? {} : { authorization: options.authorization }),
        },
        body: JSON.stringify({
          schema: DECISION_ROOT_ANCHOR_SCHEMA,
          epoch: epoch.epoch,
          root: epoch.root,
          size: epoch.size,
          firstSeq: epoch.firstSeq,
          lastSeq: epoch.lastSeq,
          sealedAt: epoch.sealedAt,
        }),
      });
      if (response.status < 200 || response.status > 299) {
        await response.body?.cancel();
        throw new Error(`decision_root_anchor_status:${response.status}`);
      }
      let ref: unknown;
      try {
        ref = ((await response.json()) as { ref?: unknown } | null)?.ref;
      } catch {
        ref = undefined;
      }
      return {
        kind: "http",
        anchoredAt: now(),
        ref: typeof ref === "string" && ref.length > 0 && ref.length <= 512 ? ref : `${url.origin}#${epoch.epoch}:${epoch.root}`,
      };
    },
  };
}
