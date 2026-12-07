import { describe, expect, it } from "vitest";
import { generateKeyPair, SignJWT } from "jose";
import { z } from "zod";
import { NORTHFIELD } from "@educateos/fixtures";
import { InMemoryAcademicStore } from "@educateos/academics";
import {
  DelegationId,
  DistrictId,
  EducateOsError,
  PrincipalId,
  type PolicySettings,
} from "@educateos/contracts";
import {
  InMemoryDelegationStore,
  InMemoryPolicyAuditSink,
  InMemoryToolApprovalStore,
  PolicyEngine,
  SchoolToolRunner,
  defineSchoolTool,
  directoryPolicyInformation,
  type Delegation,
  type ExternalPolicyOverlay,
} from "@educateos/policy";
import {
  ATTEST_MANDATE_ACTION_PREFIX,
  ATTEST_MANDATE_PURPOSE,
  ATTEST_MANDATE_SCHEMA,
  ATTEST_MANDATES_META_KEY,
  AttestMandateGate,
  attestKeyThumbprint,
  signAttestDocument,
  staticMandateTrust,
  type AgentMandate,
  type AttestJwk,
} from "@educateos/policy";
import { createSchoolMcpApi, InMemoryDpopReplayCache, NathanMcpAuthority, type NathanGrantStatus } from "../src/index.ts";
import { dpopKey, type DpopTestKey } from "./dpop-key.ts";

const NATHAN_ORIGIN = "https://login.northfield.example";
const NATHAN_ISSUER = `${NATHAN_ORIGIN}/api/auth`;
const NATHAN_AUTHZ_SERVER = `${NATHAN_ORIGIN}/mcp-oauth`;
const SCHOOL_ORIGIN = "https://school.northfield.example";
const RESOURCE = `${SCHOOL_ORIGIN}/mcp`;
const BIO = "off_nf-bio-fall-p2";

const FLOOR: PolicySettings = {
  aiSpending: "capped",
  promptsInGatewayLogs: "prohibited",
  studentPersonalConversations: "shared-by-student",
  teacherObservation: "assigned-work-and-shared-conversations",
  automatedSelProfiling: "prohibited",
  aiMonthlyCapCentsPerPrincipal: 500,
};

function directoryWithNathanLinks() {
  const snapshot = structuredClone(NORTHFIELD);
  snapshot.district.trustedIssuers = [...snapshot.district.trustedIssuers, NATHAN_ISSUER];
  snapshot.principals = snapshot.principals.map((p) => ({
    ...p,
    externalIdentities: [
      ...p.externalIdentities,
      { districtId: p.districtId, issuer: NATHAN_ISSUER, subject: `nathan_${p.id}` },
    ],
  }));
  return snapshot;
}

async function setupNathanWorld(options: {
  grantMode?: "binding" | "http" | "jwt-only";
  grantHandler?: (input: { token: string; resource: string }) => Promise<NathanGrantStatus>;
  httpFetch?: typeof fetch;
  requireExplicitDelegation?: boolean;
  overlay?: ExternalPolicyOverlay;
  mandates?: AttestMandateGate;
  audit?: InMemoryPolicyAuditSink;
  dpop?: boolean;
  senderBinding?: "dpop" | "optional";
} = {}) {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  const snapshot = directoryWithNathanLinks();
  const store = InMemoryAcademicStore.seeded(snapshot);
  const delegations = new InMemoryDelegationStore();
  let now = Date.now();

  const engine = new PolicyEngine({
    information: directoryPolicyInformation(
      store,
      { effectivePolicy: async () => FLOOR },
      { delegations, now: () => new Date(now) },
    ),
    audit: new InMemoryPolicyAuditSink(),
    now: () => new Date(now),
  });
  const approvalStore = new InMemoryToolApprovalStore();
  const bio = snapshot.offerings.find((o) => o.id === BIO)!;
  const term = snapshot.terms.find((t) => t.id === bio.termId)!;

  const runner = new SchoolToolRunner({
    engine,
    approvals: { store: approvalStore },
    overlay: options.overlay,
    ...(options.mandates === undefined ? {} : { mandates: options.mandates }),
    ...(options.audit === undefined ? {} : { audit: options.audit }),
    tools: [
      defineSchoolTool({
        name: "list_bio_roster",
        description: "List Biology P2 enrollments.",
        action: "read",
        inputSchema: z.strictObject({}),
        resource: async () => ({
          resource: {
            kind: "enrollment",
            classification: "course",
            scope: { level: "offering", districtId: bio.districtId, schoolId: bio.schoolId, offeringId: bio.id },
          },
          termState: term.state,
        }),
        handler: async () => ({ count: 2 }),
      }),
      defineSchoolTool({
        name: "update_bio_activity",
        description: "Update an activity in Biology P2.",
        action: "update",
        inputSchema: z.strictObject({ activityId: z.string(), title: z.string() }),
        resource: async ({ activityId }) => ({
          resource: {
            kind: "activity",
            id: activityId,
            classification: "course",
            scope: { level: "offering", districtId: bio.districtId, schoolId: bio.schoolId, offeringId: bio.id },
          },
          termState: term.state,
        }),
        handler: async ({ activityId, title }) => ({ activityId, title }),
      }),
    ],
  });

  const authority = new NathanMcpAuthority({
    resource: RESOURCE,
    nathanOrigin: NATHAN_ORIGIN,
    keys: async () => publicKey,
    directory: async () => snapshot,
    delegations,
    now: () => now,
    requireExplicitDelegation: options.requireExplicitDelegation,
    grantCheck: options.grantMode === "jwt-only" ? "jwt-only" : "binding-or-http",
    ...(options.grantMode === "binding"
      ? {
          binding: {
            mcpGrant: options.grantHandler ?? (async () => ({
              active: true,
              sub: "nathan_prn_nf-morgan-lee",
              clientId: "https://claude.ai/client.json",
              grantId: "gnt_1",
              scopes: ["lms:read", "lms:write"],
              exp: Math.floor(now / 1000) + 300,
            })),
          },
        }
      : {}),
    ...(options.httpFetch ? { fetch: options.httpFetch } : {}),
    ...(options.dpop ? { dpop: { replay: new InMemoryDpopReplayCache() } } : {}),
    ...(options.senderBinding ? { senderBinding: options.senderBinding } : {}),
  });

  const api = createSchoolMcpApi({
    districtId: snapshot.district.id,
    runner,
    tokens: authority,
    allowedOrigins: [],
    resource: {
      origin: SCHOOL_ORIGIN,
      authorizationServers: [authority.authorizationServer],
      scopes: ["lms:read", "lms:write"],
    },
  });

  async function mintNathanToken(overrides: Record<string, unknown> = {}, headerOverrides: Record<string, unknown> = {}) {
    const iat = Math.floor(now / 1000);
    return new SignJWT({
      iss: NATHAN_ISSUER,
      sub: "nathan_prn_nf-morgan-lee",
      aud: RESOURCE,
      iat,
      exp: iat + 300,
      client_id: "https://claude.ai/client.json",
      scope: "lms:read lms:write",
      principal_kind: "agent",
      nathan_grant: "gnt_1",
      ...overrides,
    })
      .setProtectedHeader({ alg: "EdDSA", typ: "at+jwt", kid: "nathan-ed-1", ...headerOverrides })
      .sign(privateKey);
  }

  return {
    authority,
    api,
    delegations,
    mintNathanToken,
    advanceMs: (ms: number) => {
      now += ms;
    },
    getNow: () => now,
  };
}

function mcpCall(token: string, name: string, args: Record<string, unknown> = {}, meta?: Record<string, unknown>) {
  return new Request(RESOURCE, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args, ...(meta ? { _meta: meta } : {}) },
    }),
  });
}

describe("NathanMcpAuthority (NATH-14 / NATH-15 / ADR-0017)", () => {
  it("advertises Nathan /mcp-oauth as authorization_server while verifying tokens from /api/auth", async () => {
    const w = await setupNathanWorld({ grantMode: "jwt-only" });
    expect(w.authority.authorizationServer).toBe(NATHAN_AUTHZ_SERVER);
    expect(w.authority.issuer).toBe(NATHAN_ISSUER);

    const metaRes = await w.api.fetch(new Request(`${SCHOOL_ORIGIN}/.well-known/oauth-protected-resource/mcp`));
    expect(metaRes.status).toBe(200);
    expect(await metaRes.json()).toEqual({
      resource: RESOURCE,
      authorization_servers: [NATHAN_AUTHZ_SERVER],
      scopes_supported: ["lms:read", "lms:write"],
      bearer_methods_supported: ["header"],
    });

    const token = await w.mintNathanToken({ scope: "lms:read" });
    const res = await w.api.fetch(mcpCall(token, "list_bio_roster"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { content: { text: string }[] } };
    expect(JSON.parse(body.result.content[0]!.text)).toMatchObject({ status: "ok", value: { count: 2 } });

    // Read-only lms:read token cannot invoke a write tool (delegation ceiling blocks it).
    const writeRes = await w.api.fetch(mcpCall(token, "update_bio_activity", { activityId: "act_bio_1", title: "Lab 1" }));
    const writeBody = (await writeRes.json()) as { result: { content: { text: string }[] } };
    expect(JSON.parse(writeBody.result.content[0]!.text)).toMatchObject({ status: "error", error: { code: "forbidden" } });
  });

  it("enforces NATH-14/NATH-15 token invariants and never trusts token roles claims", async () => {
    const w = await setupNathanWorld({ grantMode: "jwt-only" });

    // Wrong principal_kind (user instead of agent) is refused with 401.
    const userToken = await w.mintNathanToken({ principal_kind: "user" });
    await expect(w.authority.authenticate(userToken)).rejects.toMatchObject({ code: "unauthenticated" });

    // Lifetime > 300s is refused with 401.
    const longLived = await w.mintNathanToken({ exp: Math.floor(w.getNow() / 1000) + 600 });
    await expect(w.authority.authenticate(longLived)).rejects.toMatchObject({ code: "unauthenticated" });

    // Missing nathan_grant is refused with 401.
    const noGrant = await w.mintNathanToken({ nathan_grant: undefined });
    await expect(w.authority.authenticate(noGrant)).rejects.toMatchObject({ code: "unauthenticated" });

    // Student principal is always refused with 403 even with a forged roles=["district-admin"] claim.
    const studentToken = await w.mintNathanToken({
      sub: "nathan_prn_nf-student-amara",
      roles: ["district-admin", "teacher"],
    });
    await expect(w.authority.authenticate(studentToken)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("accepts a DPoP-bound Nathan token only as DPoP with a fresh proof by its key, and can require one", async () => {
    for (const grantMode of ["jwt-only", "binding"] as const) {
      const w = await setupNathanWorld({ grantMode, dpop: true });
      const key = await dpopKey();
      const bound = await w.mintNathanToken({ cnf: { jkt: key.jkt } });
      const present = async (k: DpopTestKey, token: string, claims: Record<string, unknown> = {}) =>
        ({ scheme: "DPoP" as const, method: "POST", url: RESOURCE, proof: await k.proof(token, { iat: Math.floor(w.getNow() / 1000), ...claims }) });
      const ok = await w.authority.authenticateWithGrant(bound, await present(key, bound));
      expect(ok.grant).toMatchObject({ keyThumbprint: key.jkt });
      // A replayed proof, another key's, another URL's, or one over another token is refused.
      const replay = await present(key, bound);
      await w.authority.authenticateWithGrant(bound, replay);
      await expect(w.authority.authenticateWithGrant(bound, replay)).rejects.toMatchObject({ code: "unauthenticated" });
      await expect(w.authority.authenticateWithGrant(bound, await present(await dpopKey(), bound))).rejects.toMatchObject({ code: "unauthenticated" });
      await expect(w.authority.authenticateWithGrant(bound, await present(key, bound, { htu: "https://other.example/mcp" }))).rejects.toMatchObject({ code: "unauthenticated" });
      await expect(w.authority.authenticateWithGrant(bound, await present(key, "another-token"))).rejects.toMatchObject({ code: "unauthenticated" });
      // A bound token as Bearer, or with no proof, is refused; an unbound one as DPoP too.
      await expect(w.authority.authenticateWithGrant(bound, { scheme: "Bearer", method: "POST", url: RESOURCE })).rejects.toMatchObject({ code: "unauthenticated" });
      await expect(w.authority.authenticateWithGrant(bound, { scheme: "DPoP", method: "POST", url: RESOURCE })).rejects.toMatchObject({ code: "unauthenticated" });
      const unbound = await w.mintNathanToken();
      await expect(w.authority.authenticateWithGrant(unbound, await present(key, unbound))).rejects.toMatchObject({ code: "unauthenticated" });
      // Bearer tokens still work unless DPoP is required.
      expect((await w.authority.authenticateWithGrant(unbound)).principal.principalId).toBe("prn_nf-morgan-lee");
    }
    const required = await setupNathanWorld({ grantMode: "jwt-only", dpop: true, senderBinding: "dpop" });
    await expect(required.authority.authenticate(await required.mintNathanToken())).rejects.toMatchObject({ code: "unauthenticated" });
    // Without a replay cache a bound token is refused, and DPoP cannot be required.
    const none = await setupNathanWorld({ grantMode: "jwt-only" });
    const key = await dpopKey();
    const bound = await none.mintNathanToken({ cnf: { jkt: key.jkt } });
    await expect(none.authority.authenticateWithGrant(bound, { scheme: "DPoP", method: "POST", url: RESOURCE, proof: await key.proof(bound) })).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(setupNathanWorld({ senderBinding: "dpop" })).rejects.toThrow();
  });

  it("checks live revocation via Nathan binding and HTTP /mcp-oauth/grant, caches <= 30s, and maps outages to HTTP 503", async () => {
    let calls = 0;
    let active = true;
    let failOutage = false;

    const w = await setupNathanWorld({
      grantMode: "http",
      httpFetch: (async (url: string | URL | Request, init?: RequestInit) => {
        calls++;
        expect(String(url)).toBe(`${NATHAN_ORIGIN}/mcp-oauth/grant`);
        expect(init?.redirect).toBe("manual");
        if (failOutage) return new Response("service down", { status: 503 });
        return new Response(
          JSON.stringify({
            active,
            sub: "nathan_prn_nf-morgan-lee",
            clientId: "https://claude.ai/client.json",
            grantId: "gnt_1",
            scopes: ["lms:read"],
            exp: Math.floor(w.getNow() / 1000) + 300,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });

    const token = await w.mintNathanToken({ scope: "lms:read" });
    await w.authority.authenticate(token);
    await w.authority.authenticate(token);
    expect(calls).toBe(1); // cached within 30s

    // After 31s, re-checks Nathan and observes revocation -> 401.
    w.advanceMs(31_000);
    active = false;
    await expect(w.authority.authenticate(token)).rejects.toMatchObject({ code: "unauthenticated" });
    expect(calls).toBe(2);

    // Unreachable Nathan -> EducateOsError("unavailable") -> HTTP 503 with Retry-After: 5.
    w.advanceMs(31_000);
    failOutage = true;
    const token2 = await w.mintNathanToken({ nathan_grant: "gnt_2", scope: "lms:read" });
    await expect(w.authority.authenticate(token2)).rejects.toBeInstanceOf(EducateOsError);
    const res503 = await w.api.fetch(mcpCall(token2, "list_bio_roster"));
    expect(res503.status).toBe(503);
    expect(res503.headers.get("retry-after")).toBe("5");
    expect(await res503.json()).toEqual({ error: "temporarily_unavailable" });
  });

  it("intersects explicit IF-06 delegations with Nathan scopes and forwards _meta['attest.presentations'] on retry", async () => {
    const seenPresentations: unknown[] = [];
    const overlay: ExternalPolicyOverlay = {
      async evaluate(input) {
        if (!input.attestPresentations?.length) {
          return {
            outcome: "challenge",
            reason: "attest_presentation_required",
            decisionId: "dec_mcp_1",
            attest: {
              requests: [
                {
                  requestId: "req_mcp_1",
                  request: "jws_request",
                  verifier: "https://verifier.northfield.example",
                  requirement: { id: "educator-v1", digest: "b".repeat(64) },
                  credentialSubject: "did:web:northfield.example:morgan",
                  expiresAt: Date.now() + 60_000,
                },
              ],
            },
          };
        }
        seenPresentations.push(input.attestPresentations);
        return { outcome: "allow", decisionId: "dec_mcp_2" };
      },
    };

    const w = await setupNathanWorld({ grantMode: "jwt-only", requireExplicitDelegation: true, overlay });
    const nowIso = new Date(w.getNow()).toISOString();
    const expIso = new Date(w.getNow() + 3_600_000).toISOString();
    const explicit: Delegation = {
      id: DelegationId.parse("dlg_explicit-1"),
      districtId: DistrictId.parse("dst_northfield"),
      grantorPrincipalId: PrincipalId.parse("prn_nf-morgan-lee"),
      client: { issuer: NATHAN_ISSUER, clientId: "https://claude.ai/client.json" },
      ceiling: {
        scope: {
          level: "offering",
          districtId: DistrictId.parse("dst_northfield"),
          schoolId: "sch_nf-high" as never,
          offeringId: BIO as never,
        },
        actions: ["read", "list", "invoke-tool"],
        kinds: ["enrollment", "activity"],
        classifications: ["course"],
      },
      issuedAt: nowIso,
      expiresAt: expIso,
    };
    await w.delegations.put(explicit);

    const token = await w.mintNathanToken({ scope: "lms:read lms:write" });

    // Explicit delegation is read-only, so even with lms:write scope, write is blocked by intersection.
    const writeRes = await w.api.fetch(mcpCall(token, "update_bio_activity", { activityId: "act_bio_1", title: "Lab 1" }));
    const writePayload = JSON.parse(((await writeRes.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text);
    expect(writePayload).toMatchObject({ status: "error", error: { code: "forbidden" } });

    // Read triggers Gatekeeper Attest challenge first...
    const chalRes = await w.api.fetch(mcpCall(token, "list_bio_roster"));
    const chalPayload = JSON.parse(((await chalRes.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text);
    expect(chalPayload).toMatchObject({ status: "challenge", reason: "attest_presentation_required", decisionId: "dec_mcp_1" });

    // ...and succeeds when retried with `_meta["attest.presentations"]`.
    const retryRes = await w.api.fetch(
      mcpCall(token, "list_bio_roster", {}, {
        "attest.presentations": [{ requestId: "req_mcp_1", result: "signed.attest.result" }],
      }),
    );
    const retryPayload = JSON.parse(((await retryRes.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text);
    expect(retryPayload).toMatchObject({ status: "ok", value: { count: 2 } });
    expect(seenPresentations).toEqual([[{ requestId: "req_mcp_1", result: "signed.attest.result" }]]);
  });
});

describe("Attest agent mandate chains on /mcp tool calls (ADR-0017)", () => {
  const CLIENT = "https://claude.ai/client.json";
  const MANDATE_ISSUER = "https://consent.northfield.example";

  async function mandateWorld(options: { require?: boolean } = {}) {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const privateJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as AttestJwk;
    const publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as AttestJwk;
    const agent = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const agentThumbprint = await attestKeyThumbprint((await crypto.subtle.exportKey("jwk", agent.publicKey)) as AttestJwk);
    const audit = new InMemoryPolicyAuditSink();
    const mandates = new AttestMandateGate({
      audience: RESOURCE,
      ...(options.require === undefined ? {} : { require: options.require }),
      ports: staticMandateTrust({ trustedIssuers: [{ issuer: MANDATE_ISSUER, kid: "consent-1", jwk: publicJwk }] }),
      requiredScopes: (effect) => [effect === "read" ? "lms:read" : effect === "draft" ? "lms:draft" : "lms:write"],
    });
    const w = await setupNathanWorld({ grantMode: "jwt-only", mandates, audit });
    const now = Date.now();
    const mandate = (overrides: Partial<AgentMandate> = {}): AgentMandate => ({
      schema: ATTEST_MANDATE_SCHEMA,
      id: "mnd_morgan-1",
      issuer: MANDATE_ISSUER,
      subject: "prn_nf-morgan-lee",
      tenant: "dst_northfield",
      delegate: { clientId: CLIENT, keyThumbprint: agentThumbprint },
      audience: RESOURCE,
      actions: [`${ATTEST_MANDATE_ACTION_PREFIX}list_bio_roster`],
      constraints: { resources: [`offering:${BIO}`], purposes: [ATTEST_MANDATE_PURPOSE], terms: { effect: { oneOf: ["read", "write"] } } },
      issuedAt: now - 60_000,
      validFrom: now - 60_000,
      validUntil: now + 600_000,
      statusRef: "status:morgan-1",
      mayDelegate: false,
      maxDelegationDepth: 0,
      ...overrides,
    });
    const sign = (doc: AgentMandate, key: AttestJwk = privateJwk) => signAttestDocument(doc, "consent-1", key);
    const call = async (token: string, name: string, args: Record<string, unknown>, chain?: unknown) => {
      const res = await w.api.fetch(mcpCall(token, name, args, chain === undefined ? undefined : { [ATTEST_MANDATES_META_KEY]: chain }));
      expect(res.status).toBe(200);
      return JSON.parse(((await res.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text) as Record<string, unknown>;
    };
    return { w, mandate, sign, call, audit };
  }

  const refused = (code: string) => ({ status: "error", error: { code: "forbidden", message: expect.stringContaining(`(${code})`) } });

  it("allows a call inside a valid chain bound to the Nathan client", async () => {
    const m = await mandateWorld();
    const token = await m.w.mintNathanToken({ scope: "lms:read lms:write" });
    expect(await m.call(token, "list_bio_roster", {}, [await m.sign(m.mandate())])).toMatchObject({ status: "ok", value: { count: 2 } });
  });

  it("refuses a tool the chain does not name, and audits the concrete reason without the JWS", async () => {
    const m = await mandateWorld();
    const token = await m.w.mintNathanToken({ scope: "lms:read lms:write" });
    const chain = [await m.sign(m.mandate())];
    expect(await m.call(token, "update_bio_activity", { activityId: "act_bio_1", title: "Lab 1" }, chain)).toMatchObject(refused("mandate_scope_denied"));
    expect(m.audit.events).toMatchObject([{ effect: "deny", ruleId: "attest-mandate.mandate-scope-denied", channel: "mcp-tool" }]);
    expect(JSON.stringify(m.audit.events)).not.toContain(chain[0]!.slice(0, 40));
  });

  it("refuses when the Nathan token lacks the scope the call needs (OAuth ∩ mandate)", async () => {
    const m = await mandateWorld();
    // lms:write lets Nathan's bridged delegation read, but a mandated read needs lms:read itself.
    const token = await m.w.mintNathanToken({ scope: "lms:write" });
    expect(await m.call(token, "list_bio_roster", {}, [await m.sign(m.mandate())])).toMatchObject(refused("oauth_scope_denied"));
  });

  it("refuses an expired chain", async () => {
    const m = await mandateWorld();
    const token = await m.w.mintNathanToken({ scope: "lms:read lms:write" });
    const past = Date.now() - 3_600_000;
    const expired = m.mandate({ issuedAt: past, validFrom: past, validUntil: past + 60_000 });
    expect(await m.call(token, "list_bio_roster", {}, [await m.sign(expired)])).toMatchObject(refused("document_expired"));
  });

  it("with require: true, refuses a call without a chain", async () => {
    const m = await mandateWorld({ require: true });
    const token = await m.w.mintNathanToken({ scope: "lms:read lms:write" });
    expect(await m.call(token, "list_bio_roster", {})).toMatchObject(refused("mandate_required"));
  });

  it("refuses a chain from an untrusted root, and never ignores a malformed one", async () => {
    const m = await mandateWorld();
    const token = await m.w.mintNathanToken({ scope: "lms:read lms:write" });
    const stranger = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const strangerJwk = (await crypto.subtle.exportKey("jwk", stranger.privateKey)) as AttestJwk;
    expect(await m.call(token, "list_bio_roster", {}, [await m.sign(m.mandate(), strangerJwk)])).toMatchObject(refused("invalid_signature"));
    expect(await m.call(token, "list_bio_roster", {}, [await m.sign(m.mandate({ issuer: "https://evil.example" }), strangerJwk)]))
      .toMatchObject(refused("issuer_key_unavailable"));
    expect(await m.call(token, "list_bio_roster", {}, "not-a-chain")).toMatchObject(refused("invalid_mandate_chain"));
  });
});
