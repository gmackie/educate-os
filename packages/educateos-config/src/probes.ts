// Pack health probes (#491). A pack manifest names its probes as strings; this module holds the
// ones that have an implementation. Each is a pure function over facts the caller reads from the
// district, so it can run wherever those facts are, and answers healthy or why not.
//
// Not shown to administrators yet: the admin health route (`admin.health` in district-app) and the
// pack dry run (`plan.ts`) cannot read the LTI platform's tools, which live in the district
// Worker's `stores.platformTools` (`@educateos/lti-district`). The district Worker is where a pack
// health check will call these, with the pack's config from the head configuration revision.

/** One probe's answer: healthy, or the reason it is not, written for a district administrator. */
export type ProbeResult = { readonly healthy: true } | { readonly healthy: false; readonly reason: string };

/**
 * An LTI platform tool, as far as a probe needs it: the shape `PlatformTool` in `@educateos/lti`
 * has, stated structurally so this package does not depend on the LTI packages.
 *
 * `status` is the tool's lifecycle (`"active"` or `"revoked"`). `approval` says whether an
 * administrator has approved a tool that registered itself (`"pending"` or `"approved"`); a tool
 * recorded without it was registered by an administrator, so it counts as approved.
 */
export interface ProbePlatformTool {
  readonly id: string;
  readonly status?: string;
  readonly approval?: string;
}

/** An LTI platform deployment, as far as a probe needs it (`PlatformDeployment` in `@educateos/lti`). */
export interface ProbePlatformDeployment {
  readonly toolId: string;
  readonly status: string;
  readonly offerings: readonly string[];
}

const USABLE_TOOL_STATUSES: ReadonlySet<string | undefined> = new Set([undefined, "active"]);

/**
 * The `playtrek` pack's `experience-catalog-loaded` probe: healthy when the PlayTrek tool the pack's
 * config names (`toolId`) is registered, approved, and deployed to at least one offering by an
 * active deployment. Matched by ID, never by name. It does not contact PlayTrek, so it says nothing
 * about whether PlayTrek's keys or catalog currently answer.
 */
export function experienceCatalogLoaded(input: {
  readonly toolId: string | undefined;
  readonly tools: readonly ProbePlatformTool[];
  readonly deployments: readonly ProbePlatformDeployment[];
}): ProbeResult {
  const { toolId } = input;
  if (toolId === undefined || toolId === "") {
    return { healthy: false, reason: "The PlayTrek pack names no tool ID. Set it to the client ID of the district's PlayTrek LTI tool." };
  }
  const tool = input.tools.find((candidate) => candidate.id === toolId);
  if (tool === undefined) {
    return { healthy: false, reason: `No LTI tool with ID ${toolId} is registered. Register PlayTrek, or correct the pack's tool ID.` };
  }
  if (!USABLE_TOOL_STATUSES.has(tool.status)) {
    return { healthy: false, reason: `The PlayTrek tool is ${tool.status}. Register it again to use PlayTrek.` };
  }
  if (tool.approval !== undefined && tool.approval !== "approved") {
    return { healthy: false, reason: "The PlayTrek tool is registered but not yet approved. Approve it before deploying it." };
  }
  const deployed = input.deployments.some((deployment) =>
    deployment.toolId === toolId && deployment.status === "active" && deployment.offerings.length > 0);
  if (!deployed) {
    return { healthy: false, reason: "The PlayTrek tool is approved but not deployed to any class. Deploy it to at least one." };
  }
  return { healthy: true };
}
