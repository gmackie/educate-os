import { describe, expect, it } from "vitest";

import {
  createGatekeeperToolPolicy,
  readToolPolicy,
  toolActionKey,
  toolResourceId,
  USER_ASSERTION_HEADER,
  type ToolPolicyRequest,
} from "../src/pdp.js";

const ORIGIN = "https://gatekeeper.example.com";
const READ: ToolPolicyRequest = {
  toolName: "jira_search",
  endpoint: "https://mcp.example.com/mcp?tenant=secret#frag",
  classification: "read",
};

type Sent = { url: string; init: RequestInit };

function pdp(reply: () => Response | Promise<Response>, sent: Sent[] = []) {
  return (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return Promise.resolve(reply());
  };
}

const json = (body: unknown, status = 200) => () => Response.json(body, { status });

function policy(reply: () => Response | Promise<Response>, sent: Sent[] = [],
  extra: Partial<Parameters<typeof createGatekeeperToolPolicy>[0]> = {}) {
  return createGatekeeperToolPolicy({
    origin: ORIGIN, tenant: "district-1", token: "pep-token", fetch: pdp(reply, sent), ...extra,
  });
}

describe("tenant-authorize protocol", () => {
  it("sends the canonical action, endpoint and classification, never arguments or query", async () => {
    const sent: Sent[] = [];
    await policy(json({ outcome: "allow", reason: "ok", obligations: [] }), sent).evaluate(READ);

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(`${ORIGIN}/api/tenants/district-1/authorize`);
    expect(sent[0].init.redirect).toBe("manual");
    expect((sent[0].init.headers as Record<string, string>).authorization).toBe("Bearer pep-token");
    expect(JSON.parse(sent[0].init.body as string)).toEqual({
      action: "workshop.mcp.jira_search",
      resourceId: "mcp:mcp.example.com/mcp",
      purpose: "mcp.tool.read",
    });
  });

  it("maps each outcome, narrowing only", async () => {
    await expect(policy(json({ outcome: "allow", decisionId: "d1" })).evaluate(READ))
      .resolves.toEqual({ outcome: "allow", decisionId: "d1" });
    await expect(policy(json({ outcome: "deny", reason: "not_in_role" })).evaluate(READ))
      .resolves.toEqual({ outcome: "deny", reason: "not_in_role" });
    await expect(policy(json({ outcome: "challenge", reason: "approval_required" })).evaluate(READ))
      .resolves.toMatchObject({ outcome: "require-approval" });
    // Challenges the connector has no channel to answer refuse.
    for (const reason of ["mfa_required", "attest_presentation_required"]) {
      await expect(policy(json({ outcome: "challenge", reason })).evaluate(READ))
        .resolves.toMatchObject({ outcome: "indeterminate" });
    }
    await expect(policy(json({ outcome: "indeterminate", reason: "pip_down" })).evaluate(READ))
      .resolves.toMatchObject({ outcome: "indeterminate", reason: "pip_down" });
    await expect(policy(json({ outcome: "permit" })).evaluate(READ))
      .resolves.toMatchObject({ outcome: "indeterminate" });
  });

  it("does not act on an allow carrying an obligation it cannot fulfil", async () => {
    await expect(policy(json({ outcome: "allow", obligations: ["durableAudit"] })).evaluate(READ))
      .resolves.toMatchObject({ outcome: "allow" });
    await expect(policy(json({ outcome: "allow", obligations: ["consumeApproval"] })).evaluate(READ))
      .resolves.toMatchObject({ outcome: "indeterminate" });
  });

  it("fails closed on outage, error status, redirect and malformed reply", async () => {
    const cases: Array<() => Response | Promise<Response>> = [
      () => Promise.reject(new Error("connect ECONNREFUSED")),
      json({ error: "authorization_unavailable" }, 503),
      json({ error: "invalid_credentials" }, 401),
      () => new Response(null, { status: 302, headers: { location: "https://evil.example" } }),
      () => new Response("not json"),
      json([{ outcome: "allow" }]),
      () => new Response(`{"outcome":"allow","pad":"${"x".repeat(70 * 1024)}"}`),
    ];
    for (const reply of cases) {
      await expect(policy(reply).evaluate(READ)).resolves.toMatchObject({ outcome: "indeterminate" });
    }
  });

  it("refuses a tool whose name cannot form a Gatekeeper action key, without asking", async () => {
    const sent: Sent[] = [];
    await expect(policy(json({ outcome: "allow" }), sent)
      .evaluate({ ...READ, toolName: "has space" }))
      .resolves.toMatchObject({ outcome: "indeterminate" });
    expect(sent).toHaveLength(0);
    expect(toolActionKey("a/b")).toBeUndefined();
    expect(toolResourceId("not a url")).toBeUndefined();
  });

  it("refuses every call under an invalid configuration", async () => {
    for (const extra of [{ origin: "http://gatekeeper.example.com" }, { origin: `${ORIGIN}/path` },
      { tenant: "Bad Tenant" }, { token: "" }, { protocol: "authzen" as const }]) {
      const sent: Sent[] = [];
      await expect(policy(json({ outcome: "allow" }), sent, extra).evaluate(READ))
        .resolves.toMatchObject({ outcome: "indeterminate", reason: "pdp_misconfigured" });
      expect(sent).toHaveLength(0);
    }
  });
});

describe("AuthZEN protocol", () => {
  it("asks about the configured service subject and maps the boolean", async () => {
    const sent: Sent[] = [];
    const authzen = (decision: unknown) => policy(json({ decision }), sent,
      { protocol: "authzen", authzenSubject: "workshop-pep" });

    await expect(authzen(true).evaluate(READ)).resolves.toEqual({ outcome: "allow" });
    await expect(authzen(false).evaluate(READ)).resolves.toMatchObject({ outcome: "deny" });
    await expect(authzen("yes").evaluate(READ)).resolves.toMatchObject({ outcome: "indeterminate" });
    expect(sent[0].url).toBe(`${ORIGIN}/api/access/v1/evaluation`);
    expect(JSON.parse(sent[0].init.body as string)).toEqual({
      subject: { type: "service", id: "workshop-pep" },
      action: { name: "workshop.mcp.jira_search" },
      resource: { type: "mcp-server", id: "mcp:mcp.example.com/mcp" },
      context: { purpose: "mcp.tool.read" },
    });
  });
});

describe("readToolPolicy", () => {
  it("is absent when nothing is configured", () => {
    expect(readToolPolicy({})).toBeUndefined();
    expect(readToolPolicy({ MCP_PDP_ORIGIN: "  " })).toBeUndefined();
  });

  it("refuses every call under a partial configuration rather than skipping the check", async () => {
    for (const env of [{ MCP_PDP_ORIGIN: ORIGIN }, { MCP_PDP_TOKEN: "t" },
      { MCP_PDP_ORIGIN: ORIGIN, MCP_PDP_TENANT: "d", MCP_PDP_TOKEN: "t", MCP_PDP_PROTOCOL: "xacml" }]) {
      const configured = readToolPolicy(env);
      expect(configured).toBeDefined();
      await expect(configured!.evaluate(READ)).resolves.toMatchObject({ outcome: "indeterminate" });
    }
  });

  it("routes through the service binding when one is configured", async () => {
    const sent: string[] = [];
    const configured = readToolPolicy({
      MCP_PDP_ORIGIN: ORIGIN,
      MCP_PDP_TENANT: "district-1",
      MCP_PDP_TOKEN: "pep-token",
      MCP_PDP: {
        fetch: async (url: string) => {
          sent.push(url);
          return Response.json({ outcome: "allow" });
        },
      } as unknown as Fetcher,
    });
    await expect(configured!.evaluate(READ)).resolves.toMatchObject({ outcome: "allow" });
    expect(sent).toEqual([`${ORIGIN}/api/tenants/district-1/authorize`]);
  });
});

describe("user assertion", () => {
  const b64 = (value: object) => btoa(JSON.stringify(value))
    .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  const USER = "a".repeat(64);
  const ASSERTION = `${b64({ alg: "ES256" })}.${b64({ sub: USER, aud: "mcp" })}.c2lnbmF0dXJl`;
  const headersOf = (sent: Sent) => sent.init.headers as Record<string, string>;

  it("travels beside the PEP credential, leaving the decision body unchanged", async () => {
    const sent: Sent[] = [];
    await policy(json({ outcome: "allow" }), sent).evaluate({ ...READ, userAssertion: ASSERTION });
    expect(headersOf(sent[0]).authorization).toBe("Bearer pep-token");
    expect(headersOf(sent[0])[USER_ASSERTION_HEADER]).toBe(ASSERTION);
    // Gatekeeper's decision body accepts no subject; identity comes from verified credentials.
    expect(JSON.parse(sent[0].init.body as string)).toEqual({
      action: "workshop.mcp.jira_search",
      resourceId: "mcp:mcp.example.com/mcp",
      purpose: "mcp.tool.read",
    });
  });

  it("names the AuthZEN subject", async () => {
    const sent: Sent[] = [];
    await policy(json({ decision: true }), sent, { protocol: "authzen", authzenSubject: "workshop-pep" })
      .evaluate({ ...READ, userAssertion: ASSERTION });
    expect(JSON.parse(sent[0].init.body as string).subject).toEqual({ type: "user", id: USER });
    expect(headersOf(sent[0])[USER_ASSERTION_HEADER]).toBe(ASSERTION);
  });

  it("is not sent when absent", async () => {
    const sent: Sent[] = [];
    await policy(json({ outcome: "allow" }), sent).evaluate(READ);
    expect(headersOf(sent[0])).not.toHaveProperty(USER_ASSERTION_HEADER);
  });

  it("refuses the call, asking nothing, when malformed", async () => {
    for (const userAssertion of ["", "not-a-jws", `${b64({})}.${b64({ sub: "" })}.x`,
      `${b64({})}.${b64({ aud: "mcp" })}.x`, `${b64({})}.!!.x`, `${b64({})}.${b64({ sub: "a b" })}.x`]) {
      const sent: Sent[] = [];
      await expect(policy(json({ outcome: "allow" }), sent).evaluate({ ...READ, userAssertion }))
        .resolves.toEqual({ outcome: "indeterminate", reason: "user_assertion_malformed" });
      expect(sent).toHaveLength(0);
    }
  });
});
