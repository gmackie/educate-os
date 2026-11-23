import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ATTEST_APPROVAL_SCHEMA,
  ATTEST_MANDATE_SCHEMA,
  ATTEST_VERIFICATION_RESULT_SCHEMA,
  AttestMandateError,
  HashChainedAuditSink,
  HashChainedAuditTrail,
  InMemoryDecisionLedger,
  createHttpDecisionRootAnchor,
  ledgerDecisionIdPrefix,
  InMemoryPolicyAuditSink,
  InMemoryToolApprovalStore,
  LEDGER_GENESIS,
  SchoolToolRunner,
  assertMandateContext,
  assertOAuthMandateIntersection,
  attestCanonicalJson,
  attestDocumentDigest,
  attestKeyThumbprint,
  attestSha256Hex,
  createGatekeeperHttpOverlay,
  defineSchoolTool,
  ledgerDecisionFromAuditEvent,
  merkleInclusionProof,
  merkleRoot,
  signAttestDocument,
  signAttestVerificationResult,
  toolOperationCommitment,
  verifyAttestVerificationResult,
  verifyDecisionChain,
  verifyDecisionProof,
  verifyMandateChain,
  verifyMerkleInclusion,
  verifyTransactionApproval,
  type AgentMandate,
  type AttestVerificationResult,
  type DecisionRootAnchor,
  type ExternalPolicyOverlay,
  type MandateOperationContext,
  type MandateVerificationPorts,
  type TransactionApproval,
} from "../src/index.ts";
import { DurableObjectDecisionLedger, type AuditSqlStorage } from "../src/durable-object-audit-sink.ts";
import { P, courseResource, engineFor } from "./setup.ts";

const BIO = "off_nf-bio-fall-p2";

async function generateP256Jwk(): Promise<{ privateJwk: JsonWebKey; publicJwk: JsonWebKey; thumbprint: string }> {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const privateJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  const publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const thumbprint = await attestKeyThumbprint(publicJwk);
  return { privateJwk, publicJwk, thumbprint };
}

function makePorts(
  keysByIssuer: Record<string, Record<string, JsonWebKey>>,
  now: number,
  options: { revoked?: Set<string> } = {},
): MandateVerificationPorts {
  return {
    now: () => now,
    maxStatusAgeMs: 30_000,
    resolveKey: async (issuer, kid) => keysByIssuer[issuer]?.[kid] ?? null,
    authorizedIssuer: async (issuer) => issuer in keysByIssuer,
    status: async (_statusRef, digest) => ({
      digest,
      status: options.revoked?.has(digest) ? "revoked" : "active",
      observedAt: now - 1_000,
      validUntil: now + 3_600_000,
    }),
  };
}

describe("Attest mandates, transaction approvals & verification results (ADR-0017)", () => {
  it("verifies a root + attenuated child mandate chain and refuses any widening", async () => {
    const teacherKey = await generateP256Jwk();
    const agentKey = await generateP256Jwk();
    const subAgentKey = await generateP256Jwk();
    const issuer = "https://northfield.educateos.io";
    const now = 1_760_000_000_000;
    const delegate = { clientId: "https://assistant.northfield.example/client.json", keyThumbprint: agentKey.thumbprint };
    const subDelegate = { clientId: "https://helper.northfield.example/client.json", keyThumbprint: subAgentKey.thumbprint };

    const rootDoc: AgentMandate = {
      schema: ATTEST_MANDATE_SCHEMA,
      id: "mnd_root-1",
      issuer,
      subject: P.morgan.principalId,
      tenant: P.morgan.districtId,
      delegate,
      audience: "https://northfield.educateos.io/mcp",
      actions: ["lms:read", "lms:write"],
      constraints: {
        resources: [`offering:${BIO}`],
        purposes: ["classroom-instruction"],
        terms: { term: { equals: "fall-2026" } },
        money: { currency: "USD", maxPerActionMinor: 5000, maxTotalMinor: 10000 },
      },
      issuedAt: now - 10_000,
      validFrom: now - 10_000,
      validUntil: now + 3_600_000,
      statusRef: "status:root-1",
      mayDelegate: true,
      maxDelegationDepth: 2,
    };
    const rootJws = await signAttestDocument(rootDoc, "k-teacher-1", teacherKey.privateJwk);
    const rootDigest = await attestDocumentDigest(rootDoc);

    const childDoc: AgentMandate = {
      ...rootDoc,
      id: "mnd_child-1",
      issuer: delegate.clientId,
      delegate: subDelegate,
      actions: ["lms:read"],
      constraints: {
        resources: [`offering:${BIO}`],
        purposes: ["classroom-instruction"],
        terms: { term: { equals: "fall-2026" } },
        money: { currency: "USD", maxPerActionMinor: 1000, maxTotalMinor: 5000 },
      },
      validUntil: now + 1_800_000,
      statusRef: "status:child-1",
      mayDelegate: false,
      maxDelegationDepth: 0,
      parentDigest: rootDigest,
    };
    const childJws = await signAttestDocument(childDoc, "k-agent-1", agentKey.privateJwk);

    const keyRegistry: Record<string, Record<string, JsonWebKey>> = {
      [issuer]: { "k-teacher-1": teacherKey.publicJwk },
      [delegate.clientId]: { "k-agent-1": agentKey.publicJwk },
    };
    const ports = makePorts(keyRegistry, now);
    const verified = await verifyMandateChain([rootJws, childJws], ports);
    expect(verified.mandates).toHaveLength(2);
    expect(verified.mandates[1]!.id).toBe("mnd_child-1");

    const ctx: MandateOperationContext = {
      subject: P.morgan.principalId,
      tenant: P.morgan.districtId,
      actor: subDelegate,
      audience: "https://northfield.educateos.io/mcp",
      action: "lms:read",
      resource: `offering:${BIO}`,
      purpose: "classroom-instruction",
      terms: { term: "fall-2026" },
      money: { currency: "USD", amountMinor: 500 },
    };
    assertMandateContext(verified, ctx, now);
    assertOAuthMandateIntersection(
      {
        subject: P.morgan.principalId,
        tenant: P.morgan.districtId,
        audience: "https://northfield.educateos.io/mcp",
        clientId: subDelegate.clientId,
        keyThumbprint: subDelegate.keyThumbprint,
        scopes: ["lms:read", "lms:write"],
        expiresAt: now + 300_000,
      },
      verified,
      ctx,
      ["lms:read"],
      now,
    );

    // Widening actions in child must fail closed.
    const widenedChild: AgentMandate = {
      ...childDoc,
      id: "mnd_widened",
      actions: ["lms:read", "lms:admin"],
    };
    const widenedJws = await signAttestDocument(widenedChild, "k-agent-1", agentKey.privateJwk);
    await expect(verifyMandateChain([rootJws, widenedJws], ports)).rejects.toThrow(AttestMandateError);

    // OAuth token lacking the requested action scope must fail intersection.
    expect(() =>
      assertOAuthMandateIntersection(
        {
          subject: P.morgan.principalId,
          tenant: P.morgan.districtId,
          audience: "https://northfield.educateos.io/mcp",
          clientId: subDelegate.clientId,
          keyThumbprint: subDelegate.keyThumbprint,
          scopes: ["lms:write"],
          expiresAt: now + 300_000,
        },
        verified,
        ctx,
        ["lms:read"],
        now,
      ),
    ).toThrow(AttestMandateError);

    // Revoked root invalidates the chain.
    const revokedPorts = makePorts(keyRegistry, now, {
      revoked: new Set([rootDigest]),
    });
    await expect(verifyMandateChain([rootJws, childJws], revokedPorts)).rejects.toThrow(/revoked|status/);
  });

  it("verifies signed attest.agent-approval/v1 bound to SchoolToolRunner operationCommitment and refuses wrong/revoked approvals", async () => {
    const teacherKey = await generateP256Jwk();
    const agentKey = await generateP256Jwk();
    const issuer = "https://northfield.educateos.io";
    const now = 1_760_000_000_000;
    const delegate = { clientId: "https://assistant.northfield.example/client.json", keyThumbprint: agentKey.thumbprint };

    const { engine } = engineFor();
    const store = new InMemoryToolApprovalStore();
    const ran: string[] = [];
    const runner = new SchoolToolRunner({
      engine,
      approvals: { store },
      tools: [
        defineSchoolTool({
          name: "record_grade",
          description: "Record an official grade.",
          action: "grade",
          inputSchema: z.strictObject({ studentId: z.string(), grade: z.string() }),
          resource: async ({ studentId }) => courseResource(BIO, "official-grade", "course", { owner: studentId }),
          handler: async ({ studentId, grade }) => {
            ran.push(`${studentId}:${grade}`);
            return { saved: true };
          },
        }),
      ],
    });

    const queued = await runner.invoke(
      { principal: P.morgan, channel: "mcp-tool" },
      "record_grade",
      { studentId: P.amara.principalId, grade: "A" },
      { confirmWrites: true },
    );
    expect(queued.status).toBe("approval-required");
    if (queued.status !== "approval-required" || !queued.approvalId || !queued.operationCommitment) {
      throw new Error("expected queued approval with operationCommitment");
    }

    const expectedCommitment = await toolOperationCommitment({
      tool: "record_grade",
      action: "grade",
      subject: P.morgan,
      channel: "mcp-tool",
      target: queued.target!,
      input: { studentId: P.amara.principalId, grade: "A" },
    });
    expect(queued.operationCommitment).toBe(expectedCommitment);

    const mandateDigest = await attestSha256Hex("mandate-1");
    const opContext: MandateOperationContext = {
      subject: P.morgan.principalId,
      tenant: P.morgan.districtId,
      actor: delegate,
      audience: "https://northfield.educateos.io/mcp",
      action: "grade",
      resource: `offering:${BIO}`,
      purpose: "mcp-tool",
      terms: {},
    };

    // Wrong digest is refused before the tool runs.
    const badApproval: TransactionApproval = {
      schema: ATTEST_APPROVAL_SCHEMA,
      id: "apr_sig_bad",
      issuer,
      subject: P.morgan.principalId,
      tenant: P.morgan.districtId,
      delegate,
      audience: opContext.audience,
      mandateDigest,
      operationId: queued.approvalId,
      revision: 1,
      operationDigest: "0".repeat(64),
      issuedAt: now - 1_000,
      validUntil: now + 60_000,
      statusRef: "status:apr-bad",
    };
    const badJws = await signAttestDocument(badApproval, "k-teacher-1", teacherKey.privateJwk);
    const ports = makePorts({ [issuer]: { "k-teacher-1": teacherKey.publicJwk } }, now);

    const refused = await runner.approve({ principal: P.morgan, channel: "http" }, queued.approvalId, {
      digest: queued.digest,
      attestApproval: { token: badJws, context: opContext, mandateDigest, ports },
    });
    expect(refused.status).toBe("error");
    expect(ran).toEqual([]);

    // Correctly bound approval succeeds.
    const goodApproval: TransactionApproval = {
      ...badApproval,
      id: "apr_sig_good",
      operationDigest: queued.operationCommitment,
      statusRef: "status:apr-good",
    };
    const goodJws = await signAttestDocument(goodApproval, "k-teacher-1", teacherKey.privateJwk);
    const applied = await runner.approve({ principal: P.morgan, channel: "http" }, queued.approvalId, {
      digest: queued.digest,
      attestApproval: { token: goodJws, context: opContext, mandateDigest, ports },
    });
    expect(applied.status).toBe("applied");
    expect(ran).toEqual([`${P.amara.principalId}:A`]);

    // Revoked approval is rejected by verifyTransactionApproval.
    const goodDigest = await attestDocumentDigest(goodApproval);
    const revokedPorts = makePorts({ [issuer]: { "k-teacher-1": teacherKey.publicJwk } }, now, {
      revoked: new Set([goodDigest]),
    });
    await expect(
      verifyTransactionApproval(
        goodJws,
        {
          context: opContext,
          mandateDigest,
          operationId: queued.approvalId,
          revision: 1,
          operationDigest: queued.operationCommitment,
        },
        revokedPorts,
      ),
    ).rejects.toThrow(AttestMandateError);
  });

  it("signs and verifies attest.verification-result/v1 against exact request/subject/requirement binding (GATE-10/11)", async () => {
    const verifierKey = await generateP256Jwk();
    const now = 1_760_000_000_000;
    const requestDigest = await attestSha256Hex("req-payload");
    const reqDigest = await attestSha256Hex("req-spec");
    const result: AttestVerificationResult = {
      schema: ATTEST_VERIFICATION_RESULT_SCHEMA,
      id: "avr_1",
      issuer: "https://verifier.northfield.example",
      audience: "https://gatekeeper.northfield.example",
      requestId: "req_123",
      requestDigest,
      decisionId: "dec_123",
      subject: { issuer: "https://login.northfield.example/api/auth", subject: "usr_morgan" },
      credentialSubject: "did:web:northfield.example:staff:morgan",
      requirement: { id: "educator-credential-v1", digest: reqDigest },
      credentialIssuer: "https://state-ed.example",
      status: { source: "registry", observedAt: now - 5_000 },
      issuedAt: now - 1_000,
      expiresAt: now + 60_000,
    };
    const jws = await signAttestVerificationResult(result, "vk-1", verifierKey.privateJwk);

    const verified = await verifyAttestVerificationResult(jws, {
      audience: "https://gatekeeper.northfield.example",
      now,
      resolveKey: async (iss, kid) => (iss === result.issuer && kid === "vk-1" ? verifierKey.publicJwk : null),
      trustedVerifier: async (iss, reqId) => iss === result.issuer && reqId === "educator-credential-v1",
      expected: {
        requestDigest,
        decisionId: "dec_123",
        subject: result.subject,
        credentialSubject: result.credentialSubject,
        requirement: result.requirement,
      },
    });
    expect(verified.id).toBe("avr_1");

    // Expired result is rejected.
    await expect(
      verifyAttestVerificationResult(jws, {
        audience: "https://gatekeeper.northfield.example",
        now: now + 120_000,
        resolveKey: async () => verifierKey.publicJwk,
        trustedVerifier: async () => true,
        expected: {
          requestDigest,
          subject: result.subject,
          credentialSubject: result.credentialSubject,
          requirement: result.requirement,
        },
      }),
    ).rejects.toThrow(/result_expired/);
  });
});

describe("Gatekeeper GATE-12 hash-chained decision ledger and RFC 6962 Merkle proofs", () => {
  it("appends decisions, detects tampering, seals Merkle epochs, and verifies third-party proofs", async () => {
    const anchorCalls: number[] = [];
    const anchor: DecisionRootAnchor = {
      async anchor(epoch) {
        anchorCalls.push(epoch.epoch);
        return { kind: "attest-log", anchoredAt: epoch.sealedAt, ref: `anchor:${epoch.epoch}:${epoch.root.slice(0, 12)}` };
      },
    };
    const ledger = new InMemoryDecisionLedger({ now: () => 1_760_000_100_000 });
    const inner = new InMemoryPolicyAuditSink();
    const sink = new HashChainedAuditSink(inner, ledger, { releaseId: "rel-2026.11" });

    for (let i = 0; i < 5; i++) {
      await sink.record({
        decidedAt: new Date(1_760_000_000_000 + i * 1_000).toISOString(),
        correlationId: `corr-${i}`,
        districtId: P.morgan.districtId,
        principalId: P.morgan.principalId,
        action: i % 2 === 0 ? "read" : "grade",
        resourceKind: "official-grade",
        resourceId: `grd_${i}`,
        channel: "mcp-tool",
        effect: i % 2 === 0 ? "allow" : "require-approval",
        ruleId: i % 2 === 0 ? "teacher.grade.read" : "grade.official.needs-teacher-review",
      });
    }

    const rows = ledger.rows();
    expect(rows).toHaveLength(5);
    expect(rows[0]!.prevHash).toBe(LEDGER_GENESIS);
    expect(await verifyDecisionChain(rows, 1, LEDGER_GENESIS)).toEqual({ ok: true, problems: [] });

    // Tampering with a single decision canonical payload breaks leaf verification.
    const tampered = rows.map((r, idx) =>
      idx === 2 ? { ...r, canonical: r.canonical!.replace("teacher.grade.read", "forged.rule") } : r,
    );
    const check = await verifyDecisionChain(tampered, 1, LEDGER_GENESIS);
    expect(check.ok).toBe(false);
    expect(check.problems.some((p) => p.seq === 3 && p.kind === "leaf")).toBe(true);

    // Seal epoch and verify every proof independently.
    const epoch = await ledger.sealEpoch({ anchor });
    expect(epoch).not.toBeNull();
    expect(epoch!.epoch).toBe(1);
    expect(epoch!.size).toBe(5);
    expect(epoch!.anchor?.kind).toBe("attest-log");
    expect(anchorCalls).toEqual([1]);

    const leaves = rows.map((r) => r.leafHash);
    expect(await merkleRoot(leaves)).toBe(epoch!.root);

    for (let i = 0; i < rows.length; i++) {
      const path = await merkleInclusionProof(leaves, i);
      expect(await verifyMerkleInclusion(leaves[i]!, i, leaves.length, path, epoch!.root)).toBe(true);

      const proof = await ledger.proofForDecision(rows[i]!.decisionId);
      expect(proof).toBeDefined();
      expect(
        await verifyDecisionProof(proof!, {
          epoch: epoch!.epoch,
          root: epoch!.root,
          firstSeq: epoch!.firstSeq,
          lastSeq: epoch!.lastSeq,
          size: epoch!.size,
        }),
      ).toEqual({ ok: true });

      // Wrong root must fail.
      expect(
        await verifyDecisionProof(proof!, {
          epoch: epoch!.epoch,
          root: "f".repeat(64),
          firstSeq: epoch!.firstSeq,
          lastSeq: epoch!.lastSeq,
          size: epoch!.size,
        }),
      ).toEqual({ ok: false, reason: "root_mismatch" });
    }
  });

  const familyEvent = (correlationId: string, decidedAt: string, resourceKind: "family" | "term" = "family") => ({
    decidedAt,
    correlationId,
    districtId: P.morgan.districtId,
    principalId: P.morgan.principalId,
    action: "read" as const,
    resourceKind,
    resourceId: `${resourceKind}_x`,
    channel: "http" as const,
    effect: "allow" as const,
    ruleId: "family.read",
  });

  it("never reuses a decision ID after a restart, so a restarted sink does not fail closed", async () => {
    // One ledger (the Durable Object's storage) and two sinks over it: the object before and after
    // a restart. A counter-based ID (`dec_<correlation>_1`) repeated on the second, and the ledger
    // refuses a repeated ID, which failed the decision.
    const ledger = new InMemoryDecisionLedger();
    const before = new HashChainedAuditSink(new InMemoryPolicyAuditSink(), ledger);
    const after = new HashChainedAuditSink(new InMemoryPolicyAuditSink(), ledger);
    await before.record(familyEvent("corr-restart", "2026-11-22T12:00:00.000Z"));
    await after.record(familyEvent("corr-restart", "2026-11-22T12:00:01.000Z"));
    const ids = ledger.rows().map((r) => r.decisionId);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id.startsWith(ledgerDecisionIdPrefix("corr-restart"))).toBe(true);
    expect(await ledger.decisionIdsWithPrefix(ledgerDecisionIdPrefix("corr-restart"), 10)).toEqual(ids);
    // The ledger itself still refuses a repeated ID.
    const repeated = JSON.parse(ledger.rows()[0]!.canonical!) as Parameters<InMemoryDecisionLedger["append"]>[0];
    await expect(ledger.append(repeated)).rejects.toThrow(/ledger_duplicate_decision/);
  });

  it("appends nothing for an event the audit trail would refuse", async () => {
    const ledger = new InMemoryDecisionLedger();
    const sink = new HashChainedAuditSink(new InMemoryPolicyAuditSink(), ledger);
    await expect(sink.record({ ...familyEvent("corr-bad", "2026-11-22T12:00:00.000Z"), prompt: "content" } as never)).rejects.toThrow();
    expect(ledger.rows()).toHaveLength(0);
  });

  it("redacts sealed family leaves past the retention horizon while the chain and every root still verify", async () => {
    const ledger = new InMemoryDecisionLedger();
    const trail = new HashChainedAuditTrail(new InMemoryPolicyAuditSink(), ledger);
    await trail.record(familyEvent("old-family", "2024-01-01T00:00:00.000Z"));
    await trail.record(familyEvent("old-term", "2024-01-01T00:00:00.000Z", "term"));
    await trail.record(familyEvent("new-family", "2026-11-01T00:00:00.000Z"));
    const epoch = (await ledger.sealEpoch())!;
    await trail.record(familyEvent("old-family-unsealed", "2024-01-02T00:00:00.000Z"));
    const ids = ledger.rows().map((r) => r.decisionId);
    const proofsBefore = await Promise.all(ids.slice(0, 3).map((id) => ledger.proofForDecision(id)));

    // Both old family audit rows go; only the sealed one's leaf can be redacted yet.
    expect(await trail.deleteFamilyDecisionsBefore("2025-01-01T00:00:00.000Z")).toBe(2);
    const rows = ledger.rows();
    // Only the sealed, old, family leaf: the term one is kept, as its audit row is; the unsealed one waits for its seal.
    expect(rows.map((r) => r.canonical === null)).toEqual([true, false, false, false]);
    expect(rows[0]!.salt).toBeNull();
    expect(await verifyDecisionChain(rows, 1, LEDGER_GENESIS)).toEqual({ ok: true, problems: [] });
    expect(await merkleRoot(rows.slice(0, 3).map((r) => r.leafHash))).toBe(epoch.root);
    expect(await ledger.proofForDecision(ids[0]!)).toBeUndefined();
    // The other leaves of the same epoch still prove against the same root, and so do proofs taken before.
    expect(await verifyDecisionProof((await ledger.proofForDecision(ids[1]!))!, epoch)).toEqual({ ok: true });
    for (const proof of proofsBefore) expect(await verifyDecisionProof(proof!, epoch)).toEqual({ ok: true });
    // Half a redaction is tampering.
    expect((await verifyDecisionChain([{ ...rows[0]!, salt: "0".repeat(64) }], 1, LEDGER_GENESIS)).problems).toEqual([{ seq: 1, kind: "leaf" }]);

    // Once its epoch is sealed, the next purge redacts the leaf that was waiting.
    await ledger.sealEpoch();
    await trail.deleteFamilyDecisionsBefore("2025-01-01T00:00:00.000Z");
    expect(ledger.rows()[3]!.canonical).toBeNull();
    expect(await verifyDecisionChain(ledger.rows(), 1, LEDGER_GENESIS)).toEqual({ ok: true, problems: [] });
  });

  it("anchors sealed roots over HTTP, and seals unanchored when the anchor fails", async () => {
    const posted: unknown[] = [];
    let status = 200;
    const anchor = createHttpDecisionRootAnchor({
      url: "https://anchor.northfield.example/roots",
      authorization: "Bearer anchor-secret",
      now: () => 42,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        expect(String(input)).toBe("https://anchor.northfield.example/roots");
        expect(init?.redirect).toBe("manual");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer anchor-secret");
        posted.push(JSON.parse(String(init?.body)));
        return status === 200 ? Response.json({ ref: "receipt-1" }) : new Response(null, { status });
      }) as typeof fetch,
    });
    expect(() => createHttpDecisionRootAnchor({ url: "http://anchor.example/" })).toThrow(/https/);
    const ledger = new InMemoryDecisionLedger({ now: () => 7 });
    const sink = new HashChainedAuditSink(new InMemoryPolicyAuditSink(), ledger);
    await sink.record(familyEvent("a1", "2026-11-22T12:00:00.000Z"));
    const first = (await ledger.sealEpoch({ anchor }))!;
    expect(first.anchor).toEqual({ kind: "http", anchoredAt: 42, ref: "receipt-1" });
    expect(posted).toEqual([{ schema: "educateos.decision-root/v1", epoch: 1, root: first.root, size: 1, firstSeq: 1, lastSeq: 1, sealedAt: 7 }]);
    status = 302;
    await sink.record(familyEvent("a2", "2026-11-22T12:00:00.000Z"));
    expect((await ledger.sealEpoch({ anchor }))!.anchor).toBeNull();
  });

  it("persists chain rows and seals epochs in DurableObjectDecisionLedger", async () => {
    const ledgerRows: Record<string, unknown>[] = [];
    const epochRows: Record<string, unknown>[] = [];
    let nextSeq = 1;

    const mockStorage: AuditSqlStorage = {
      transactionSync: (fn) => fn(),
      sql: {
        exec(query: string, ...bindings: unknown[]) {
          const q = query.replace(/\s+/g, " ").trim();
          let results: Record<string, unknown>[] = [];
          if (q.startsWith("CREATE TABLE") || q.startsWith("CREATE INDEX") || q.startsWith("CREATE TRIGGER")) {
            results = [];
          } else if (q.startsWith("SELECT seq, leaf_hash FROM educateos_decision_ledger ORDER BY seq DESC LIMIT 1")) {
            const last = ledgerRows[ledgerRows.length - 1];
            results = last ? [{ seq: last.seq, leaf_hash: last.leaf_hash }] : [];
          } else if (q.startsWith("INSERT INTO educateos_decision_ledger")) {
            const [decision_id, prev_hash, leaf_hash, salt, canonical] = bindings;
            ledgerRows.push({ seq: nextSeq++, decision_id, prev_hash, leaf_hash, salt, canonical, epoch: null });
          } else if (q.includes("FROM educateos_decision_ledger WHERE seq >= ? ORDER BY seq LIMIT ?")) {
            const [firstSeq, limit] = bindings as [number, number];
            results = ledgerRows.filter((r) => (r.seq as number) >= firstSeq).slice(0, limit);
          } else if (q.includes("FROM educateos_decision_epochs ORDER BY epoch DESC LIMIT 1")) {
            const last = epochRows[epochRows.length - 1];
            results = last ? [last] : [];
          } else if (q.startsWith("INSERT INTO educateos_decision_epochs")) {
            const [epoch, first_seq, last_seq, size, first_prev_hash, last_leaf_hash, root, sealed_at, anchor_json] = bindings;
            epochRows.push({ epoch, first_seq, last_seq, size, first_prev_hash, last_leaf_hash, root, sealed_at, anchor_json });
          } else if (q.startsWith("UPDATE educateos_decision_ledger SET epoch = ?")) {
            const [epoch, firstSeq, lastSeq] = bindings as [number, number, number];
            for (const row of ledgerRows) {
              if ((row.seq as number) >= firstSeq && (row.seq as number) <= lastSeq) row.epoch = epoch;
            }
          } else if (q.includes("FROM educateos_decision_ledger WHERE decision_id = ?")) {
            results = ledgerRows.filter((r) => r.decision_id === bindings[0]);
          } else if (q.includes("FROM educateos_decision_epochs WHERE epoch = ?")) {
            results = epochRows.filter((r) => r.epoch === bindings[0]);
          } else if (q.includes("FROM educateos_decision_ledger WHERE seq >= ? AND seq <= ?")) {
            const [firstSeq, lastSeq] = bindings as [number, number];
            results = ledgerRows.filter((r) => (r.seq as number) >= firstSeq && (r.seq as number) <= lastSeq);
          }
          return {
            toArray: () => results,
          };
        },
      },
    };

    const ledger = new DurableObjectDecisionLedger(mockStorage, {
      now: () => 1_760_000_000_000,
    });
    const d1 = ledgerDecisionFromAuditEvent(
      {
        decidedAt: "2026-11-22T12:00:00.000Z",
        correlationId: "corr-do-1",
        districtId: P.morgan.districtId,
        principalId: P.morgan.principalId,
        action: "read",
        resourceKind: "offering",
        resourceId: BIO,
        channel: "mcp-tool",
        effect: "allow",
        ruleId: "teacher.offering.read",
      },
      { id: "dec_do_1" },
    );
    const r1 = await ledger.append(d1);
    expect(r1.seq).toBe(1);
    expect(r1.prevHash).toBe(LEDGER_GENESIS);

    const epoch = await ledger.sealEpoch();
    expect(epoch?.size).toBe(1);
    const proof = await ledger.proofForDecision("dec_do_1");
    expect(proof).toBeDefined();
    expect(await verifyDecisionProof(proof!, epoch!)).toEqual({ ok: true });
    expect(attestCanonicalJson(proof!.decision)).toBe(r1.canonical);
  });
});

describe("Gatekeeper PDP ExternalPolicyOverlay (strictly narrowing)", () => {
  function makeRunner(overlay: ExternalPolicyOverlay) {
    const { engine } = engineFor();
    const store = new InMemoryToolApprovalStore();
    return new SchoolToolRunner({
      engine,
      approvals: { store },
      overlay,
      tools: [
        defineSchoolTool({
          name: "read_roster",
          description: "Read Biology roster.",
          action: "read",
          inputSchema: z.strictObject({ offeringId: z.string() }),
          resource: async ({ offeringId }) => courseResource(offeringId, "enrollment", "course"),
          handler: async ({ offeringId }) => ({ offeringId, students: ["amara"] }),
        }),
      ],
    });
  }

  it("never lets an external PDP widen a local PolicyEngine deny", async () => {
    let overlayCalled = false;
    const runner = makeRunner({
      async evaluate() {
        overlayCalled = true;
        return { outcome: "allow" };
      },
    });
    // Amara (student) is denied reading the offering roster by local PolicyEngine.
    const outcome = await runner.invoke({ principal: P.amara, channel: "mcp-tool" }, "read_roster", { offeringId: BIO });
    expect(outcome.status).toBe("error");
    expect(overlayCalled).toBe(false);
  });

  it("supports Gatekeeper tenant-authorize allow, deny, attest_presentation challenge + retry, and fail-closed indeterminate", async () => {
    const seenBodies: unknown[] = [];
    const seenUrls: string[] = [];
    let mode: "challenge" | "allow" | "deny" | "redirect" | "error" = "challenge";

    const overlay = createGatekeeperHttpOverlay({
      origin: "https://gatekeeper.northfield.example",
      tenant: "northfield",
      authorizationHeader: async () => "Bearer gk-token",
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        seenUrls.push(String(input));
        expect(init?.redirect).toBe("manual");
        seenBodies.push(JSON.parse(String(init?.body)));
        if (mode === "redirect") return new Response(null, { status: 302, headers: { location: "https://evil.example" } });
        if (mode === "error") return new Response("boom", { status: 502 });
        if (mode === "deny") {
          return new Response(JSON.stringify({ decisionId: "dec_deny", outcome: "deny", reason: "outside_hours" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (mode === "challenge") {
          return new Response(
            JSON.stringify({
              decisionId: "dec_chal",
              outcome: "challenge",
              reason: "attest_presentation_required",
              attest: {
                requests: [
                  {
                    requestId: "req_1",
                    request: "eyJ...",
                    verifier: "https://verifier.northfield.example",
                    requirement: { id: "educator-v1", digest: "a".repeat(64) },
                    credentialSubject: "did:web:northfield.example:morgan",
                    expiresAt: 1_900_000_000_000,
                  },
                ],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ decisionId: "dec_ok", outcome: "allow" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    const runner = makeRunner(overlay);

    // 1. Challenge returned verbatim for Attest presentation.
    const ch = await runner.invoke({ principal: P.morgan, channel: "mcp-tool" }, "read_roster", { offeringId: BIO });
    expect(ch).toMatchObject({
      status: "challenge",
      reason: "attest_presentation_required",
      decisionId: "dec_chal",
    });
    expect(seenUrls[0]).toBe("https://gatekeeper.northfield.example/api/tenants/northfield/authorize");

    // 2. Retry with attestPresentations forwards them to Gatekeeper and allows.
    mode = "allow";
    const ok = await runner.invoke(
      { principal: P.morgan, channel: "mcp-tool" },
      "read_roster",
      { offeringId: BIO },
      { attestPresentations: [{ requestId: "req_1", result: "signed.jws.token" }] },
    );
    expect(ok.status).toBe("ok");
    expect((seenBodies[1] as { attest?: unknown }).attest).toEqual({
      requestId: "req_1",
      result: "signed.jws.token",
    });

    // 3. Deny narrows local allow (anti-enumeration not-found refusal).
    mode = "deny";
    const denied = await runner.invoke({ principal: P.morgan, channel: "mcp-tool" }, "read_roster", { offeringId: BIO });
    expect(denied).toMatchObject({ status: "error", error: { code: "not-found" } });

    // 4. Redirect or 5xx fails closed as unavailable.
    mode = "redirect";
    expect(await runner.invoke({ principal: P.morgan, channel: "mcp-tool" }, "read_roster", { offeringId: BIO })).toMatchObject({
      status: "error",
      error: { code: "unavailable" },
    });
    mode = "error";
    expect(await runner.invoke({ principal: P.morgan, channel: "mcp-tool" }, "read_roster", { offeringId: BIO })).toMatchObject({
      status: "error",
      error: { code: "unavailable" },
    });
  });

  it("supports OpenID AuthZEN evaluation mode", async () => {
    const overlay = createGatekeeperHttpOverlay({
      origin: "https://gatekeeper.northfield.example",
      tenant: "northfield",
      protocol: "authzen",
      authorizationHeader: async () => "Bearer az-token",
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        expect(String(input)).toBe("https://gatekeeper.northfield.example/api/access/v1/evaluation");
        const body = JSON.parse(String(init?.body)) as { action: { name: string }; subject: { id: string } };
        expect(body.action.name).toBe("educateos.mcp.read_roster");
        return new Response(JSON.stringify({ decision: true }), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch,
    });
    const runner = makeRunner(overlay);
    const ok = await runner.invoke({ principal: P.morgan, channel: "mcp-tool" }, "read_roster", { offeringId: BIO });
    expect(ok.status).toBe("ok");
  });
});
