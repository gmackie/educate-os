// The platform's side of LTI Dynamic Registration (ADR-0018 phase 3): the OpenID configuration it
// publishes, the client registrations it accepts (by the same URL rules as an administrator's
// registration) and the answer it gives, which names no deployment while the tool is pending, and
// the custom parameters a deep-linked item's launch carries.
import { describe, expect, it } from "vitest";
import {
  LTI_CLAIM,
  newPlatformDeploymentId,
  newPlatformToolId,
  PlatformClientRegistrationRequest,
  platformLaunchClaims,
  PlatformLaunchTicket,
  platformOpenIdConfiguration,
  PlatformRegistrationError,
  platformRegistrationEndpoints,
  platformRegistrationResponse,
  PlatformTool,
  platformToolFromRegistration,
  type PlatformAuthRequest,
} from "../src/index.ts";

const ISSUER = "https://district.example";
const AT = "2026-11-23T12:00:00.000Z";

const REQUEST = {
  application_type: "web",
  response_types: ["id_token"],
  grant_types: ["implicit", "client_credentials"],
  client_name: "PlayTrek",
  redirect_uris: ["https://playtrek.example/lti/launch"],
  initiate_login_uri: "https://playtrek.example/lti/login",
  jwks_uri: "https://playtrek.example/lti/jwks",
  token_endpoint_auth_method: "private_key_jwt",
  scope: "https://purl.imsglobal.org/spec/lti-ags/scope/score https://purl.imsglobal.org/spec/lti-nrps/scope/contextmembership.readonly openid https://example.com/other",
  logo_uri: "https://playtrek.example/logo.png",
  "https://purl.imsglobal.org/spec/lti-tool-configuration": {
    domain: "playtrek.example",
    target_link_uri: "https://playtrek.example/lti/launch",
    claims: ["iss", "sub", "name"],
    messages: [{ type: "LtiResourceLinkRequest" }, { type: "LtiDeepLinkingRequest", target_link_uri: "https://playtrek.example/lti/deep-link" }],
    custom_parameters: { ignored: "yes" },
  },
};

const failure = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof PlatformRegistrationError) return `${error.error} ${error.status}`;
    throw error;
  }
  return "accepted";
};

describe("the platform's dynamic registration", () => {
  it("publishes its endpoints, scopes, signing algorithm and messages", () => {
    const endpoints = platformRegistrationEndpoints(ISSUER, "/lti/platform/");
    expect(endpoints).toEqual({
      issuer: ISSUER,
      openidConfiguration: `${ISSUER}/lti/platform/.well-known/openid-configuration`,
      authorization: `${ISSUER}/lti/platform/auth`,
      token: `${ISSUER}/lti/platform/token`,
      jwks: `${ISSUER}/lti/platform/jwks`,
      registration: `${ISSUER}/lti/platform/register`,
    });
    const configuration = platformOpenIdConfiguration(endpoints);
    expect(configuration).toMatchObject({
      issuer: ISSUER,
      authorization_endpoint: endpoints.authorization,
      token_endpoint: endpoints.token,
      jwks_uri: endpoints.jwks,
      registration_endpoint: endpoints.registration,
      response_types_supported: ["id_token"],
      id_token_signing_alg_values_supported: ["RS256"],
      "https://purl.imsglobal.org/spec/lti-platform-configuration": {
        product_family_code: "educateos",
        messages_supported: [{ type: "LtiResourceLinkRequest" }, { type: "LtiDeepLinkingRequest" }],
      },
    });
    expect(configuration.scopes_supported).toEqual([
      "openid",
      "https://purl.imsglobal.org/spec/lti-nrps/scope/contextmembership.readonly",
      "https://purl.imsglobal.org/spec/lti-ags/scope/lineitem",
      "https://purl.imsglobal.org/spec/lti-ags/scope/lineitem.readonly",
      "https://purl.imsglobal.org/spec/lti-ags/scope/result.readonly",
      "https://purl.imsglobal.org/spec/lti-ags/scope/score",
    ]);
  });

  it("makes a registration a tool by the manual path's rules, keeping only the scopes it offers", () => {
    const { input, requestedScopes } = platformToolFromRegistration(PlatformClientRegistrationRequest.parse(REQUEST));
    expect(input).toEqual({
      name: "PlayTrek",
      loginInitiationUrl: REQUEST.initiate_login_uri,
      redirectUris: REQUEST.redirect_uris,
      targetLinkUri: "https://playtrek.example/lti/launch",
      jwksUrl: REQUEST.jwks_uri,
    });
    expect(requestedScopes).toEqual([
      "https://purl.imsglobal.org/spec/lti-nrps/scope/contextmembership.readonly",
      "https://purl.imsglobal.org/spec/lti-ags/scope/score",
    ]);
  });

  it("refuses a registration that is not https on one origin, or whose domain is elsewhere", () => {
    const configuration = REQUEST["https://purl.imsglobal.org/spec/lti-tool-configuration"];
    const refuse = (request: unknown) => failure(() => platformToolFromRegistration(PlatformClientRegistrationRequest.parse(request)));
    expect(refuse({ ...REQUEST, jwks_uri: "https://other.example/jwks" })).toBe("invalid_client_metadata 400");
    expect(refuse({ ...REQUEST, redirect_uris: [REQUEST.redirect_uris[0], REQUEST.redirect_uris[0]] })).toBe("invalid_client_metadata 400");
    expect(refuse({ ...REQUEST, response_types: ["code"] })).toBe("invalid_client_metadata 400");
    expect(refuse({ ...REQUEST, "https://purl.imsglobal.org/spec/lti-tool-configuration": { ...configuration, domain: "other.example" } })).toBe("invalid_client_metadata 400");
    expect(refuse({ ...REQUEST, "https://purl.imsglobal.org/spec/lti-tool-configuration": { ...configuration, domain: "PLAYTREK.example" } })).toBe("accepted");
    for (const bad of [
      { ...REQUEST, initiate_login_uri: "http://playtrek.example/lti/login" },
      { ...REQUEST, token_endpoint_auth_method: "none" },
      { ...REQUEST, application_type: "native" },
      { ...REQUEST, client_name: " " },
      { ...REQUEST, "https://purl.imsglobal.org/spec/lti-tool-configuration": undefined },
    ]) expect(PlatformClientRegistrationRequest.safeParse(bad).success).toBe(false);
  });

  it("answers with the client ID and the registration, and no deployment while the tool is pending", () => {
    const { input, requestedScopes } = platformToolFromRegistration(PlatformClientRegistrationRequest.parse(REQUEST));
    const tool = PlatformTool.parse({
      ...input, id: newPlatformToolId(), districtId: "dst_riverbend", status: "active", approval: "pending", source: "dynamic-registration",
      requestedScopes, registeredBy: "prn_rb-district-admin", registeredAt: AT, updatedBy: "prn_rb-district-admin", updatedAt: AT,
    });
    const response = platformRegistrationResponse(tool);
    expect(response).toMatchObject({
      client_id: tool.id,
      client_name: "PlayTrek",
      redirect_uris: REQUEST.redirect_uris,
      initiate_login_uri: REQUEST.initiate_login_uri,
      jwks_uri: REQUEST.jwks_uri,
      token_endpoint_auth_method: "private_key_jwt",
      scope: requestedScopes.join(" "),
      "https://purl.imsglobal.org/spec/lti-tool-configuration": { domain: "playtrek.example", target_link_uri: input.targetLinkUri },
    });
    expect(JSON.stringify(response)).not.toContain("deployment_id");
  });
});

describe("launching a deep-linked item", () => {
  it("sends its custom parameters and its URL as the target", () => {
    const ticket = PlatformLaunchTicket.parse({
      districtId: "dst_northfield", toolId: newPlatformToolId(), deploymentId: newPlatformDeploymentId(), offeringId: "off_nf-bio-fall-p2",
      principalId: "prn_nf-student-amara", subject: "s", roles: ["http://purl.imsglobal.org/vocab/lis/v2/membership#Learner"],
      resourceLinkId: "lrl_aaaaaaaaaaaaaaaaaaaaaa", targetLinkUri: "https://tool.example/items/7", custom: { unit: "7" }, bindingHash: "h",
    });
    const context = { offeringTitle: "Biology I, Period 2", offeringLabel: "Biology I", person: { displayName: "Amara Okafor" }, privacy: { name: false, email: false } };
    const claims = platformLaunchClaims(ticket, { nonce: "n" } as PlatformAuthRequest, context);
    expect(claims[LTI_CLAIM.custom]).toEqual({ unit: "7" });
    expect(claims[LTI_CLAIM.targetLinkUri]).toBe("https://tool.example/items/7");
    const { custom: _custom, ...plain } = ticket;
    expect(platformLaunchClaims(plain, { nonce: "n" } as PlatformAuthRequest, context)[LTI_CLAIM.custom]).toBeUndefined();
    expect(PlatformLaunchTicket.safeParse({ ...ticket, custom: { unit: 7 } }).success).toBe(false);
  });
});
