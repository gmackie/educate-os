// Live Attest agent mandate revocation (ADR-0017): the subject of a mandate revokes it by showing
// it, a district admin revokes any by digest, no one else can, and each decision is audited
// without the mandate's contents.
import { describe, expect, it } from "vitest";
import {
  ATTEST_MANDATE_SCHEMA,
  attestDocumentDigest,
  attestKeyThumbprint,
  signAttestDocument,
  type AgentMandate,
  type AttestJwk,
} from "@educateos/policy";
import { bootDistrict, expectError, NF, NORTHFIELD } from "./support.ts";

const NOW = Date.now();

async function keyPair(): Promise<{ privateJwk: AttestJwk; thumbprint: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const privateJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as AttestJwk;
  const publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as AttestJwk;
  return { privateJwk, thumbprint: await attestKeyThumbprint(publicJwk) };
}

async function mandateFor(subject: string, overrides: Partial<AgentMandate> = {}) {
  const issuer = await keyPair();
  const agent = await keyPair();
  const mandate: AgentMandate = {
    schema: ATTEST_MANDATE_SCHEMA,
    id: `mnd_${crypto.randomUUID()}`,
    issuer: "https://consent.northfield.example",
    subject,
    tenant: NORTHFIELD.district.id,
    delegate: { clientId: "https://assistant.northfield.example/client.json", keyThumbprint: agent.thumbprint },
    audience: "https://district.example/mcp",
    actions: ["educateos.mcp.list_modules"],
    constraints: { resources: ["offering:off_nf-bio-fall-p2"], purposes: ["educateos.tool-call"], terms: { effect: { equals: "read" } } },
    issuedAt: NOW - 60_000,
    validFrom: NOW - 60_000,
    validUntil: NOW + 3_600_000,
    statusRef: "status:test",
    mayDelegate: false,
    maxDelegationDepth: 0,
    ...overrides,
  };
  return { jws: await signAttestDocument(mandate, "consent-1", issuer.privateJwk), digest: await attestDocumentDigest(mandate) };
}

describe("Attest agent mandate revocation", () => {
  it("lets the mandate's subject revoke it by showing it, and audits only the digest", async () => {
    const district = await bootDistrict();
    const morgan = district.tokenFor(NF.morgan);
    const { jws, digest } = await mandateFor(NF.morgan);
    const revoked = await district.ok(morgan, "teacher.revokeAgentMandate", { body: { mandate: jws } });
    expect(revoked).toMatchObject({ digest, revokedBy: NF.morgan, via: "subject" });
    expect(await district.stores.agentMandateRevocations.get(digest)).toStrictEqual(revoked);
    expect(district.audit.events().at(-1)).toMatchObject({
      effect: "allow",
      ruleId: "agent-mandate.subject.revoke",
      action: "update",
      resourceKind: "agent-mandate",
      resourceId: digest,
      principalId: NF.morgan,
      channel: "http",
    });
    // No mandate content reaches the audit trail or the store.
    expect(JSON.stringify(district.audit.events())).not.toContain(jws.split(".")[1]!);
    expect(JSON.stringify(await district.stores.agentMandateRevocations.list())).not.toMatch(/consent|assistant|eyJ/);

    // Revoking again keeps the first revocation.
    expect(await district.ok(morgan, "teacher.revokeAgentMandate", { body: { mandate: jws } })).toStrictEqual(revoked);
  });

  it("refuses another teacher, by mandate or by digest, and records nothing", async () => {
    const district = await bootDistrict();
    const rivera = district.tokenFor(NF.rivera);
    const { jws, digest } = await mandateFor(NF.morgan);
    expectError(await district.call(rivera, "teacher.revokeAgentMandate", { body: { mandate: jws } }), 403, "forbidden");
    expect(district.audit.events().at(-1)).toMatchObject({ effect: "deny", resourceKind: "agent-mandate", resourceId: digest, principalId: NF.rivera });
    expectError(await district.call(rivera, "admin.revokeAgentMandate", { body: { digest } }), 403, "forbidden");
    expectError(await district.call(rivera, "admin.agentMandateRevocations"), 403, "forbidden");
    expect(await district.stores.agentMandateRevocations.list()).toEqual([]);
  });

  it("lets a district admin revoke any mandate by digest and list the revocations", async () => {
    const district = await bootDistrict();
    const admin = district.tokenFor(NF.admin);
    const first = await mandateFor(NF.morgan);
    const second = await mandateFor(NF.rivera);
    expect(await district.ok(admin, "admin.revokeAgentMandate", { body: { digest: first.digest } }))
      .toMatchObject({ digest: first.digest, revokedBy: NF.admin, via: "admin" });
    expect(district.audit.events().at(-1)).toMatchObject({ effect: "allow", ruleId: "admin.agent-mandates.manage", resourceId: first.digest });
    expect(await district.ok(admin, "admin.revokeAgentMandate", { body: { mandate: second.jws } }))
      .toMatchObject({ digest: second.digest, via: "admin" });
    expect((await district.ok(admin, "admin.agentMandateRevocations")).map((r) => r.digest)).toEqual([first.digest, second.digest]);
  });

  it("refuses a mandate for another district and anything that is not a mandate", async () => {
    const district = await bootDistrict();
    const morgan = district.tokenFor(NF.morgan);
    const foreign = await mandateFor(NF.morgan, { tenant: "dist_elsewhere" });
    expectError(await district.call(morgan, "teacher.revokeAgentMandate", { body: { mandate: foreign.jws } }), 403, "forbidden");
    expectError(await district.call(morgan, "teacher.revokeAgentMandate", { body: { mandate: "a.b.c" } }), 400, "validation-failed");
    expectError(await district.call(morgan, "teacher.revokeAgentMandate", { body: { mandate: "not a jws" } }), 400, "validation-failed");
    expect(await district.stores.agentMandateRevocations.list()).toEqual([]);
  });
});
