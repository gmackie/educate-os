// The opt-in GATE-12 decision ledger (ADR-0017) in a real district Durable Object: off by default;
// on, every audited decision is appended beside its audit row, the scheduled seal builds Merkle
// epochs at most once per interval, and only a district administrator reads a decision's proof,
// which verifies on its own with `verifyDecisionProof`.

import { env, runInDurableObject } from "cloudflare:test";
import { createLocalJWKSet, importJWK, SignJWT, type JWK } from "jose";
import { describe, expect, it } from "vitest";
import { NORTHFIELD } from "@educateos/fixtures";
import { InMemoryDecisionLedger, verifyDecisionProof, type DecisionProof } from "@educateos/policy";
import { DECISION_LEDGER_TABLE, POLICY_AUDIT_TABLE } from "@educateos/policy/durable-object-audit-sink";
import { startDistrict } from "../src/district.ts";
import { districtDecisionLedger } from "../src/decision-ledger.ts";
import { DistrictWorkerConfig } from "../src/config.ts";
import { ACCESS_AUDIENCE, ACCESS_AUDIENCES, ACCESS_ISSUER, TEST_CONFIG } from "./fixtures.ts";

const ADMIN = "prn_nf-district-admin";
const TEACHER = "prn_nf-teacher-rivera";

async function signIn(principalId: string): Promise<string> {
  const subject = NORTHFIELD.principals.find((p) => p.id === principalId)!.externalIdentities[0]!.subject;
  const key = await importJWK(JSON.parse(env.TEST_ACCESS_PRIVATE_JWK) as JWK, "RS256");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ iss: ACCESS_ISSUER, aud: ACCESS_AUDIENCE, sub: subject, iat: now, exp: now + 300 })
    .setProtectedHeader({ alg: "RS256", kid: "test-access-key" })
    .sign(key);
}

const start = (storage: DurableObjectStorage, config: DistrictWorkerConfig, seams: { decisionAnchorFetch?: typeof fetch } = {}) => startDistrict(storage, {
  config: JSON.stringify(config),
  accessIssuer: ACCESS_ISSUER,
  accessAudiences: ACCESS_AUDIENCES,
  releaseVersion: "rel-test",
}, {
  importFetch: async () => new Response(null, { status: 404 }),
  accessKeys: createLocalJWKSet({ keys: [JSON.parse(env.TEST_ACCESS_PUBLIC_JWK) as JWK] }),
  ...seams,
});

type Started = Awaited<ReturnType<typeof start>>;

async function get(district: Started, principalId: string, path: string): Promise<{ status: number; body: unknown; correlationId: string | null }> {
  const response = await district.app.fetch(new Request(`https://district.example${path}`, { headers: { "cf-access-jwt-assertion": await signIn(principalId) } }));
  return { status: response.status, body: await response.json(), correlationId: response.headers.get("x-correlation-id") };
}

const tableExists = (storage: DurableObjectStorage, table: string) =>
  storage.sql.exec("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?", table).one().n === 1;
const rows = (storage: DurableObjectStorage, table: string) => Number(storage.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n);

describe("the district decision ledger (ADR-0017)", () => {
  it("is off unless DISTRICT_CONFIG turns it on", async () => {
    await runInDurableObject(env.DISTRICT.getByName("decision-ledger-off"), async (_instance, state) => {
      const district = await start(state.storage, TEST_CONFIG);
      expect(district.decisionLedger).toBeUndefined();
      expect((await get(district, ADMIN, "/api/admin/audit/decisions")).status).toBe(200);
      expect(rows(state.storage, POLICY_AUDIT_TABLE)).toBeGreaterThan(0);
      expect(tableExists(state.storage, DECISION_LEDGER_TABLE)).toBe(false);
      const ledger = await get(district, ADMIN, "/api/admin/audit/ledger");
      expect(ledger.status).toBe(404);
      expect(ledger.body).toMatchObject({ code: "not-found" });
    });
  });

  it("appends every audited decision, seals on schedule, and gives an administrator a proof that verifies", async () => {
    const posted: unknown[] = [];
    const config = DistrictWorkerConfig.parse({
      ...TEST_CONFIG,
      decisionLedger: { enabled: true, anchor: { url: "https://anchor.northfield.example/roots" } },
    });
    await runInDurableObject(env.DISTRICT.getByName("decision-ledger-on"), async (_instance, state) => {
      const district = await start(state.storage, config, {
        decisionAnchorFetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
          posted.push(JSON.parse(String(init?.body)));
          return Response.json({ ref: "anchor-receipt" });
        }) as typeof fetch,
      });
      expect(district.decisionLedger).toBeDefined();
      const read = await get(district, ADMIN, "/api/admin/audit/decisions");
      expect(read.status).toBe(200);
      // Each audit row has its leaf, committed with it.
      expect(rows(state.storage, DECISION_LEDGER_TABLE)).toBe(rows(state.storage, POLICY_AUDIT_TABLE));

      // Nothing sealed yet: no epoch, and no proof.
      const empty = await get(district, ADMIN, `/api/admin/audit/ledger?correlationId=${read.correlationId}`);
      expect(empty.status).toBe(200);
      const { decisionIds } = empty.body as { decisionIds: string[] };
      expect(decisionIds.length).toBeGreaterThan(0);
      expect((empty.body as { latestEpoch: unknown }).latestEpoch).toBeNull();
      expect((await get(district, ADMIN, `/api/admin/audit/ledger/proofs/${decisionIds[0]}`)).status).toBe(404);

      // The scheduled seal: once, then not again within the interval.
      const sealed = await district.decisionLedger!.seal();
      expect(sealed).toMatchObject({ due: true, epochs: 1, unanchored: 0 });
      expect(sealed.leaves).toBe(rows(state.storage, DECISION_LEDGER_TABLE));
      expect(await district.decisionLedger!.seal()).toStrictEqual({ due: false, epochs: 0, leaves: 0, unanchored: 0 });
      expect(posted).toHaveLength(1);

      const proofResponse = await get(district, ADMIN, `/api/admin/audit/ledger/proofs/${decisionIds[0]}`);
      expect(proofResponse.status).toBe(200);
      const { proof, latestEpoch } = proofResponse.body as { proof: DecisionProof; latestEpoch: { epoch: number; root: string; firstSeq: number; lastSeq: number; size: number; anchor: unknown } };
      expect(latestEpoch.anchor).toMatchObject({ kind: "http", ref: "anchor-receipt" });
      expect(proof.decision.releaseId).toBe("rel-test");
      expect(await verifyDecisionProof(proof, latestEpoch)).toStrictEqual({ ok: true });

      // A teacher reads neither the ledger nor a proof.
      expect((await get(district, TEACHER, "/api/admin/audit/ledger")).status).toBe(403);
      expect((await get(district, TEACHER, `/api/admin/audit/ledger/proofs/${decisionIds[0]}`)).status).toBe(403);
    });
  });

  it("seals a backlog into epochs of at most maxLeavesPerEpoch, and fails loudly on a broken chain", async () => {
    let now = 1_000_000_000;
    const ledger = new InMemoryDecisionLedger({ now: () => now });
    const settings = DistrictWorkerConfig.shape.decisionLedger.unwrap().parse({ enabled: true, maxLeavesPerEpoch: 2, sealIntervalMinutes: 120 });
    const sealing = districtDecisionLedger(ledger, settings, { now: () => now });
    const decision = (id: string) => ({
      schema: "gatekeeper.decision/v1" as const, id, at: now, action: "term:read", outcome: "allow", reason: "r", obligations: [],
      principalId: "p", resourceId: null, tenant: null, releaseId: null, policyRevision: null, channel: "http",
    });
    for (const id of ["a", "b", "c", "d", "e"]) await ledger.append(decision(id));
    expect(await sealing.seal()).toStrictEqual({ due: true, epochs: 3, leaves: 5, unanchored: 0 });
    await ledger.append(decision("f"));
    now += 60 * 60_000;
    expect((await sealing.seal()).due).toBe(false);
    now += 60 * 60_000;
    expect(await sealing.seal()).toStrictEqual({ due: true, epochs: 1, leaves: 1, unanchored: 0 });
    const broken = { ...ledger, latestEpoch: async () => undefined, sealEpoch: async () => { throw new Error("ledger_chain_broken:leaf@1"); } };
    await expect(districtDecisionLedger(broken as never, settings).seal()).rejects.toThrow(/ledger_chain_broken/);
  });
});
