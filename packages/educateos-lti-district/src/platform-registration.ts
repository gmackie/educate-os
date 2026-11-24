import {
  EducateOsError,
  type Authorizer,
  type Caller,
  type DistrictId,
} from "@educateos/contracts";
import {
  newPlatformToolId,
  PLATFORM_REGISTRATION_INVITATION_TTL_MS,
  PlatformClientRegistrationRequest,
  PlatformRegistrationError,
  PlatformRegistrationInvitation,
  platformRegistrationResponse,
  PlatformTool,
  platformToolFromRegistration,
  randomToken,
  sha256Base64Url,
  type Clock,
  type PlatformRegistrationEndpoints,
  type SingleUseStore,
} from "@educateos/lti";
import { authorizeLti, districtResource } from "./authorize.ts";
import type { TablePlatformToolStore } from "./platform-tools.ts";

/** The collection the LTI Platform's registration invitations are kept in, by the SHA-256 of each token. */
export const PLATFORM_REGISTRATION_COLLECTION = "lti.platform-registration-invitation";

/** What {@link LtiPlatformRegistrationService} is built from. */
export interface LtiPlatformRegistrationServiceOptions {
  readonly districtId: DistrictId;
  /** The district's policy engine. Creating an invitation is decided by it. */
  readonly authorizer: Authorizer;
  readonly endpoints: PlatformRegistrationEndpoints;
  /** Atomic single-use storage for invitations, keyed by the SHA-256 of the token. */
  readonly invitations: SingleUseStore<PlatformRegistrationInvitation>;
  readonly tools: TablePlatformToolStore;
  readonly now?: Clock;
}

/** A created registration invitation: what the administrator hands the tool. */
export interface PlatformRegistrationInvitationGrant {
  /**
   * The query to open the tool's registration initiation URL with (Dynamic Registration §3.3):
   * `openid_configuration=…&registration_token=…`, already encoded.
   */
  readonly initiationHint: string;
  /** The platform's OpenID configuration URL. */
  readonly openidConfigurationUrl: string;
  /** The single-use registration token, shown once. Only its SHA-256 is kept. */
  readonly registrationToken: string;
  /** When the token stops working, as an ISO timestamp. */
  readonly expiresAt: string;
}

/** An accepted registration: the pending tool it stored, and the answer for the tool. */
export interface AcceptedPlatformRegistration {
  readonly tool: PlatformTool;
  readonly response: Record<string, unknown>;
}

const forbidden = () => new EducateOsError("forbidden", "You may not manage this district's LTI tools.");

/**
 * The platform's side of LTI Dynamic Registration (ADR-0018 phase 3). A district administrator,
 * with `update` on the district as for every other tool change, creates an invitation: a random
 * registration token, stored only as its SHA-256, usable once within
 * {@link PLATFORM_REGISTRATION_INVITATION_TTL_MS}. A tool that presents it as the bearer of a
 * well-formed client registration is stored as a *pending* tool (`approval: "pending"`), which can
 * neither launch nor get a service token until an administrator approves it
 * (`LtiPlatformToolService.approveTool`) and then deploys it. The token is used up by that one
 * registration; a malformed request does not use it.
 */
export class LtiPlatformRegistrationService {
  readonly #options: LtiPlatformRegistrationServiceOptions;
  readonly #now: Clock;

  constructor(options: LtiPlatformRegistrationServiceOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /** Creates a registration invitation for one tool. */
  async createInvitation(caller: Caller): Promise<PlatformRegistrationInvitationGrant> {
    await authorizeLti(this.#options.authorizer, caller, "update", districtResource(this.#options.districtId), forbidden);
    const token = randomToken();
    const now = this.#now();
    const expiresAt = now + PLATFORM_REGISTRATION_INVITATION_TTL_MS;
    await this.#options.invitations.put(await sha256Base64Url(token), PlatformRegistrationInvitation.parse({
      districtId: this.#options.districtId,
      issuedBy: caller.principal.principalId,
      issuedAt: new Date(now).toISOString(),
    }), expiresAt);
    const hint = new URLSearchParams({ openid_configuration: this.#options.endpoints.openidConfiguration, registration_token: token });
    return {
      initiationHint: hint.toString(),
      openidConfigurationUrl: this.#options.endpoints.openidConfiguration,
      registrationToken: token,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  /**
   * Registers a tool from its client registration `rawRequest`, authorized by the `Authorization`
   * header's bearer registration token. The request is checked first, so a malformed one leaves the
   * token usable; then the token is taken, once, and the tool stored as pending. Throws
   * {@link PlatformRegistrationError}.
   */
  async register(authorization: string | null, rawRequest: unknown): Promise<AcceptedPlatformRegistration> {
    const bearer = /^Bearer ([A-Za-z0-9_-]{1,128})$/i.exec(authorization ?? "");
    if (bearer === null) throw new PlatformRegistrationError("invalid_token", "Present the registration token as a bearer token.");
    const request = PlatformClientRegistrationRequest.safeParse(rawRequest);
    if (!request.success) throw new PlatformRegistrationError("invalid_client_metadata", "The client registration is malformed.");
    const { input, requestedScopes } = platformToolFromRegistration(request.data);

    const invitation = await this.#options.invitations.take(await sha256Base64Url(bearer[1]!));
    if (invitation === undefined || invitation.districtId !== this.#options.districtId) {
      throw new PlatformRegistrationError("invalid_token", "The registration token is unknown, expired or already used.");
    }
    const at = new Date(this.#now()).toISOString();
    const tool = PlatformTool.parse({
      ...input,
      id: newPlatformToolId(),
      districtId: this.#options.districtId,
      status: "active",
      approval: "pending",
      source: "dynamic-registration",
      requestedScopes,
      registeredBy: invitation.issuedBy,
      registeredAt: at,
      updatedBy: invitation.issuedBy,
      updatedAt: at,
    });
    await this.#options.tools.addTool(tool);
    return { tool, response: platformRegistrationResponse(tool) };
  }
}
