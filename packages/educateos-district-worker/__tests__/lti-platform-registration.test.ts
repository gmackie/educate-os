// LTI Dynamic Registration of a third-party tool with the district's LTI Platform (ADR-0018 phase
// 3, issue #491), end to end in workerd over the district's real SQLite Durable Object, with
// `FakeLtiTool` playing the tool: a district admin creates a single-use registration invitation, the
// tool reads the platform's OpenID configuration and registers itself with the token, and the tool
// it becomes is pending, refused at the authorization endpoint, the token endpoint and every
// service, and deployed nowhere, until the admin approves it. Then the admin deploys it to one
// offering, which lists it for its students and teachers, and a student launches it. A reused,
// unknown or missing token is refused, and only an admin may invite, approve or reject.

import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT, type JWK } from "jose";
import { describe, expect, it } from "vitest";
import { NORTHFIELD } from "@educateos/fixtures";
import { FakeLtiTool, FakeLtiToolError, PlatformKeyRing } from "@educateos/provider-fakes";
import { startDistrict } from "../src/district.ts";
import { ACCESS_AUDIENCE, ACCESS_AUDIENCES, ACCESS_ISSUER, LTI_TOOL_ORIGIN, PLATFORM_TOOL_JWKS_URL, TEST_CONFIG } from "./fixtures.ts";

const ADMIN = "prn_nf-district-admin";
const AMARA = "prn_nf-student-amara";
const MORGAN = "prn_nf-morgan-lee";
const RIVERA = "prn_nf-teacher-rivera";
const OFFERING = "off_nf-bio-fall-p2";
const OTHER_OFFERING = "off_nf-bio-spring-p4";
const PLATFORM = `${LTI_TOOL_ORIGIN}/lti/platform`;
const CONFIGURATION_URL = `${PLATFORM}/.well-known/openid-configuration`;
const NRPS_SCOPE = "https://purl.imsglobal.org/spec/lti-nrps/scope/contextmembership.readonly";
const SCORE_SCOPE = "https://purl.imsglobal.org/spec/lti-ags/scope/score";
const TOOL_ORIGIN = new URL(PLATFORM_TOOL_JWKS_URL).origin;

/** Fetches through the Worker and reads the whole body, so no request stays open in the object. */
async function fetchWorker(input: string, init?: RequestInit): Promise<Response> {
  const response = await SELF.fetch(input, { redirect: "manual", ...init });
  const body = await response.arrayBuffer();
  return new Response(response.status === 204 ? null : body, { status: response.status, headers: response.headers });
}

/** An Access assertion for a Northfield principal, signed with this run's key. */
async function signIn(principalId: string): Promise<string> {
  const subject = NORTHFIELD.principals.find((p) => p.id === principalId)!.externalIdentities[0]!.subject;
  const key = await importJWK(JSON.parse(env.TEST_ACCESS_PRIVATE_JWK) as JWK, "RS256");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ iss: ACCESS_ISSUER, aud: ACCESS_AUDIENCE, sub: subject, iat: now, exp: now + 300 })
    .setProtectedHeader({ alg: "RS256", kid: "test-access-key" })
    .sign(key);
}

async function api(principalId: string, method: "GET" | "POST", path: string, body: unknown = {}): Promise<Response> {
  return fetchWorker(`${LTI_TOOL_ORIGIN}${path}`, {
    method,
    headers: { "cf-access-jwt-assertion": await signIn(principalId), "content-type": "application/json" },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  });
}

interface Invitation {
  initiationHint: string;
  openidConfigurationUrl: string;
  registrationToken: string;
  expiresAt: string;
}

async function invite(principalId = ADMIN): Promise<Invitation> {
  const response = await api(principalId, "POST", "/api/lti/platform-registration-invitations");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return response.json();
}

/** A fake tool on the origin whose JWKS the test district's fetch publishes, so its client assertions verify. */
async function fakeTool(): Promise<FakeLtiTool> {
  const jwk = JSON.parse(env.TEST_PLATFORM_PRIVATE_JWK) as JWK;
  const keys = new PlatformKeyRing({
    kid: jwk.kid!,
    privateKey: (await importJWK(jwk, "RS256")) as CryptoKey,
    publicJwk: JSON.parse(env.TEST_PLATFORM_PUBLIC_JWK) as JWK,
  });
  return FakeLtiTool.create({
    origin: TOOL_ORIGIN,
    name: "PlayTrek (fake)",
    platformIssuer: LTI_TOOL_ORIGIN,
    platformAuthUrl: `${PLATFORM}/auth`,
    platformTokenUrl: `${PLATFORM}/token`,
    platformJwks: async () => (await fetchWorker(`${PLATFORM}/jwks`)).json() as Promise<{ keys: JWK[] }>,
    fetch: fetchWorker,
    keys,
  });
}

/** Posts a client registration to the registration endpoint as-is. */
function postRegistration(body: unknown, authorization?: string): Promise<Response> {
  return fetchWorker(`${PLATFORM}/register`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authorization === undefined ? {} : { authorization } },
    body: JSON.stringify(body),
  });
}

interface ListedTool { id: string; status: string; approval: string; source: string; name: string; requestedScopes?: string[] }

async function listedTools(): Promise<ListedTool[]> {
  const response = await api(ADMIN, "GET", "/api/lti/platform-tools");
  expect(response.status).toBe(200);
  return ((await response.json()) as { tools: ListedTool[] }).tools;
}

async function offeringTools(principalId: string, offeringId = OFFERING): Promise<Response> {
  return api(principalId, "GET", `/api/lti/offerings/${offeringId}/platform-tools`);
}

/** Expects `call` to be refused with `reason`. */
async function expectRefused(call: Promise<unknown>, reason: string): Promise<void> {
  const error = await call.then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(FakeLtiToolError);
  expect((error as FakeLtiToolError).reason).toBe(reason);
}

/** A tool registered by dynamic registration, still pending. */
async function pendingTool(): Promise<FakeLtiTool> {
  const tool = await fakeTool();
  await tool.dynamicRegistration((await invite()).initiationHint, [NRPS_SCOPE, SCORE_SCOPE]);
  return tool;
}

describe("dynamic registration with the district's LTI Platform", () => {
  it("publishes the platform's OpenID configuration without sign-in", async () => {
    const response = await fetchWorker(CONFIGURATION_URL);
    expect(response.status).toBe(200);
    const configuration = (await response.json()) as Record<string, unknown>;
    expect(configuration).toMatchObject({
      issuer: LTI_TOOL_ORIGIN,
      authorization_endpoint: `${PLATFORM}/auth`,
      token_endpoint: `${PLATFORM}/token`,
      jwks_uri: `${PLATFORM}/jwks`,
      registration_endpoint: `${PLATFORM}/register`,
      response_types_supported: ["id_token"],
      id_token_signing_alg_values_supported: ["RS256"],
      token_endpoint_auth_methods_supported: ["private_key_jwt"],
      "https://purl.imsglobal.org/spec/lti-platform-configuration": {
        product_family_code: "educateos",
        version: "1.0",
        messages_supported: [{ type: "LtiResourceLinkRequest" }, { type: "LtiDeepLinkingRequest" }],
      },
    });
    expect(configuration.scopes_supported).toEqual(expect.arrayContaining([
      "https://purl.imsglobal.org/spec/lti-ags/scope/lineitem",
      "https://purl.imsglobal.org/spec/lti-ags/scope/result.readonly",
      SCORE_SCOPE,
      NRPS_SCOPE,
    ]));
    expect(configuration.claims_supported).toEqual(expect.arrayContaining(["iss", "sub", "aud", "name", "email"]));
    // The Tool's own endpoints are unchanged beside it.
    expect((await fetchWorker(`${LTI_TOOL_ORIGIN}/lti/jwks`)).status).toBe(200);
  });

  it("registers a tool as pending, refused everywhere until an admin approves and deploys it, then launches a student", async () => {
    const invitation = await invite();
    expect(invitation.openidConfigurationUrl).toBe(CONFIGURATION_URL);
    expect(invitation.registrationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const expiresIn = Date.parse(invitation.expiresAt) - Date.now();
    expect(expiresIn).toBeGreaterThan(59 * 60_000);
    expect(expiresIn).toBeLessThanOrEqual(60 * 60_000);
    const hint = new URLSearchParams(invitation.initiationHint);
    expect(hint.get("openid_configuration")).toBe(CONFIGURATION_URL);
    expect(hint.get("registration_token")).toBe(invitation.registrationToken);

    const tool = await fakeTool();
    const { response } = await tool.dynamicRegistration(invitation.initiationHint, [NRPS_SCOPE, SCORE_SCOPE, "https://example.com/not-offered"]);
    expect(tool.clientId).toMatch(/^ltt_[A-Za-z0-9_-]{22}$/);
    expect(response).toMatchObject({
      client_id: tool.clientId,
      client_name: "PlayTrek (fake)",
      initiate_login_uri: tool.loginUrl,
      redirect_uris: [tool.launchUrl],
      jwks_uri: PLATFORM_TOOL_JWKS_URL,
      token_endpoint_auth_method: "private_key_jwt",
      scope: `${NRPS_SCOPE} ${SCORE_SCOPE}`,
      "https://purl.imsglobal.org/spec/lti-tool-configuration": { domain: new URL(TOOL_ORIGIN).host, target_link_uri: tool.launchUrl },
    });
    // Not deployed, so no deployment ID yet.
    expect(JSON.stringify(response)).not.toContain("deployment_id");

    const listed = (await listedTools()).find((t) => t.id === tool.clientId)!;
    expect(listed).toMatchObject({ status: "active", approval: "pending", source: "dynamic-registration", name: "PlayTrek (fake)" });
    expect(listed.requestedScopes).toEqual([NRPS_SCOPE, SCORE_SCOPE]);

    // Pending: no deployment, no token, no launch, no service.
    const early = await api(ADMIN, "POST", "/api/lti/platform-deployments", { toolId: tool.clientId, offerings: [OFFERING], services: { nrps: true } });
    expect(early.status).toBe(409);
    await expectRefused(tool.serviceToken([NRPS_SCOPE]), "token refused (invalid_client)");
    const auth = await fetchWorker(`${PLATFORM}/auth?${new URLSearchParams({
      scope: "openid", response_type: "id_token", response_mode: "form_post", prompt: "none", client_id: tool.clientId!,
      redirect_uri: tool.launchUrl, login_hint: "anyone", lti_message_hint: "anything", nonce: "n",
    })}`);
    expect(auth.status).toBe(403);
    expect(await auth.text()).not.toContain("id_token");
    expect((await fetchWorker(`${PLATFORM}/nrps/ltd_aaaaaaaaaaaaaaaaaaaaaa/${OFFERING}/memberships`)).status).toBe(401);
    expect((await fetchWorker(`${PLATFORM}/ags/ltd_aaaaaaaaaaaaaaaaaaaaaa/${OFFERING}/lineitems`)).status).toBe(401);
    expect(await (await offeringTools(AMARA)).json()).not.toContainEqual(expect.objectContaining({ toolId: tool.clientId }));

    // Only an admin approves.
    expect((await api(MORGAN, "POST", `/api/lti/platform-tools/${tool.clientId}/approve`)).status).toBe(403);
    const approved = await api(ADMIN, "POST", `/api/lti/platform-tools/${tool.clientId}/approve`);
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ approval: "approved", status: "active" });
    // Approved but not deployed: still nothing to launch, and no service to grant a token for.
    expect(await (await offeringTools(AMARA)).json()).not.toContainEqual(expect.objectContaining({ toolId: tool.clientId }));
    await expectRefused(tool.serviceToken([NRPS_SCOPE]), "token refused (unauthorized_client)");

    const deployed = await api(ADMIN, "POST", "/api/lti/platform-deployments", {
      toolId: tool.clientId,
      offerings: [OFFERING],
      services: { nrps: true, agsLineItems: true, agsResults: true, agsScores: true },
    });
    expect(deployed.status).toBe(200);
    const deploymentId = ((await deployed.json()) as { id: string }).id;
    tool.deploymentIds.push(deploymentId);

    // The class lists it for its student and its teacher, by exactly this shape.
    for (const principalId of [AMARA, MORGAN]) {
      const listing = await offeringTools(principalId);
      expect(listing.status).toBe(200);
      const entries = (await listing.json()) as Record<string, unknown>[];
      expect(entries).toContainEqual({ deploymentId, toolId: tool.clientId, name: "PlayTrek (fake)" });
      for (const entry of entries) expect(Object.keys(entry).toSorted()).toEqual(["deploymentId", "name", "toolId"]);
    }

    const started = await api(AMARA, "POST", "/api/lti/platform-launches", { deploymentId, offeringId: OFFERING });
    expect(started.status).toBe(200);
    const cookie = started.headers.get("set-cookie")!.split(";")[0]!;
    const { loginUrl } = (await started.json()) as { loginUrl: string };
    const html = await (await fetchWorker(tool.initiateLogin(loginUrl), { headers: { cookie } })).text();
    const fields: Record<string, string> = {};
    for (const [, name, value] of html.matchAll(/<input type="hidden" name="([^"]*)" value="([^"]*)">/g)) fields[name!] = value!;
    const launch = await tool.receiveLaunch(fields);
    expect(launch.deploymentId).toBe(deploymentId);
    expect(launch.contextId).toBe(OFFERING);
    // And it may now read the class roster.
    const token = await tool.serviceToken([NRPS_SCOPE]);
    expect((await tool.memberships(launch.membershipsUrl!, token)).members.length).toBeGreaterThan(0);
  });

  it("lists a class's tools only for its enrolled people, and only approved deployments to that class", async () => {
    const here = await pendingTool();
    expect((await api(ADMIN, "POST", `/api/lti/platform-tools/${here.clientId}/approve`)).status).toBe(200);
    const hereDeployment = ((await (await api(ADMIN, "POST", "/api/lti/platform-deployments", { toolId: here.clientId, offerings: [OFFERING] })).json()) as { id: string }).id;
    const elsewhere = await pendingTool();
    expect((await api(ADMIN, "POST", `/api/lti/platform-tools/${elsewhere.clientId}/approve`)).status).toBe(200);
    expect((await api(ADMIN, "POST", "/api/lti/platform-deployments", { toolId: elsewhere.clientId, offerings: [OTHER_OFFERING] })).status).toBe(200);
    const waiting = await pendingTool();
    const revoked = await pendingTool();
    expect((await api(ADMIN, "POST", `/api/lti/platform-tools/${revoked.clientId}/approve`)).status).toBe(200);
    const revokedDeployment = ((await (await api(ADMIN, "POST", "/api/lti/platform-deployments", { toolId: revoked.clientId, offerings: [OFFERING] })).json()) as { id: string }).id;
    expect((await api(ADMIN, "POST", `/api/lti/platform-deployments/${revokedDeployment}/revoke`)).status).toBe(200);

    const listed = (await (await offeringTools(AMARA)).json()) as { deploymentId: string; toolId: string }[];
    expect(listed).toContainEqual({ deploymentId: hereDeployment, toolId: here.clientId, name: "PlayTrek (fake)" });
    const toolIds = listed.map((entry) => entry.toolId);
    expect(toolIds).not.toContain(elsewhere.clientId);
    expect(toolIds).not.toContain(waiting.clientId);
    expect(toolIds).not.toContain(revoked.clientId);

    // Someone not enrolled in the class, even an admin, is refused; so is a class elsewhere.
    expect((await offeringTools(RIVERA)).status).toBe(403);
    expect((await offeringTools(ADMIN)).status).toBe(403);
    expect((await offeringTools(AMARA, "off_nosuchoffering")).status).toBe(403);
    expect((await fetchWorker(`${LTI_TOOL_ORIGIN}/api/lti/offerings/${OFFERING}/platform-tools`)).status).toBe(401);
  });

  it("uses a registration token once, refuses unknown or missing ones, and keeps it for a malformed request", async () => {
    const invitation = await invite();
    const tool = await fakeTool();
    const bearer = `Bearer ${invitation.registrationToken}`;

    expect((await postRegistration(tool.clientRegistration())).status).toBe(401);
    const unknown = await postRegistration(tool.clientRegistration(), `Bearer ${"x".repeat(43)}`);
    expect(unknown.status).toBe(401);
    expect(await unknown.json()).toMatchObject({ error: "invalid_token" });
    expect(unknown.headers.get("www-authenticate")).toBe('Bearer error="invalid_token"');

    // A malformed registration, or one off the tool's origin, is refused and leaves the token usable.
    const foreign = { ...tool.clientRegistration(), jwks_uri: "https://attacker.example/jwks" };
    const refusedForeign = await postRegistration(foreign, bearer);
    expect(refusedForeign.status).toBe(400);
    expect(await refusedForeign.json()).toMatchObject({ error: "invalid_client_metadata" });
    const http = { ...tool.clientRegistration(), initiate_login_uri: "http://quiz-tool.example/lti/login" };
    expect((await postRegistration(http, bearer)).status).toBe(400);
    const wrongDomain = tool.clientRegistration();
    (wrongDomain["https://purl.imsglobal.org/spec/lti-tool-configuration"] as Record<string, unknown>).domain = "other.example";
    expect((await postRegistration(wrongDomain, bearer)).status).toBe(400);
    expect((await postRegistration({ ...tool.clientRegistration(), token_endpoint_auth_method: "client_secret_basic" }, bearer)).status).toBe(400);
    const form = await fetchWorker(`${PLATFORM}/register`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", authorization: bearer }, body: "a=b" });
    expect(form.status).toBe(400);

    const before = (await listedTools()).length;
    const accepted = await postRegistration(tool.clientRegistration(), bearer);
    expect(accepted.status).toBe(201);
    expect(accepted.headers.get("cache-control")).toBe("no-store");
    expect((await listedTools()).length).toBe(before + 1);

    const reused = await postRegistration(tool.clientRegistration(), bearer);
    expect(reused.status).toBe(401);
    expect(await reused.json()).toMatchObject({ error: "invalid_token" });
    expect((await listedTools()).length).toBe(before + 1);
  });

  it("lets only an admin create invitations, approve or reject, and a rejected tool stays unusable", async () => {
    for (const principalId of [AMARA, MORGAN, RIVERA]) {
      expect((await api(principalId, "POST", "/api/lti/platform-registration-invitations")).status).toBe(403);
    }
    // A cross-site form cannot create one with an admin's Access session.
    const form = await fetchWorker(`${LTI_TOOL_ORIGIN}/api/lti/platform-registration-invitations`, {
      method: "POST",
      headers: { "cf-access-jwt-assertion": await signIn(ADMIN), "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });
    expect(form.status).toBe(400);

    const tool = await pendingTool();
    expect((await api(AMARA, "POST", `/api/lti/platform-tools/${tool.clientId}/reject`)).status).toBe(403);
    const rejected = await api(ADMIN, "POST", `/api/lti/platform-tools/${tool.clientId}/reject`);
    expect(rejected.status).toBe(200);
    expect(await rejected.json()).toMatchObject({ status: "revoked", approval: "pending" });
    expect((await api(ADMIN, "POST", `/api/lti/platform-tools/${tool.clientId}/approve`)).status).toBe(409);
    expect((await api(ADMIN, "POST", "/api/lti/platform-deployments", { toolId: tool.clientId, offerings: [OFFERING] })).status).toBe(409);
    await expectRefused(tool.serviceToken([NRPS_SCOPE]), "token refused (invalid_client)");

    // An administrator's own registration is approved as it is made, and is not rejected.
    const manual = await fakeTool();
    const registered = await api(ADMIN, "POST", "/api/lti/platform-tools", manual.registration());
    expect(await registered.clone().json()).toMatchObject({ approval: "approved", source: "admin" });
    const manualId = ((await registered.json()) as { id: string }).id;
    expect((await api(ADMIN, "POST", `/api/lti/platform-tools/${manualId}/reject`)).status).toBe(409);
    expect((await api(ADMIN, "POST", "/api/lti/platform-tools/ltt_nosuchtoolxxxxxxxxxxxxx/approve")).status).toBe(404);
  });

  it("has no registration endpoints when LTI_PLATFORM is unset", async () => {
    await runInDurableObject(env.DISTRICT.getByName("lti-platform-registration-off"), async (_instance, state) => {
      const district = await startDistrict(state.storage, {
        config: JSON.stringify(TEST_CONFIG),
        accessIssuer: ACCESS_ISSUER,
        accessAudiences: ACCESS_AUDIENCES,
        ltiToolOrigin: LTI_TOOL_ORIGIN,
      }, { importFetch: async () => new Response(null, { status: 404 }) });
      expect((await district.lti!.serveTool(new Request(CONFIGURATION_URL)))!.status).toBe(404);
      expect((await district.lti!.serveTool(new Request(`${PLATFORM}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })))!.status).toBe(404);
      const invitation = await district.lti!.serveAdmin(new Request(`${LTI_TOOL_ORIGIN}/api/lti/platform-registration-invitations`, {
        method: "POST",
        headers: { "cf-access-jwt-assertion": await signIn(ADMIN), "content-type": "application/json" },
        body: "{}",
      }));
      expect(invitation.status).toBe(404);
      const listing = await district.lti!.serveAdmin(new Request(`${LTI_TOOL_ORIGIN}/api/lti/offerings/${OFFERING}/platform-tools`, {
        headers: { "cf-access-jwt-assertion": await signIn(AMARA) },
      }));
      expect(listing.status).toBe(404);
    });
  });
});
