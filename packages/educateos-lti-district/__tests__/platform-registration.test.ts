// The platform's side of LTI Dynamic Registration (ADR-0018 phase 3): a district admin alone creates
// a registration invitation, whose token is stored only hashed and works once within an hour; a
// tool that registers with it becomes a pending tool that cannot be deployed, launched or given a
// service token until the admin approves it; a rejected tool is revoked. Records stored before the
// approval field existed read as approved.
import { describe, expect, it } from "vitest";
import {
  deploymentAllows,
  PLATFORM_REGISTRATION_INVITATION_TTL_MS,
  PlatformLaunchTicket,
  PlatformRegistrationError,
  PlatformRegistrationInvitation,
  platformRegistrationEndpoints,
  PlatformToolId,
  toolJwks,
  toolUsable,
} from "@educateos/lti";
import { FakeLtiTool } from "@educateos/provider-fakes";
import {
  LtiPlatformLaunchService,
  LtiPlatformRegistrationService,
  LtiPlatformToolService,
  PLATFORM_LAUNCH_COLLECTIONS,
  PLATFORM_REGISTRATION_COLLECTION,
  PLATFORM_TOOL_COLLECTIONS,
  TablePlatformSubjectStore,
  TablePlatformToolStore,
  TableSingleUseStore,
} from "../src/index.ts";
import { ADMIN, AMARA, as, BIO, createDistrict, ENG9, MORGAN, NF, rejection, RIVERA, SCHOOL_ADMIN, TOOL } from "./setup.ts";

const NRPS = "https://purl.imsglobal.org/spec/lti-nrps/scope/contextmembership.readonly";

function platform() {
  const district = createDistrict();
  const store = new TablePlatformToolStore(district.table);
  const admin = new LtiPlatformToolService({ districtId: NF, authorizer: district.engine, directory: district.loadDirectory, store, now: district.clock.now });
  const invitations = new TableSingleUseStore(district.table, PLATFORM_REGISTRATION_COLLECTION, PlatformRegistrationInvitation, district.clock.now);
  const registration = new LtiPlatformRegistrationService({
    districtId: NF,
    authorizer: district.engine,
    endpoints: platformRegistrationEndpoints(TOOL, "/lti/platform/"),
    invitations,
    tools: store,
    now: district.clock.now,
  });
  const launches = new LtiPlatformLaunchService({
    districtId: NF,
    issuer: TOOL,
    authorizer: district.engine,
    directory: district.loadDirectory,
    tools: store,
    keys: district.stores.platformKeys,
    tickets: new TableSingleUseStore(district.table, PLATFORM_LAUNCH_COLLECTIONS.tickets, PlatformLaunchTicket, district.clock.now),
    subjects: new TablePlatformSubjectStore(district.table),
    now: district.clock.now,
  });
  const fake = () => FakeLtiTool.create({
    origin: "https://playtrek.example",
    name: "PlayTrek",
    platformIssuer: TOOL,
    platformAuthUrl: `${TOOL}/lti/platform/auth`,
    platformJwks: async () => toolJwks(await district.stores.platformKeys.keySet()),
    now: district.clock.now,
  });
  return { district, store, admin, registration, launches, fake };
}

type Platform = ReturnType<typeof platform>;

async function registrationError(call: Promise<unknown>): Promise<string> {
  const error = await call.then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(PlatformRegistrationError);
  return (error as PlatformRegistrationError).error;
}

/** Registers a fresh fake tool with a fresh invitation. */
async function registered(p: Platform) {
  const { registrationToken } = await p.registration.createInvitation(as(ADMIN));
  const tool = await p.fake();
  const accepted = await p.registration.register(`Bearer ${registrationToken}`, tool.clientRegistration([NRPS]));
  return { fake: tool, tool: accepted.tool, response: accepted.response };
}

describe("LtiPlatformRegistrationService", () => {
  it("creates an hour-long invitation whose token is kept only as its hash", async () => {
    const p = platform();
    const invitation = await p.registration.createInvitation(as(ADMIN));
    expect(Date.parse(invitation.expiresAt)).toBe(p.district.clock.ms + PLATFORM_REGISTRATION_INVITATION_TTL_MS);
    expect(invitation.openidConfigurationUrl).toBe(`${TOOL}/lti/platform/.well-known/openid-configuration`);
    expect(Object.fromEntries(new URLSearchParams(invitation.initiationHint))).toEqual({
      openid_configuration: invitation.openidConfigurationUrl,
      registration_token: invitation.registrationToken,
    });
    const stored = p.district.table.list(PLATFORM_REGISTRATION_COLLECTION);
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(invitation.registrationToken);
    expect(stored[0]!.row.value).toEqual({ districtId: NF, issuedBy: ADMIN, issuedAt: new Date(p.district.clock.ms).toISOString() });
  });

  it("lets only a district admin create an invitation", async () => {
    const p = platform();
    for (const caller of [AMARA, MORGAN, RIVERA, SCHOOL_ADMIN]) expect(await rejection(p.registration.createInvitation(as(caller)))).toBe("forbidden");
    expect(p.district.table.list(PLATFORM_REGISTRATION_COLLECTION)).toEqual([]);
  });

  it("stores a self-registered tool as pending, with the scopes it asked for that the platform offers", async () => {
    const p = platform();
    const { fake, tool, response } = await registered(p);
    expect(tool).toMatchObject({
      name: "PlayTrek",
      loginInitiationUrl: fake.loginUrl,
      redirectUris: [fake.launchUrl],
      targetLinkUri: fake.launchUrl,
      jwksUrl: "https://playtrek.example/.well-known/jwks.json",
      status: "active",
      approval: "pending",
      source: "dynamic-registration",
      requestedScopes: [NRPS],
      registeredBy: ADMIN,
    });
    expect(toolUsable(tool)).toBe(false);
    expect(response).toMatchObject({ client_id: tool.id, scope: NRPS });
    expect(JSON.stringify(response)).not.toContain("deployment_id");
  });

  it("uses a token once, and refuses an expired, unknown or missing one", async () => {
    const p = platform();
    const tool = await p.fake();
    const body = tool.clientRegistration();
    const once = await p.registration.createInvitation(as(ADMIN));
    await p.registration.register(`Bearer ${once.registrationToken}`, body);
    expect(await registrationError(p.registration.register(`Bearer ${once.registrationToken}`, body))).toBe("invalid_token");

    const late = await p.registration.createInvitation(as(ADMIN));
    p.district.clock.ms += PLATFORM_REGISTRATION_INVITATION_TTL_MS;
    expect(await registrationError(p.registration.register(`Bearer ${late.registrationToken}`, body))).toBe("invalid_token");

    expect(await registrationError(p.registration.register(null, body))).toBe("invalid_token");
    expect(await registrationError(p.registration.register("Basic abc", body))).toBe("invalid_token");
    expect(await registrationError(p.registration.register(`Bearer ${"a".repeat(43)}`, body))).toBe("invalid_token");
    expect((await p.store.tools()).length).toBe(1);
  });

  it("refuses a registration off the tool's origin, not https, or not private_key_jwt, without using the token", async () => {
    const p = platform();
    const tool = await p.fake();
    const { registrationToken } = await p.registration.createInvitation(as(ADMIN));
    const bearer = `Bearer ${registrationToken}`;
    const good = tool.clientRegistration();
    const configuration = good["https://purl.imsglobal.org/spec/lti-tool-configuration"] as Record<string, unknown>;
    for (const bad of [
      { ...good, jwks_uri: "https://elsewhere.example/jwks" },
      { ...good, redirect_uris: ["http://playtrek.example/lti/launch"] },
      { ...good, redirect_uris: [] },
      { ...good, token_endpoint_auth_method: "client_secret_post" },
      { ...good, application_type: "native" },
      { ...good, response_types: ["code"] },
      { ...good, "https://purl.imsglobal.org/spec/lti-tool-configuration": { ...configuration, domain: "elsewhere.example" } },
      { ...good, "https://purl.imsglobal.org/spec/lti-tool-configuration": { ...configuration, target_link_uri: "https://elsewhere.example/launch" } },
      { ...good, "https://purl.imsglobal.org/spec/lti-tool-configuration": undefined },
      "not an object",
    ]) {
      expect(await registrationError(p.registration.register(bearer, bad))).toBe("invalid_client_metadata");
    }
    expect(await p.store.tools()).toEqual([]);
    // The token still works for a well-formed registration.
    expect((await p.registration.register(bearer, good)).tool.approval).toBe("pending");
  });
});

describe("approving a self-registered tool", () => {
  it("is deployed, launched and listed nowhere until an admin approves it", async () => {
    const p = platform();
    const { tool } = await registered(p);
    expect(await rejection(p.admin.deploy(as(ADMIN), { toolId: tool.id, offerings: [BIO] }))).toBe("conflict");
    // Even a deployment written past the service is not honoured while the tool is pending.
    const forged = { id: "ltd_forgedforgedforgedforg", districtId: NF, toolId: tool.id, offerings: [BIO], services: { nrps: true, agsLineItems: false, agsResults: false, agsScores: false, deepLinking: false }, privacy: { name: false, email: false }, status: "active" as const, createdBy: ADMIN, createdAt: tool.registeredAt, updatedBy: ADMIN, updatedAt: tool.registeredAt };
    expect(deploymentAllows(tool, forged, BIO)).toBe(false);
    p.district.table.put(PLATFORM_TOOL_COLLECTIONS.deployments, forged.id, forged);
    expect(await rejection(p.launches.start(as(AMARA), { deploymentId: forged.id, offeringId: BIO }))).toBe("forbidden");
    expect(await p.launches.launchableTools(as(AMARA), BIO)).toEqual([]);

    expect(await rejection(p.admin.approveTool(as(RIVERA), tool.id))).toBe("forbidden");
    const approved = await p.admin.approveTool(as(ADMIN), tool.id);
    expect(approved).toMatchObject({ approval: "approved", updatedBy: ADMIN });
    expect(await p.admin.approveTool(as(ADMIN), tool.id)).toEqual(approved);
    const deployment = await p.admin.deploy(as(ADMIN), { toolId: tool.id, offerings: [BIO] });
    // Listed in deployment-ID order, and the IDs are random: compare without depending on order.
    const listed = await p.launches.launchableTools(as(AMARA), BIO);
    expect(listed).toHaveLength(2);
    expect(listed).toEqual(expect.arrayContaining([
      { deploymentId: forged.id, toolId: tool.id, name: "PlayTrek" },
      { deploymentId: deployment.id, toolId: tool.id, name: "PlayTrek" },
    ]));
    await p.launches.start(as(AMARA), { deploymentId: deployment.id, offeringId: BIO });
  });

  it("rejects a pending tool for good, and leaves an approved one to revocation", async () => {
    const p = platform();
    const { tool } = await registered(p);
    expect(await rejection(p.admin.rejectTool(as(MORGAN), tool.id))).toBe("forbidden");
    expect(await p.admin.rejectTool(as(ADMIN), tool.id)).toMatchObject({ status: "revoked", approval: "pending" });
    expect(await rejection(p.admin.approveTool(as(ADMIN), tool.id))).toBe("conflict");

    const manual = await p.admin.registerTool(as(ADMIN), { name: "Manual", loginInitiationUrl: "https://manual.example/login", redirectUris: ["https://manual.example/launch"], targetLinkUri: "https://manual.example/launch", jwksUrl: "https://manual.example/jwks" });
    expect(manual).toMatchObject({ approval: "approved", source: "admin" });
    expect(await rejection(p.admin.rejectTool(as(ADMIN), manual.id))).toBe("conflict");
    expect(await rejection(p.admin.rejectTool(as(ADMIN), "ltt_0000000000000000000000"))).toBe("not-found");
    expect(await rejection(p.admin.approveTool(as(ADMIN), "not-a-tool"))).toBe("not-found");
  });

  it("reads a tool stored before approvals existed as an approved, admin-registered one", async () => {
    const p = platform();
    const legacy = {
      id: "ltt_legacylegacylegacylega",
      districtId: NF,
      name: "Legacy",
      loginInitiationUrl: "https://legacy.example/login",
      redirectUris: ["https://legacy.example/launch"],
      targetLinkUri: "https://legacy.example/launch",
      jwksUrl: "https://legacy.example/jwks",
      status: "active",
      registeredBy: ADMIN,
      registeredAt: "2026-01-01T00:00:00.000Z",
      updatedBy: ADMIN,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    p.district.table.put(PLATFORM_TOOL_COLLECTIONS.tools, legacy.id, legacy);
    const read = await p.store.tool(PlatformToolId.parse(legacy.id));
    expect(read).toMatchObject({ approval: "approved", source: "admin" });
    expect(toolUsable(read!)).toBe(true);
    const deployment = await p.admin.deploy(as(ADMIN), { toolId: legacy.id, offerings: [BIO, ENG9] });
    expect(await p.launches.launchableTools(as(AMARA), BIO)).toEqual([{ deploymentId: deployment.id, toolId: legacy.id, name: "Legacy" }]);
  });
});

describe("a class's launchable tools", () => {
  it("lists only active deployments of approved tools to the offering, for someone enrolled in it", async () => {
    const p = platform();
    const make = async (name: string, offerings: typeof BIO[]) => {
      const tool = await p.admin.registerTool(as(ADMIN), { name, loginInitiationUrl: `https://${name}.example/login`, redirectUris: [`https://${name}.example/launch`], targetLinkUri: `https://${name}.example/launch`, jwksUrl: `https://${name}.example/jwks` });
      return { tool, deployment: await p.admin.deploy(as(ADMIN), { toolId: tool.id, offerings }) };
    };
    const here = await make("here", [BIO]);
    await make("elsewhere", [ENG9]);
    const revokedDeployment = await make("dropped", [BIO]);
    await p.admin.revokeDeployment(as(ADMIN), revokedDeployment.deployment.id);
    const revokedTool = await make("gone", [BIO]);
    await p.admin.revokeTool(as(ADMIN), revokedTool.tool.id);
    await registered(p);

    const expected = [{ deploymentId: here.deployment.id, toolId: here.tool.id, name: "here" }];
    expect(await p.launches.launchableTools(as(AMARA), BIO)).toEqual(expected);
    expect(await p.launches.launchableTools(as(MORGAN), BIO)).toEqual(expected);
    // Not enrolled in the offering, an admin included, or an offering not in the district.
    for (const caller of [RIVERA, ADMIN]) expect(await rejection(p.launches.launchableTools(as(caller), BIO))).toBe("forbidden");
    expect(await rejection(p.launches.launchableTools(as(AMARA), "off_other-district"))).toBe("forbidden");
  });
});
