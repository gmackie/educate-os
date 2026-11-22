// Gatekeeper GATE-12 wire-compatible write-ahead hash-chained decision ledger and RFC 6962 /
// RFC 9162 Merkle epoch proofs (ADR-0017). Zero PII ever enters commitments, leaves, or roots:
// only opaque decision identifiers and closed-vocabulary outcomes.
import type { PolicyAuditEvent, PolicyAuditSink } from "./audit.ts";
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

/** One persisted hash-chain leaf row. */
export interface LedgerChainRow {
  readonly seq: number;
  readonly decisionId: string;
  readonly prevHash: string;
  readonly leafHash: string;
  readonly salt: string;
  readonly canonical: string;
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

/** Walks rows in sequence order from `firstSeq` with predecessor `prev`, reporting gaps or tampering. */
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
    const recomputed = await ledgerLeafHash(row.prevHash, await decisionCommitment(row.canonical, row.salt));
    if (recomputed !== row.leafHash) problems.push({ seq: row.seq, kind: "leaf" });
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

/** Contract implemented by in-memory and Durable Object decision ledgers. */
export interface DecisionLedger {
  append(decision: LedgerDecision): Promise<LedgerChainRow>;
  sealEpoch(options?: { maxLeaves?: number; anchor?: DecisionRootAnchor }): Promise<SealedDecisionEpoch | null>;
  proofForDecision(decisionId: string): Promise<DecisionProof | undefined>;
  epoch(epochNumber: number): Promise<SealedDecisionEpoch | undefined>;
  latestEpoch(): Promise<SealedDecisionEpoch | undefined>;
}

/** In-memory GATE-12 decision ledger for tests and embedded runners. */
export class InMemoryDecisionLedger implements DecisionLedger {
  readonly #rows: LedgerChainRow[] = [];
  readonly #epochs: SealedDecisionEpoch[] = [];
  readonly #now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.#now = options.now ?? Date.now;
  }

  async append(decision: LedgerDecision): Promise<LedgerChainRow> {
    const canonical = canonicalDecision(decision);
    const salt = randomSaltHex();
    const prev = this.#rows[this.#rows.length - 1];
    const seq = (prev?.seq ?? 0) + 1;
    const prevHash = prev?.leafHash ?? LEDGER_GENESIS;
    const leafHash = await ledgerLeafHash(prevHash, await decisionCommitment(canonical, salt));
    const row: LedgerChainRow = { seq, decisionId: decision.id, prevHash, leafHash, salt, canonical, epoch: null };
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
    const span = this.#rows.filter((r) => r.seq >= epoch.firstSeq && r.seq <= epoch.lastSeq);
    const recomputedRoot = await merkleRoot(span.map((r) => r.leafHash));
    if (recomputedRoot !== epoch.root) throw new Error("ledger_damaged");
    const leafIndex = row.seq - epoch.firstSeq;
    const path = await merkleInclusionProof(span.map((r) => r.leafHash), leafIndex);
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
      path,
    };
  }

  async epoch(epochNumber: number): Promise<SealedDecisionEpoch | undefined> {
    return this.#epochs.find((e) => e.epoch === epochNumber);
  }

  async latestEpoch(): Promise<SealedDecisionEpoch | undefined> {
    return this.#epochs[this.#epochs.length - 1];
  }

  /** Snapshot of all appended chain rows in sequence order. */
  rows(): readonly LedgerChainRow[] {
    return [...this.#rows];
  }
}

/**
 * Wraps any {@link PolicyAuditSink} so every recorded policy decision is also appended write-ahead
 * to a {@link DecisionLedger}. If the ledger append fails, `record` rejects and the decision fails closed.
 */
export class HashChainedAuditSink implements PolicyAuditSink {
  readonly #inner: PolicyAuditSink;
  readonly #ledger: DecisionLedger;
  readonly #releaseId: string | null;
  #counter = 0;

  constructor(inner: PolicyAuditSink, ledger: DecisionLedger, options: { releaseId?: string | null } = {}) {
    this.#inner = inner;
    this.#ledger = ledger;
    this.#releaseId = options.releaseId ?? null;
  }

  async record(event: PolicyAuditEvent): Promise<void> {
    this.#counter += 1;
    const decision = ledgerDecisionFromAuditEvent(event, {
      id: `dec_${event.correlationId}_${this.#counter}`,
      releaseId: this.#releaseId,
    });
    await this.#ledger.append(decision);
    await this.#inner.record(event);
  }
}
