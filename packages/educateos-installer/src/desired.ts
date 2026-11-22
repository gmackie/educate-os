// Compiles a pinned release manifest plus a district install config into the desired resource
// graph. Every placeholder in the manifest's closed vocabulary (manifest-lib.ts header) is
// resolved here: values the installer chooses ($ACCOUNT_ID, $PUBLIC_BASE_URL, $WORKER_NAME, R2
// bucket names) become literals, and values only Cloudflare can mint (KV namespace and D1
// database IDs, the Access audience tag) become references to the resource that will produce
// them, which is also a dependency edge. A `$` token outside the vocabulary fails compilation,
// as the deploy-side renderer must.
import { EducateOsError, PrincipalId } from "@educateos/contracts";
import { toBase64Url } from "@educateos/fleet";
import type { AccessPolicySpec, DataJurisdiction } from "./cloudflare-api.ts";
import {
  adminHostname,
  type DistrictInstallConfig,
  isManagedOnly,
  publicHostname,
  resourcePrefix,
  workerScriptName,
  WorkerScriptName,
} from "./config.ts";
import { managedHostname } from "./slug.ts";
import type {
  AssetManifestEntry,
  D1Migration,
  DurableObjectMigration,
  ManifestModule,
  ReleaseManifest,
  WorkerEntry,
} from "./manifest.ts";

/** Names one desired resource, e.g. `kv:BLUEPRINTS` or `worker:router`. Stable across releases. */
export type ResourceKey = string;

/** A value Cloudflare mints when it creates another resource. */
export interface OutputRef {
  readonly ref: ResourceKey;
  readonly output: "id" | "aud";
}

/** A rendered value that may still wait on another resource's output. */
export type TemplateValue = string | number | boolean | null | OutputRef | TemplateValue[] | { [key: string]: TemplateValue };

/** A binding in a desired Worker, whose field values may be {@link OutputRef}s. */
export type DesiredBinding = { type: string; name: string } & Record<string, TemplateValue>;

interface ResourceBase {
  key: ResourceKey;
  /** Resources this one needs to exist (and whose outputs it may read) first. */
  dependsOn: ResourceKey[];
}

/** A KV namespace, named by its binding. */
export interface DesiredKvNamespace extends ResourceBase {
  kind: "kv_namespace";
  title: string;
  /** The jurisdiction it durably stores data in (ADR-0015); none when the install is unpinned. */
  jurisdiction?: DataJurisdiction;
}

/** An R2 bucket, named by its binding. */
export interface DesiredR2Bucket extends ResourceBase {
  kind: "r2_bucket";
  name: string;
  /** The jurisdiction it is created in, and bound in (ADR-0015); none when the install is unpinned. */
  jurisdiction?: DataJurisdiction;
  /**
   * The exact keys of the objects the release's Workers write into it at first start (the
   * backend's bundled blueprints, SCHO-444): the release's, not the district's, so uninstall
   * deletes these before the bucket, and nothing else in it.
   */
  seededKeys?: string[];
}

/** A D1 database and the release's migrations for it, in order. */
export interface DesiredD1Database extends ResourceBase {
  kind: "d1_database";
  name: string;
  migrations: D1Migration[];
  /** The jurisdiction it is created in (ADR-0015); none when the install is unpinned. */
  jurisdiction?: DataJurisdiction;
}

/** The optional AI Gateway. */
export interface DesiredAiGateway extends ResourceBase {
  kind: "ai_gateway";
  gatewayId: string;
}

/**
 * An Access policy: the one admitting the district's email domains, or, on a one-origin install,
 * the bypass for the paths that check their own credential.
 */
export interface DesiredAccessPolicy extends ResourceBase {
  kind: "access_policy";
  spec: AccessPolicySpec;
}

/**
 * An Access application. The district's own is in front of the public hostname and the managed
 * hostname if any. On a one-origin install a second one, with a bypass policy, covers
 * {@link ACCESS_BYPASS_PATHS} on both (ADR-0014).
 */
export interface DesiredAccessApplication extends ResourceBase {
  kind: "access_application";
  name: string;
  domain: string;
  /**
   * `domain`, then the managed hostname, then any paths on them. One application, so one audience
   * for all.
   */
  destinations: string[];
  sessionDuration: string;
  policyKey: ResourceKey;
}

/** One Worker script of the release. */
export interface DesiredWorker extends ResourceBase {
  kind: "worker_script";
  pkgName: string;
  scriptName: string;
  role: WorkerEntry["kind"];
  mainModule: string;
  modules: ManifestModule[];
  compatibilityDate?: string;
  compatibilityFlags: string[];
  observability: Record<string, unknown>;
  /** The full Durable Object migration history; the reconciler uploads the steps not yet applied. */
  migrations: DurableObjectMigration[];
  bindings: DesiredBinding[];
  assets?: {
    manifest: Record<string, AssetManifestEntry>;
    config: Record<string, unknown>;
  };
  /**
   * The config named this Worker (`services[pkg].scriptName`), so planning may adopt it when it
   * exists without the installer's marker (SCHO-243).
   */
  adoptable?: true;
}

/** A secret on one Worker. Its value comes from the secret source at apply time, never the plan. */
export interface DesiredWorkerSecret extends ResourceBase {
  kind: "worker_secret";
  pkgName: string;
  scriptName: string;
  secretName: string;
  /**
   * A key nobody supplies (the release marks the input `generated`): when the Worker does not have
   * it and the secret source has none, applying generates {@link generateSecretValue}'s value.
   * Never rotated once set.
   */
  generated: boolean;
  /**
   * The release marks the input optional: when the secret source has none and the Worker does not
   * have it, it is left unset rather than asked for.
   */
  optional?: true;
}

/**
 * A Worker's Cron Triggers, from the release's `crons` (SCHO-148). They are set after the Worker and
 * its secrets exist, since a trigger can fire as soon as it is set. Only a Worker whose release
 * entry declares crons has one: the installer leaves the schedules of any other Worker alone.
 */
export interface DesiredWorkerSchedules extends ResourceBase {
  kind: "worker_schedules";
  pkgName: string;
  scriptName: string;
  /** The cron expressions, as the release lists them. The Worker's schedules are exactly these. */
  crons: string[];
}

/**
 * A service the config disabled: its Worker must not exist. It runs after the backend, so the
 * backend's binding to it is gone before the Worker is deleted.
 */
export interface DesiredRetiredWorker extends ResourceBase {
  kind: "worker_retired";
  pkgName: string;
  scriptName: string;
}

/**
 * A Workers custom domain: the public hostname on the router, or the OSS admin's hostname on the
 * admin. Both are in the base domain's zone.
 */
export interface DesiredCustomDomain extends ResourceBase {
  kind: "custom_domain";
  hostname: string;
  zoneName: string;
  scriptName: string;
}

/**
 * The managed default hostname, `<slug>.educateos.io`, an alias routed to the router (ADR-0013
 * addendum A1), or on a managed-only install the public hostname itself (SCHO-243). Planning picks the path from observation: a Workers custom domain when the managed
 * zone is in the district's account, otherwise a Cloudflare for SaaS custom hostname on the
 * district's own zone, whose validation records the managed zone publishes (managed-zone.ts).
 *
 * It is two resources, so an alias is never served without the Access application covering it.
 * `release` runs before the application is updated and removes every managed hostname routing to
 * the router except `hostname`; `attach` runs after it and adds `hostname`.
 */
export interface DesiredManagedHostname extends ResourceBase {
  kind: "managed_hostname";
  phase: "release" | "attach";
  /** The managed hostname the config wants, or null for none. */
  hostname: string | null;
  scriptName: string;
  /**
   * The district's own zone, which holds the custom hostname on the cross-account path. Null on a
   * managed-only install, which has no zone: only the same-account path can serve it.
   */
  zoneName: string | null;
}

/** One node of the desired resource graph. */
export type DesiredResource =
  | DesiredKvNamespace
  | DesiredR2Bucket
  | DesiredD1Database
  | DesiredAiGateway
  | DesiredAccessPolicy
  | DesiredAccessApplication
  | DesiredWorker
  | DesiredWorkerSecret
  | DesiredWorkerSchedules
  | DesiredRetiredWorker
  | DesiredCustomDomain
  | DesiredManagedHostname;

/**
 * A deploy input an installed service needs. Var values come from the config, so whether one is
 * supplied is known here; secrets come from the {@link SecretSource} and preflight checks them.
 */
export type DesiredInput =
  | { pkgName: string; name: string; label: string; kind: "var"; supplied: boolean }
  | { pkgName: string; name: string; label: string; kind: "secret"; generated: boolean };

/** The compiled desired state of one instance at one release. */
export interface DesiredState {
  instanceId: string;
  accountId: string;
  releaseId: string;
  hostname: string;
  /** The deploy inputs of every installed service, for preflight. */
  inputs: DesiredInput[];
  /** Every resource, in an order where each comes after everything it depends on. */
  resources: DesiredResource[];
  /** The jurisdiction the install's storage is kept in (ADR-0015), or undefined when it is unpinned. */
  dataJurisdiction?: DataJurisdiction;
}

/** Plain-text vars the installer adds to every Worker it owns. */
export const MARKER_VARS = {
  /** Ownership: the instance the Worker belongs to. A Worker without it is not the installer's. */
  instance: "EDUCATEOS_INSTANCE_ID",
  /** The release the Worker version came from; how rollback finds the previous release's version. */
  release: "EDUCATEOS_RELEASE_ID",
  /** The digest of everything uploaded; equal digests mean nothing to upload. */
  digest: "EDUCATEOS_DEPLOY_DIGEST",
} as const;

/** The asset variant the router serves. EducateOS always sits behind Access. */
export const ASSET_VARIANT = "access";

/**
 * The one asset variant of a Worker that serves its own assets (manifest-lib's
 * `COMPONENT_ASSET_VARIANT`): the OSS admin's SPA, and the district Worker's UIs (SCHO-318).
 */
export const ADMIN_ASSET_VARIANT = "spa";

/** The OSS admin's Access bypass: only its liveness probe, which carries nothing private. */
export const ADMIN_ACCESS_BYPASS_PATHS: readonly string[] = ["/healthz"];

/** The Access session length the application is created with. */
export const ACCESS_SESSION_DURATION = "12h";

/**
 * The paths a one-origin install exempts from Access (ADR-0014 decision 4), on every hostname it
 * serves. Each route under them checks its own credential: the liveness probe and the school
 * manifest carry nothing private, the LTI Tool verifies the platform's signed launch, `/api/m/*`
 * a device token, `/api/pair/*` a room secret and `/api/ops/*` an Ed25519 request signature.
 *
 * `/api/pair/rooms/*` is listed besides `/api/pair/*` because Access treats a path destination as
 * covering its subpaths: the main application's `/api/pair/rooms` (see
 * {@link ACCESS_PAIRING_BROWSER_PATHS}) would otherwise be the most specific match for the phone's
 * claim and poll under it, and send them to the Access login (seen live on 2026-10-28, SCHO-259).
 */
export const ACCESS_BYPASS_PATHS: readonly string[] = [
  "/healthz", "/.well-known/educateos.json", "/lti/*", "/api/m/*", "/api/pair/*", "/api/pair/rooms/*", "/api/ops/*",
];

/**
 * The district's organization MCP endpoint (SCHO-174), its RFC 9728 protected-resource metadata,
 * and its built-in OAuth 2.1 public/token endpoints, which a one-origin install exempts from Access
 * when the district's `DISTRICT_CONFIG` has `mcp`. MCP clients bring their own bearer tokens or
 * PKCE token requests and can't complete an Access sign-in on these paths; `/oauth/authorize` stays
 * behind Cloudflare Access so staff sign in with their school SSO before approving a connection.
 * Without `mcp` the district answers these paths 404, and they stay behind Access.
 */
export const ACCESS_MCP_BYPASS_PATHS: readonly string[] = [
  "/mcp",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/.well-known/jwks.json",
  "/oauth/register",
  "/oauth/token",
  "/oauth/revoke",
];

/**
 * Whether a district's `DISTRICT_CONFIG` text turns on its MCP endpoint: a JSON object with an
 * `mcp` object. The rest of the config is the district Worker's to validate, and so is `mcp`'s
 * shape; text that isn't JSON turns nothing on.
 */
export function districtMcpEnabled(text: string | undefined): boolean {
  return districtConfigHas(text, "mcp");
}

/**
 * The district's Comprehensive Learner Record verification documents (ADR-0009): its `did:web`
 * document, issuer profile, JWK Set and status list, which any verifier reads with no sign-in. A
 * one-origin install exempts them from Access when the district's `DISTRICT_CONFIG` has `clr`;
 * without it the district answers them 404, and they stay behind Access.
 */
export const ACCESS_CLR_BYPASS_PATHS: readonly string[] = [
  "/.well-known/did.json",
  "/credentials/issuer",
  "/credentials/jwks.json",
  "/credentials/status/1",
];

/** Whether a district's `DISTRICT_CONFIG` text turns on CLR issuance: a JSON object with a `clr` object. */
export function districtClrEnabled(text: string | undefined): boolean {
  return districtConfigHas(text, "clr");
}

function districtConfigHas(text: string | undefined, key: string): boolean {
  if (text === undefined) return false;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return false;
  }
  const value = typeof json === "object" && json !== null ? (json as Record<string, unknown>)[key] : undefined;
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The Workshop user names of the bootstrap administrators a district's `DISTRICT_CONFIG` text
 * names (SCHO-441): `principal:<id>` for each `bootstrapAdmins` entry, which is how the Workshop
 * names a user once a principal resolver is bound. The backend's `ADMINS` lists them beside the
 * install's emails, so the district's first administrator can open Workshop admin settings. The
 * entries' shape is the district Worker's to validate; anything malformed adds no one.
 */
export function districtBootstrapAdminNames(text: string | undefined): string[] {
  if (text === undefined) return [];
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const admins = typeof json === "object" && json !== null ? (json as Record<string, unknown>).bootstrapAdmins : undefined;
  if (!Array.isArray(admins)) return [];
  return admins.flatMap((admin) => {
    const id = typeof admin === "object" && admin !== null ? (admin as Record<string, unknown>).principalId : undefined;
    return PrincipalId.safeParse(id).success ? [`principal:${id as string}`] : [];
  });
}

/**
 * The pairing relay's browser endpoints (SCHO-261 pairing contract), which sit under the
 * `/api/pair/*` bypass but belong to a signed-in web session: creating a room, and its status,
 * approve and deny. They are listed as path destinations of the district's own application, so the
 * more specific path puts them back behind Access, with the same audience as the rest of the
 * origin, and Access adds the assertion the district verifies. If Access ever matched the bypass
 * instead, the district would see no assertion and refuse them, so this fails closed. The phone's
 * endpoints (`/api/pair/self-rooms`, `/api/pair/rooms/<room>/claim` and the poll
 * `GET /api/pair/rooms/<room>`) stay bypassed and are authenticated by the room secret.
 */
export const ACCESS_PAIRING_BROWSER_PATHS: readonly string[] = [
  "/api/pair/rooms", "/api/pair/rooms/*/status", "/api/pair/rooms/*/approve", "/api/pair/rooms/*/deny",
];

/** Keys of the singleton resources. */
export const RESOURCE_KEYS = {
  accessPolicy: "access:policy",
  accessApplication: "access:application",
  accessBypassPolicy: "access:policy:bypass",
  accessBypassApplication: "access:application:bypass",
  aiGateway: "ai-gateway",
  customDomain: "domain:public",
  managedHostnameRelease: "domain:managed:release",
  managedHostname: "domain:managed",
  adminAccessApplication: "access:application:admin",
  adminAccessBypassApplication: "access:application:admin:bypass",
  adminDomain: "domain:admin",
} as const;

/**
 * The district's vars a one-origin install sets itself (ADR-0014): one Access application fronts the
 * whole origin, so the district accepts exactly its issuer and audience, and the LTI Tool is served
 * at `/lti/*` on that origin (or the config's `ltiToolOrigin`).
 */
export const DISTRICT_INSTALLER_VARS: readonly string[] = ["CF_ACCESS_ISS", "CF_ACCESS_AUD", "LTI_TOOL_ORIGIN"];

/**
 * The var the installer pins a Worker's Durable Objects with (ADR-0015): set to the config's
 * `dataJurisdiction` on every Worker whose release entry declares {@link DATA_JURISDICTIONS_SUPPORTED_VAR}
 * (the district Worker), and absent otherwise.
 */
export const DATA_JURISDICTION_VAR = "DATA_JURISDICTION";

/**
 * The release var by which a Worker says it reads {@link DATA_JURISDICTION_VAR}: the jurisdictions it
 * can be pinned to, comma-separated. A release whose district lacks it ignores the var, so its
 * district would keep its data unpinned while the install says otherwise; planning refuses that.
 */
export const DATA_JURISDICTIONS_SUPPORTED_VAR = "DATA_JURISDICTIONS_SUPPORTED";

/** The resource key of a release package's Worker. */
export function workerKey(pkgName: string): ResourceKey {
  return `worker:${pkgName}`;
}

/** The resource key of a Worker's Cron Triggers. */
export function schedulesKey(pkgName: string): ResourceKey {
  return `schedules:${pkgName}`;
}

/** The resource key of a disabled service's Worker, which must not exist. */
export function retiredWorkerKey(pkgName: string): ResourceKey {
  return `retired:${pkgName}`;
}

/** Whether a value is an {@link OutputRef}. */
export function isOutputRef(value: unknown): value is OutputRef {
  return typeof value === "object" && value !== null && "ref" in value && "output" in value;
}

/** The size of a generated secret, in random bytes (manifest-lib's `GENERATED_SECRET_BYTES`). */
export const GENERATED_SECRET_BYTES = 32;

/** A fresh value for a {@link DesiredWorkerSecret.generated} secret: 32 random bytes, base64url. */
export function generateSecretValue(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(GENERATED_SECRET_BYTES)));
}

/** Fails compilation: the release and the config do not fit together. */
function invalid(message: string): never {
  throw new EducateOsError("validation-failed", message);
}

const PLACEHOLDER = /\$[A-Z][A-Z0-9_]*(?:\([^)]*\))?/g;

/** Turns a binding name into the part of a resource name it contributes. */
function nameSuffix(binding: string): string {
  return binding.toLowerCase().replaceAll("_", "-");
}

/**
 * The plain-text vars a gatekeeper's non-secret deploy inputs become, from the config's values.
 * Every `var` and `workerName` input needs a value unless the release marks it optional; a value for
 * anything else is refused, so a secret can't be put in the (non-secret) config by mistake and a
 * typo can't go unnoticed.
 */
function gatekeeperInputVars(pkgName: string, entry: WorkerEntry, config: DistrictInstallConfig): Record<string, string> {
  const supplied = config.gatekeeperInputs[pkgName] ?? {};
  const inputs = new Map((entry.inputs ?? []).map((input) => [input.name, input]));
  for (const name of Object.keys(supplied)) {
    const input = inputs.get(name);
    if (!input) invalid(`${pkgName} declares no deploy input ${name}`);
    if (input.kind === "secret") invalid(`${pkgName}: ${name} is a secret; supply it as a secret, never in the install config`);
  }
  const vars: Record<string, string> = {};
  for (const input of inputs.values()) {
    if (input.kind === "secret") continue;
    const value = supplied[input.name];
    if (value === undefined && input.optional) continue;
    if (value === undefined) invalid(`${pkgName} needs a value for ${input.name} (${input.label}) in gatekeeperInputs`);
    if (input.kind === "workerName" && !WorkerScriptName.safeParse(value).success) {
      invalid(`${pkgName}: ${input.name} must be a Worker name`);
    }
    vars[input.name] = value;
  }
  return vars;
}

/**
 * Compiles the desired state. Installs the backend, the router, every preinstalled gatekeeper and
 * the gatekeepers the config names, with the config's values for their non-secret deploy inputs;
 * refuses a named gatekeeper that is not installable or whose inputs the config does not fit.
 *
 * Services the config enables are installed with their `var` inputs from the config and their
 * secrets from the secret source, and the backend gains the manifest's `backendBinding` to each,
 * after the service Worker and its secrets exist. Services the config disables become
 * {@link DesiredRetiredWorker}s ordered after the backend, so the binding goes before the Worker.
 */
export function compileDesiredState(manifest: ReleaseManifest, config: DistrictInstallConfig): DesiredState {
  if (manifest.releaseId !== config.release.releaseId) invalid("manifest and config pin different releases");
  const hostname = publicHostname(config);
  const managedOnly = isManagedOnly(config);
  const managedHost = config.managedHostname ? managedHostname(config.managedHostname.slug) : null;
  // On a managed-only install the managed hostname is the public one, not an alias of it.
  const alias = managedOnly ? null : managedHost;
  const publicBaseUrl = `https://${hostname}`;
  const prefix = resourcePrefix(config);

  const entries = Object.entries(manifest.workers);
  const backend = entries.filter(([, w]) => w.kind === "backend");
  const router = entries.filter(([, w]) => w.kind === "router");
  if (backend.length !== 1 || router.length !== 1) invalid("release must contain exactly one backend and one router");
  const [backendPkg] = backend[0]!;
  const [routerPkg] = router[0]!;

  const gatekeepers = new Set(entries.filter(([, w]) => w.kind === "gatekeeper" && w.preinstall).map(([name]) => name));
  for (const name of config.gatekeepers) {
    const entry = manifest.workers[name];
    if (!entry || entry.kind !== "gatekeeper") invalid(`release has no gatekeeper ${name}`);
    if (!entry.installable) invalid(`${name} is not installable on district instances`);
    gatekeepers.add(name);
  }
  for (const name of Object.keys(config.gatekeeperInputs)) {
    if (!gatekeepers.has(name)) invalid(`gatekeeperInputs names ${name}, which this install does not include`);
  }
  const installed = [...gatekeepers].toSorted();

  // One origin per district (ADR-0014): with the district service installed, the router serves it
  // at the root of the public hostname and the Workshop under the release's base path.
  const wiring = manifest.workers[routerPkg]!.districtOrigin;
  const districtPkg = wiring ? /^\$WORKER_NAME\(([a-z0-9-]+)\)$/.exec(wiring.binding.service)![1]! : undefined;
  const oneOrigin = wiring !== undefined && districtPkg !== undefined && config.services[districtPkg]?.enabled === true;
  if (!oneOrigin && !config.ai.enabled) {
    invalid("AI can be turned off only on a one-origin install: enable the district service, with a release that wires it (ADR-0014)");
  }
  if (!oneOrigin && config.ltiToolOrigin) {
    invalid("ltiToolOrigin is for the district's LTI Tool, which only a one-origin install serves: enable the district service, with a release that wires it (ADR-0014)");
  }
  // Inputs of the district that a one-origin install sets itself, from the one Access application.
  const installerSet = new Set(oneOrigin ? DISTRICT_INSTALLER_VARS : []);

  // The OSS admin (SCHO-263), only when the config asks for it: off, nothing below changes.
  let adminPkg: string | undefined;
  let adminHost: string | undefined;
  const adminInputs: DesiredInput[] = [];
  if (config.admin.enabled) {
    if (managedOnly) {
      invalid("the OSS admin needs a hostname in a zone of the district's own: a managed-only install (no baseDomain) can't have it yet");
    }
    const admins = entries.filter(([, w]) => w.kind === "admin");
    if (admins.length !== 1) invalid("admin.enabled needs a release that carries the OSS admin");
    if (!oneOrigin) {
      invalid("the OSS admin manages the district through its /api/ops: it needs a one-origin install (enable the district service, with a release that wires it)");
    }
    const [name, entry] = admins[0]!;
    if (!entry.installable) invalid(`${name} is not installable on district instances`);
    adminPkg = name;
    adminHost = adminHostname(config)!;
    if (!adminHost.endsWith(`.${config.baseDomain}`)) {
      invalid(`admin.hostname must be under ${config.baseDomain}, the zone the installer attaches it in`);
    }
    if (adminHost === hostname || adminHost === alias) invalid(`the OSS admin needs a hostname of its own, not ${adminHost}; set admin.hostname`);
    for (const input of entry.inputs ?? []) {
      // The installer sets every var the admin reads, so it can take only keys it generates.
      if (input.kind !== "secret" || input.generated !== true) invalid(`${name} asks for ${input.name}, which the installer cannot supply`);
      adminInputs.push({ pkgName: name, name: input.name, label: input.label, kind: "secret", generated: true });
    }
  }

  const services: string[] = [];
  const retired: DesiredRetiredWorker[] = [];
  const inputs: DesiredInput[] = [];
  for (const [name, wanted] of Object.entries(config.services).toSorted(([a], [b]) => a.localeCompare(b))) {
    if (!wanted.enabled) {
      // Removal needs only the Worker's name, so it works with a release that no longer ships it.
      retired.push({ kind: "worker_retired", key: retiredWorkerKey(name), dependsOn: [workerKey(backendPkg)], pkgName: name, scriptName: wanted.scriptName ?? workerScriptName(config, name) });
      continue;
    }
    const entry = manifest.workers[name];
    if (!entry || entry.kind !== "service") invalid(`release has no service ${name}`);
    if (config.dataJurisdiction && (name === districtPkg || name === DISTRICT_PACKAGE) && !pinsTo(entry, config.dataJurisdiction)) {
      invalid(`${name} in release ${manifest.releaseId} can't keep its Durable Object in the ${config.dataJurisdiction} jurisdiction: install a release whose district can (ADR-0015)`);
    }
    if (!entry.installable) invalid(`${name} is not installable on district instances`);
    if (!entry.backendBinding) invalid(`service ${name} has no backendBinding`);
    const declared = new Map((entry.inputs ?? []).map((input) => [input.name, input]));
    const setHere = name === districtPkg ? installerSet : new Set<string>();
    for (const input of declared.values()) {
      if (input.kind === "workerName") invalid(`${name} needs a workerName input, which the installer does not collect yet`);
      if (setHere.has(input.name) || input.optional) continue;
      inputs.push(input.kind === "var"
        ? { pkgName: name, name: input.name, label: input.label, kind: "var", supplied: Object.hasOwn(wanted.vars, input.name) }
        : { pkgName: name, name: input.name, label: input.label, kind: "secret", generated: input.generated === true });
    }
    for (const varName of Object.keys(wanted.vars)) {
      if (setHere.has(varName)) {
        invalid(`${name}: the installer sets ${varName} on a one-origin install; remove it from the config${varName === "LTI_TOOL_ORIGIN" ? " (set ltiToolOrigin to keep a registered origin)" : ""}`);
      }
      if (declared.get(varName)?.kind !== "var") invalid(`${name} has no var input ${varName}`);
    }
    services.push(name);
  }
  // The signed asset variant selects a school deployment, but enforcement is backend-owned.
  const variants = router[0]![1].assetsConfig?.variants;
  const schoolBuild = Boolean(variants?.["access-school"]);
  if (schoolBuild && variants?.access) invalid("ambiguous Access asset variants");
  if (schoolBuild) {
    // Both district authorities, policy and principal resolution, must be bound to the district Worker.
    for (const [name, entrypoint] of [["PRINCIPAL_RESOLVER", "DistrictPrincipalResolver"],
        ["WORKSHOP_CAPABILITY_POLICY", "DistrictWorkshopCapabilityPolicy"]]) {
      const authority = backend[0]![1].bindings.find(binding => binding.type === "service" && binding.name === name);
      if (!authority || authority.type !== "service" ||
          authority.service !== "$WORKER_NAME(educateos-district-worker)" || authority.entrypoint !== entrypoint) {
        invalid(`school release requires a district ${name} binding`);
      }
    }
  }
  if (schoolBuild) {
    for (const name of ["educateos-district-worker", "educateos-external-mcp"]) {
      if (!services.includes(name)) invalid(`school release requires enabled service ${name}`);
    }
  }
  inputs.push(...adminInputs);
  const scriptNames = new Map([backendPkg, routerPkg, ...installed, ...services, ...adminPkg ? [adminPkg] : []]
    .map((pkg) => [pkg, config.services[pkg]?.scriptName ?? workerScriptName(config, pkg)]));
  const named = new Map<string, string>();
  for (const [pkg, scriptName] of scriptNames) {
    const other = named.get(scriptName);
    if (other) invalid(`${pkg} and ${other} would both be the Worker ${scriptName}`);
    named.set(scriptName, pkg);
  }

  const storage = new Map<ResourceKey, DesiredResource>();
  // Storage the install creates is created in its jurisdiction, if it has one (ADR-0015).
  const jurisdiction = config.dataJurisdiction ? { jurisdiction: config.dataJurisdiction } : {};
  const workers: DesiredResource[] = [];
  const secrets: DesiredResource[] = [];
  const schedules: DesiredWorkerSchedules[] = [];

  const accessPolicy: DesiredAccessPolicy = {
    kind: "access_policy",
    key: RESOURCE_KEYS.accessPolicy,
    dependsOn: [],
    spec: {
      name: `${prefix}-members`,
      decision: "allow",
      include: [
        ...config.access.allowedEmailDomains.map((domain) => ({ email_domain: { domain } })),
        ...config.access.allowedEmails.map((email) => ({ email: { email } })),
      ],
    },
  };
  const hosts = alias ? [hostname, alias] : [hostname];
  const onHosts = (paths: readonly string[]) => paths.flatMap((path) => hosts.map((host) => `${host}${path}`));
  const accessApplication: DesiredAccessApplication = {
    kind: "access_application",
    key: RESOURCE_KEYS.accessApplication,
    // A released alias is gone before the application stops listing it.
    dependsOn: [accessPolicy.key, RESOURCE_KEYS.managedHostnameRelease],
    name: prefix,
    domain: hostname,
    destinations: [...hosts, ...oneOrigin ? onHosts(ACCESS_PAIRING_BROWSER_PATHS) : []],
    sessionDuration: ACCESS_SESSION_DURATION,
    policyKey: accessPolicy.key,
  };
  // ADR-0014 decision 4: the paths that check their own credential are exempt from Access, and the
  // MCP endpoint's and the CLR issuer's documents when the district turns them on.
  const districtConfig = config.services[districtPkg!]?.vars.DISTRICT_CONFIG;
  const mcpBypass = oneOrigin && districtMcpEnabled(districtConfig);
  const clrBypass = oneOrigin && districtClrEnabled(districtConfig);
  const bypassPaths = [...ACCESS_BYPASS_PATHS, ...mcpBypass ? ACCESS_MCP_BYPASS_PATHS : [], ...clrBypass ? ACCESS_CLR_BYPASS_PATHS : []];
  const bypassPolicy: DesiredAccessPolicy | undefined = oneOrigin
    ? { kind: "access_policy", key: RESOURCE_KEYS.accessBypassPolicy, dependsOn: [], spec: { name: `${prefix}-bypass`, decision: "bypass", include: [{ everyone: {} }] } }
    : undefined;
  const bypassApplication: DesiredAccessApplication | undefined = bypassPolicy
    ? {
      kind: "access_application",
      key: RESOURCE_KEYS.accessBypassApplication,
      dependsOn: [bypassPolicy.key, RESOURCE_KEYS.managedHostnameRelease],
      name: `${prefix}-bypass`,
      domain: `${hostname}${ACCESS_BYPASS_PATHS[0]}`,
      destinations: onHosts(bypassPaths),
      sessionDuration: ACCESS_SESSION_DURATION,
      policyKey: bypassPolicy.key,
    }
    : undefined;
  // The OSS admin's own Access applications: the install's members policy on its hostname, and the
  // one-origin bypass policy on its liveness probe. Access admits the district's people; the admin's
  // ADMINS decides which of them may use it.
  const adminAccess: { application: DesiredAccessApplication; bypass: DesiredAccessApplication } | undefined = adminHost && bypassPolicy
    ? {
      application: {
        kind: "access_application",
        key: RESOURCE_KEYS.adminAccessApplication,
        dependsOn: [accessPolicy.key],
        name: `${prefix}-admin`,
        domain: adminHost,
        destinations: [adminHost],
        sessionDuration: ACCESS_SESSION_DURATION,
        policyKey: accessPolicy.key,
      },
      bypass: {
        kind: "access_application",
        key: RESOURCE_KEYS.adminAccessBypassApplication,
        dependsOn: [bypassPolicy.key],
        name: `${prefix}-admin-bypass`,
        domain: `${adminHost}${ADMIN_ACCESS_BYPASS_PATHS[0]}`,
        destinations: ADMIN_ACCESS_BYPASS_PATHS.map((path) => `${adminHost}${path}`),
        sessionDuration: ACCESS_SESSION_DURATION,
        policyKey: bypassPolicy.key,
      },
    }
    : undefined;
  if (config.ai.providers.length > 0 && !config.aiGateway) {
    invalid(`ai.providers (${config.ai.providers.join(", ")}) needs aiGateway: their keys are stored in the district's AI Gateway`);
  }
  const aiGateway: DesiredAiGateway | undefined = config.aiGateway
    ? { kind: "ai_gateway", key: RESOURCE_KEYS.aiGateway, dependsOn: [], gatewayId: prefix }
    : undefined;

  for (const pkgName of [...installed, ...services, backendPkg, routerPkg, ...adminPkg ? [adminPkg] : []]) {
    const entry = manifest.workers[pkgName]!;
    const dependsOn = new Set<ResourceKey>();
    // The admin's storage is its own: its `DB` is never another Worker's database of that binding.
    const isAdmin = pkgName === adminPkg;
    const storageKey = (kind: string, binding: string) => (isAdmin ? `${kind}:${pkgName}:${binding}` : `${kind}:${binding}`);
    const storageName = (binding: string) => `${prefix}-${isAdmin ? "admin-" : ""}${nameSuffix(binding)}`;
    const resolve = (value: string): TemplateValue => {
      let ref: OutputRef | undefined;
      const literal = value.replace(PLACEHOLDER, (token) => {
        const kv = /^\$KV_([A-Z0-9_]+)_ID$/.exec(token);
        const d1 = /^\$D1_([A-Z0-9_]+)_ID$/.exec(token);
        const r2 = /^\$R2_([A-Z0-9_]+)_NAME$/.exec(token);
        const worker = /^\$WORKER_NAME\(([a-z0-9-]+)\)$/.exec(token);
        if (token === "$ACCOUNT_ID") return config.accountId;
        if (token === "$PUBLIC_BASE_URL") return publicBaseUrl;
        if (r2) {
          const key = storageKey("r2", r2[1]!);
          const name = storageName(r2[1]!);
          storage.set(key, { kind: "r2_bucket", key, dependsOn: [], name, ...jurisdiction });
          dependsOn.add(key);
          return name;
        }
        if (worker) {
          const target = scriptNames.get(worker[1]!);
          if (!target) invalid(`${pkgName} binds ${worker[1]}, which this install does not include`);
          dependsOn.add(workerKey(worker[1]!));
          return target;
        }
        if (kv || d1) {
          if (token !== value) invalid(`${pkgName}: ${token} must be a whole value`);
          const binding = (kv ?? d1)![1]!;
          const key = storageKey(kv ? "kv" : "d1", binding);
          if (kv) storage.set(key, { kind: "kv_namespace", key, dependsOn: [], title: storageName(binding), ...jurisdiction });
          else if (!storage.has(key)) {
            storage.set(key, { kind: "d1_database", key, dependsOn: [], name: storageName(binding), migrations: [], ...jurisdiction });
          }
          dependsOn.add(key);
          ref = { ref: key, output: "id" };
          return token;
        }
        return invalid(`${pkgName}: unknown placeholder ${token}`);
      });
      return ref ?? literal;
    };
    const resolveDeep = (value: unknown): TemplateValue => {
      if (typeof value === "string") return resolve(value);
      if (Array.isArray(value)) return value.map(resolveDeep);
      if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveDeep(v)]));
      }
      if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
      return invalid(`${pkgName}: unsupported value in manifest`);
    };

    const bindings: DesiredBinding[] = [];
    for (const binding of entry.bindings) {
      if (binding.type === "secret_text") {
        if (binding.text !== `$SECRET(${binding.name})`) invalid(`${pkgName}: secret ${binding.name} must be $SECRET(${binding.name})`);
        secrets.push({
          kind: "worker_secret",
          key: `secret:${pkgName}:${binding.name}`,
          dependsOn: [workerKey(pkgName)],
          pkgName,
          scriptName: scriptNames.get(pkgName)!,
          secretName: binding.name,
          generated: entry.inputs?.some((input) => input.name === binding.name && input.generated === true) ?? false,
          ...entry.inputs?.some((input) => input.name === binding.name && input.optional === true) ? { optional: true as const } : {},
        });
        continue;
      }
      const resolved = resolveDeep(binding) as DesiredBinding;
      // A bucket in a jurisdiction is bound by name and jurisdiction, as R2 names buckets per jurisdiction.
      if (binding.type === "r2_bucket" && /^\$R2_[A-Z0-9_]+_NAME$/.test(binding.bucket_name) && config.dataJurisdiction) {
        resolved.jurisdiction = config.dataJurisdiction;
      }
      bindings.push(resolved);
    }
    for (const seeded of entry.seededR2Objects ?? []) {
      const bucket = storage.get(storageKey("r2", seeded.binding));
      if (bucket?.kind !== "r2_bucket") invalid(`${pkgName} seeds objects into ${seeded.binding}, which it does not bind to an install bucket`);
      bucket.seededKeys = [...new Set([...(bucket.seededKeys ?? []), ...seeded.keys])].toSorted();
    }

    // Gatekeepers are reached through GATEKEEPER_<SLUG> service bindings on the backend and router.
    if (entry.gatekeeperBindingExpansion) {
      const { entrypoint, propsByPackage } = entry.gatekeeperBindingExpansion;
      for (const gatekeeper of installed) {
        const slug = manifest.workers[gatekeeper]!.shortName;
        if (!slug) invalid(`${gatekeeper} has no shortName`);
        const props = propsByPackage[gatekeeper];
        bindings.push({
          type: "service",
          name: `GATEKEEPER_${slug.toUpperCase()}`,
          service: scriptNames.get(gatekeeper)!,
          ...(entrypoint ? { entrypoint } : {}),
          ...(props ? { props: resolveDeep(props) } : {}),
        });
        dependsOn.add(workerKey(gatekeeper));
      }
    }

    // Optional services are bound by the backend once they and their secrets exist.
    if (entry.kind === "backend") {
      for (const service of services) {
        const { name, entrypoint } = manifest.workers[service]!.backendBinding!;
        if (bindings.some((b) => b.name === name)) invalid(`${service}'s backend binding ${name} collides with an existing backend binding`);
        bindings.push({ type: "service", name, service: scriptNames.get(service)!, entrypoint });
        dependsOn.add(workerKey(service));
        for (const secret of secrets) if (secret.kind === "worker_secret" && secret.pkgName === service) dependsOn.add(secret.key);
      }
    }

    // Operator values are literal: they are never placeholder-resolved, so no `$` in them is read.
    // The admin's ADMINS is its comma-separated list (packages/educateos-admin/src/worker/config.ts).
    const inputVars = entry.kind === "gatekeeper"
      ? gatekeeperInputVars(pkgName, entry, config)
      : isAdmin ? { ADMINS: config.admins.join(",") } : {};
    const vars: Record<string, unknown> = {
      ...entry.vars,
      [MARKER_VARS.instance]: config.instanceId,
      [MARKER_VARS.release]: manifest.releaseId,
    };
    if (entry.kind === "backend") {
      // The instance-state vars the hosted deploy service would inject (see manifest-lib).
      if (schoolBuild) {
        vars.REQUIRE_WORKSHOP_CAPABILITY_POLICY = "true";
        vars.REQUIRE_PRINCIPAL_RESOLVER = "true";
      }
      const principalAdmins = oneOrigin ? districtBootstrapAdminNames(config.services[districtPkg!]?.vars.DISTRICT_CONFIG) : [];
      vars.ADMINS = [...config.admins, ...principalAdmins.filter((name) => !config.admins.includes(name))];
      vars.CF_ACCESS_ISS = `https://${config.access.teamName}.cloudflareaccess.com`;
      dependsOn.add(accessApplication.key);
      if (aiGateway) {
        vars.CF_AI_GATEWAY = aiGateway.gatewayId;
        vars.CF_AI_GATEWAY_ACCOUNT_ID = config.accountId;
        // Workers AI is on from the first sign-in (SCHO-445): it runs in the district's own account
        // through the WORKERS_AI binding, with no provider key. Frontier providers stay off until an
        // administrator adds one. A release that names its own providers keeps them.
        // Each frontier provider an administrator added a stored key for joins it (SCHO-446).
        if (entry.vars.CF_AI_GATEWAY_PROVIDERS === undefined) {
          vars.CF_AI_GATEWAY_PROVIDERS = ["cloudflare", ...config.ai.providers].join(",");
        }
        dependsOn.add(aiGateway.key);
      }
      // The Workshop under /ai: the URLs the backend hands browsers carry the base path.
      if (oneOrigin) vars.PUBLIC_BASE_PATH = wiring!.basePath;
    }
    if (entry.kind === "router" && oneOrigin) {
      // The router owns the district's origin: the district at the root, the Workshop under /ai.
      if (bindings.some((b) => b.name === wiring!.binding.name)) invalid(`${pkgName} already binds ${wiring!.binding.name}`);
      bindings.push(resolveDeep(wiring!.binding) as DesiredBinding);
      if (!config.ai.enabled) {
        vars.AI_ENABLED = "false";
        if (config.ai.demoUrl) vars.AI_DEMO_URL = config.ai.demoUrl;
      }
    }
    if (pkgName === districtPkg && oneOrigin) {
      // One Access application in front of the whole origin, so one issuer and one audience.
      vars.CF_ACCESS_ISS = `https://${config.access.teamName}.cloudflareaccess.com`;
      vars.SCHOOL_MANIFEST = JSON.stringify({ origin: publicBaseUrl, features: { ai: config.ai.enabled } });
      // The router serves /lti/* on the public origin, behind the Access bypass.
      vars.LTI_TOOL_ORIGIN = config.ltiToolOrigin ?? publicBaseUrl;
      if (config.marketplaceTrust) vars.MARKETPLACE_TRUST = JSON.stringify(config.marketplaceTrust);
      dependsOn.add(accessApplication.key);
    }
    if (config.dataJurisdiction && Object.hasOwn(entry.vars, DATA_JURISDICTIONS_SUPPORTED_VAR)) {
      if (!pinsTo(entry, config.dataJurisdiction)) invalid(`${pkgName} can't be pinned to the ${config.dataJurisdiction} jurisdiction`);
      vars[DATA_JURISDICTION_VAR] = config.dataJurisdiction;
    }
    if (isAdmin) {
      // EDITION=oss, managing only this install's origin, behind its own Access application.
      vars.EDITION = "oss";
      vars.OSS_WORKSPACE_ORIGINS = publicBaseUrl;
      vars.ACCESS_ISSUER = `https://${config.access.teamName}.cloudflareaccess.com`;
      dependsOn.add(adminAccess!.application.key);
    }
    for (const [name, value] of Object.entries(vars).toSorted(([a], [b]) => a.localeCompare(b))) {
      const resolved = resolveDeep(value);
      bindings.push(typeof resolved === "string" ? { type: "plain_text", name, text: resolved } : { type: "json", name, json: resolved });
    }
    for (const [name, text] of Object.entries(inputVars).toSorted(([a], [b]) => a.localeCompare(b))) {
      if (Object.hasOwn(vars, name)) invalid(`${pkgName}: input ${name} would replace a var the release or installer sets`);
      bindings.push({ type: "plain_text", name, text });
    }
    if (entry.kind === "backend" || (pkgName === districtPkg && oneOrigin)) {
      bindings.push({ type: "plain_text", name: "CF_ACCESS_AUD", text: { ref: accessApplication.key, output: "aud" } });
    }
    if (isAdmin) bindings.push({ type: "plain_text", name: "ACCESS_AUD", text: { ref: adminAccess!.application.key, output: "aud" } });
    if (entry.kind === "service") {
      // Operator-supplied values are literal: a `$` in them is not a placeholder.
      for (const [name, text] of Object.entries(config.services[pkgName]!.vars).toSorted(([x], [y]) => x.localeCompare(y))) {
        if (bindings.some((b) => b.name === name)) invalid(`${pkgName}: input ${name} collides with a binding the release declares`);
        bindings.push({ type: "plain_text", name, text });
      }
    }

    for (const migration of entry.d1Migrations ?? []) {
      const db = storage.get(storageKey("d1", migration.binding));
      if (db?.kind !== "d1_database") invalid(`${pkgName}: D1 migration ${migration.id} names unbound ${migration.binding}`);
      db.migrations.push(migration);
    }

    let assets: DesiredWorker["assets"];
    if (entry.assetsConfig) {
      // The router of a one-origin install serves the Workshop built for /ai, and runs first for
      // every path: the Workshop's assets would otherwise answer `/` and shadow the district's.
      // A Worker with its own variant serves that: the admin its SPA, the district its UIs (which a
      // release before SCHO-318 does not carry, so its district serves no pages).
      const routerOfOrigin = entry.kind === "router" && oneOrigin;
      const ownAssets = entry.kind !== "router" && Object.hasOwn(entry.assetsConfig.variants, ADMIN_ASSET_VARIANT);
      const variantName = routerOfOrigin ? (schoolBuild ? "access-school-ai" : wiring!.assetVariant) : ownAssets ? ADMIN_ASSET_VARIANT : schoolBuild ? "access-school" : ASSET_VARIANT;
      const variant = entry.assetsConfig.variants[variantName];
      if (!variant) invalid(`${pkgName} has no "${variantName}" asset variant`);
      const runWorkerFirst = routerOfOrigin ? true : entry.assetsConfig.run_worker_first;
      assets = {
        manifest: variant.manifest,
        config: {
          ...(entry.assetsConfig.not_found_handling ? { not_found_handling: entry.assetsConfig.not_found_handling } : {}),
          ...(runWorkerFirst ? { run_worker_first: runWorkerFirst } : {}),
        },
      };
    }

    workers.push({
      kind: "worker_script",
      key: workerKey(pkgName),
      dependsOn: [...dependsOn].toSorted(),
      pkgName,
      scriptName: scriptNames.get(pkgName)!,
      role: entry.kind,
      mainModule: entry.mainModule,
      modules: entry.modules,
      ...(entry.compatibilityDate ? { compatibilityDate: entry.compatibilityDate } : {}),
      compatibilityFlags: entry.compatibilityFlags,
      observability: entry.observability,
      migrations: entry.migrations,
      bindings,
      ...(assets ? { assets } : {}),
      ...(config.services[pkgName]?.scriptName ? { adoptable: true as const } : {}),
    });
    if (entry.crons && entry.crons.length > 0) {
      schedules.push({
        kind: "worker_schedules",
        key: schedulesKey(pkgName),
        dependsOn: [workerKey(pkgName), ...secrets.flatMap((s) => (s.kind === "worker_secret" && s.pkgName === pkgName ? [s.key] : []))],
        pkgName,
        scriptName: scriptNames.get(pkgName)!,
        crons: [...entry.crons],
      });
    }
  }

  for (const resource of storage.values()) {
    if (resource.kind === "d1_database") {
      const ids = resource.migrations.map((m) => m.id);
      if (new Set(ids).size !== ids.length) invalid(`${resource.name} has duplicate migration IDs`);
      resource.migrations.sort((a, b) => a.id.localeCompare(b.id));
    }
  }

  // A managed-only install has no zone of its own: the router is reached only at the managed hostname.
  const customDomain: DesiredCustomDomain | undefined = config.baseDomain === undefined ? undefined : {
    kind: "custom_domain",
    key: RESOURCE_KEYS.customDomain,
    // On a one-origin install the bypass is in place before the hostname serves, so the paths that
    // check their own credential are never behind the sign-in page they cannot pass.
    dependsOn: [workerKey(routerPkg), ...bypassApplication ? [bypassApplication.key] : []],
    hostname,
    zoneName: config.baseDomain,
    scriptName: scriptNames.get(routerPkg)!,
  };

  // The admin's hostname serves only once both its applications are in front of it.
  const adminDomain: DesiredCustomDomain | undefined = adminPkg && adminHost && adminAccess
    ? {
      kind: "custom_domain",
      key: RESOURCE_KEYS.adminDomain,
      dependsOn: [workerKey(adminPkg), adminAccess.application.key, adminAccess.bypass.key],
      hostname: adminHost,
      zoneName: config.baseDomain!,
      scriptName: scriptNames.get(adminPkg)!,
    }
    : undefined;

  const managed = { kind: "managed_hostname" as const, hostname: managedHost, scriptName: scriptNames.get(routerPkg)!, zoneName: config.baseDomain ?? null };
  const releaseManaged: DesiredManagedHostname = { ...managed, key: RESOURCE_KEYS.managedHostnameRelease, dependsOn: [], phase: "release" };
  // Attaching waits for the router and for the application that protects the alias.
  const attachManaged: DesiredManagedHostname | undefined = managedHost
    ? {
      ...managed,
      key: RESOURCE_KEYS.managedHostname,
      dependsOn: [workerKey(routerPkg), accessApplication.key, ...bypassApplication ? [bypassApplication.key] : []],
      phase: "attach",
    }
    : undefined;

  const resources = topologicalOrder([
    ...[...storage.values()].toSorted((a, b) => a.key.localeCompare(b.key)),
    ...(aiGateway ? [aiGateway] : []),
    accessPolicy,
    accessApplication,
    ...bypassPolicy ? [bypassPolicy] : [],
    ...bypassApplication ? [bypassApplication] : [],
    ...adminAccess ? [adminAccess.application, adminAccess.bypass] : [],
    ...workers,
    ...secrets,
    ...schedules,
    ...retired,
    ...customDomain ? [customDomain] : [],
    ...adminDomain ? [adminDomain] : [],
    releaseManaged,
    ...(attachManaged ? [attachManaged] : []),
  ]);
  return {
    instanceId: config.instanceId, accountId: config.accountId, releaseId: manifest.releaseId, hostname, inputs, resources,
    ...(config.dataJurisdiction ? { dataJurisdiction: config.dataJurisdiction } : {}),
  };
}

/** The district Worker's package, which a release that wires no one origin may still ship. */
const DISTRICT_PACKAGE = "educateos-district-worker";

/** Whether a release Worker reads {@link DATA_JURISDICTION_VAR} and can be pinned to `jurisdiction`. */
function pinsTo(entry: WorkerEntry, jurisdiction: DataJurisdiction): boolean {
  const supported = entry.vars[DATA_JURISDICTIONS_SUPPORTED_VAR];
  return typeof supported === "string" && supported.split(",").map((j) => j.trim()).includes(jurisdiction);
}

/** Orders resources so each follows its dependencies, keeping input order otherwise. Rejects cycles. */
export function topologicalOrder<T extends { key: ResourceKey; dependsOn: ResourceKey[] }>(resources: T[]): T[] {
  const byKey = new Map(resources.map((r) => [r.key, r]));
  const state = new Map<ResourceKey, "visiting" | "done">();
  const out: T[] = [];
  const visit = (resource: T) => {
    const seen = state.get(resource.key);
    if (seen === "done") return;
    if (seen === "visiting") invalid(`dependency cycle through ${resource.key}`);
    state.set(resource.key, "visiting");
    for (const dep of resource.dependsOn) {
      const target = byKey.get(dep);
      if (!target) invalid(`${resource.key} depends on unknown ${dep}`);
      visit(target);
    }
    state.set(resource.key, "done");
    out.push(resource);
  };
  for (const resource of resources) visit(resource);
  return out;
}
