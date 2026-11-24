// The `playtrek` pack's `experience-catalog-loaded` probe (#491), one test per state.
import { describe, expect, it } from "vitest";
import { SHIPPED_PACK_DEFINITIONS, experienceCatalogLoaded, type ProbePlatformDeployment } from "../src/index.ts";

const TOOL_ID = "ptk-client-1";
const deployed: ProbePlatformDeployment = { toolId: TOOL_ID, status: "active", offerings: ["off_rb-sci7-fall-p2"] };
const check = (overrides: Partial<Parameters<typeof experienceCatalogLoaded>[0]> = {}) =>
  experienceCatalogLoaded({ toolId: TOOL_ID, tools: [{ id: TOOL_ID, status: "active" }], deployments: [deployed], ...overrides });

describe("experience-catalog-loaded", () => {
  it("is healthy when the configured tool is approved and deployed to a class", () => {
    expect(check()).toEqual({ healthy: true });
  });

  it.each([undefined, "approved"])("treats a tool with status %s as approved", (status) => {
    expect(check({ tools: [{ id: TOOL_ID, ...(status === undefined ? {} : { status }) }] })).toEqual({ healthy: true });
  });

  it("asks for a tool ID when the pack names none", () => {
    for (const toolId of [undefined, ""]) {
      expect(check({ toolId })).toEqual({ healthy: false, reason: expect.stringMatching(/names no tool ID/) });
    }
  });

  it("matches the tool by ID, not by name", () => {
    expect(check({ tools: [{ id: "someone-else" }] }))
      .toEqual({ healthy: false, reason: expect.stringMatching(/No LTI tool with ID ptk-client-1/) });
  });

  it("is unhealthy while the tool awaits approval", () => {
    expect(check({ tools: [{ id: TOOL_ID, status: "pending" }] }))
      .toEqual({ healthy: false, reason: expect.stringMatching(/not yet approved/) });
  });

  it("is unhealthy once the tool is revoked", () => {
    expect(check({ tools: [{ id: TOOL_ID, status: "revoked" }] }))
      .toEqual({ healthy: false, reason: expect.stringMatching(/is revoked/) });
  });

  it("is unhealthy when no active deployment of that tool reaches a class", () => {
    for (const deployments of [
      [],
      [{ ...deployed, status: "revoked" }],
      [{ ...deployed, offerings: [] }],
      [{ ...deployed, toolId: "someone-else" }],
    ]) {
      expect(check({ deployments })).toEqual({ healthy: false, reason: expect.stringMatching(/not deployed to any class/) });
    }
  });
});

describe("the playtrek pack's config", () => {
  const config = SHIPPED_PACK_DEFINITIONS.find((pack) => pack.manifest.id === "playtrek")!.config;

  it("takes an optional tool ID", () => {
    expect(config.parse({})).toEqual({ gradeBands: ["6-8"] });
    expect(config.parse({ toolId: TOOL_ID })).toEqual({ gradeBands: ["6-8"], toolId: TOOL_ID });
    expect(config.safeParse({ toolId: "" }).success).toBe(false);
  });
});
