// EducateOS as an LTI 1.3 Platform (SCHO-179, ADR-0018 phase 3, issue #491): the platform's side of
// IMS LTI Dynamic Registration 1.0. A district administrator creates a registration invitation, a
// single-use registration token valid for at most an hour; the tool is opened with the platform's
// `openid_configuration` URL and that `registration_token` (§3.3), reads the configuration (§3.4),
// and posts its client registration to the `registration_endpoint` with the token as its bearer
// credential (§3.5). The token is used up by the first well-formed registration. What it creates is
// a *pending* tool (platform-tools.ts): it launches nothing, gets no service token and reaches no
// service until an administrator approves it, and only then can it be deployed. This module holds
// the parts with no state: the configuration document, the registration request's schema and the
// answer. See docs/educateos/lti.md.
import { z } from "zod";
import { DistrictId, PrincipalId, UtcTimestamp } from "@educateos/contracts";
import { PLATFORM_SCOPE_SERVICES } from "./platform-service-tokens.ts";
import { PlatformToolInput, type PlatformTool } from "./platform-tools.ts";

const HttpsUrl = z.url({ protocol: /^https$/ }).max(2048);

/** The claim of an OpenID configuration that describes an LTI platform (Dynamic Registration §3.4.1). */
export const LTI_PLATFORM_CONFIGURATION_CLAIM = "https://purl.imsglobal.org/spec/lti-platform-configuration";
/** The claim of a client registration that describes an LTI tool (Dynamic Registration §3.5.2). */
export const LTI_TOOL_CONFIGURATION_CLAIM = "https://purl.imsglobal.org/spec/lti-tool-configuration";

/** The platform's `product_family_code`. */
export const PLATFORM_PRODUCT_FAMILY = "educateos";
/** The platform's `version`, as its configuration publishes it. */
export const PLATFORM_PRODUCT_VERSION = "1.0";

/** How long a registration invitation's token can be used, in milliseconds: one hour. */
export const PLATFORM_REGISTRATION_INVITATION_TTL_MS = 60 * 60_000;

/** The messages a self-registered tool may receive, as the configuration lists them. */
export const PLATFORM_REGISTRATION_MESSAGES = ["LtiResourceLinkRequest", "LtiDeepLinkingRequest"] as const;

/**
 * The LTI Advantage scopes the platform offers a tool (its token endpoint's, `PLATFORM_SCOPE_SERVICES`):
 * AGS line items, results and scores, and NRPS. A deployment still grants each on its own.
 */
export const PLATFORM_SCOPES_SUPPORTED: readonly string[] = Object.keys(PLATFORM_SCOPE_SERVICES);

/**
 * The claims a launch may carry (`platformLaunchClaims`): the standard ones always, the person's name
 * and email only where a deployment's privacy settings allow each.
 */
export const PLATFORM_CLAIMS_SUPPORTED = ["iss", "sub", "aud", "exp", "iat", "nonce", "azp", "name", "given_name", "family_name", "email"] as const;

/**
 * What a registration invitation keeps, under the SHA-256 of its token: which district and which
 * administrator. The token itself is never stored.
 */
export const PlatformRegistrationInvitation = z.strictObject({
  districtId: DistrictId,
  issuedBy: PrincipalId,
  issuedAt: UtcTimestamp,
});
/** A platform registration invitation. */
export type PlatformRegistrationInvitation = z.infer<typeof PlatformRegistrationInvitation>;

/** The platform's endpoints, by the issuer's origin and the platform's path prefix. */
export interface PlatformRegistrationEndpoints {
  /** The platform's issuer: the district's origin. */
  readonly issuer: string;
  /** Where the OpenID configuration is served. */
  readonly openidConfiguration: string;
  readonly authorization: string;
  readonly token: string;
  readonly jwks: string;
  readonly registration: string;
}

/**
 * The platform's endpoints when it is served under `prefix` (`/lti/platform/`) at `issuer`. The
 * configuration is under the prefix too, `<prefix>.well-known/openid-configuration`: the tool is
 * handed its URL (§3.3), and the specification asks only that it be served from the issuer's host.
 */
export function platformRegistrationEndpoints(issuer: string, prefix: string): PlatformRegistrationEndpoints {
  const base = `${issuer}${prefix}`;
  return {
    issuer,
    openidConfiguration: `${base}.well-known/openid-configuration`,
    authorization: `${base}auth`,
    token: `${base}token`,
    jwks: `${base}jwks`,
    registration: `${base}register`,
  };
}

/** The platform's OpenID configuration (Dynamic Registration §3.4), as served to tools. */
export function platformOpenIdConfiguration(endpoints: PlatformRegistrationEndpoints): Record<string, unknown> {
  return {
    issuer: endpoints.issuer,
    authorization_endpoint: endpoints.authorization,
    token_endpoint: endpoints.token,
    token_endpoint_auth_methods_supported: ["private_key_jwt"],
    token_endpoint_auth_signing_alg_values_supported: ["RS256"],
    jwks_uri: endpoints.jwks,
    registration_endpoint: endpoints.registration,
    scopes_supported: ["openid", ...PLATFORM_SCOPES_SUPPORTED],
    response_types_supported: ["id_token"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["RS256"],
    claims_supported: [...PLATFORM_CLAIMS_SUPPORTED],
    [LTI_PLATFORM_CONFIGURATION_CLAIM]: {
      product_family_code: PLATFORM_PRODUCT_FAMILY,
      version: PLATFORM_PRODUCT_VERSION,
      messages_supported: PLATFORM_REGISTRATION_MESSAGES.map((type) => ({ type })),
    },
  };
}

const Message = z.object({
  type: z.string().min(1).max(64),
  target_link_uri: HttpsUrl.optional(),
  label: z.string().max(200).optional(),
});

/**
 * A tool's client registration request (Dynamic Registration §3.5.1-3.5.2). A stripping `z.object`:
 * a tool may send members EducateOS has no use for (`logo_uri`, `contacts`, `custom_parameters`),
 * which are dropped. What is read is required and checked; every URL is https.
 */
export const PlatformClientRegistrationRequest = z.object({
  application_type: z.literal("web"),
  response_types: z.array(z.string().max(64)).max(8).optional(),
  grant_types: z.array(z.string().max(64)).max(8).optional(),
  client_name: z.string().trim().min(1).max(120),
  redirect_uris: z.array(HttpsUrl).min(1).max(10),
  initiate_login_uri: HttpsUrl,
  jwks_uri: HttpsUrl,
  token_endpoint_auth_method: z.literal("private_key_jwt"),
  scope: z.string().max(4096).optional(),
  [LTI_TOOL_CONFIGURATION_CLAIM]: z.object({
    domain: z.string().min(1).max(253),
    target_link_uri: HttpsUrl,
    messages: z.array(Message).max(20).optional(),
    claims: z.array(z.string().max(64)).max(32).optional(),
  }),
});
/** A client registration request. */
export type PlatformClientRegistrationRequest = z.infer<typeof PlatformClientRegistrationRequest>;

/**
 * Why a registration request was refused, as its answer says it (RFC 7591 §3.2.2, RFC 6750 §3.1):
 * `invalid_token` (401) for a registration token that is missing, unknown, used or expired, and
 * `invalid_client_metadata` (400) for a request that is not a registration EducateOS can store.
 * The description never repeats the request.
 */
export class PlatformRegistrationError extends Error {
  readonly error: "invalid_token" | "invalid_client_metadata";
  readonly description: string;

  constructor(error: PlatformRegistrationError["error"], description: string) {
    super(description);
    this.error = error;
    this.description = description;
  }

  /** The HTTP status the answer carries. */
  get status(): 400 | 401 {
    return this.error === "invalid_token" ? 401 : 400;
  }
}

/**
 * The tool an accepted registration request describes, as a manual registration would name it,
 * checked with the same rules (`PlatformToolInput`: https, every URL on the login initiation URL's
 * origin) and with the tool configuration's `domain` that origin's host. Its requested scopes are
 * those the platform offers. Throws {@link PlatformRegistrationError} (`invalid_client_metadata`).
 */
export function platformToolFromRegistration(request: PlatformClientRegistrationRequest): { input: PlatformToolInput; requestedScopes: string[] } {
  const configuration = request[LTI_TOOL_CONFIGURATION_CLAIM];
  if (request.response_types !== undefined && !request.response_types.includes("id_token")) {
    throw new PlatformRegistrationError("invalid_client_metadata", "response_types must include id_token.");
  }
  const input = PlatformToolInput.safeParse({
    name: request.client_name,
    loginInitiationUrl: request.initiate_login_uri,
    redirectUris: request.redirect_uris,
    targetLinkUri: configuration.target_link_uri,
    jwksUrl: request.jwks_uri,
  });
  if (!input.success) throw new PlatformRegistrationError("invalid_client_metadata", "Every URL of a tool must be https on one origin, with no redirect URI listed twice.");
  if (new URL(input.data.loginInitiationUrl).host !== configuration.domain.toLowerCase()) {
    throw new PlatformRegistrationError("invalid_client_metadata", "The tool configuration's domain must be the host of its URLs.");
  }
  const asked = new Set((request.scope ?? "").split(" ").filter((scope) => scope !== ""));
  return { input: input.data, requestedScopes: PLATFORM_SCOPES_SUPPORTED.filter((scope) => asked.has(scope)) };
}

/**
 * The answer to an accepted registration (Dynamic Registration §3.6.2): the `client_id` EducateOS
 * assigned (the tool's ID) and the registration as stored. It names no `deployment_id`: the tool is
 * pending, so it has none yet. Once an administrator approves and deploys it, each launch carries
 * its deployment's ID (`lti_deployment_id` at login, the `deployment_id` claim in the id_token).
 */
export function platformRegistrationResponse(tool: PlatformTool): Record<string, unknown> {
  return {
    client_id: tool.id,
    application_type: "web",
    response_types: ["id_token"],
    grant_types: ["implicit", "client_credentials"],
    client_name: tool.name,
    redirect_uris: [...tool.redirectUris],
    initiate_login_uri: tool.loginInitiationUrl,
    jwks_uri: tool.jwksUrl,
    token_endpoint_auth_method: "private_key_jwt",
    scope: (tool.requestedScopes ?? []).join(" "),
    [LTI_TOOL_CONFIGURATION_CLAIM]: {
      domain: new URL(tool.loginInitiationUrl).host,
      target_link_uri: tool.targetLinkUri,
      messages: PLATFORM_REGISTRATION_MESSAGES.map((type) => ({ type })),
      claims: ["iss", "sub"],
    },
  };
}
