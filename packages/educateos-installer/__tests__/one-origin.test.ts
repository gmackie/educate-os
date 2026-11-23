// One origin per district (ADR-0014, SCHO-259): an install that includes the district service puts
// the district at the root of its hostname, behind the router, with the Workshop under /ai, one
// Access application, and a bypass application for the paths that check their own credential.
import { describe, expect, it } from "vitest";
import {
  ACCESS_BYPASS_PATHS,
  ACCESS_CLR_BYPASS_PATHS,
  ACCESS_MCP_BYPASS_PATHS,
  ACCESS_PAIRING_BROWSER_PATHS,
  compileDesiredState,
  type DesiredAccessApplication,
  type DesiredAccessPolicy,
  type DesiredWorker,
  type DesiredWorkerSecret,
  districtClrEnabled,
  districtMcpEnabled,
  dryRunDrift,
  install,
  rollback,
} from "../src/index.ts";
import {
  accountFor,
  configFor,
  deriveRelease,
  goldenRelease,
  mutations,
  NORTHFIELD,
  replaceModule,
  ROOT_TRUST,
  SECRETS,
  type TestRelease,
  tokenFor,
} from "./support.ts";

const DISTRICT = "educateos-district-worker";
const HOST = "educateos.northfield.example";
const SCRIPTS = {
  router: "educateos-northfield-router",
  backend: "educateos-northfield-workshop-backend",
  district: "educateos-northfield-educateos-district-worker",
};
const DISTRICT_VARS = { DISTRICT_CONFIG: JSON.stringify({ synthetic: "the district's own config, opaque to the installer" }) };
/** Before one origin, the operator supplies the district's Access pair. */
const LEGACY = {
  services: { [DISTRICT]: { enabled: true, vars: { ...DISTRICT_VARS, CF_ACCESS_ISS: "https://northfield.cloudflareaccess.com", CF_ACCESS_AUD: "aud-district" } } },
};

type ConfigOverrides = Record<string, unknown>;

function districtConfig(release: TestRelease, overrides: ConfigOverrides = {}) {
  return configFor(NORTHFIELD, release, { services: { [DISTRICT]: { enabled: true, vars: DISTRICT_VARS } }, ...overrides });
}

function compile(release: TestRelease, overrides: ConfigOverrides = {}) {
  const desired = compileDesiredState(release.manifest, districtConfig(release, overrides));
  const byKey = new Map(desired.resources.map((r) => [r.key, r]));
  return {
    desired,
    order: desired.resources.map((r) => r.key),
    worker: (pkg: string) => byKey.get(`worker:${pkg}`) as DesiredWorker,
    app: (key: string) => byKey.get(key) as DesiredAccessApplication | undefined,
    policy: (key: string) => byKey.get(key) as DesiredAccessPolicy | undefined,
    secret: (key: string) => byKey.get(key) as DesiredWorkerSecret | undefined,
  };
}

const binding = (worker: { bindings: { name: string }[] } | undefined, name: string) => worker?.bindings.find((b) => b.name === name);
/** A plain-text binding's value, parsed as JSON. */
const jsonVar = (worker: { bindings: { name: string }[] } | undefined, name: string): unknown =>
  JSON.parse(String((binding(worker, name) as { text?: unknown } | undefined)?.text));

/** The golden release as a release from before ADR-0014, which carries no one-origin wiring. */
async function legacyRelease(base: TestRelease, releaseId = "r000000-legacy") {
  return await deriveRelease(base, releaseId, (m) => {
    delete m.workers.router!.districtOrigin;
  });
}

function setup() {
  const fake = accountFor(NORTHFIELD);
  const { tokens } = tokenFor(fake, "district-run");
  const api = fake.api(tokens);
  const options = (release: TestRelease, overrides: ConfigOverrides = {}) => ({
    api,
    config: districtConfig(release, overrides),
    manifest: release.manifest,
    artifacts: release.artifacts,
    secrets: SECRETS,
  });
  const run = (release: TestRelease, overrides: ConfigOverrides = {}) => install(options(release, overrides));
  return { fake, api, run, options };
}

describe("one-origin desired state", () => {
  it("binds the router to the district, serves the Workshop built for /ai, and runs the router first for every path", async () => {
    const release = await goldenRelease();
    const { worker, order } = compile(release);

    const router = worker("router");
    expect(binding(router, "DISTRICT")).toEqual({ type: "service", name: "DISTRICT", service: SCRIPTS.district });
    expect(router.dependsOn).toContain(`worker:${DISTRICT}`);
    expect(router.assets?.config).toEqual({ not_found_handling: "single-page-application", run_worker_first: true });
    expect(router.assets?.manifest).toEqual(release.manifest.workers.router!.assetsConfig!.variants["access-ai"]!.manifest);
    expect(binding(router, "AI_ENABLED")).toBeUndefined();
    expect(binding(worker("workshop-backend"), "PUBLIC_BASE_PATH")).toEqual({ type: "plain_text", name: "PUBLIC_BASE_PATH", text: "/ai" });
    expect(order.indexOf(`worker:${DISTRICT}`)).toBeLessThan(order.indexOf("worker:router"));
  });

  it("serves the district's own UIs from the district, running it first only on its own routes", async () => {
    const release = await goldenRelease();
    const ui = release.manifest.workers[DISTRICT]!.assetsConfig!;
    expect(compile(release).worker(DISTRICT).assets).toEqual({
      manifest: ui.variants.spa!.manifest,
      config: { not_found_handling: "single-page-application", run_worker_first: ui.run_worker_first },
    });
    expect(ui.run_worker_first).toEqual(["/api/*", "/healthz", "/lti/*", "/.well-known/educateos.json", "/connect-phone", "/mcp", "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server", "/.well-known/jwks.json", "/oauth/*"]);
    // A release from before the district carried its UIs installs it without assets, as before.
    const old = await deriveRelease(release, "r000002-noui", (manifest) => {
      delete manifest.workers[DISTRICT]!.assetsConfig;
    });
    expect(compile(old).worker(DISTRICT).assets).toBeUndefined();
  });

  it("gives the district the one application's issuer and audience, its school manifest and a generated device key", async () => {
    const release = await goldenRelease();
    const { worker, secret, desired } = compile(release);
    const district = worker(DISTRICT);
    expect(binding(district, "CF_ACCESS_ISS")).toEqual({ type: "plain_text", name: "CF_ACCESS_ISS", text: "https://northfield.cloudflareaccess.com" });
    expect(binding(district, "CF_ACCESS_AUD")).toEqual({ type: "plain_text", name: "CF_ACCESS_AUD", text: { ref: "access:application", output: "aud" } });
    expect(district.dependsOn).toContain("access:application");
    expect(jsonVar(district, "SCHOOL_MANIFEST"))
      .toEqual({ origin: `https://${HOST}`, features: { ai: true } });
    expect(binding(district, "DISTRICT_CONFIG")).toEqual({ type: "plain_text", name: "DISTRICT_CONFIG", text: DISTRICT_VARS.DISTRICT_CONFIG });
    expect(secret(`secret:${DISTRICT}:DEVICE_TOKEN_SECRET`)).toMatchObject({ scriptName: SCRIPTS.district, generated: true });
    // The operator is asked for neither the Access pair nor the generated key.
    expect(desired.inputs.filter((i) => i.pkgName === DISTRICT).map((i) => [i.name, i.kind === "secret" && i.generated]))
      .toEqual([["DISTRICT_CONFIG", false], ["DEVICE_TOKEN_SECRET", true]]);
  });

  it("serves the LTI Tool from the public origin, or keeps an origin LMS platforms already registered", async () => {
    const release = await goldenRelease();
    expect(binding(compile(release).worker(DISTRICT), "LTI_TOOL_ORIGIN"))
      .toEqual({ type: "plain_text", name: "LTI_TOOL_ORIGIN", text: `https://${HOST}` });
    // The managed alias is not the public origin, so it doesn't move the Tool.
    expect(binding(compile(release, { managedHostname: { slug: "northfield" } }).worker(DISTRICT), "LTI_TOOL_ORIGIN"))
      .toMatchObject({ text: `https://${HOST}` });
    expect(binding(compile(release, { ltiToolOrigin: "https://district.schoolos.gmac.io" }).worker(DISTRICT), "LTI_TOOL_ORIGIN"))
      .toMatchObject({ text: "https://district.schoolos.gmac.io" });
  });

  it("refuses an LTI origin that isn't a bare https origin, one without one origin, and one in the district's vars", async () => {
    const release = await goldenRelease();
    for (const ltiToolOrigin of ["https://district.example/", "https://district.example/lti", "http://district.example", "district.example"]) {
      expect(() => compile(release, { ltiToolOrigin }), ltiToolOrigin).toThrow();
    }
    expect(() => compileDesiredState(release.manifest, configFor(NORTHFIELD, release, { ltiToolOrigin: "https://district.example" })))
      .toThrow(/ltiToolOrigin is for the district's LTI Tool, which only a one-origin install serves/);
    expect(() => compile(release, { services: { [DISTRICT]: { enabled: true, vars: { ...DISTRICT_VARS, LTI_TOOL_ORIGIN: "https://district.example" } } } }))
      .toThrow(/the installer sets LTI_TOOL_ORIGIN on a one-origin install; remove it from the config \(set ltiToolOrigin/);
  });

  it("exempts the self-authenticating paths from Access and keeps the pairing browser endpoints behind it, on every hostname", async () => {
    const release = await goldenRelease();
    const { app, policy, order } = compile(release, { managedHostname: { slug: "northfield" } });
    const hosts = [HOST, "northfield.educateos.io"];

    expect(app("access:application")?.destinations).toEqual([
      ...hosts,
      ...ACCESS_PAIRING_BROWSER_PATHS.flatMap((path) => hosts.map((host) => host + path)),
    ]);
    expect(app("access:application")?.destinations).toContain(`${HOST}/api/pair/rooms/*/approve`);

    const bypass = app("access:application:bypass")!;
    expect(bypass).toMatchObject({ name: "educateos-northfield-bypass", domain: `${HOST}/healthz`, policyKey: "access:policy:bypass" });
    expect(bypass.destinations.toSorted()).toEqual(hosts.flatMap((host) => [
      "/healthz", "/.well-known/educateos.json", "/lti/*", "/api/m/*", "/api/pair/*", "/api/pair/rooms/*", "/api/ops/*",
    ].map((path) => host + path)).toSorted());
    expect(ACCESS_BYPASS_PATHS).toHaveLength(7);
    expect(policy("access:policy:bypass")?.spec).toEqual({ name: "educateos-northfield-bypass", decision: "bypass", include: [{ everyone: {} }] });
    // The members policy is unchanged.
    expect(policy("access:policy")?.spec).toMatchObject({ decision: "allow", include: [{ email_domain: { domain: "northfield.example" } }] });

    // The bypass is in place before either hostname serves.
    expect(order.indexOf("access:application:bypass")).toBeLessThan(order.indexOf("domain:public"));
    expect(order.indexOf("access:application:bypass")).toBeLessThan(order.indexOf("domain:managed"));
  });

  it("exempts the MCP endpoint and its metadata from Access only when DISTRICT_CONFIG has mcp", async () => {
    const release = await goldenRelease();
    const mcpVars = { DISTRICT_CONFIG: JSON.stringify({ synthetic: true, mcp: { origin: `https://${HOST}`, issuer: "https://id.northfield.example" } }) };
    const withMcp = (vars: Record<string, string>, overrides: ConfigOverrides = {}) =>
      compile(release, { services: { [DISTRICT]: { enabled: true, vars } }, ...overrides }).app("access:application:bypass")!;
    const hosts = [HOST, "northfield.educateos.io"];

    const on = withMcp(mcpVars, { managedHostname: { slug: "northfield" } });
    expect(on.destinations.toSorted()).toEqual(hosts.flatMap((host) => [
      ...ACCESS_BYPASS_PATHS,
      "/mcp",
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-authorization-server",
      "/.well-known/jwks.json",
      "/oauth/register",
      "/oauth/token",
      "/oauth/revoke",
    ].map((path) => host + path)).toSorted());
    expect(ACCESS_MCP_BYPASS_PATHS).toHaveLength(8);
    // /oauth/authorize stays behind Cloudflare Access so staff authenticate before consenting.
    expect(on.destinations.some((d) => d.includes("/oauth/authorize"))).toBe(false);
    // The main application doesn't list them, so nothing more specific puts them back behind Access.
    expect(compile(release, { services: { [DISTRICT]: { enabled: true, vars: mcpVars } } }).app("access:application")!.destinations
      .some((d) => d.includes("/mcp") || d.includes("oauth-protected-resource"))).toBe(false);

    // Without mcp (absent, null, or a config that isn't JSON) the bypass is exactly as before.
    for (const config of [DISTRICT_VARS.DISTRICT_CONFIG, JSON.stringify({ mcp: null }), "not json", JSON.stringify({ mcp: [] })]) {
      expect(withMcp({ DISTRICT_CONFIG: config }).destinations.toSorted(), config)
        .toEqual(ACCESS_BYPASS_PATHS.map((path) => HOST + path).toSorted());
    }
    expect(districtMcpEnabled(undefined)).toBe(false);
  });

  it("exempts the CLR issuer's verification documents from Access only when DISTRICT_CONFIG has clr (ADR-0009)", async () => {
    const release = await goldenRelease();
    const bypass = (config: string) =>
      compile(release, { services: { [DISTRICT]: { enabled: true, vars: { DISTRICT_CONFIG: config } } } }).app("access:application:bypass")!.destinations.toSorted();
    expect(bypass(JSON.stringify({ synthetic: true, clr: { origin: `https://${HOST}` } })))
      .toEqual([...ACCESS_BYPASS_PATHS, "/.well-known/did.json", "/credentials/issuer", "/credentials/jwks.json", "/credentials/status/1"].map((path) => HOST + path).toSorted());
    expect(ACCESS_CLR_BYPASS_PATHS).toHaveLength(4);
    for (const config of [DISTRICT_VARS.DISTRICT_CONFIG, JSON.stringify({ clr: null }), "not json"]) {
      expect(bypass(config), config).toEqual(ACCESS_BYPASS_PATHS.map((path) => HOST + path).toSorted());
    }
    expect(districtClrEnabled(undefined)).toBe(false);
  });

  it("lists the district's bootstrap administrators in the backend's ADMINS by principal (SCHO-441)", async () => {
    const release = await goldenRelease();
    const admins = (config: string) => {
      const backend = compile(release, { services: { [DISTRICT]: { enabled: true, vars: { DISTRICT_CONFIG: config } } } }).worker("workshop-backend");
      return (binding(backend, "ADMINS") as { json?: unknown } | undefined)?.json;
    };
    const bootstrapAdmins = [
      { principalId: "prn_first-admin", displayName: "Avery Admin", email: "avery.admin@northfield.example" },
      { principalId: "not a principal id", displayName: "X", email: "x@northfield.example" },
    ];
    expect(admins(JSON.stringify({ synthetic: true, bootstrapAdmins })))
      .toEqual(["avery.admin@northfield.example", "principal:prn_first-admin"]);
    // Without bootstrapAdmins, or with a config that isn't JSON, ADMINS is the install's emails.
    for (const config of [DISTRICT_VARS.DISTRICT_CONFIG, "not json", JSON.stringify({ bootstrapAdmins: "prn_x" })]) {
      expect(admins(config), config).toEqual(["avery.admin@northfield.example"]);
    }
  });

  it("adds the MCP bypass to an installed district when DISTRICT_CONFIG gains mcp, and removes it when it loses it", async () => {
    const release = await goldenRelease();
    const { fake, options, run } = setup();
    const mcpOn = { services: { [DISTRICT]: { enabled: true, vars: { DISTRICT_CONFIG: JSON.stringify({ synthetic: true, mcp: { origin: `https://${HOST}` } }) } } } };
    const mcpPaths = ACCESS_MCP_BYPASS_PATHS.map((path) => HOST + path);
    const bypass = () => fake.accessApplication("educateos-northfield-bypass")!.destinations;

    expect((await run(release)).status).toBe("applied");
    expect(bypass().filter((d) => mcpPaths.includes(d))).toEqual([]);

    const drift = await dryRunDrift(options(release, mcpOn), release.sha256);
    expect(drift.changes).toEqual(expect.arrayContaining([expect.objectContaining({ resource: "access:application:bypass", action: "update" })]));
    expect((await run(release, mcpOn)).status).toBe("applied");
    expect(bypass()).toEqual(expect.arrayContaining(mcpPaths));
    expect(bypass()).toHaveLength(ACCESS_BYPASS_PATHS.length + ACCESS_MCP_BYPASS_PATHS.length);
    // The main application is unchanged, so its audience is too.
    expect(fake.accessApplication("educateos-northfield")!.destinations.some((d) => d.includes("/mcp"))).toBe(false);

    expect((await run(release)).status).toBe("applied");
    expect(bypass().filter((d) => mcpPaths.includes(d))).toEqual([]);
  });

  it("admits listed people beside or instead of whole domains, and refuses a policy admitting nobody", async () => {
    const release = await goldenRelease();
    const people = ["owner@example.com", "teacher@agents.example"];
    const { policy } = compile(release, { access: { teamName: "northfield", allowedEmails: people } });
    expect(policy("access:policy")?.spec).toEqual({
      name: "educateos-northfield-members", decision: "allow", include: people.map((email) => ({ email: { email } })),
    });
    const both = compile(release, { access: { teamName: "northfield", allowedEmailDomains: ["northfield.example"], allowedEmails: [people[0]] } });
    expect(both.policy("access:policy")?.spec.include).toEqual([{ email_domain: { domain: "northfield.example" } }, { email: { email: people[0] } }]);
    expect(() => compile(release, { access: { teamName: "northfield" } })).toThrow();
  });

  it("gives the district the marketplace release keys it verifies listings against, only when configured", async () => {
    const release = await goldenRelease();
    expect(binding(compile(release).worker(DISTRICT), "MARKETPLACE_TRUST")).toBeUndefined();
    const { worker } = compile(release, { marketplaceTrust: ROOT_TRUST });
    expect(jsonVar(worker(DISTRICT), "MARKETPLACE_TRUST")).toEqual(JSON.parse(JSON.stringify(ROOT_TRUST)));
  });

  it("turns AI off: the router serves the not-enabled page linking to the demo, and the manifest says so", async () => {
    const release = await goldenRelease();
    const { worker } = compile(release, { ai: { enabled: false, demoUrl: "https://northfield.educateos.io/ai/" } });
    expect(binding(worker("router"), "AI_ENABLED")).toEqual({ type: "plain_text", name: "AI_ENABLED", text: "false" });
    expect(binding(worker("router"), "AI_DEMO_URL")).toEqual({ type: "plain_text", name: "AI_DEMO_URL", text: "https://northfield.educateos.io/ai/" });
    expect(jsonVar(worker(DISTRICT), "SCHOOL_MANIFEST")).toMatchObject({ features: { ai: false } });
    // The Workshop's Workers stay: the district's services are bound through the backend.
    expect(worker("workshop-backend")).toBeDefined();
    expect(binding(worker("router"), "WORKSHOP_BACKEND")).toBeDefined();
    expect(binding(compile(release, { ai: { enabled: false } }).worker("router"), "AI_DEMO_URL")).toBeUndefined();
  });

  it("refuses AI off without the district, Access values the installer sets, and a non-https demo URL", async () => {
    const release = await goldenRelease();
    expect(() => compileDesiredState(release.manifest, configFor(NORTHFIELD, release, { ai: { enabled: false } })))
      .toThrow(/AI can be turned off only on a one-origin install/);
    expect(() => compile(release, { services: { [DISTRICT]: { enabled: true, vars: { ...DISTRICT_VARS, CF_ACCESS_AUD: "aud" } } } }))
      .toThrow(/the installer sets CF_ACCESS_AUD on a one-origin install/);
    expect(() => compile(release, { ai: { enabled: false, demoUrl: "http://demo.example" } })).toThrow();
  });

  it("leaves an install without the district, or a release from before one origin, as it was", async () => {
    const release = await goldenRelease();
    const plain = compileDesiredState(release.manifest, configFor(NORTHFIELD, release));
    const legacy = await legacyRelease(release);
    const old = compileDesiredState(legacy.manifest, districtConfig(legacy, LEGACY));
    for (const desired of [plain, old]) {
      const router = desired.resources.find((r): r is DesiredWorker => r.kind === "worker_script" && r.role === "router")!;
      expect(binding(router, "DISTRICT")).toBeUndefined();
      expect(router.assets?.config.run_worker_first).toEqual(release.manifest.workers.router!.assetsConfig!.run_worker_first);
      expect(router.assets?.manifest).toEqual(release.manifest.workers.router!.assetsConfig!.variants.access!.manifest);
      expect(desired.resources.some((r) => r.key.startsWith("access:") && r.key.endsWith(":bypass"))).toBe(false);
      const app = desired.resources.find((r) => r.key === "access:application") as DesiredAccessApplication;
      expect(app.destinations).toEqual([HOST]);
      const backend = desired.resources.find((r): r is DesiredWorker => r.key === "worker:workshop-backend")!;
      expect(binding(backend, "PUBLIC_BASE_PATH")).toBeUndefined();
    }
    // Before one origin, the operator supplies the district's Access pair, as before.
    expect(old.inputs.filter((i) => i.pkgName === DISTRICT).map((i) => i.name)).toEqual(["DISTRICT_CONFIG", "CF_ACCESS_ISS", "CF_ACCESS_AUD", "DEVICE_TOKEN_SECRET"]);
  });
});

describe("one-origin install", () => {
  it("installs the district behind the router with a generated device key, and a second run changes nothing", async () => {
    const release = await goldenRelease();
    const { fake, run } = setup();

    const report = await run(release);
    expect(report.status).toBe("applied");
    expect(report.preflight.blocking).toEqual([]);

    const router = fake.worker(SCRIPTS.router)!;
    expect(binding(router, "DISTRICT")).toMatchObject({ type: "service", service: SCRIPTS.district });
    expect(router.assetsConfig).toEqual({ not_found_handling: "single-page-application", run_worker_first: true });
    expect(fake.serving(HOST)?.scriptName).toBe(SCRIPTS.router);

    const district = fake.worker(SCRIPTS.district)!;
    expect(district.secretNames).toEqual(["DEVICE_TOKEN_SECRET"]);
    const key = fake.secretValue(SCRIPTS.district, "DEVICE_TOKEN_SECRET")!;
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The district accepts exactly the one application's audience.
    expect(binding(district, "CF_ACCESS_AUD")).toMatchObject({ text: fake.accessApplication("educateos-northfield")!.aud });
    expect(binding(district, "LTI_TOOL_ORIGIN")).toMatchObject({ text: `https://${HOST}` });
    // Its pages: the student app at the root (and as the single-page fallback), the admin console
    // and Teacher Studio under their prefixes, and its own routes left to the Worker (SCHO-318).
    expect(district.assetPaths).toEqual(["/admin/index.html", "/index.html", "/teach/index.html"]);
    expect(fake.assetFor(SCRIPTS.district, "/")).toBe("/index.html");
    expect(fake.assetFor(SCRIPTS.district, "/classes/7")).toBe("/index.html");
    expect(fake.assetFor(SCRIPTS.district, "/admin/")).toBe("/admin/index.html");
    expect(fake.assetFor(SCRIPTS.district, "/teach/")).toBe("/teach/index.html");
    for (const path of ["/api/me", "/healthz", "/lti/launch", "/.well-known/educateos.json", "/connect-phone"]) {
      expect(fake.assetFor(SCRIPTS.district, path), path).toBeUndefined();
    }
    expect(fake.accessApplication("educateos-northfield-bypass")?.destinations).toContain(`${HOST}/api/m/*`);
    // No plan or report carries the generated value.
    expect(JSON.stringify(report)).not.toContain(key);

    const again = await run(release);
    expect(again.status).toBe("applied");
    expect(again.plan!.steps.filter((s) => s.action !== "noop")).toEqual([]);
    expect(fake.secretValue(SCRIPTS.district, "DEVICE_TOKEN_SECRET")).toBe(key);
  });

  it("moves the LTI Tool to a registered origin and back with a district update only", async () => {
    const release = await goldenRelease();
    const { fake, options, run } = setup();
    await run(release);

    const drift = await dryRunDrift(options(release, { ltiToolOrigin: "https://district.schoolos.gmac.io" }), release.sha256);
    expect(drift.changes).toEqual([expect.objectContaining({ resource: `worker:${DISTRICT}`, action: "update" })]);
    await run(release, { ltiToolOrigin: "https://district.schoolos.gmac.io" });
    expect(binding(fake.worker(SCRIPTS.district), "LTI_TOOL_ORIGIN")).toMatchObject({ text: "https://district.schoolos.gmac.io" });

    await run(release);
    expect(binding(fake.worker(SCRIPTS.district), "LTI_TOOL_ORIGIN")).toMatchObject({ text: `https://${HOST}` });
  });

  it("uses a supplied device key instead of generating one", async () => {
    const release = await goldenRelease();
    const { fake, api } = setup();
    const supplied = "a-district-chosen-device-token-key-of-enough-length";
    const report = await install({
      api,
      config: districtConfig(release),
      manifest: release.manifest,
      artifacts: release.artifacts,
      secrets: { get: (pkg, name) => (pkg === DISTRICT && name === "DEVICE_TOKEN_SECRET" ? supplied : SECRETS.get(pkg, name)) },
    });
    expect(report.status).toBe("applied");
    expect(fake.secretValue(SCRIPTS.district, "DEVICE_TOKEN_SECRET")).toBe(supplied);
  });

  it("plans the move of an existing install to one origin, and repairs a removed DISTRICT binding as drift", async () => {
    const golden = await goldenRelease();
    const legacy = await legacyRelease(golden);
    const { fake, options, run } = setup();
    expect((await run(legacy, LEGACY)).status).toBe("applied");
    expect(binding(fake.worker(SCRIPTS.router), "DISTRICT")).toBeUndefined();

    const drift = await dryRunDrift(options(golden), golden.sha256);
    expect(drift.ready).toBe(true);
    const changes = new Map(drift.changes.map((c) => [c.resource, c]));
    expect(changes.get("access:policy:bypass")?.action).toBe("create");
    expect(changes.get("access:application:bypass")?.action).toBe("create");
    expect(changes.get("access:application")).toMatchObject({ action: "update", reason: "hostnames or policy differ" });
    expect(changes.get("worker:router")).toMatchObject({ action: "update", reason: expect.stringContaining(`binds DISTRICT to ${SCRIPTS.district}`) });

    expect((await run(golden)).status).toBe("applied");
    fake.editWorkerBindings(SCRIPTS.router, (bindings) => bindings.filter((b) => b.name !== "DISTRICT"));
    const removed = await dryRunDrift(options(golden), golden.sha256);
    expect(removed.changes).toEqual([
      expect.objectContaining({ resource: "worker:router", action: "update", reason: `drift: binds DISTRICT to ${SCRIPTS.district}` }),
    ]);
    expect((await run(golden)).status).toBe("applied");
    expect(binding(fake.worker(SCRIPTS.router), "DISTRICT")).toBeDefined();
  });

  it("rolls the router back to its version from before one origin", async () => {
    const golden = await goldenRelease();
    const legacy = await legacyRelease(golden);
    const next = await deriveRelease(golden, "r000001-fixture", (m, a) => replaceModule(m, a, "router", "export default {}; // r1\n"));
    const { fake, api, run } = setup();
    expect((await run(legacy, LEGACY)).status).toBe("applied");
    expect((await run(next)).status).toBe("applied");
    expect(binding(fake.worker(SCRIPTS.router), "DISTRICT")).toBeDefined();
    const before = mutations(fake).length;

    const done = await rollback({ api, config: districtConfig(next), current: next.manifest, previous: legacy.manifest });
    expect(done.plan.blocked).toEqual([]);
    expect(mutations(fake).length).toBeGreaterThan(before);
    expect(fake.worker(SCRIPTS.router)!.releaseId).toBe(legacy.manifest.releaseId);
    expect(binding(fake.worker(SCRIPTS.router), "DISTRICT")).toBeUndefined();
    // The device key survives: secrets are kept across versions.
    expect(fake.worker(SCRIPTS.district)!.secretNames).toEqual(["DEVICE_TOKEN_SECRET"]);
  });
});
