// Attest agent mandate chains enforced on school tool calls (ADR-0017): verified against the
// district's trusted issuer keys, bound to the verified OAuth client, and only ever narrowing.
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ATTEST_MANDATE_ACTION_PREFIX,
  ATTEST_MANDATE_PURPOSE,
  ATTEST_MANDATE_SCHEMA,
  AttestMandateGate,
  InMemoryPolicyAuditSink,
  InMemoryToolApprovalStore,
  SchoolToolRunner,
  attestDocumentDigest,
  attestKeyThumbprint,
  defineSchoolTool,
  mandateResourceOf,
  signAttestDocument,
  staticMandateTrust,
  type AgentMandate,
  type AttestJwk,
  type TrustedMandateIssuer,
  type VerifiedClientGrant,
} from "../src/index.ts";
import { P, courseResource, engineFor, inOffering } from "./setup.ts";

const BIO = "off_nf-bio-fall-p2";
const AUDIENCE = "https://northfield.educateos.example/mcp";
const ROOT_ISSUER = "https://consent.northfield.example";
const AGENT = "https://assistant.northfield.example/client.json";
const SUB_AGENT = "https://helper.northfield.example/client.json";
const NOW = 1_760_000_000_000;

async function keyPair(): Promise<{ privateJwk: AttestJwk; publicJwk: AttestJwk; thumbprint: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const privateJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as AttestJwk;
  const publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as AttestJwk;
  return { privateJwk, publicJwk, thumbprint: await attestKeyThumbprint(publicJwk) };
}

async function world(options: {
  require?: boolean;
  gate?: false;
  revoked?: (rootDigest: string) => string[];
  revocations?: { isRevoked(digest: string): Promise<boolean> };
} = {}) {
  const root = await keyPair();
  const agent = await keyPair();
  const subAgent = await keyPair();
  const bio = inOffering(BIO);
  const rootMandate = (overrides: Partial<AgentMandate> = {}): AgentMandate => ({
    schema: ATTEST_MANDATE_SCHEMA,
    id: "mnd_root",
    issuer: ROOT_ISSUER,
    subject: P.morgan.principalId,
    tenant: P.morgan.districtId,
    delegate: { clientId: AGENT, keyThumbprint: agent.thumbprint },
    audience: AUDIENCE,
    actions: [`${ATTEST_MANDATE_ACTION_PREFIX}list_activities`, `${ATTEST_MANDATE_ACTION_PREFIX}update_activity`],
    constraints: {
      resources: [mandateResourceOf(bio.scope)],
      purposes: [ATTEST_MANDATE_PURPOSE],
      terms: { effect: { oneOf: ["read", "write"] } },
    },
    issuedAt: NOW - 60_000,
    validFrom: NOW - 60_000,
    validUntil: NOW + 3_600_000,
    statusRef: "status:root",
    mayDelegate: true,
    maxDelegationDepth: 1,
    ...overrides,
  });
  const trustedIssuers: TrustedMandateIssuer[] = [
    { issuer: ROOT_ISSUER, kid: "root-1", jwk: root.publicJwk },
    { issuer: AGENT, kid: "agent-1", jwk: agent.publicJwk, role: "delegate" },
  ];
  const sign = (doc: AgentMandate, kid = "root-1", key = root.privateJwk) => signAttestDocument(doc, kid, key);
  const revokedDigests = options.revoked?.(await attestDocumentDigest(rootMandate())) ?? [];
  const gate = new AttestMandateGate({
    audience: AUDIENCE,
    ports: staticMandateTrust({
      trustedIssuers,
      revokedDigests,
      ...(options.revocations === undefined ? {} : { revocations: options.revocations }),
      now: () => NOW,
    }),
    ...(options.require === undefined ? {} : { require: options.require }),
    requiredScopes: (effect) => (effect === "read" ? ["lms:read"] : ["lms:write"]),
  });
  const { engine } = engineFor();
  const audit = new InMemoryPolicyAuditSink();
  const ran: string[] = [];
  const runner = new SchoolToolRunner({
    engine,
    audit,
    approvals: { store: new InMemoryToolApprovalStore() },
    ...(options.gate === false ? {} : { mandates: gate }),
    tools: [
      defineSchoolTool({
        name: "list_activities",
        description: "List Biology activities.",
        action: "list",
        effect: "read",
        inputSchema: z.strictObject({}),
        resource: async () => courseResource(BIO, "activity", "course"),
        handler: async () => {
          ran.push("list");
          return { count: 3 };
        },
      }),
      defineSchoolTool({
        name: "update_activity",
        description: "Retitle a Biology activity.",
        action: "update",
        effect: "write",
        inputSchema: z.strictObject({ id: z.string(), title: z.string() }),
        resource: async ({ id }) => courseResource(BIO, "activity", "course", { id }),
        handler: async () => {
          ran.push("update");
          return { saved: true };
        },
      }),
    ],
  });
  const grant = (overrides: Partial<VerifiedClientGrant> = {}): VerifiedClientGrant => ({
    issuer: "https://login.northfield.example/api/auth",
    clientId: AGENT,
    audience: AUDIENCE,
    scopes: ["lms:read", "lms:write"],
    expiresAt: NOW + 300_000,
    ...overrides,
  });
  const call = (tool: "list_activities" | "update_activity", attestMandates: unknown, clientGrant: VerifiedClientGrant | null = grant()) =>
    runner.invoke(
      { principal: P.morgan, channel: "mcp-tool" },
      tool,
      tool === "list_activities" ? {} : { id: "act_bio-lab-1", title: "Lab 1" },
      {
        ...(attestMandates === undefined ? {} : { attestMandates }),
        ...(clientGrant === null ? {} : { clientGrant }),
      },
    );
  return { root, agent, subAgent, rootMandate, sign, call, grant, audit, ran };
}

function refusedWith(outcome: Awaited<ReturnType<SchoolToolRunner["invoke"]>>, code: string) {
  expect(outcome).toMatchObject({ status: "error", error: { code: "forbidden" } });
  if (outcome.status === "error") expect(outcome.error.message).toContain(`(${code})`);
}

describe("Attest mandate chains on school tool calls (ADR-0017)", () => {
  it("rules on an activity's class, so every scope level has a mandate resource", () => {
    const base = { districtId: "dist_nf", schoolId: "sch_nf-high", offeringId: "off_nf-bio-fall-p1" };
    expect(mandateResourceOf({ level: "activity", ...base, activityId: "act_bio-lab-1" } as Parameters<typeof mandateResourceOf>[0])).toBe("offering:off_nf-bio-fall-p1");
    expect(mandateResourceOf({ level: "school", districtId: base.districtId, schoolId: base.schoolId } as Parameters<typeof mandateResourceOf>[0])).toBe("school:sch_nf-high");
  });

  it("allows a call within a valid chain bound to the verified OAuth client", async () => {
    const w = await world();
    const outcome = await w.call("list_activities", [await w.sign(w.rootMandate())]);
    expect(outcome).toMatchObject({ status: "ok", value: { count: 3 } });
    expect(w.ran).toEqual(["list"]);
    expect(w.audit.events).toEqual([]);
  });

  it("follows an attenuated root-to-leaf chain to the sub-agent that holds it", async () => {
    const w = await world();
    const root = w.rootMandate();
    const child: AgentMandate = {
      ...root,
      id: "mnd_child",
      issuer: AGENT,
      delegate: { clientId: SUB_AGENT, keyThumbprint: w.subAgent.thumbprint },
      actions: [`${ATTEST_MANDATE_ACTION_PREFIX}list_activities`],
      constraints: { ...root.constraints, terms: { effect: { equals: "read" } } },
      statusRef: "status:child",
      mayDelegate: false,
      maxDelegationDepth: 0,
      parentDigest: await attestDocumentDigest(root),
    };
    const chain = [await w.sign(root), await w.sign(child, "agent-1", w.agent.privateJwk)];
    expect(await w.call("list_activities", chain, w.grant({ clientId: SUB_AGENT }))).toMatchObject({ status: "ok" });
    // The parent agent cannot present its sub-agent's leaf.
    refusedWith(await w.call("list_activities", chain), "delegate_mismatch");
  });

  it("refuses a tool outside a narrowed chain, before the handler runs, and audits why", async () => {
    const w = await world();
    const narrowed = w.rootMandate({ actions: [`${ATTEST_MANDATE_ACTION_PREFIX}list_activities`] });
    const outcome = await w.call("update_activity", [await w.sign(narrowed)]);
    refusedWith(outcome, "mandate_scope_denied");
    expect(w.ran).toEqual([]);
    expect(w.audit.events).toMatchObject([{
      effect: "deny",
      ruleId: "attest-mandate.mandate-scope-denied",
      principalId: P.morgan.principalId,
      action: "update",
      resourceKind: "activity",
      resourceId: "act_bio-lab-1",
      channel: "mcp-tool",
    }]);
    // The audit event carries no token or JWS content.
    expect(JSON.stringify(w.audit.events)).not.toMatch(/eyJ/);
  });

  it("refuses when the OAuth token lacks a scope the call needs, whatever the chain allows", async () => {
    const w = await world();
    const outcome = await w.call("update_activity", [await w.sign(w.rootMandate())], w.grant({ scopes: ["lms:read"] }));
    refusedWith(outcome, "oauth_scope_denied");
    expect(w.ran).toEqual([]);
  });

  it("refuses an expired chain and a revoked one", async () => {
    const w = await world();
    const expired = w.rootMandate({ issuedAt: NOW - 7_200_000, validFrom: NOW - 7_200_000, validUntil: NOW - 1 });
    refusedWith(await w.call("list_activities", [await w.sign(expired)]), "document_expired");
    const revoked = await world({ revoked: (digest) => [digest] });
    refusedWith(await revoked.call("list_activities", [await revoked.sign(revoked.rootMandate())]), "status_unavailable");
  });

  it("consults the live revocation list on every call, and refuses when it cannot be read", async () => {
    const live = new Set<string>();
    let failing = false;
    const w = await world({ revocations: { isRevoked: async (digest) => {
      if (failing) throw new Error("storage unavailable");
      return live.has(digest);
    } } });
    const root = w.rootMandate();
    const chain = [await w.sign(root)];
    expect(await w.call("list_activities", chain)).toMatchObject({ status: "ok" });
    // Revoked between two calls: the very next call refuses, with no cache standing in.
    live.add(await attestDocumentDigest(root));
    refusedWith(await w.call("list_activities", chain), "status_unavailable");
    live.clear();
    failing = true;
    refusedWith(await w.call("list_activities", chain), "status_unavailable");
    expect(w.ran).toEqual(["list"]);
  });

  it("binds the leaf delegate to the DPoP key a bound token proved, refusing any other key", async () => {
    const w = await world();
    const chain = [await w.sign(w.rootMandate())];
    expect(await w.call("list_activities", chain, w.grant({ keyThumbprint: w.agent.thumbprint }))).toMatchObject({ status: "ok" });
    // The same client, proving a different key than the mandate names.
    refusedWith(await w.call("list_activities", chain, w.grant({ keyThumbprint: w.subAgent.thumbprint })), "delegate_mismatch");
    expect(w.ran).toEqual(["list"]);
  });

  it("with require, refuses a call that carries no chain; without it, such a call runs", async () => {
    const required = await world({ require: true });
    refusedWith(await required.call("list_activities", undefined), "mandate_required");
    expect(required.audit.events[0]?.ruleId).toBe("attest-mandate.mandate-required");
    const optional = await world();
    expect(await optional.call("list_activities", undefined)).toMatchObject({ status: "ok" });
  });

  it("refuses a chain whose root issuer the district does not trust", async () => {
    const w = await world();
    const stranger = await keyPair();
    const forged = await signAttestDocument(w.rootMandate({ issuer: "https://evil.example" }), "root-1", stranger.privateJwk);
    refusedWith(await w.call("list_activities", [forged]), "issuer_key_unavailable");
    // A trusted delegate key cannot sign a root mandate.
    const delegateRoot = await signAttestDocument(w.rootMandate({ issuer: AGENT }), "agent-1", w.agent.privateJwk);
    refusedWith(await w.call("list_activities", [delegateRoot]), "unauthorized_mandate_issuer");
  });

  it("never ignores a chain: malformed, unbound, wrong-client, wrong-class or unverifiable chains refuse", async () => {
    const w = await world();
    const good = await w.sign(w.rootMandate());
    refusedWith(await w.call("list_activities", "not-a-list"), "invalid_mandate_chain");
    refusedWith(await w.call("list_activities", []), "invalid_mandate_chain");
    // A personal token has no OAuth client to bind the delegate to.
    refusedWith(await w.call("list_activities", [good], null), "mandate_client_unbound");
    refusedWith(await w.call("list_activities", [good], w.grant({ clientId: "https://other.example/client.json" })), "delegate_mismatch");
    refusedWith(await w.call("list_activities", [good], w.grant({ audience: "https://elsewhere.example/mcp" })), "oauth_mandate_binding_mismatch");
    const otherClass = w.rootMandate({ constraints: { ...w.rootMandate().constraints, resources: ["offering:off_nf-chem-fall-p1"] } });
    refusedWith(await w.call("list_activities", [await w.sign(otherClass)]), "mandate_scope_denied");
    const unconfigured = await world({ gate: false });
    refusedWith(await unconfigured.call("list_activities", [good]), "mandate_verification_unconfigured");
    expect(w.ran).toEqual([]);
  });
});
