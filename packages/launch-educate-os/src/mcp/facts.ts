// What the answers file says about MCP, read without a release or a network: the install's public
// origin and Workshop URL, the district service's `DISTRICT_CONFIG` (its `mcp` endpoint settings and
// the `workshopPolicy` grants that decide who may connect an MCP connector), and which MCP
// gatekeepers the answers install.
//
// `DISTRICT_CONFIG` is the district Worker's own schema (`DistrictWorkerConfig` in
// packages/educateos-district-worker). The launcher doesn't bundle that Worker, so it reads only the
// fields it reports on, loosely, and leaves validating the whole to the Worker.
import { type DistrictInstallConfig, publicHostname, workerScriptName } from "@educateos/installer";
import { z } from "zod";
import { type Answers, installConfig } from "../answers.ts";

/** The MCP gatekeepers a release can install, by package. */
export const MCP_GATEKEEPERS = {
  /** Any MCP server a person pastes the address of. */
  server: { pkg: "gatekeeper-mcp", vendorId: "mcp", name: "MCP Server" },
  /** One portal the install configures (its MCP_PORTAL_* deploy inputs, SCHO-409). */
  portal: { pkg: "gatekeeper-mcp-portal", vendorId: "mcpportal", name: "MCP Server Portal" },
} as const;

/** The district Worker's `DISTRICT_CONFIG.mcp`: built-in Cloudflare OAuth 2.1, Nathan, or an external issuer. */
const McpSettings = z.object({
  mode: z.enum(["builtin", "nathan", "external"]).optional(),
  origin: z.string(),
  nathanOrigin: z.string().optional(),
  issuer: z.string().optional(),
  authorizationServer: z.string().optional(),
  jwksUri: z.string().optional(),
  algorithms: z.array(z.string()).optional(),
  scopes: z.array(z.string()).optional(),
  allowDrafts: z.boolean().optional(),
  allowedOrigins: z.array(z.string()).optional(),
  /** Built-in mode only: issue DPoP-bound tokens alone (RFC 9449). Edited by hand; `mcp enable` keeps it. */
  requireDpop: z.boolean().optional(),
  /** Built-in mode only: false turns DPoP server nonces off (RFC 9449 §8). Edited by hand; `mcp enable` keeps it. */
  dpopNonces: z.boolean().optional(),
});
/** The district's MCP endpoint settings, as far as the launcher reads them. */
export type McpSettings = z.infer<typeof McpSettings>;

/** Whether `mcp` uses a district-owned Nathan IdP (`NATH-14` / `NATH-15`). */
export function isNathanMcp(mcp: McpSettings): boolean {
  return mcp.mode === "nathan" && typeof mcp.nathanOrigin === "string";
}

/** Whether `mcp` uses the district Worker's built-in Cloudflare Access-backed OAuth 2.1 server. */
export function isBuiltInMcp(mcp: McpSettings): boolean {
  return !isNathanMcp(mcp) && (mcp.mode === "builtin" || mcp.issuer === undefined);
}

/** The token issuer (`iss` in JWTs, listed in `trustedIssuers`) for `mcp`. */
export function mcpIssuerOf(mcp: McpSettings): string {
  if (isNathanMcp(mcp)) return mcp.issuer ?? `${mcp.nathanOrigin}/api/auth`;
  return isBuiltInMcp(mcp) ? mcp.origin : mcp.issuer!;
}

/** The RFC 9728 / RFC 8414 authorization server URL advertised to MCP clients. */
export function mcpAuthorizationServerOf(mcp: McpSettings): string {
  if (isNathanMcp(mcp)) return `${mcp.nathanOrigin}/mcp-oauth`;
  if (isBuiltInMcp(mcp)) return mcp.origin;
  return mcp.authorizationServer ?? mcp.issuer!;
}

/** `DISTRICT_CONFIG.gatekeeperPdp`: the strictly-narrowing Gatekeeper PDP overlay on tool calls (ADR-0017). */
const GatekeeperPdpSettings = z.object({
  origin: z.string(),
  tenant: z.string(),
  protocol: z.enum(["tenant-authorize", "authzen"]).optional(),
  actionPrefix: z.string().optional(),
  timeoutMs: z.number().optional(),
});
/** The Gatekeeper overlay's settings, as far as the launcher reads them. */
export type GatekeeperPdpSettings = z.infer<typeof GatekeeperPdpSettings>;

/** `DISTRICT_CONFIG.attestMandates`, read only for status: its keys are edited by hand. */
const AttestMandateView = z.object({
  trustedIssuers: z.array(z.object({ issuer: z.string(), role: z.string().optional() }).loose()).optional(),
  require: z.boolean().optional(),
}).loose();

const ConnectorGrant = z.object({ vendorId: z.string() }).loose();

/** The parts of `DISTRICT_CONFIG` the launcher reads. Everything else is kept as it is. */
const DistrictConfigView = z.object({
  directory: z.object({
    district: z.object({ trustedIssuers: z.array(z.string()).optional() }).loose().optional(),
  }).loose().optional(),
  additionalTrustedIssuers: z.array(z.string()).optional(),
  mcp: McpSettings.optional(),
  gatekeeperPdp: GatekeeperPdpSettings.optional(),
  attestMandates: AttestMandateView.optional(),
  workshopPolicy: z.object({
    connectors: z.array(ConnectorGrant).optional(),
    teacherConnectors: z.array(ConnectorGrant).optional(),
  }).loose().optional(),
}).loose();
type DistrictConfigView = z.infer<typeof DistrictConfigView>;

/** The district service in the answers, with its parsed `DISTRICT_CONFIG`. */
export interface DistrictFacts {
  /** The service's package, e.g. `educateos-district-worker`. */
  pkg: string;
  /** The parsed config, or undefined when its text is not JSON. */
  config: DistrictConfigView | undefined;
  /** The organization MCP endpoint's settings, when `DISTRICT_CONFIG.mcp` turns it on. */
  mcp: McpSettings | undefined;
  /** The Gatekeeper PDP overlay, when `DISTRICT_CONFIG.gatekeeperPdp` turns it on. */
  gatekeeperPdp: GatekeeperPdpSettings | undefined;
  /** Attest mandate enforcement: how many trusted keys, and whether a chain is required. */
  attestMandates: { keys: number; require: boolean } | undefined;
  /** Issuers the district trusts: the directory's, plus `additionalTrustedIssuers`. */
  trustedIssuers: string[];
  /** Whether `DISTRICT_CONFIG.workshopPolicy` is present. Absent, the district refuses every Workshop capability. */
  hasWorkshopPolicy: boolean;
  /** `workshopPolicy.connectors` grants naming each vendor ID. */
  connectorGrants: Record<string, unknown[]>;
  /** `workshopPolicy.teacherConnectors` entries naming each vendor ID. */
  teacherGrants: Record<string, unknown[]>;
}

/** Everything about MCP the answers file decides. */
export interface McpFacts {
  config: DistrictInstallConfig;
  /** `https://<public hostname>`. */
  origin: string;
  /** Where the AI Workshop is: `<origin>/ai/` on a one-origin install, else `<origin>/`. */
  workshopUrl: string;
  /** The district service, on a one-origin install. */
  district: DistrictFacts | undefined;
  /** For each MCP gatekeeper: whether the answers install it, and its Worker name. */
  gatekeepers: Record<keyof typeof MCP_GATEKEEPERS, { inAnswers: boolean; scriptName: string }>;
  /** The portal's non-secret deploy inputs in the answers' `gatekeeperInputs` (MCP_PORTAL_URL and the rest). */
  portalInputs: Record<string, string>;
}

/** The enabled service whose vars carry a `DISTRICT_CONFIG`, if any. */
export function districtService(config: DistrictInstallConfig): { pkg: string; text: string } | undefined {
  for (const [pkg, service] of Object.entries(config.services)) {
    const text = service.vars.DISTRICT_CONFIG;
    if (service.enabled && typeof text === "string") return { pkg, text };
  }
  return undefined;
}

function grantsByVendor(grants: { vendorId: string }[] | undefined): Record<string, unknown[]> {
  const byVendor: Record<string, unknown[]> = {};
  for (const grant of grants ?? []) (byVendor[grant.vendorId] ??= []).push(grant);
  return byVendor;
}

/** Reads a `DISTRICT_CONFIG` text. */
export function districtFacts(pkg: string, text: string): DistrictFacts {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  const parsed = json === undefined ? undefined : DistrictConfigView.safeParse(json);
  const config = parsed?.success ? parsed.data : undefined;
  return {
    pkg,
    config,
    mcp: config?.mcp,
    gatekeeperPdp: config?.gatekeeperPdp,
    attestMandates: config?.attestMandates === undefined
      ? undefined
      : { keys: config.attestMandates.trustedIssuers?.length ?? 0, require: config.attestMandates.require === true },
    trustedIssuers: [...config?.directory?.district?.trustedIssuers ?? [], ...config?.additionalTrustedIssuers ?? []],
    hasWorkshopPolicy: config?.workshopPolicy !== undefined,
    connectorGrants: grantsByVendor(config?.workshopPolicy?.connectors),
    teacherGrants: grantsByVendor(config?.workshopPolicy?.teacherConnectors),
  };
}

/** What the answers say about MCP. Throws if the answers are not a valid install config. */
export function mcpFacts(answers: Pick<Answers, "install">): McpFacts {
  const config = installConfig(answers);
  const origin = `https://${publicHostname(config)}`;
  const service = districtService(config);
  const district = service === undefined ? undefined : districtFacts(service.pkg, service.text);
  const gatekeepers = Object.fromEntries(Object.entries(MCP_GATEKEEPERS).map(([key, gatekeeper]) => [key, {
    inAnswers: config.gatekeepers.includes(gatekeeper.pkg),
    scriptName: workerScriptName(config, gatekeeper.pkg),
  }])) as McpFacts["gatekeepers"];
  const portalInputs = { ...config.gatekeeperInputs[MCP_GATEKEEPERS.portal.pkg] };
  return { config, origin, workshopUrl: district ? `${origin}/ai/` : `${origin}/`, district, gatekeepers, portalInputs };
}

/** The district endpoint's resource, `<origin>/mcp`: from `DISTRICT_CONFIG.mcp.origin`, else the public origin. */
export function mcpResource(facts: McpFacts): string {
  return `${facts.district?.mcp?.origin ?? facts.origin}/mcp`;
}
