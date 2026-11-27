// The ClassCheck connector's boundaries: it reaches only the configured endpoint, whatever URL a
// connection request names; reads report `server/classcheck` and run at once while other tools are
// queued; and observers are admitted only through the account a binding reads with. The endpoint
// is faked at `withClient`, and the catalog is served from the facet's cache.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Connection from "@gadgets/mcp-shared/connection";
import type { ToolScope } from "@gadgets/mcp-shared/scope";

const mocks = vi.hoisted(() => ({ withClient: vi.fn() }));

vi.mock("capnweb-validate", () => ({
  validateRpc: () => (value: unknown) => value,
  skipRpcValidation: () => (value: unknown) => value,
}));

vi.mock("@gadgets/mcp-shared/connection", async importOriginal => ({
  ...await importOriginal<typeof Connection>(),
  withClient: mocks.withClient,
}));

import { GatekeeperUserImpl, GatekeeperVendor, McpGatekeeperImpl, ClassCheckVerifier }
  from "../src/classcheck.js";

const ENDPOINT = "https://classcheck.io/mcp";
const ENV = { CLASSCHECK_MCP_URL: ENDPOINT };

const CATALOG = [
  {
    name: "get_class_attendance", description: "Mastery by student and skill",
    annotations: { readOnlyHint: true },
  },
  { name: "record_attendance", description: "Create a world" },
];

function user(env: Record<string, string> = ENV, accountEndpoint = ENDPOINT) {
  const account = {
    getServer: vi.fn(async () => ({
      endpoint: accountEndpoint, auth: "oauth", provenance: "deployment",
      serverId: "classcheck", serverName: "ClassCheck",
    })),
  };
  const mint = vi.fn((options: unknown) => options);
  const ctx = {
    props: { accountObjectId: "account-id" },
    exports: {
      McpAccount: { idFromString: vi.fn(() => "account-id"), get: vi.fn(() => account) },
      McpGatekeeperImpl: mint,
    },
  };
  return { user: new GatekeeperUserImpl(ctx as never, env as never), account, mint };
}

function facet(scope: ToolScope = {}) {
  const ctx = {
    props: { accountObjectId: "account-id", endpoint: ENDPOINT, scope },
    storage: {
      kv: {
        get: () => ({ tools: CATALOG, revision: "cached", fetchedAt: Date.now(), truncated: false }),
        put() {},
      },
    },
    exports: { McpAccount: { idFromString: () => "account-id", get: () => ({}) } },
  };
  return new McpGatekeeperImpl(ctx as never, ENV as never);
}

type Observation = { title: string; subresources?: string[] };

function recordingQueue() {
  const observations: Observation[] = [];
  return {
    observations,
    dup() { return this; },
    authorizeObservation(description: Observation) { observations.push(description); },
  };
}

const observer = (id: string, account: string) => ({
  id,
  verifier: new ClassCheckVerifier({ props: { accountObjectId: account } } as never, {} as never) as never,
});

beforeEach(() => {
  mocks.withClient.mockReset();
  mocks.withClient.mockImplementation(async (...args: unknown[]) => {
    const fn = args[3] as (client: object) => unknown;
    return fn({
      callTool: async () => ({ content: [{ type: "text", text: "grid" }] }),
      listMatchingToolIndex: async (_max: number, keep: (tool: { name: string }) => boolean) =>
        ({ tools: CATALOG.filter(keep), truncated: false }),
    });
  });
});

describe("the vendor", () => {
  it("is ClassCheck, offering exactly the configured endpoint", async () => {
    const vendor = new GatekeeperVendor({} as never, ENV as never);
    expect((await vendor.describe()).displayName).toBe("ClassCheck");
    expect((await vendor.getSupportedResources()).map(r => r.urlPattern)).toEqual([ENDPOINT]);
  });

  it("hides itself when no endpoint is configured", async () => {
    const vendor = new GatekeeperVendor({} as never, {} as never);
    expect(await vendor.getSupportedResources()).toEqual([]);
  });
});

describe("granting", () => {
  it("mints a facet for the configured endpoint, whole or pinned to its tools", async () => {
    const { user: subject, mint } = user();
    await subject.getGatekeeperClassFor(ENDPOINT);
    await subject.getGatekeeperClassFor(`${ENDPOINT}#tool=get_class_attendance`);
    expect(mint.mock.calls.map(([options]) => (options as { props: unknown }).props)).toEqual([
      { accountObjectId: "account-id", endpoint: ENDPOINT, scope: { tools: ["get_class_attendance", "get_student_attendance", "get_chronic_absence_report", "record_attendance", "correct_attendance"] } },
      { accountObjectId: "account-id", endpoint: ENDPOINT, scope: { tools: ["get_class_attendance"] } },
    ]);
  });

  it.each([
    "https://evil.example/mcp",
    "https://classcheck.io/mcp-v2",
    "https://classcheck.io/mcp/",
    "https://classcheck.io/mcp?tenant=other",
    "/mcp",
    `${ENDPOINT}#server=other`,
  ])("refuses %s without contacting anything", async url => {
    const { user: subject, account, mint } = user();
    await expect(subject.getGatekeeperClassFor(url)).rejects.toThrow();
    expect(mint).not.toHaveBeenCalled();
    expect(mocks.withClient).not.toHaveBeenCalled();
    if (!url.startsWith(ENDPOINT)) expect(account.getServer).not.toHaveBeenCalled();
  });

  it("refuses a tool the server does not publish", async () => {
    const { user: subject, mint } = user();
    await expect(subject.getGatekeeperClassFor(`${ENDPOINT}#tool=delete_everything`)).rejects.toThrow();
    expect(mint).not.toHaveBeenCalled();
  });

  it("refuses everything when no endpoint is configured", async () => {
    const { user: subject } = user({});
    await expect(subject.getGatekeeperClassFor(ENDPOINT)).rejects.toThrow(/not set up/);
  });

  it("asks for a reconnect when the account was connected to another endpoint", async () => {
    const { user: subject, mint } = user(ENV, "https://old.classcheck.io/mcp");
    await expect(subject.getGatekeeperClassFor(ENDPOINT)).rejects.toThrow(/Reconnect/);
    expect(mint).not.toHaveBeenCalled();
  });
});

describe("calls", () => {
  it("run read-only tools at once and report server/classcheck on every read", async () => {
    const queue = recordingQueue();
    const session = await facet().startSession(queue as never);

    expect(await session.listTools()).toHaveLength(2);
    expect(await session.callTool("get_class_attendance", {}))
      .toMatchObject({ status: "ok", text: "grid" });
    expect(queue.observations).toHaveLength(2);
    for (const observation of queue.observations) {
      expect(observation.subresources, observation.title).toEqual(["server/classcheck"]);
    }

  });

  // Staging the action itself needs the facet's SQLite action store, which mcp-shared covers; this
  // is the classification it is staged under.
  it("classify every other tool as an approval-gated action that never auto-applies", async () => {
    const tools = await facet().tools();
    expect(tools.map(entry => [entry.tool.name, entry.mode, entry.autoApprovable])).toEqual([
      ["get_class_attendance", "read", false],
      ["record_attendance", "action", false],
    ]);
  });

  it("refuse tools outside a pinned grant", async () => {
    const session = await facet({ tools: ["get_class_attendance"] }).startSession(recordingQueue() as never);
    await expect(session.callTool("record_attendance", {})).rejects.toThrow(/does not grant/);
  });
});

describe("observers", () => {
  it("admits only observers through the binding's own account", async () => {
    await expect(facet().verifyObserverAccess([
      observer("owner", "account-id"),
      observer("same-person-other-account", "account-id-2"),
      observer("colleague", "colleague-account"),
    ], ["server/classcheck"])).resolves.toEqual({ allowedObserverIds: ["owner"] });
  });

  it("refuses the whole call for an ID it never reports", async () => {
    const owner = observer("owner", "account-id");
    for (const id of ["server/other", "server/classcheck/tool/x", "ns/server/classcheck", "server", ""]) {
      await expect(facet().verifyObserverAccess([owner], ["server/classcheck", id]), id)
        .rejects.toThrow(/subresource ID/);
    }
  });

  it("keeps the compatibility methods as no-ops with no history", async () => {
    const subject = facet();
    await expect(subject.addObserver("anyone", observer("anyone", "x").verifier)).resolves.toBeUndefined();
    await expect(subject.removeObserver("anyone")).resolves.toBeUndefined();
    await expect(subject.getHistoricalSubresources()).resolves.toEqual([]);
  });
});
