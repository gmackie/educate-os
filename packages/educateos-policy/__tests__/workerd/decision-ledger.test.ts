// `DurableObjectDecisionLedger` (GATE-12, ADR-0017) in workerd, against real Durable Object SQLite:
// a leaf and its audit row commit together or not at all; a restart never repeats a decision ID;
// the storage refuses every change but sealing and redaction; and a redacted ledger still verifies.

import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  HashChainedAuditTrail,
  LEDGER_GENESIS,
  merkleRoot,
  verifyDecisionChain,
  verifyDecisionProof,
  type PolicyAuditEvent,
} from "../../src/index.ts";
import {
  DECISION_EPOCHS_TABLE,
  DECISION_LEDGER_TABLE,
  DurableObjectDecisionLedger,
  DurableObjectPolicyAuditSink,
  POLICY_AUDIT_TABLE,
} from "../../src/durable-object-audit-sink.ts";

let objects = 0;
const fresh = () => env.AUDIT.getByName(`ledger-${objects++}`);

const event = (correlationId: string, decidedAt: string, resourceKind: PolicyAuditEvent["resourceKind"] = "family"): PolicyAuditEvent => ({
  correlationId,
  decidedAt,
  principalId: "prn_nf-district-admin" as PolicyAuditEvent["principalId"],
  resourceKind,
  resourceId: "fam_x",
  action: "read",
  effect: "allow",
  ruleId: "family.read",
});

const trailOver = (storage: DurableObjectStorage) => {
  const ledger = new DurableObjectDecisionLedger(storage);
  return { ledger, trail: new HashChainedAuditTrail(new DurableObjectPolicyAuditSink(storage), ledger) };
};

const count = (storage: DurableObjectStorage, table: string) => Number(storage.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n);

describe("DurableObjectDecisionLedger", () => {
  it("commits each leaf with its audit row, and keeps appending after a restart", async () => {
    const stub = fresh();
    await runInDurableObject(stub, async (_instance, state) => {
      const { trail } = trailOver(state.storage);
      await trail.record(event("cor-1", "2026-11-22T12:00:00.000Z"));
      expect(count(state.storage, DECISION_LEDGER_TABLE)).toBe(1);
      expect(count(state.storage, POLICY_AUDIT_TABLE)).toBe(1);
    });
    await evictDurableObject(stub);
    await runInDurableObject(stub, async (_instance, state) => {
      // A fresh sink after the restart, under the same correlation ID: no ID collision.
      const { trail, ledger } = trailOver(state.storage);
      await trail.record(event("cor-1", "2026-11-22T12:00:01.000Z"));
      expect(count(state.storage, DECISION_LEDGER_TABLE)).toBe(2);
      expect(await ledger.decisionIdsWithPrefix("dec_cor-1_", 10)).toHaveLength(2);
      expect(await ledger.decisionIdsWithPrefix("dec_cor-", 10)).toHaveLength(2);
      expect(await ledger.decisionIdsWithPrefix("dec_cor-2_", 10)).toHaveLength(0);
    });
  });

  it("rolls the leaf back when its audit row cannot be written", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const ledger = new DurableObjectDecisionLedger(state.storage);
      const audit = new DurableObjectPolicyAuditSink(state.storage);
      await audit.record(event("cor-warm", "2026-11-22T12:00:00.000Z"));
      const failing = { record: async () => {}, recordSync: () => { throw new Error("audit write failed"); } };
      const sink = new HashChainedAuditTrail({ ...failing, search: audit.search.bind(audit), deleteFamilyDecisionsBefore: audit.deleteFamilyDecisionsBefore.bind(audit) }, ledger);
      await expect(sink.record(event("cor-2", "2026-11-22T12:00:00.000Z"))).rejects.toThrow(/audit write failed/);
      expect(count(state.storage, DECISION_LEDGER_TABLE)).toBe(0);
    });
  });

  it("refuses every change but sealing and redaction, and redacts only sealed leaves", async () => {
    await runInDurableObject(fresh(), async (_instance, state) => {
      const { trail, ledger } = trailOver(state.storage);
      const sql = state.storage.sql;
      await trail.record(event("old-family", "2024-01-01T00:00:00.000Z"));
      await trail.record(event("old-term", "2024-01-01T00:00:00.000Z", "term"));
      await trail.record(event("new-family", "2026-11-01T00:00:00.000Z"));
      // Not sealed yet: redaction is refused by the storage itself, and the ledger waits.
      expect(() => sql.exec(`UPDATE ${DECISION_LEDGER_TABLE} SET salt = NULL, canonical = NULL WHERE seq = 1`)).toThrow(/append-only/);
      // An epoch that does not exist cannot be set.
      expect(() => sql.exec(`UPDATE ${DECISION_LEDGER_TABLE} SET epoch = 9 WHERE seq = 1`)).toThrow(/append-only/);
      const epoch = (await ledger.sealEpoch())!;
      const ids = sql.exec(`SELECT decision_id FROM ${DECISION_LEDGER_TABLE} ORDER BY seq`).toArray().map((r) => String(r.decision_id));
      const kept = (await ledger.proofForDecision(ids[1]!))!;

      expect(() => sql.exec(`DELETE FROM ${DECISION_LEDGER_TABLE}`)).toThrow(/append-only/);
      expect(() => sql.exec(`DELETE FROM ${DECISION_EPOCHS_TABLE}`)).toThrow(/immutable/);
      expect(() => sql.exec(`UPDATE ${DECISION_EPOCHS_TABLE} SET root = 'x'`)).toThrow(/immutable/);
      expect(() => sql.exec(`UPDATE ${DECISION_LEDGER_TABLE} SET leaf_hash = 'x' WHERE seq = 1`)).toThrow(/append-only/);
      expect(() => sql.exec(`UPDATE ${DECISION_LEDGER_TABLE} SET canonical = '{}' WHERE seq = 1`)).toThrow(/append-only/);
      expect(() => sql.exec(`UPDATE ${DECISION_LEDGER_TABLE} SET epoch = NULL WHERE seq = 1`)).toThrow(/append-only/);
      expect(() => sql.exec(`UPDATE ${DECISION_LEDGER_TABLE} SET salt = NULL WHERE seq = 1`)).toThrow();

      expect(await trail.deleteFamilyDecisionsBefore("2025-01-01T00:00:00.000Z")).toBe(1);
      const rows = sql.exec(`SELECT seq, prev_hash, leaf_hash, salt, canonical FROM ${DECISION_LEDGER_TABLE} ORDER BY seq`).toArray();
      expect(rows.map((r) => r.canonical === null)).toStrictEqual([true, false, false]);
      const chain = rows.map((r) => ({
        seq: Number(r.seq), prevHash: String(r.prev_hash), leafHash: String(r.leaf_hash),
        salt: r.salt === null ? null : String(r.salt), canonical: r.canonical === null ? null : String(r.canonical),
      }));
      expect(await verifyDecisionChain(chain, 1, LEDGER_GENESIS)).toStrictEqual({ ok: true, problems: [] });
      expect(await merkleRoot(chain.map((r) => r.leafHash))).toBe(epoch.root);
      expect(await ledger.proofForDecision(ids[0]!)).toBeUndefined();
      expect(await verifyDecisionProof((await ledger.proofForDecision(ids[1]!))!, epoch)).toStrictEqual({ ok: true });
      expect(await verifyDecisionProof(kept, epoch)).toStrictEqual({ ok: true });
      // A redacted leaf stays redacted.
      expect(() => sql.exec(`UPDATE ${DECISION_LEDGER_TABLE} SET salt = 'x', canonical = 'y' WHERE seq = 1`)).toThrow(/append-only/);
    });
  });
});
