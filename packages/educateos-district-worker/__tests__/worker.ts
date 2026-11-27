// Test worker: the production fetch handler and entrypoints, and the production `DistrictObject`
// with two seams replaced. It verifies Access assertions against this run's test key rather than a
// team's published certs, and imports from a synthetic web rather than the internet. Everything else,
// storage included, is the deployed code.

import { createLocalJWKSet, type JWK, type JWTVerifyGetKey } from "jose";
import { catalogSeedRelease } from "@educateos/catalog";
import type { PrincipalId } from "@educateos/contracts";
import { DistrictObject as DeployedDistrictObject } from "../src/district-object.ts";
import type { SendEmailBinding } from "../src/mail.ts";
import { fakeHallMonitor } from "@educateos/ai-guard/src/fake-hall-monitor.ts";
import { DEMO_DISTRICTS, NORTHFIELD } from "@educateos/fixtures";
import { durableDistrictStores } from "@educateos/district-app/durable-stores";
import { LMS_CONTEXT_ID, LMS_ISSUER, LMS_LINE_ITEMS_URL, LMS_MEMBERS, LMS_MEMBERSHIPS_URL, PLATFORM_TOOL_JWKS_URL } from "./fixtures.ts";
import { demoDistrictConfig } from "../scripts/demo-district-config.ts";
import { DEMO_MARKETPLACE_TRUST } from "../../../scripts/production/demo-districts.ts";
import { DEMO_ACCESS_ISSUER } from "@educateos/harness/demo-district";
import { WorkerEntrypoint } from "cloudflare:workers";

/** Synthetic upstream release service. Its fixtures persist across district object restarts. */
const releaseFixtures = new Map<string, unknown>();
export class TestWorkshopReleases extends WorkerEntrypoint {
  async put(id: string, commitId: string, release: unknown): Promise<void> {
    releaseFixtures.set(`${id}/${commitId}`, structuredClone(release));
  }

  async getBlueprintRelease(id: string, commitId: string): Promise<unknown> {
    const release = releaseFixtures.get(`${id}/${commitId}`);
    if (!release) throw new Error("Synthetic release unavailable.");
    return structuredClone(release);
  }
}

// Named rather than `export *`: the pool finds entrypoints from the module's named exports.
export { DistrictXapiRoster, DistrictPrincipalResolver, DistrictWorkshopCapabilityPolicy, DistrictApi, DistrictGuardDirectory, DistrictSchoolTools } from "../src/worker.ts";
export { default } from "../src/worker.ts";

/** The synthetic pages teachers import, by URL. Every other URL is a 404. */
export const PAGES: Readonly<Record<string, string>> = {
  "https://open-lessons.example/persuasive-writing": "Persuasive Writing Models",
};

/** The district's object, as deployed apart from its Access keys and its web. */
export class DistrictObject extends DeployedDistrictObject {
  /** What the district handed its Email Service binding, since this instance started (SCHO-189). */
  readonly #sent: Parameters<SendEmailBinding["send"]>[0][] = [];

  /** Records email instead of sending it: the deployed sender is unchanged, only the binding is a recorder. */
  protected override sendEmail(): SendEmailBinding {
    return {
      send: async (message) => {
        this.#sent.push(structuredClone(message));
        return { messageId: `test-${this.#sent.length}` };
      },
    };
  }

  /** Runs the hourly roster sync as the Cron Trigger does, and says what it did (SCHO-203). */
  async scheduledRosterSync(): Promise<{ ran: boolean; reason?: string }> {
    const outcome = await (await this.districtApp()).rostering.runScheduledSync();
    return outcome.ran ? { ran: true } : { ran: false, reason: outcome.reason };
  }

  /** The Authorization headers Hall Monitor was called with, since this instance started (SCHO-305). */
  readonly #hallMonitorAuthorizations: (string | null)[] = [];

  /** Answers Hall Monitor with the AI call guard's fake, which speaks its real wire format. */
  protected override async hallMonitorFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init);
    this.#hallMonitorAuthorizations.push(request.headers.get("authorization"));
    return fakeHallMonitor(request);
  }

  async hallMonitorAuthorizations(): Promise<(string | null)[]> {
    return [...this.#hallMonitorAuthorizations];
  }

  /** What the analytics proxy asked Cloudflare's API, since this instance started (SCHO-263). */
  readonly #analyticsRequests: { url: string; redirect: string; authorization: string | null }[] = [];

  /** A recorded Cloudflare API: one Worker's invocations, and an empty Access log. */
  protected override async analyticsFetch(request: Request): Promise<Response> {
    this.#analyticsRequests.push({ url: request.url, redirect: request.redirect, authorization: request.headers.get("authorization") });
    await request.body?.cancel();
    if (request.url === "https://api.cloudflare.com/client/v4/graphql") {
      return Response.json({
        data: {
          viewer: {
            accounts: [{
              workers: [{ sum: { requests: 120, errors: 1 }, quantiles: { cpuTimeP50: 1500, cpuTimeP99: 9000 }, avg: { sampleInterval: 1 }, dimensions: { scriptName: "educateos-district-worker" } }],
              series: [{ sum: { requests: 120, errors: 1 }, dimensions: { datetimeHour: "2026-10-28T11:00:00Z" } }],
              durableObjects: [{ sum: { requests: 80 } }],
              durableObjectStorage: [{ max: { storedBytes: 4096 }, dimensions: { date: "2026-10-28" } }],
            }],
          },
        },
        errors: null,
      });
    }
    return Response.json({ success: true, result: [] });
  }

  /** The analytics proxy's requests so far. */
  async analyticsRequests(): Promise<{ url: string; redirect: string; authorization: string | null }[]> {
    return structuredClone(this.#analyticsRequests);
  }

  /** The email recorded so far. */
  async sentEmail(): Promise<Parameters<SendEmailBinding["send"]>[0][]> {
    return structuredClone(this.#sent);
  }

  protected override accessKeys(): JWTVerifyGetKey {
    return createLocalJWKSet({ keys: [JSON.parse(this.env.TEST_ACCESS_PUBLIC_JWK) as JWK] });
  }

  /** The synthetic MCP authorization server's key (SCHO-174), in place of its JWKS URL. */
  protected override mcpIssuerKeys(): JWTVerifyGetKey {
    return createLocalJWKSet({ keys: [JSON.parse(this.env.TEST_MCP_ISSUER_PUBLIC_JWK) as JWK] });
  }

  /**
   * A synthetic LMS (SCHO-177): its OpenID configuration, a registration endpoint that assigns a
   * client and deployment, and the JWKS of the key the tests sign launches with.
   */
  protected override async platformFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init);
    if (request.url === `${LMS_ISSUER}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: LMS_ISSUER,
        authorization_endpoint: `${LMS_ISSUER}/api/lti/authorize_redirect`,
        token_endpoint: `${LMS_ISSUER}/login/oauth2/token`,
        jwks_uri: `${LMS_ISSUER}/api/lti/security/jwks`,
        registration_endpoint: `${LMS_ISSUER}/api/lti/registrations`,
      });
    }
    if (request.url === `${LMS_ISSUER}/api/lti/registrations` && request.method === "POST") {
      return Response.json({ client_id: "lms-client-1", "https://purl.imsglobal.org/spec/lti-tool-configuration": { deployment_id: "lms-deploy-1" } });
    }
    if (request.url === `${LMS_ISSUER}/api/lti/security/jwks` || request.url === PLATFORM_TOOL_JWKS_URL) return Response.json({ keys: [JSON.parse(this.env.TEST_PLATFORM_PUBLIC_JWK) as JWK] });
    // LTI Advantage services (lti-tools.test.ts): a token for any client assertion, the roster of
    // its one course, and a score endpoint that records what it is sent.
    if (request.url === `${LMS_ISSUER}/login/oauth2/token` && request.method === "POST") {
      await request.body?.cancel();
      return Response.json({ access_token: "lms-service-token", token_type: "Bearer", expires_in: 3600 });
    }
    if (request.headers.get("authorization") !== "Bearer lms-service-token") return new Response("not found", { status: 404 });
    if (request.url === LMS_MEMBERSHIPS_URL && request.method === "GET") {
      return Response.json({ context: { id: LMS_CONTEXT_ID }, members: LMS_MEMBERS });
    }
    const lineItem = request.url.startsWith(`${LMS_LINE_ITEMS_URL}/`) ? request.url.slice(LMS_LINE_ITEMS_URL.length + 1) : "";
    if (/^[0-9]+\/scores$/.test(lineItem) && request.method === "POST") {
      this.#lmsScores.push({ url: request.url, body: await request.json() });
      return new Response(null, { status: 204 });
    }
    return new Response("not found", { status: 404 });
  }

  /** The AGS scores the synthetic LMS was sent, since this instance started. */
  readonly #lmsScores: { url: string; body: unknown }[] = [];

  async lmsScores(): Promise<{ url: string; body: unknown }[]> {
    return structuredClone(this.#lmsScores);
  }

  protected override async importFetch(url: string): Promise<Response> {
    const title = PAGES[url];
    if (title === undefined) return new Response("not found", { status: 404 });
    return new Response(`<!doctype html><html lang="en"><head><title>${title}</title></head><body><p>Synthetic text.</p></body></html>`, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  /** What an LTI Platform access token lets its tool do now (SCHO-179): its tool and scopes, or `undefined`. */
  async verifyLtiServiceToken(token: string): Promise<{ toolId: string; scopes: readonly string[] } | undefined> {
    const request = new Request("https://district.example/", { headers: { authorization: `Bearer ${token}` } });
    const grant = await (await this.districtLti())?.platform?.verifyServiceRequest(request);
    return grant === undefined ? undefined : { toolId: grant.tool.id, scopes: grant.scopes };
  }

  /**
   * Seeds what a Comprehensive Learner Record asserts (ADR-0009) for `studentId`: the roster's
   * `sourcedId` for them, and a teacher-approved official grade in `offeringId`, as a roster import
   * and a teacher's grade approval would have left them. `approved: false` seeds no grade.
   */
  async seedClrRecords(studentId: string, sourcedId: string, offeringId: string, teacherId: string, approved = true): Promise<void> {
    await this.districtApp();
    // Neither store caches what it reads, so writing through a second instance is safe here.
    const stores = durableDistrictStores(this.ctx.storage, NORTHFIELD);
    const sources = await stores.rosterSources.load();
    await stores.rosterSources.save({
      ...sources,
      principals: { ...sources.principals, [studentId]: { system: "oneroster", sourcedId, lastSeenAt: "2026-06-01T00:00:00Z" } },
    } as typeof sources);
    if (!approved) return;
    const { state, version } = await stores.assessment.load();
    const at = "2026-06-10T15:00:00.000Z";
    await stores.assessment.commit({
      ...state,
      gradeVersions: [...state.gradeVersions, {
        format: "educateos.official-grade.v1",
        districtId: NORTHFIELD.district.id,
        offeringId,
        assignmentId: "asg_clr-seed",
        studentPrincipalId: studentId,
        submissionId: "sub_clr-seed",
        submissionDigest: `sha256:${"0".repeat(64)}`,
        // Each new version is the next for its assignment and student (the store's invariant).
        version: state.gradeVersions.filter((g) => g.assignmentId === "asg_clr-seed" && g.studentPrincipalId === studentId).length + 1,
        score: { points: 9, maxPoints: 10 },
        approval: { approvedBy: teacherId, approvedAt: at, channel: "http" },
      }],
    } as typeof state, version);
  }

  /**
   * Selects, installs and approves the ELA catalog seed as `admin`, so activities can align to it.
   * The catalog has no `/api` route yet; the harness approves its seeds the same way.
   */
  async approveCatalogSeed(admin: string): Promise<{ frameworkKey: string; competencyUri: string }> {
    const { catalog } = await this.districtApp();
    const release = await catalogSeedRelease("ccss-ela");
    const actor = { by: admin as PrincipalId, at: new Date().toISOString() };
    await catalog.select("ccss-ela", actor);
    await catalog.install(release, actor);
    await catalog.approve("ccss-ela", release.version, actor);
    return { frameworkKey: "ccss-ela", competencyUri: release.content.nodes![0]!.uri };
  }
}

/** Riverbend's DISTRICT_CONFIG, as its demo Worker is given it (SCHO-326). */
const RIVERBEND_CONFIG = JSON.stringify(demoDistrictConfig(DEMO_DISTRICTS.find((d) => d.slug === "riverbend")!, { adminSubject: "00000000-0000-4000-8000-000000000001" }));

/**
 * Riverbend as its own demo Worker deploys it (SCHO-326): the same object, with riverbend's
 * DISTRICT_CONFIG as demo-district-config.ts makes it and the demo districts' marketplace pin, so the
 * demo operator's seed routes can be driven against a real SQLite object.
 */
export class RiverbendDistrictObject extends DistrictObject {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, { ...env, CF_ACCESS_ISS: DEMO_ACCESS_ISSUER, DISTRICT_CONFIG: RIVERBEND_CONFIG, MARKETPLACE_TRUST: DEMO_MARKETPLACE_TRUST });
  }
}

/** Northfield with no `CLR_SIGNING_KEY` secret: its `DISTRICT_CONFIG.clr` alone issues nothing (ADR-0009). */
export class WithoutClrKeyDistrictObject extends DistrictObject {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    const { CLR_SIGNING_KEY: _, ...rest } = env;
    super(ctx, rest);
  }
}

/** Riverbend with no `DEMO_OPERATOR_TOKEN` secret: the operator routes are off. */
export class RiverbendWithoutTokenDistrictObject extends DistrictObject {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    const { DEMO_OPERATOR_TOKEN: _, ...rest } = env;
    super(ctx, { ...rest, DISTRICT_CONFIG: RIVERBEND_CONFIG, MARKETPLACE_TRUST: DEMO_MARKETPLACE_TRUST });
  }
}
