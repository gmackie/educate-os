// The baseLMS contract, run against the in-repo LMS-lite: the district `/mcp` (external MCP API
// over the full LMS-lite tool runner) in its generic protected-resource mode, trusting the kit's
// test issuer as the EducateOS issuer. Nothing in LMS-lite is changed to pass; the checks it fails
// are pinned here and listed in the README as known gaps.
import { describe, expect, it } from "vitest";
import { createLocalJWKSet } from "jose";
import { NORTHFIELD } from "@educateos/fixtures";
import { AcademicDirectory } from "@educateos/academics";
import { authorityFor, createDistrictApp, inMemoryDistrictStores } from "@educateos/district-app";
import { createDirectoryPrincipalResolver } from "@educateos/identity";
import { DelegableKind, Delegations, SchoolToolRunner } from "@educateos/policy";
import { createSchoolMcpApi } from "@educateos/external-mcp";
import { lmsSchoolToolDescriptors } from "@educateos/external-mcp/lms-tools";
import { DelegatedResourceAuthority } from "@educateos/external-mcp/resource-auth";
import { routeFetch } from "@educateos/provider-fakes";
import { createTestIssuer, runConformance, type ConformanceReport } from "../src/index.ts";

const ORIGIN = "https://school.northfield.example";
const MCP_URL = `${ORIGIN}/mcp`;
const ISSUER = "https://educateos.northfield.example";
const CLIENT = "https://agent.northfield.example/client.json";
const MORGAN = NORTHFIELD.principals.find((p) => p.id === "prn_nf-morgan-lee")!;
const BIO = NORTHFIELD.offerings.find((o) => o.id === "off_nf-bio-fall-p2")!;

/** LMS-lite's `/mcp` with the profile's issuer trusted and Morgan delegating to the client. */
async function lmsLite() {
  const issuer = await createTestIssuer(ISSUER);
  const snapshot = structuredClone(NORTHFIELD);
  snapshot.district.trustedIssuers = [...snapshot.district.trustedIssuers, ISSUER];
  // The profile's `sub` is the EducateOS principal ID, so the link's subject is the ID itself.
  snapshot.principals.find((p) => p.id === MORGAN.id)!.externalIdentities.push({ districtId: MORGAN.districtId, issuer: ISSUER, subject: MORGAN.id });
  const stores = inMemoryDistrictStores(snapshot);
  const app = await createDistrictApp({
    stores,
    authority: "local",
    verifyRequest: async () => undefined,
    importFetch: async () => {
      throw new Error("not used");
    },
  });
  const directory = new AcademicDirectory({ store: stores.directory, authority: authorityFor("local"), authorizer: app.engine });
  const runner = new SchoolToolRunner({
    engine: app.engine,
    tools: lmsSchoolToolDescriptors(app, stores.directory, directory).map((d) => d.tool),
    approvals: { store: stores.toolApprovals },
  });
  await new Delegations({ store: stores.delegations, policy: app.engine }).issue(
    { principal: { districtId: MORGAN.districtId, principalId: MORGAN.id }, channel: "http" },
    {
      client: { issuer: ISSUER, clientId: CLIENT },
      ceiling: {
        scope: { level: "offering", districtId: BIO.districtId, schoolId: BIO.schoolId, offeringId: BIO.id },
        actions: ["read", "list", "create", "update", "review", "invoke-tool"],
        kinds: [...DelegableKind.options],
        classifications: ["public", "district-internal", "course", "teacher-only"],
      },
      durationHours: 24,
    },
  );
  const tokens = new DelegatedResourceAuthority({
    resource: MCP_URL,
    issuer: { issuer: ISSUER, keys: createLocalJWKSet(issuer.jwks()), algorithms: ["ES256"] },
    requiredScopes: ["mcp:tools"],
    resolver: async () => createDirectoryPrincipalResolver((await stores.directory.load()).snapshot),
    delegations: stores.delegations,
  });
  const api = createSchoolMcpApi({
    districtId: MORGAN.districtId,
    runner,
    tokens,
    allowedOrigins: [],
    allowDrafts: true,
    resource: { origin: ORIGIN, authorizationServers: [ISSUER], scopes: ["mcp:tools"] },
  });
  return { issuer, fetch: routeFetch({ [ORIGIN]: api.fetch }) };
}

async function check(senderBinding: "dpop" | "bearer"): Promise<ConformanceReport> {
  const { issuer, fetch } = await lmsLite();
  return runConformance({
    product: "lms",
    mcpUrl: MCP_URL,
    fetch,
    tokens: issuer,
    subject: { principal: MORGAN.id, district: MORGAN.districtId, clientId: CLIENT },
    probes: {
      read: { tool: "list_assignments", arguments: { offeringId: BIO.id } },
      studentData: { tool: "get_gradebook", arguments: { offeringId: BIO.id } },
    },
    senderBinding,
  });
}

const byStatus = (report: ConformanceReport, status: "pass" | "fail" | "skip") =>
  report.checks.filter((c) => c.status === status).map((c) => c.id).toSorted();

describe("LMS-lite against the baseLMS contract (known gaps, README)", () => {
  it("refuses DPoP-bound tokens, so a profile run cannot reach its tools, and accepts an unbound one", async () => {
    const report = await check("dpop");
    expect(byStatus(report, "fail")).toEqual([
      "auth.unbound-token",
      "read.delegated",
      "tools.input-schemas",
      "tools.names",
      "tools.read-only-hints",
    ]);
    expect(byStatus(report, "pass")).toEqual([]);
    expect(report.conformant).toBe(false);
  });

  it("with bearer tokens: lists the contract exactly, answers and refuses, but misses three token rules", async () => {
    const report = await check("bearer");
    expect(byStatus(report, "fail")).toEqual(["auth.missing-tool-scope", "auth.other-district", "auth.overlong-lifetime"]);
    expect(byStatus(report, "pass")).toEqual([
      "auth.expired",
      "auth.no-token",
      "auth.other-audience",
      "auth.service-account",
      "read.delegated",
      "tools.input-schemas",
      "tools.names",
      "tools.read-only-hints",
    ]);
    // LMS-lite's /mcp also serves the EducateOS and lms-bridge tools, which the contract leaves out.
    expect(report.checks.find((c) => c.id === "tools.names")!.detail).toMatch(/^28 contract tools listed; \d+ tools outside the contract also listed$/);
  });
});
