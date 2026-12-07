// baseLMS as the district's LMS (ADR-0018 amendment 3): `DISTRICT_CONFIG.lms` chooses it, the
// `BASELMS` binding reaches it, and each call's grant is signed with the built-in MCP issuer's key,
// so it verifies against the district's own published JWKS.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { JSONWebKeySet } from "jose";
import { NORTHFIELD } from "@educateos/fixtures";
import { lmsLiteProvider, type BaseLmsService } from "@educateos/district-app";
import { durableDistrictStores } from "@educateos/district-app/durable-stores";
import { fakeBaseLms, type FakeBaseLms } from "@educateos/provider-fakes";
import { startDistrict } from "../src/district.ts";
import { readDistrictWorkerConfig } from "../src/config.ts";
import { ACCESS_AUDIENCES, ACCESS_ISSUER, MCP_ORIGIN, TEST_CONFIG } from "./fixtures.ts";

const BASELMS_URL = "https://lms.northfield.example";
const BUILTIN_MCP = { mode: "builtin", origin: MCP_ORIGIN, allowDrafts: true } as const;
const BASELMS = { provider: "baselms", url: BASELMS_URL } as const;

const start = (storage: Parameters<typeof startDistrict>[0], config: object, baselms?: BaseLmsService) => startDistrict(storage, {
  config: JSON.stringify({ ...TEST_CONFIG, ...config }),
  accessIssuer: ACCESS_ISSUER,
  accessAudiences: ACCESS_AUDIENCES,
}, { importFetch: async () => new Response(null, { status: 404 }), ...(baselms === undefined ? {} : { baselms }) });

describe("DISTRICT_CONFIG.lms", () => {
  it("defaults to LMS-lite and takes baseLMS only with the built-in MCP issuer", () => {
    expect(readDistrictWorkerConfig(JSON.stringify(TEST_CONFIG)).lms).toBeUndefined();
    expect(readDistrictWorkerConfig(JSON.stringify({ ...TEST_CONFIG, lms: { provider: "lms-lite" } })).lms).toEqual({ provider: "lms-lite" });
    expect(readDistrictWorkerConfig(JSON.stringify({ ...TEST_CONFIG, mcp: BUILTIN_MCP, lms: BASELMS })).lms).toEqual(BASELMS);
    // The test config's `mcp` is an external issuer, whose key the district does not hold.
    expect(() => readDistrictWorkerConfig(JSON.stringify({ ...TEST_CONFIG, lms: BASELMS }))).toThrow(/at: lms/);
    const { mcp: _mcp, ...withoutMcp } = TEST_CONFIG;
    expect(() => readDistrictWorkerConfig(JSON.stringify({ ...withoutMcp, lms: BASELMS }))).toThrow(/at: lms/);
    expect(() => readDistrictWorkerConfig(JSON.stringify({ ...TEST_CONFIG, mcp: BUILTIN_MCP, lms: { provider: "baselms", url: "http://lms.example" } }))).toThrow();
  });

  it("reads the course records from baseLMS under grants the district's JWKS verifies", async () => {
    await runInDurableObject(env.DISTRICT.getByName("baselms-grants"), async (_instance, state) => {
      // The fake is made once the district has published its key; the binding reaches it lazily.
      let fake: FakeBaseLms<ReturnType<typeof lmsLiteProvider>["records"]> | undefined;
      const binding: BaseLmsService = { forDistrict: (grant) => fake!.forDistrict(grant) };
      const district = await start(state.storage, { mcp: BUILTIN_MCP, lms: BASELMS }, binding);
      expect(district.app.lms.kind).toBe("baselms");

      const jwks = await (await district.mcp!.fetch(new Request(`${MCP_ORIGIN}/.well-known/jwks.json`))).json() as JSONWebKeySet;
      const stores = durableDistrictStores(state.storage, TEST_CONFIG.directory);
      fake = fakeBaseLms({ issuer: MCP_ORIGIN, jwks, audience: BASELMS_URL, district: NORTHFIELD.district.id, records: lmsLiteProvider(stores).records });

      const admin = NORTHFIELD.roleAssignments.find((r) => r.role === "district-admin")!.principalId;
      expect(await district.app.lms.recordsFor(admin).counts()).toEqual({ assignments: 0, submissions: 0 });
      expect(fake.calls).toEqual([expect.objectContaining({ query: "counts", sub: admin })]);
    });
  });

  it("stays on LMS-lite without the binding, or when the setting is off", async () => {
    await runInDurableObject(env.DISTRICT.getByName("baselms-unbound"), async (_instance, state) => {
      expect((await start(state.storage, { mcp: BUILTIN_MCP, lms: BASELMS })).app.lms.kind).toBe("lms-lite");
      const unused: BaseLmsService = { forDistrict: () => { throw new Error("not chosen"); } };
      expect((await start(state.storage, { mcp: BUILTIN_MCP }, unused)).app.lms.kind).toBe("lms-lite");
    });
  });
});
