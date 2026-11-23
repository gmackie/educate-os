import { describe, expect, it, vi } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { McpFacetBase } from "../src/facet.js";
import { McpSessionBase } from "../src/session.js";
import { USER_ASSERTION_HEADER } from "../src/pdp.js";
import { classifyTool, type ServerTrust } from "../src/tools.js";
import type { McpClient, McpTool } from "../src/client.js";
import type { ToolScope } from "../src/scope.js";
import type { ScopedCatalog } from "../src/catalog.js";
import type { ConnectionAccount } from "../src/connection.js";
import type { ResourceDescription } from "@gadgets/workshop-shared/gatekeeper";

const log = {
  debug() {}, info() {}, error() {},
  warnings: [] as string[],
  warn(message: string) { this.warnings.push(message); },
  with() { return this; },
};

class TestSession extends McpSessionBase {}

class TestFacet extends McpFacetBase<object, {
  endpoint: string;
  scope: ToolScope;
}, TestSession> {
  catalogResult: Promise<ScopedCatalog> = Promise.resolve({
    isPortal: false,
    truncated: false,
    tools: [
      classifyTool({ name: "list_issues", annotations: { readOnlyHint: true } } as never, "byo"),
    ],
  });
  catalogReads = 0;
  remoteTools: McpTool[] = [];
  remoteCalls = 0;
  beforeCatalogRead: (() => Promise<void>) | undefined;

  protected get log() { return log; }
  protected get trust(): ServerTrust { return "byo"; }
  protected get sessionClass() { return TestSession; }
  protected get actionScopeTag() { return "test"; }
  protected get observerName() { return "the test server"; }
  protected account(): ConnectionAccount { throw new Error("not used"); }
  get observationSubresources() { return undefined; }
  describe(): Promise<ResourceDescription> { throw new Error("not used"); }
  getTypeScriptTypes(): Promise<string> { throw new Error("not used"); }
  get serverName() { return "Test"; }
  protected override async catalog() {
    this.catalogReads++;
    await this.beforeCatalogRead?.();
    return this.catalogResult;
  }
  override async call<T>(
    fn: (client: McpClient) => Promise<T>,
  ): Promise<T> {
    this.remoteCalls++;
    const client = {
      callTool: async () => ({ content: [{ type: "text", text: "sent" }] }),
      findTool: async (name: string) => this.remoteTools.find(tool => tool.name === name),
      listTools: async (
        _maxTools: number,
        include: (tool: McpTool) => boolean,
      ) => ({ tools: this.remoteTools.filter(include), truncated: false }),
      listMatchingToolSummaries: async (
        maxTools: number,
        include: (tool: McpTool) => boolean,
      ) => this.remoteTools.filter(include).slice(0, maxTools),
    } as unknown as McpClient;
    return fn(client);
  }
  runDiscoveryTest<T>(operation: () => Promise<T>): Promise<T> {
    return this.runDiscovery(operation);
  }
}

function facet(scope: ToolScope = {}) {
  const ctx = {
    props: { endpoint: "https://example.com/mcp", scope },
    storage: { kv: {} },
  };
  return new TestFacet(ctx as never, {});
}

const queue = {
  dup() { return this; },
  authorizeObservation() {},
};

it("builds tool methods and falls back to the plain session when catalog loading fails", async () => {
  const subject = facet();
  const dynamic = await subject.startSession(queue as never);
  expect("listIssues" in dynamic).toBe(true);

  subject.catalogResult = Promise.reject(new Error("offline"));
  const fallback = await subject.startSession(queue as never);
  expect("listIssues" in fallback).toBe(false);
  expect(log.warnings).toContain("starting session without per-tool methods");
});

it("keeps facets owner-only using the connector's resource label", async () => {
  await expect(facet().addObserver("observer", {} as never))
    .rejects.toThrow(/test server.*only be opened by its owner/s);
});

it("discovers and resolves tools beyond the initially described catalog", async () => {
  const subject = facet();
  subject.catalogResult = Promise.resolve({ tools: [], isPortal: false, truncated: true });
  subject.remoteTools = [
    { name: "search_issues", description: "Search issues", annotations: { readOnlyHint: true } },
    { name: "create_issue", description: "Create an issue" },
  ];

  await expect(subject.searchTools("search")).resolves.toMatchObject([{
    tool: { name: "search_issues" }, mode: "read",
  }]);
  await expect(subject.findTool("create_issue")).resolves.toMatchObject({
    tool: { name: "create_issue" }, mode: "action",
  });
});

it("answers searches from a complete catalog without rescanning the endpoint", async () => {
  const subject = facet();
  subject.remoteTools = [{ name: "search_issues", description: "Remote copy" }];

  await expect(subject.searchTools("issues")).resolves.toMatchObject([{
    tool: { name: "list_issues" }, mode: "read",
  }]);
  expect(subject.remoteCalls).toBe(0);
});

it("does not hydrate a new portal-native tool past a complete non-portal catalog", async () => {
  const subject = facet();
  subject.remoteTools = [{ name: "portal_toggle_servers" }];

  await expect(subject.findTool("portal_toggle_servers")).resolves.toBeUndefined();
  expect(subject.remoteCalls).toBe(0);
});

it("rejects a name outside the grant before loading the catalog or calling the endpoint", async () => {
  const subject = facet({ tools: ["allowed"] });
  subject.catalogResult = Promise.resolve({ tools: [], isPortal: false, truncated: false });

  await expect(subject.findTool("forbidden")).resolves.toBeUndefined();
  expect(subject.catalogReads).toBe(0);
  expect(subject.remoteCalls).toBe(0);
});

it("does not hydrate portal-native tools from a portal's incomplete catalog", async () => {
  const subject = facet();
  subject.catalogResult = Promise.resolve({ tools: [], isPortal: true, truncated: true });
  subject.remoteTools = [{ name: "portal_toggle_servers" }];

  await expect(subject.findTool("portal_toggle_servers")).resolves.toBeUndefined();
  expect(subject.remoteCalls).toBe(0);
});

it("bounds concurrent discovery work across distinct requests", async () => {
  const subject = facet();
  let active = 0;
  let maxActive = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const calls = Array.from({ length: 12 }, () => subject.runDiscoveryTest(async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    await gate;
    active--;
  }));

  await vi.waitFor(() => expect(active).toBe(4));
  expect(maxActive).toBe(4);
  release();
  await Promise.all(calls);
  expect(maxActive).toBe(4);
});

it("bounds concurrent catalog reads", async () => {
  const subject = facet();
  let active = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  subject.beforeCatalogRead = async () => {
    active++;
    await gate;
    active--;
  };

  const searches = Array.from({ length: 12 }, () => subject.searchTools("issues"));

  await vi.waitFor(() => expect(active).toBeGreaterThan(0));
  expect(active).toBe(4);
  release();
  await Promise.all(searches);
});

describe("outbound policy at apply time", () => {
  function sqlStorage() {
    const db = new DatabaseSync(":memory:");
    return {
      exec<T>(query: string, ...bindings: SQLInputValue[]) {
        const rows = bindings.length > 0
          ? db.prepare(query).all(...bindings)
          : /^\s*(?:SELECT|PRAGMA|INSERT.*RETURNING)/is.test(query)
            ? db.prepare(query).all()
            : (db.exec(query), []);
        return {
          toArray: () => rows as T[],
          one: () => rows[0] as T,
        };
      },
    };
  }

  function facetWith(env: object) {
    const ctx = {
      props: { endpoint: "https://example.com/mcp", scope: {} },
      storage: { kv: {}, sql: sqlStorage() },
    };
    return new TestFacet(ctx as never, env);
  }

  // A facet whose deployment configures the policy, answering with whatever `outcomes` holds next.
  function governed(outcomes: object[]) {
    const asked: unknown[] = [];
    const subject = facetWith({
      MCP_PDP_ORIGIN: "https://gatekeeper.example.com",
      MCP_PDP_TENANT: "district-1",
      MCP_PDP_TOKEN: "pep-token",
      MCP_PDP: {
        fetch: async (_url: string, init: RequestInit) => {
          asked.push(JSON.parse(init.body as string));
          return Response.json(outcomes.shift());
        },
      },
    });
    return { subject, asked };
  }

  const write = { classification: "write", autoApprovable: false } as const;

  it("asks again before sending an approved call, and sends it when still allowed", async () => {
    const { subject, asked } = governed([{ outcome: "allow" }]);
    const staged = subject.stageAction("create_issue", { title: "x" }, write);

    await subject.applyAction(staged.id);

    expect(subject.remoteCalls).toBe(1);
    expect(subject.lookupAction(staged.id)?.state).toBe("applied");
    expect(asked).toEqual([{
      action: "workshop.mcp.create_issue",
      resourceId: "mcp:example.com/mcp",
      purpose: "mcp.tool.write",
    }]);
  });

  it("does not send an approved call the policy has since denied or cannot answer", async () => {
    for (const outcome of [{ outcome: "deny", reason: "revoked" }, { outcome: "indeterminate" }]) {
      const { subject } = governed([outcome]);
      const staged = subject.stageAction("create_issue", {}, write);

      await expect(subject.applyAction(staged.id)).rejects.toThrow(/Nothing was sent/);
      expect(subject.remoteCalls).toBe(0);
      // Nothing reached the server, so the record stays retryable rather than outcome-unknown.
      expect(subject.lookupAction(staged.id)).toMatchObject({ state: "failed", retryable: true });
    }
  });

  it("accepts a person's approval for require-approval, but not an auto-approval", async () => {
    const approval = { outcome: "challenge", reason: "approval_required" };
    const manual = governed([approval]);
    const byPerson = manual.subject.stageAction("create_issue", {}, write);
    await manual.subject.applyAction(byPerson.id);
    expect(manual.subject.remoteCalls).toBe(1);

    const auto = governed([approval]);
    const autoApproved = auto.subject.stageAction(
      "create_issue", {}, { classification: "write", autoApprovable: true });
    await expect(auto.subject.applyAction(autoApproved.id)).rejects.toThrow(/requires a person/);
    expect(auto.subject.remoteCalls).toBe(0);
  });

  it("sends the assertion the Workshop handed applyAction", async () => {
    const headers: Array<Record<string, string>> = [];
    const subject = facetWith({
      MCP_PDP_ORIGIN: "https://gatekeeper.example.com",
      MCP_PDP_TENANT: "district-1",
      MCP_PDP_TOKEN: "pep-token",
      MCP_PDP: {
        fetch: async (_url: string, init: RequestInit) => {
          headers.push(init.headers as Record<string, string>);
          return Response.json({ outcome: "allow" });
        },
      },
    });
    const assertion = `e30.${btoa(JSON.stringify({ sub: "u1" })).replaceAll("=", "")}.c2ln`;
    const staged = subject.stageAction("create_issue", {}, write);
    await subject.applyAction(staged.id, undefined, assertion);
    expect(headers[0]).toMatchObject({
      authorization: "Bearer pep-token", [USER_ASSERTION_HEADER]: assertion });

    const unnamed = subject.stageAction("create_issue", {}, write);
    await subject.applyAction(unnamed.id);
    expect(headers[1]).not.toHaveProperty(USER_ASSERTION_HEADER);
  });

  it("refuses a call when the Workshop fails to give an assertion, and asks for none unconfigured",
    async () => {
      const { subject, asked } = governed([{ outcome: "allow" }]);
      await expect(subject.authorizeToolCall("create_issue", "write", async () => {
        throw new Error("no");
      })).resolves.toEqual({ outcome: "indeterminate", reason: "user_assertion_unavailable" });
      expect(asked).toHaveLength(0);

      let fetched = false;
      await expect(facetWith({}).authorizeToolCall("create_issue", "write", async () => {
        fetched = true;
        return "x";
      })).resolves.toEqual({ outcome: "allow" });
      expect(fetched).toBe(false);
    });

  it("applies without asking anything when no policy is configured", async () => {
    const subject = facetWith({});
    const staged = subject.stageAction(
      "create_issue", {}, { classification: "write", autoApprovable: true });
    await subject.applyAction(staged.id);
    expect(subject.remoteCalls).toBe(1);
    expect(subject.lookupAction(staged.id)?.state).toBe("applied");
  });
});
