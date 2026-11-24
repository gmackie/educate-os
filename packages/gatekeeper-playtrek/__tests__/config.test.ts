import { describe, expect, it } from "vitest";

import {
  playTrekResource,
  playTrekServer,
  readPlayTrekConfig,
  requirePlayTrekResourceUrl,
} from "../src/config.js";

const ENDPOINT = "https://playtrek.ai/mcp";
const env = (vars: Record<string, string>) => vars as unknown as Env;

describe("readPlayTrekConfig", () => {
  it("reads the configured endpoint", () => {
    expect(readPlayTrekConfig(env({ PLAYTREK_MCP_URL: ` ${ENDPOINT} ` })))
      .toEqual({ endpoint: ENDPOINT });
  });

  it("drops a fragment, so configuration cannot smuggle in a scope", () => {
    expect(readPlayTrekConfig(env({ PLAYTREK_MCP_URL: `${ENDPOINT}#tool=x` }))?.endpoint)
      .toBe(ENDPOINT);
  });

  it.each([
    ["unset", {}],
    ["blank", { PLAYTREK_MCP_URL: "  " }],
    ["unparseable", { PLAYTREK_MCP_URL: "playtrek" }],
    ["http", { PLAYTREK_MCP_URL: "http://playtrek.ai/mcp" }],
    ["URL credentials", { PLAYTREK_MCP_URL: "https://user:pass@playtrek.ai/mcp" }],
  ])("hides the connector when %s", (_label, vars) => {
    expect(readPlayTrekConfig(env(vars))).toBeNull();
  });

  it("permits http only in local insecure mode", () => {
    expect(readPlayTrekConfig(env({
      PLAYTREK_MCP_URL: "http://localhost:3000/mcp", MCP_ALLOW_INSECURE: "true",
    }))?.endpoint).toBe("http://localhost:3000/mcp");
  });
});

describe("the resource and server record", () => {
  const config = { endpoint: ENDPOINT };

  it("offers exactly the configured endpoint", () => {
    expect(playTrekResource(config).urlPattern).toBe(ENDPOINT);
    expect(playTrekResource(config).title).toBe("PlayTrek");
  });

  it("records the endpoint as the deployment's choice", () => {
    expect(playTrekServer(config)).toMatchObject({
      endpoint: ENDPOINT, provenance: "deployment", serverId: "playtrek", serverName: "PlayTrek",
    });
  });
});

describe("requirePlayTrekResourceUrl", () => {
  const config = { endpoint: ENDPOINT };

  it.each([
    ENDPOINT,
    `${ENDPOINT}#tool=get_class_mastery_grid`,
    `${ENDPOINT}#tool=a&tool=b`,
  ])("accepts %s", url => {
    expect(requirePlayTrekResourceUrl(config, url).toString()).toBe(url);
  });

  it.each([
    "https://evil.example/mcp",
    "https://playtrek.ai.evil.example/mcp",
    "https://evil.example/mcp#https://playtrek.ai/mcp",
    "https://playtrek.ai/mcp-v2",
    "https://playtrek.ai/mcp/",
    "https://playtrek.ai/mcp?tenant=other",
    "https://playtrek.ai:8443/mcp",
    "http://playtrek.ai/mcp",
    "https://playtrek.ai/",
    "/mcp",
    "#tool=x",
    "not a url",
  ])("refuses %s", url => {
    expect(() => requirePlayTrekResourceUrl(config, url)).toThrow();
  });
});
