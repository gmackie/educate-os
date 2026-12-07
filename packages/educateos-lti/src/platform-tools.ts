// EducateOS as an LTI 1.3 Platform (SCHO-179, IF-10): the third-party tools a district registers and
// the deployments that let them launch in specific offerings. EducateOS assigns every client ID and
// deployment ID. A tool is registered one of two ways:
// - by a district administrator, directly: it is approved as it is registered;
// - by the tool itself, through LTI Dynamic Registration (platform-registration.ts), but only with
//   a single-use, expiring registration token a district administrator created. That was a
//   deliberate change (ADR-0018 phase 3, issue #491): before it, a tool never registered itself. A
//   self-registered tool is `pending`, and cannot launch, get a service token or reach any service
//   until an administrator approves it; only then can it be deployed. Nothing becomes launchable
//   without an administrator's decision.
// See docs/educateos/lti.md.
import { z } from "zod";
import { DistrictId, OfferingId, PrincipalId, UtcTimestamp } from "@educateos/contracts";
import { randomToken } from "./stores.ts";

const HttpsUrl = z.url({ protocol: /^https$/ }).max(2048);

/**
 * A registered tool's ID, which is also the `client_id` EducateOS assigns it: the `aud` of every
 * launch it receives and the `iss` and `sub` of its client assertions.
 */
export const PlatformToolId = z.string().regex(/^ltt_[A-Za-z0-9_-]{22}$/, "expected a platform tool ID (ltt_…)");
/** A platform tool ID. */
export type PlatformToolId = z.infer<typeof PlatformToolId>;

/** A deployment's ID: the `deployment_id` claim of every launch through it. */
export const PlatformDeploymentId = z.string().regex(/^ltd_[A-Za-z0-9_-]{22}$/, "expected a platform deployment ID (ltd_…)");
/** A platform deployment ID. */
export type PlatformDeploymentId = z.infer<typeof PlatformDeploymentId>;

/** A new tool ID. */
export const newPlatformToolId = (): PlatformToolId => `ltt_${randomToken().slice(0, 22)}`;
/** A new deployment ID. */
export const newPlatformDeploymentId = (): PlatformDeploymentId => `ltd_${randomToken().slice(0, 22)}`;

const toolFields = {
  /** The name administrators, teachers and students see. */
  name: z.string().trim().min(1).max(120),
  /** The tool's OIDC third-party-initiated login URL, where every launch starts. */
  loginInitiationUrl: HttpsUrl,
  /** The URLs the tool may ask the signed launch to be posted to, each matched exactly. */
  redirectUris: z.array(HttpsUrl).min(1).max(10),
  /** The default `target_link_uri` of a launch. */
  targetLinkUri: HttpsUrl,
  /** Where the tool publishes the keys its client assertions and deep linking responses are signed with. */
  jwksUrl: HttpsUrl,
};

/**
 * Every URL of a tool is https on one origin, the tool's trusted host: a registration cannot send
 * a launch, or fetch keys, anywhere the administrator did not name.
 */
function oneOrigin(tool: { loginInitiationUrl: string; redirectUris: readonly string[]; targetLinkUri: string; jwksUrl: string }, ctx: z.RefinementCtx): void {
  const origin = new URL(tool.loginInitiationUrl).origin;
  const urls = [...tool.redirectUris, tool.targetLinkUri, tool.jwksUrl];
  if (urls.some((url) => new URL(url).origin !== origin)) {
    ctx.addIssue({ code: "custom", message: "Every URL of a tool must share the login initiation URL's origin." });
  }
  if (new Set(tool.redirectUris).size !== tool.redirectUris.length) {
    ctx.addIssue({ code: "custom", message: "A redirect URI is listed twice." });
  }
}

/** What a district administrator registers a tool with. */
export const PlatformToolInput = z.strictObject(toolFields).superRefine(oneOrigin);
/** A tool registration request. */
export type PlatformToolInput = z.infer<typeof PlatformToolInput>;

/**
 * A change of where a registered tool publishes its keys. A tool that moves its signing keys, say
 * to add the RS256 key its client assertions need, keeps its client ID and its deployments. The
 * new URL is held to the tool's other URLs' origin like the old one.
 */
export const PlatformToolKeysChange = z.strictObject({ jwksUrl: toolFields.jwksUrl });
/** A tool keys change. */
export type PlatformToolKeysChange = z.infer<typeof PlatformToolKeysChange>;

/**
 * Whether an administrator has approved a tool. A tool an administrator registered is approved as
 * it is registered; one that registered itself by dynamic registration is `pending` until approved.
 * A record stored before this field existed was registered by an administrator, so it reads as
 * `approved`.
 */
export const PlatformToolApproval = z.enum(["pending", "approved"]);
/** A tool's approval. */
export type PlatformToolApproval = z.infer<typeof PlatformToolApproval>;

/**
 * A registered tool. Revoked, it cannot launch or call a service through any deployment; pending,
 * it cannot either, and cannot be deployed.
 */
export const PlatformTool = z.strictObject({
  id: PlatformToolId,
  districtId: DistrictId,
  ...toolFields,
  status: z.enum(["active", "revoked"]),
  approval: PlatformToolApproval.default("approved"),
  /** How it was registered: by an administrator, or by the tool through dynamic registration. */
  source: z.enum(["admin", "dynamic-registration"]).default("admin"),
  /**
   * The LTI Advantage scopes a self-registered tool asked for, among those the platform offers: what
   * the administrator weighs when choosing a deployment's services. They grant nothing themselves.
   */
  requestedScopes: z.array(z.string().max(512)).max(16).optional(),
  /** Who registered it, and when: for a self-registered tool, the administrator who invited it. */
  registeredBy: PrincipalId,
  registeredAt: UtcTimestamp,
  /** Who changed it last, and when: the registration, approval or revocation. */
  updatedBy: PrincipalId,
  updatedAt: UtcTimestamp,
}).superRefine(oneOrigin);
/** A registered tool. */
export type PlatformTool = z.infer<typeof PlatformTool>;

/**
 * The LTI Advantage services a deployment may use, each approved on its own. All are off unless an
 * administrator turns them on: NRPS reads the offering's roster, AGS line items manage gradebook
 * columns, AGS results read the approved grades in those columns, AGS scores send scores (which
 * only ever become pending grade changes for a teacher to approve), and Deep Linking lets a teacher add the tool's content to the offering as a draft.
 */
export const PlatformToolServices = z.strictObject({
  nrps: z.boolean().default(false),
  agsLineItems: z.boolean().default(false),
  agsResults: z.boolean().default(false),
  agsScores: z.boolean().default(false),
  deepLinking: z.boolean().default(false),
});
/** A deployment's services. */
export type PlatformToolServices = z.infer<typeof PlatformToolServices>;
/** One service a deployment may be allowed. */
export type PlatformToolService = keyof PlatformToolServices;

/**
 * What a launch, and an NRPS roster, tells the tool about a person beyond an opaque per-tool
 * subject and their LTI role. Both are off unless an administrator allows them.
 */
export const PlatformToolPrivacy = z.strictObject({
  /** Allow this deployment to reconcile signed LTI identities with its SIS import. */
  rosterIdentifiers: z.boolean().optional(),
  name: z.boolean().default(false),
  email: z.boolean().default(false),
});
/** A deployment's privacy settings. */
export type PlatformToolPrivacy = z.infer<typeof PlatformToolPrivacy>;

const Offerings = z.array(OfferingId).min(1).max(50).refine((ids) => new Set(ids).size === ids.length, "An offering is listed twice.");

/** What a district administrator deploys a tool with. */
export const PlatformDeploymentInput = z.strictObject({
  toolId: PlatformToolId,
  /** The only offerings the tool may launch in, and whose rosters and gradebooks it may reach. */
  offerings: Offerings,
  services: PlatformToolServices.default({ nrps: false, agsLineItems: false, agsResults: false, agsScores: false, deepLinking: false }),
  privacy: PlatformToolPrivacy.default({ name: false, email: false }),
});
/** A deployment request. */
export type PlatformDeploymentInput = z.infer<typeof PlatformDeploymentInput>;

/** A change to a deployment: whichever of its offerings, services and privacy are given. */
export const PlatformDeploymentChange = z.strictObject({
  offerings: Offerings.optional(),
  services: PlatformToolServices.optional(),
  privacy: PlatformToolPrivacy.optional(),
});
/** A deployment change. */
export type PlatformDeploymentChange = z.infer<typeof PlatformDeploymentChange>;

/** A tool's deployment: where it may launch and what it may do there. */
export const PlatformDeployment = z.strictObject({
  id: PlatformDeploymentId,
  districtId: DistrictId,
  toolId: PlatformToolId,
  offerings: Offerings,
  services: PlatformToolServices,
  privacy: PlatformToolPrivacy,
  status: z.enum(["active", "revoked"]),
  createdBy: PrincipalId,
  createdAt: UtcTimestamp,
  updatedBy: PrincipalId,
  updatedAt: UtcTimestamp,
});
/** A deployment. */
export type PlatformDeployment = z.infer<typeof PlatformDeployment>;

/**
 * Whether `tool` may act at all: active, and approved by an administrator. A pending or revoked tool
 * gets no launch, no service token and no service call.
 */
export function toolUsable(tool: PlatformTool): boolean {
  return tool.status === "active" && tool.approval === "approved";
}

/**
 * Whether `deployment` of `tool` lets the tool act in `offeringId`, using `service` if one is named.
 * The tool must be usable ({@link toolUsable}), the deployment active, both of the same district,
 * and the offering one the deployment names. Every launch and service call is checked with this
 * before anything else.
 */
export function deploymentAllows(
  tool: PlatformTool,
  deployment: PlatformDeployment,
  offeringId: OfferingId,
  service?: PlatformToolService,
): boolean {
  return toolUsable(tool)
    && deployment.status === "active"
    && deployment.toolId === tool.id
    && deployment.districtId === tool.districtId
    && deployment.offerings.includes(offeringId)
    && (service === undefined || deployment.services[service]);
}

/** Whether `uri` is exactly one of the tool's registered redirect URIs. */
export function redirectUriAllowed(tool: PlatformTool, uri: string): boolean {
  return tool.redirectUris.includes(uri);
}
