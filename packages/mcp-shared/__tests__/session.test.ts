import { describe, expect, it } from "vitest";

import { McpSessionBase, type McpSessionHost, type StoredAction } from "../src/session.js";
import { MAX_TOOL_NAME_CHARS } from "../src/client.js";
import { classifyTool } from "../src/tools.js";

const allow = async () => ({ outcome: "allow" as const });

it("reports an execution failure distinctly from a rejected approval", async () => {
  const failed: StoredAction = {
    id: 1,
    toolName: "send",
    args: {},
    state: "failed",
    submittedAt: 0,
    retryable: false,
    error: "The outcome is unknown.",
  };
  const host = {
    serverName: "Example",
    endpoint: "https://mcp.example.com",
    scope: {},
    lookupAction: () => failed,
  } as unknown as McpSessionHost;
  const session = new McpSessionBase(host, {} as never);

  await expect(session.getActionResult(1)).resolves.toEqual({
    status: "failed",
    message: "The outcome is unknown.",
  });
});

it("tells an agent to return a pending action so its approval can appear in chat", async () => {
  const entry = classifyTool({ name: "jira_create_issue" }, "byo");
  const staged: StoredAction = {
    id: 7,
    toolName: entry.tool.name,
    args: {},
    state: "pending",
    submittedAt: 0,
  };
  const host = {
    serverName: "Jira",
    endpoint: "https://mcp.example.com",
    scope: { serverId: "jira" },
    findTool: async () => entry,
    authorizeToolCall: allow,
    stageAction: () => staged,
    discardStagedAction() {},
    actionKindFor: () => ({ tag: "jira:create", label: "Create issue" }),
  } as unknown as McpSessionHost;
  const session = new McpSessionBase(host, { submitAction() {} } as never);

  const result = await session.callTool(entry.tool.name);

  expect(result).toMatchObject({ status: "pending", actionId: staged.id });
  if (result.status !== "pending") throw new Error("Expected a pending action.");
  expect(result.message).toContain("return from this executeCode call");
  expect(result.message).not.toMatch(/poll/i);
});

it("searches progressively discovered tools and records the catalog read", async () => {
  const found = classifyTool({
    name: "jira_search_issues",
    description: "Search Jira issues",
    annotations: { readOnlyHint: true },
  }, "byo");
  const observations: unknown[] = [];
  const host = {
    serverName: "Jira",
    endpoint: "https://mcp.example.com",
    scope: { serverId: "jira" },
    searchTools: async () => [found],
  } as unknown as McpSessionHost;
  const queue = {
    authorizeObservation: (description: unknown) => { observations.push(description); },
  };
  const session = new McpSessionBase(host, queue as never);

  await expect(session.listTools({ search: "issues" })).resolves.toEqual([{
    name: "jira_search_issues",
    description: "Search Jira issues",
    mode: "read",
    classifiedBy: "server-annotation",
    inputSchema: undefined,
    title: undefined,
  }]);
  expect(observations).toHaveLength(1);
});

it("calls a tool resolved beyond the initial generated catalog", async () => {
  const expanded = classifyTool({
    name: "jira_search_issues",
    annotations: { readOnlyHint: true },
  }, "byo");
  const host = {
    serverName: "Jira",
    endpoint: "https://mcp.example.com",
    scope: { serverId: "jira" },
    tools: async () => [],
    findTool: async () => expanded,
    authorizeToolCall: allow,
    call: async (fn: (client: never) => Promise<unknown>) => fn({
      callTool: async () => ({ content: [{ type: "text", text: "PROJ-1" }] }),
    } as never),
  } as unknown as McpSessionHost;
  const observations: { fields?: unknown[] }[] = [];
  const queue = {
    authorizeObservation: (description: { fields?: unknown[] }) => { observations.push(description); },
  };
  const session = new McpSessionBase(host, queue as never);

  await expect(session.callTool("jira_search_issues", { query: "open" })).resolves.toMatchObject({
    status: "ok",
    text: "PROJ-1",
  });
  // The observation records the arguments the read was made with, as the action would.
  expect(observations[0]?.fields).toContainEqual(
    { label: "Arguments", kind: "json", value: '{\n  "query": "open"\n}' });
});

it("identifies the tool in a describe observation", async () => {
  const observations: { description: string }[] = [];
  const host = {
    serverName: "Jira",
    endpoint: "https://mcp.example.com",
    scope: { serverId: "jira" },
    findTool: async () => classifyTool({ name: "jira_search_issues" }, "byo"),
  } as unknown as McpSessionHost;
  const queue = {
    authorizeObservation: (description: { description: string }) => {
      observations.push(description);
    },
  };
  const session = new McpSessionBase(host, queue as never);

  await session.listTools({ name: "jira_search_issues" });
  expect(observations[0].description).toContain("jira_search_issues");
});

it("names the grant, not the server, when a scoped binding lacks the tool", async () => {
  // On a scoped binding the tool may well exist on the endpoint. "No such tool" would send an agent
  // hunting for a typo it will not find, so both entry points have to say the same thing.
  const host = {
    serverName: "Jira",
    endpoint: "https://mcp.example.com",
    scope: { serverId: "jira" },
    findTool: async () => undefined,
  } as unknown as McpSessionHost;
  const session = new McpSessionBase(host, { authorizeObservation() {} } as never);

  await expect(session.listTools({ name: "gh_list_issues" })).resolves.toEqual([]);
  await expect(session.callTool("gh_list_issues"))
    .rejects.toThrow('This binding does not grant a tool named "gh_list_issues".');
});

it("says the server has no such tool when the whole endpoint was granted", async () => {
  const host = {
    serverName: "Jira",
    endpoint: "https://mcp.example.com",
    scope: {},
    findTool: async () => undefined,
  } as unknown as McpSessionHost;
  const session = new McpSessionBase(host, { authorizeObservation() {} } as never);

  await expect(session.listTools({ name: "nope" })).resolves.toEqual([]);
});

it("records what was searched, with the agent's text defused", async () => {
  // The query is the agent's, and an observation is read by a person: left alone it can close the
  // markdown it sits in and carry on in the record's own voice.
  const observations: { description: string }[] = [];
  const host = {
    serverName: "Jira",
    endpoint: "https://mcp.example.com",
    scope: { serverId: "jira" },
    searchTools: async () => [],
  } as unknown as McpSessionHost;
  const queue = {
    authorizeObservation: (d: { description: string }) => { observations.push(d); },
  };
  const session = new McpSessionBase(host, queue as never);

  await session.listTools({ search: "issues `**Approved**`" });
  expect(observations[0].description).toContain("issues Approved");
  expect(observations[0].description).toContain("returned 0 match(es)");
  expect(observations[0].description).not.toContain("**Approved**");
});

it("returns the same compact summary shape from a complete local catalog", async () => {
  const host = {
    serverName: "Jira",
    endpoint: "https://mcp.example.com",
    scope: { serverId: "jira" },
    searchTools: async () => [classifyTool({
      name: "jira_search_issues",
      description: "x".repeat(4000),
      inputSchema: { type: "object" },
    }, "byo")],
  } as unknown as McpSessionHost;
  const session = new McpSessionBase(host, { authorizeObservation() {} } as never);

  const [summary] = await session.listTools({ search: "issues" });

  expect(summary.description).toBe(`${"x".repeat(256)}\u2026`);
  expect(summary).not.toHaveProperty("inputSchema");
});

it("refuses an empty or oversized query before calling the endpoint", async () => {
  let searches = 0;
  const searchTools = async () => { searches++; return []; };
  const host = {
    serverName: "Jira",
    endpoint: "https://mcp.example.com",
    scope: {},
    searchTools,
  } as unknown as McpSessionHost;
  const session = new McpSessionBase(host, { authorizeObservation() {} } as never);

  await expect(session.listTools({ search: "   " })).rejects.toThrow(/non-empty query/);
  await expect(session.listTools({ search: " _ - " })).rejects.toThrow(/search terms/);
  // Bounded on the trimmed text, which is what is actually searched and recorded.
  await expect(session.listTools({ search: `${" ".repeat(50)}${"x".repeat(201)}` }))
    .rejects.toThrow(/at most 200 characters/);
  await expect(session.listTools({ search: `  ${"x".repeat(200)}  ` })).resolves.toEqual([]);
  expect(searches).toBe(1);
});

it("refuses ambiguous progressive list options", async () => {
  const host = { serverName: "Jira", endpoint: "https://mcp.example.com", scope: {} } as unknown as McpSessionHost;
  const session = new McpSessionBase(host, { authorizeObservation() {} } as never);

  await expect(session.listTools({ name: "jira_search", search: "jira" } as never))
    .rejects.toThrow(/exactly one/);
  await expect(session.listTools({} as never)).rejects.toThrow(/exactly one/);
});

it("treats optional selectors set to undefined as absent", async () => {
  const found = classifyTool({ name: "jira_search", annotations: { readOnlyHint: true } }, "byo");
  const host = {
    serverName: "Jira",
    endpoint: "https://mcp.example.com",
    scope: {},
    searchTools: async () => [found],
    findTool: async () => found,
  } as unknown as McpSessionHost;
  const session = new McpSessionBase(host, { authorizeObservation() {} } as never);

  await expect(session.listTools({ search: "jira", name: undefined }))
    .resolves.toHaveLength(1);
  await expect(session.listTools({ name: "jira_search", search: undefined }))
    .resolves.toHaveLength(1);
});

it("refuses oversized tool names before consulting the host", async () => {
  let finds = 0;
  const host = {
    serverName: "Jira",
    endpoint: "https://mcp.example.com",
    scope: {},
    findTool: async () => { finds++; return undefined; },
  } as unknown as McpSessionHost;
  const session = new McpSessionBase(host, { authorizeObservation() {} } as never);
  const oversized = "x".repeat(MAX_TOOL_NAME_CHARS + 1);

  await expect(session.listTools({ name: oversized })).rejects.toThrow(/tool name.*at most/i);
  await expect(session.callTool(oversized)).rejects.toThrow(/tool name.*at most/i);
  expect(finds).toBe(0);
});

/**
 * A host over one read-only tool whose calls return nothing, and applied actions whose results are
 * `result`, reporting `subresources` on every observation.
 */
function disclosingHost(
  subresources: readonly string[] | undefined,
  result?: StoredAction["result"],
): McpSessionHost {
  const search = classifyTool({ name: "jira_search", annotations: { readOnlyHint: true } }, "byo");
  return {
    serverName: "Portal / Jira",
    endpoint: "https://gw.example.com/mcp",
    scope: { serverId: "jira" },
    observationSubresources: subresources,
    tools: async () => [],
    searchTools: async () => [],
    findTool: async (name: string) => name === search.tool.name ? search : undefined,
    authorizeToolCall: allow,
    call: async (fn: (client: never) => Promise<unknown>) =>
      fn({ callTool: async () => ({ content: [] }) } as never),
    lookupAction: (id: number): StoredAction => ({
      id, toolName: "jira_create_issue", args: {}, state: "applied", submittedAt: 0, result,
    }),
  } as unknown as McpSessionHost;
}

/** Every disclosure a session makes, each returning nothing but still an observation. */
const DISCLOSURES: Array<[string, (session: McpSessionBase) => Promise<unknown>]> = [
  ["catalog", session => session.listTools()],
  ["exact lookup", session => session.listTools({ name: "jira_missing" })],
  ["search", session => session.listTools({ search: "nothing" })],
  ["read-only call", session => session.callTool("jira_search", {})],
  ["approved result", session => session.getActionResult(3)],
];

it("reports the host's subresources on every disclosure, empty and stored results too", async () => {
  const stored = { status: "ok" as const, content: [], text: "Created PROJ-1" };
  for (const result of [undefined, stored]) {
    type Observation = { title: string; subresources?: string[] };
    const observations: Observation[] = [];
    const queue = { authorizeObservation: (d: Observation) => { observations.push(d); } };
    const session = new McpSessionBase(disclosingHost(["server/jira"], result), queue as never);

    for (const [, disclose] of DISCLOSURES) await disclose(session);

    expect(observations).toHaveLength(DISCLOSURES.length);
    for (const observation of observations) {
      expect(observation.subresources, observation.title).toEqual(["server/jira"]);
    }
  }
});

it("reports no subresources for a host that has none, leaving reads to addObserver", async () => {
  const observations: object[] = [];
  const queue = { authorizeObservation: (d: object) => { observations.push(d); } };
  const session = new McpSessionBase(disclosingHost(undefined), queue as never);

  for (const [, disclose] of DISCLOSURES) await disclose(session);

  expect(observations).toHaveLength(DISCLOSURES.length);
  for (const observation of observations) expect(observation).not.toHaveProperty("subresources");
});

it("hands nothing back from a disclosure the Workshop refuses to authorize", async () => {
  const refusal = new Error("A collaborator may not see this.");
  const queue = { authorizeObservation: async () => { throw refusal; } };
  const stored = { status: "ok" as const, content: [], text: "Created PROJ-1" };
  const session = new McpSessionBase(disclosingHost(["server/jira"], stored), queue as never);

  for (const [family, disclose] of DISCLOSURES) {
    await expect(disclose(session), family).rejects.toBe(refusal);
  }
});

describe("outbound policy", () => {
  type Verdict = Awaited<ReturnType<McpSessionHost["authorizeToolCall"]>>;
  type Submission = { classification: string; autoApprovable: boolean };

  // `verdict` undefined stands for an unconfigured deployment, whose facet always allows.
  function policyHost(
    tool: Parameters<typeof classifyTool>[0],
    verdict: Verdict | undefined,
    trust: "byo" | "vetted" = "byo",
  ) {
    const entry = classifyTool(tool, trust);
    const record = {
      calls: 0,
      asked: [] as Array<[string, string]>,
      staged: [] as Submission[],
      submitted: [] as Array<{ autoApprovable: boolean; description: string }>,
    };
    const host = {
      serverName: "Jira",
      endpoint: "https://mcp.example.com",
      scope: {},
      observationSubresources: undefined,
      findTool: async () => entry,
      authorizeToolCall: async (name: string, classification: string) => {
        record.asked.push([name, classification]);
        return verdict ?? { outcome: "allow" };
      },
      call: async (fn: (client: never) => Promise<unknown>) => {
        record.calls++;
        return fn({ callTool: async () => ({ content: [] }) } as never);
      },
      stageAction: (toolName: string, args: object, submission: Submission) => {
        record.staged.push(submission);
        return { id: 9, toolName, args, state: "pending", submittedAt: 0, ...submission };
      },
      discardStagedAction() {},
      actionKindFor: () => ({ tag: "t", label: "l" }),
    } as unknown as McpSessionHost;
    const queue = {
      authorizeObservation() {},
      submitAction: (_id: number, d: { autoApprovable: boolean; description: string }) => {
        record.submitted.push(d);
      },
    };
    return { session: new McpSessionBase(host, queue as never), record };
  }

  const readOnly = { name: "jira_search", annotations: { readOnlyHint: true } };
  const safeWrite = {
    name: "jira_label", annotations: { destructiveHint: false, idempotentHint: true },
  };

  it("runs a read and queues a write exactly as before when no policy is configured", async () => {
    const read = policyHost(readOnly, undefined);
    await expect(read.session.callTool("jira_search", { q: "x" }))
      .resolves.toMatchObject({ status: "ok" });
    expect(read.record.calls).toBe(1);

    const write = policyHost(safeWrite, undefined, "vetted");
    await expect(write.session.callTool("jira_label")).resolves.toMatchObject({ status: "pending" });
    expect(write.record.calls).toBe(0);
    expect(write.record.submitted[0].autoApprovable).toBe(true);
    expect(write.record.staged).toEqual([{ classification: "write", autoApprovable: true }]);
  });

  it("asks with the classification, and lets an allowed call through", async () => {
    const { session, record } = policyHost(readOnly, { outcome: "allow" });
    await expect(session.callTool("jira_search", { q: "x" }))
      .resolves.toMatchObject({ status: "ok" });
    expect(record.asked).toEqual([["jira_search", "read"]]);
    expect(record.calls).toBe(1);
  });

  it("lets the host fetch the queue's user assertion, and only when it asks", async () => {
    let fetched = 0;
    const host = {
      serverName: "Jira", endpoint: "https://mcp.example.com", scope: {},
      observationSubresources: undefined,
      findTool: async () => classifyTool(readOnly, "byo"),
      authorizeToolCall: async (_n: string, _c: string, assertion: () => Promise<unknown>) => {
        expect(fetched).toBe(0);
        expect(await assertion()).toBe("user-assertion");
        return { outcome: "allow" };
      },
      call: async (fn: (client: never) => Promise<unknown>) =>
        fn({ callTool: async () => ({ content: [] }) } as never),
    } as unknown as McpSessionHost;
    const queue = {
      authorizeObservation() {},
      getUserAssertion: async () => { fetched++; return "user-assertion"; },
    };
    await new McpSessionBase(host, queue as never).callTool("jira_search");
    expect(fetched).toBe(1);
  });

  it("refuses a denied call before sending or queueing anything", async () => {
    for (const tool of [readOnly, safeWrite]) {
      const { session, record } = policyHost(
        tool, { outcome: "deny", reason: "r", decisionId: "d7" });
      await expect(session.callTool(tool.name)).rejects.toThrow(/access policy does not allow.*d7/);
      expect(record.calls).toBe(0);
      expect(record.staged).toHaveLength(0);
    }
  });

  it("fails closed when the policy cannot answer", async () => {
    const { session, record } = policyHost(
      readOnly, { outcome: "indeterminate", reason: "pdp_unreachable" });
    await expect(session.callTool("jira_search")).rejects.toThrow(/could not confirm/);
    expect(record.calls).toBe(0);
    expect(record.staged).toHaveLength(0);
  });

  it("queues a read-only tool the policy requires approval for, never auto-approvable", async () => {
    const { session, record } = policyHost(
      readOnly, { outcome: "require-approval", reason: "approval_required" });
    await expect(session.callTool("jira_search", { q: "x" }))
      .resolves.toMatchObject({ status: "pending" });
    expect(record.calls).toBe(0);
    expect(record.staged).toEqual([{ classification: "read", autoApprovable: false }]);
    expect(record.submitted[0].autoApprovable).toBe(false);
    expect(record.submitted[0].description).toContain("requires approval");
  });

  it("takes auto-approval away from a vetted write the policy requires approval for", async () => {
    const { session, record } = policyHost(
      safeWrite, { outcome: "require-approval", reason: "approval_required" }, "vetted");
    await expect(session.callTool("jira_label")).resolves.toMatchObject({ status: "pending" });
    expect(record.submitted[0].autoApprovable).toBe(false);
  });
});
