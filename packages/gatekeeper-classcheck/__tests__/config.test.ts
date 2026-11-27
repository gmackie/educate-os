import { describe, expect, it } from "vitest";

import {
  classCheckResource,
  classCheckServer,
  readClassCheckConfig,
  requireClassCheckResourceUrl,
} from "../src/config.js";

const ENDPOINT = "https://classcheck.io/mcp";
const env = (vars: Record<string, string>) => vars as unknown as Env;

describe("readClassCheckConfig", () => {
  it("reads the configured endpoint", () => {
    expect(readClassCheckConfig(env({ CLASSCHECK_MCP_URL: ` ${ENDPOINT} ` })))
      .toEqual({ endpoint: ENDPOINT });
  });

  it("retains a configured district issuer and refuses a malformed issuer", () => {
    const issuer = "https://riverbend.educateos.io";
    const config = readClassCheckConfig(env({ CLASSCHECK_MCP_URL: ENDPOINT, EDUCATEOS_MCP_ISSUER: issuer }));
    expect(classCheckServer(config!)).toMatchObject({ districtGrant: { issuer, scope: "mcp:tools attendance:read attendance:write" } });
    expect(readClassCheckConfig(env({ CLASSCHECK_MCP_URL: ENDPOINT, EDUCATEOS_MCP_ISSUER: issuer + "/token" }))).toBeNull();
  });

  it("drops a fragment, so configuration cannot smuggle in a scope", () => {
    expect(readClassCheckConfig(env({ CLASSCHECK_MCP_URL: `${ENDPOINT}#tool=x` }))?.endpoint)
      .toBe(ENDPOINT);
  });

  it.each([
    ["unset", {}],
    ["blank", { CLASSCHECK_MCP_URL: "  " }],
    ["unparseable", { CLASSCHECK_MCP_URL: "classcheck" }],
    ["http", { CLASSCHECK_MCP_URL: "http://classcheck.io/mcp" }],
    ["URL credentials", { CLASSCHECK_MCP_URL: "https://user:pass@classcheck.io/mcp" }],
  ])("hides the connector when %s", (_label, vars) => {
    expect(readClassCheckConfig(env(vars))).toBeNull();
  });

  it("permits http only in local insecure mode", () => {
    expect(readClassCheckConfig(env({
      CLASSCHECK_MCP_URL: "http://localhost:3000/mcp", MCP_ALLOW_INSECURE: "true",
    }))?.endpoint).toBe("http://localhost:3000/mcp");
  });
});

describe("the resource and server record", () => {
  const config = { endpoint: ENDPOINT };

  it("offers exactly the configured endpoint", () => {
    expect(classCheckResource(config).urlPattern).toBe(ENDPOINT);
    expect(classCheckResource(config).title).toBe("ClassCheck");
  });

  it("records the endpoint as the deployment's choice", () => {
    expect(classCheckServer(config)).toMatchObject({
      endpoint: ENDPOINT, provenance: "deployment", serverId: "classcheck", serverName: "ClassCheck",
    });
  });
});

describe("requireClassCheckResourceUrl", () => {
  const config = { endpoint: ENDPOINT };

  it.each([
    ENDPOINT,
    `${ENDPOINT}#tool=get_class_attendance`,
    `${ENDPOINT}#tool=a&tool=b`,
  ])("accepts %s", url => {
    expect(requireClassCheckResourceUrl(config, url).toString()).toBe(url);
  });

  it.each([
    "https://evil.example/mcp",
    "https://classcheck.io.evil.example/mcp",
    "https://evil.example/mcp#https://classcheck.io/mcp",
    "https://classcheck.io/mcp-v2",
    "https://classcheck.io/mcp/",
    "https://classcheck.io/mcp?tenant=other",
    "https://classcheck.io:8443/mcp",
    "http://classcheck.io/mcp",
    "https://classcheck.io/",
    "/mcp",
    "#tool=x",
    "not a url",
  ])("refuses %s", url => {
    expect(() => requireClassCheckResourceUrl(config, url)).toThrow();
  });
});
