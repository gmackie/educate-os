// The ClassCheck gatekeeper: ClassCheck's MCP server as a Gadgets capability, on each person's
// own ClassCheck account.
//
// A thin connector over `@gadgets/mcp-shared`, like the portal connector: the endpoint is
// deployment configuration (`CLASSCHECK_MCP_URL`), never user input, so it can be granted to
// teachers without granting "any MCP server". There is no connect form; a grant names the
// configured endpoint, optionally pinned to named tools, and any other URL is refused where the
// facet is minted. Read-only tools (`readOnlyHint`) run as observations; every other tool is
// queued for approval and never auto-applies, since the trust tier is `byo`. See the README.
import { RpcStub, RpcTarget, WorkerEntrypoint } from "cloudflare:workers";
import { validateRpc, skipRpcValidation } from "capnweb-validate";
import { createLogger } from "@gadgets/observability/logger";
import {
  stripTrailingSlashes,
  workerVersionTag,
  type AvatarImage,
  type Gatekeeper,
  type GatekeeperConnectCallback,
  type GatekeeperConnectOptions,
  type GatekeeperUser,
  type GatekeeperUserVerifier,
  type GatekeeperVendor as GatekeeperVendorIface,
  type ResourceConfiguratorFrame,
  type ResourceDescription,
  type SupportedResource,
  type VendorDescription,
} from "@gadgets/workshop-shared/gatekeeper";
import type { ToolCatalog } from "@gadgets/mcp-shared/client";
import { classifyTool, type ServerTrust } from "@gadgets/mcp-shared/tools";
import { bindingNameFragment, hostOf } from "@gadgets/mcp-shared/util";
import type { McpLog, McpLogFields } from "@gadgets/mcp-shared/log";
import { generateSessionTypes, sessionTypeName } from "@gadgets/mcp-shared/schema-to-ts";
import { McpAccountBase, type ConnectOutcome } from "@gadgets/mcp-shared/account";
import { generateNonce } from "@gadgets/mcp-shared/connect-nonce";
import { fetchTools, withClient, type ConnectionAccount } from "@gadgets/mcp-shared/connection";
import { McpSessionBase } from "@gadgets/mcp-shared/session";
import { McpFacetBase } from "@gadgets/mcp-shared/facet";
import {
  endpointTag,
  parseToolScope,
  requireCompleteCatalogForToolSelection,
  sameEndpoint,
  validateToolScopeAgainstCatalog,
  type ToolScope,
} from "@gadgets/mcp-shared/scope";
import {
  connectHandoffPageHtml,
  errorPageHtml,
  htmlResponse,
  INVALID_LINK_HTML,
} from "@gadgets/mcp-shared/html";
import { handleMcpHttpRequest } from "@gadgets/mcp-shared/http";
import {
  McpGatekeeperUserBase,
  mcpGatekeeperUserContext,
  type McpGatekeeperUserProps,
} from "@gadgets/mcp-shared/user";
import { observerAccessVerifier } from "@gadgets/gatekeeper-kit/observers";
import { formatSubresourceId, parseSubresourceId } from "@gadgets/gatekeeper-kit/subresource-ids";
import type { ConfiguratorUIOption } from "@gadgets/configurator-ui";
import { MCP_BASE_TYPES } from "@gadgets/mcp-shared/base-types";
import {
  CLASSCHECK_NAME,
  CLASSCHECK_SERVER_ID,
  classCheckResource,
  classCheckServer,
  readClassCheckConfig,
  requireClassCheckResourceUrl,
} from "./config.js";
import CLASSCHECK_LOGO_SVG from "./classcheck-logo.svg";
import MCP_SERVER_CONFIGURATOR_HTML from "./generated/server-configurator-ui.txt";
import type { McpServerConfiguratorRpc } from "./configurator/server-configurator-types";

const attendanceTools = new Set([
  "get_class_attendance", "get_student_attendance", "get_chronic_absence_report",
  "record_attendance", "correct_attendance",
]);

const VENDOR_ID = "classcheck";

// ClassCheck's annotations vouch only for ClassCheck, and no administrator has asserted they may
// auto-apply writes, so `readOnlyHint` classifies reads and every other tool waits for approval.
const TRUST: ServerTrust = "byo";

const logger = createLogger<McpLogFields>({ component: "gatekeeper.classcheck", vendorId: VENDOR_ID });

const CLASSCHECK_LOGO_URL = `data:image/svg+xml,${encodeURIComponent(CLASSCHECK_LOGO_SVG)}`;
const CLASSCHECK_AVATAR: AvatarImage = { url: CLASSCHECK_LOGO_URL };
const CLASSCHECK_COLOR = "#1f6feb";

// The one kind of subresource this connector reports: `server/classcheck`.
const SERVER_SUBRESOURCE = "server";
const SERVER_SUBRESOURCE_ID = formatSubresourceId({
  fragments: [{ name: SERVER_SUBRESOURCE, id: CLASSCHECK_SERVER_ID }],
});

function getBaseUrl(env: Env): string {
  return stripTrailingSlashes(env.BASE_URL ?? "http://localhost:8787/gatekeeper/classcheck");
}

// ---------------------------------------------------------------------------
// HTTP handler. There is no page asking which server to connect, since the endpoint is configured,
// so the only browser round trip is ClassCheck's own authorization.

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleMcpHttpRequest(req, {
      baseUrl: getBaseUrl(env),
      accountForId: id => ctx.exports.McpAccount.get(
        ctx.exports.McpAccount.idFromString(id)),
      log: logger,
      connect: async (request, account, initiationNonce) => {
        if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 });
        return continueConnect(account, initiationNonce, env);
      },
    });
  },
};

// Hands off to the account DO, which owns every credential. The target comes from configuration,
// so this is the same call for a first connect and a reconnect; nothing in the request names it.
async function continueConnect(
  account: DurableObjectStub<McpAccount>,
  initiationNonce: string,
  env: Env,
): Promise<Response> {
  const config = readClassCheckConfig(env);
  if (!config) {
    return htmlResponse(errorPageHtml(
      "ClassCheck is not set up",
      "Ask an administrator to set this deployment's ClassCheck endpoint."), 503);
  }

  let outcome: ConnectOutcome;
  try {
    outcome = await account.beginConnect(initiationNonce, classCheckServer(config));
  } catch (err) {
    logger.warn("connect failed", { event: "connect.failed", error: err });
    return htmlResponse(errorPageHtml(
      "Could not connect", err instanceof Error ? err.message : String(err)), 502);
  }

  if (outcome.kind === "invalid") return htmlResponse(INVALID_LINK_HTML, 400);
  if (outcome.kind === "redirect") return Response.redirect(outcome.url, 302);
  return htmlResponse(connectHandoffPageHtml(outcome.handoff));
}

// ---------------------------------------------------------------------------
// Vendor

/** The ClassCheck connector's top-level entry. */
@validateRpc()
export class GatekeeperVendor extends WorkerEntrypoint<Env> implements GatekeeperVendorIface {
  async describe(): Promise<VendorDescription> {
    return {
      displayName: CLASSCHECK_NAME,
      url: "https://classcheck.io",
      logo: CLASSCHECK_AVATAR,
      color: CLASSCHECK_COLOR,
      tagline: readClassCheckConfig(this.env)
        ? "Attendance marks and absence reports from your ClassCheck account"
        : "ClassCheck is not set up on this deployment",
      description:
        "Use your own ClassCheck account from the AI workspace: attendance marks and absence reports. " +
        "Reads happen straight away. Anything that changes ClassCheck waits " +
        "for your approval.",
    };
  }

  async versionTag(): Promise<string | undefined> {
    return workerVersionTag(this.env);
  }

  async connectAccount(
    callback: Fetcher<GatekeeperConnectCallback>,
    _options?: GatekeeperConnectOptions,
  ): Promise<{ url: string }> {
    const accountId = this.ctx.exports.McpAccount.newUniqueId();
    const initiationNonce = generateNonce();
    await this.ctx.exports.McpAccount.get(accountId).setCallback(callback, initiationNonce);
    return { url: `${getBaseUrl(this.env)}/${accountId.toString()}/${initiationNonce}` };
  }

  /**
   * The one resource this connector offers, or none when unconfigured. Returning nothing is how the
   * connector hides itself: the Workshop drops a vendor that advertises no resources.
   */
  async getSupportedResources(): Promise<SupportedResource[]> {
    const config = readClassCheckConfig(this.env);
    return config ? [classCheckResource(config)] : [];
  }

  async getTypeScriptTypes(): Promise<string> {
    // The per-tool `callTool` overloads are generated per resource, from ClassCheck's own catalog.
    return MCP_BASE_TYPES;
  }
}

// ---------------------------------------------------------------------------
// Account DO — owns every credential for one person's ClassCheck connection.

/**
 * One person's ClassCheck connection: `McpAccountBase` plus where this Worker lives and how it mints
 * an account. Nothing outside this object ever sees a credential.
 */
export class McpAccount extends McpAccountBase<Env> {
  protected baseUrl(): string {
    return getBaseUrl(this.env);
  }

  protected log(): McpLog {
    return logger;
  }

  protected mintAccount(): Fetcher<GatekeeperUser> {
    const props: McpGatekeeperUserProps = { accountObjectId: this.ctx.id.toString() };
    return this.ctx.exports.GatekeeperUserImpl({ props });
  }
}

// ---------------------------------------------------------------------------
// Account-facing interface

/** A person's connected ClassCheck account. */
@validateRpc()
export class GatekeeperUserImpl
  extends McpGatekeeperUserBase<Env>
  implements GatekeeperUser {

  #account(): DurableObjectStub<McpAccount> {
    return this.ctx.exports.McpAccount.get(
      this.ctx.exports.McpAccount.idFromString(this.ctx.props.accountObjectId));
  }

  protected [mcpGatekeeperUserContext]() {
    return { account: this.#account(), avatar: CLASSCHECK_AVATAR, baseUrl: getBaseUrl(this.env) };
  }

  /** The endpoint as currently configured, not as it was when this account connected. */
  async getSupportedResources(): Promise<SupportedResource[]> {
    const config = readClassCheckConfig(this.env);
    return config ? [classCheckResource(config)] : [];
  }

  /**
   * Mints a facet only for the configured endpoint, and only while the account is connected to that
   * same endpoint. Any other URL, a relative one included, is refused before anything is contacted.
   */
  async getGatekeeperClassFor(url: string): Promise<{
    class: DurableObjectClass<Gatekeeper<unknown>>;
    resource: SupportedResource;
  }> {
    const config = readClassCheckConfig(this.env);
    if (!config) throw new Error("ClassCheck is not set up on this deployment.");
    const requested = requireClassCheckResourceUrl(config, url);

    const server = await this.#account().getServer();
    // A reconfigured endpoint surfaces as a reconnect, rather than as a facet calling the endpoint
    // frozen on the account while the deployment names another.
    if (!sameEndpoint(server.endpoint, config.endpoint)) {
      throw new Error(
        `This connection is for ${hostOf(server.endpoint)}, but this deployment's ClassCheck is now ` +
        `${hostOf(config.endpoint)}. Reconnect the account.`);
    }

    // The fragment records how much of ClassCheck this binding may call; see `scope.ts`. ClassCheck is
    // one server, so a per-upstream-server scope is refused rather than ignored.
    const scope = parseToolScope(requested);
    if (scope.serverId !== undefined) {
      throw new Error(`"${url}" scopes the grant to a server behind a gateway; ClassCheck is one server.`);
    }
    if (scope.tools?.some(tool => !attendanceTools.has(tool))) {
      throw new Error("This tool is outside the ClassCheck attendance contract.");
    }
    if (scope.tools !== undefined) {
      const selected = new Set(scope.tools);
      validateToolScopeAgainstCatalog(
        scope,
        selected.size === 0
          ? { tools: [], truncated: false }
          : await withClient(this.env, this.#account(), server.endpoint,
            client => client.listMatchingToolIndex(selected.size, tool => selected.has(tool.name))),
      );
    }

    scope.tools ??= [...attendanceTools];
    const props: ClassCheckGatekeeperProps = {
      accountObjectId: this.ctx.props.accountObjectId,
      endpoint: server.endpoint,
      scope,
    };
    return { class: this.ctx.exports.McpGatekeeperImpl({ props }), resource: classCheckResource(config) };
  }

  async startResourceConfigurator(_resourceUrlPattern: string): Promise<ResourceConfiguratorFrame> {
    return {
      iframeHtml: MCP_SERVER_CONFIGURATOR_HTML,
      ui: new RpcStub(new ClassCheckConfiguratorUI(this.env, this.#account())),
    };
  }

  @skipRpcValidation()
  async getVerifier(): Promise<Fetcher<GatekeeperUserVerifier>> {
    const props: ClassCheckVerifierProps = { accountObjectId: this.ctx.props.accountObjectId };
    return this.ctx.exports.ClassCheckVerifier({ props });
  }
}

// ---------------------------------------------------------------------------
// Verifier

/** The connected ClassCheck account a verifier stands for. */
type ClassCheckVerifierProps = { accountObjectId: string };

/**
 * Stands for one connected ClassCheck account. An observer is admitted only through the account a
 * binding reads with, so the one thing a verifier answers is which account it is.
 */
@validateRpc()
export class ClassCheckVerifier
  extends WorkerEntrypoint<Env, ClassCheckVerifierProps>
  implements GatekeeperUserVerifier
{
  /** The `McpAccount` this verifier was minted for. */
  getAccountObjectId(): string {
    return this.ctx.props.accountObjectId;
  }
}

// ---------------------------------------------------------------------------
// Resource configurator

@validateRpc()
class ClassCheckConfiguratorUI extends RpcTarget implements McpServerConfiguratorRpc {
  #env: Env;
  #account: DurableObjectStub<McpAccount>;
  #toolsPromise: Promise<ToolCatalog> | undefined;

  constructor(env: Env, account: DurableObjectStub<McpAccount>) {
    super();
    this.#env = env;
    this.#account = account;
  }

  async getEndpoint(): Promise<string> {
    return (await this.#account.getServer()).endpoint;
  }

  // One `tools/list` per configurator frame, shared by every question the form asks.
  #tools(): Promise<ToolCatalog> {
    this.#toolsPromise ??= (async () => {
      const server = await this.#account.getServer();
      return await fetchTools(this.#env, this.#account, server.endpoint);
    })();
    return this.#toolsPromise;
  }

  // Every tool the grant may cover, annotated with whether calls need approval.
  async listToolOptions(): Promise<ConfiguratorUIOption[]> {
    const { tools, truncated } = await this.#tools();
    requireCompleteCatalogForToolSelection(truncated);
    return tools.filter(tool => attendanceTools.has(tool.name)).map(tool => ({
      value: tool.name,
      title: tool.title ?? tool.name,
      subtitle: tool.description?.split(/\r?\n/)[0],
      meta: classifyTool(tool, TRUST).mode === "read" ? "read-only" : "needs approval",
    }));
  }
}

// ---------------------------------------------------------------------------
// Gatekeeper facet

/** Which endpoint, account and tool scope a ClassCheck facet governs. */
type ClassCheckGatekeeperProps = {
  accountObjectId: string;
  endpoint: string;
  /** How much of ClassCheck this binding may call. Empty means every tool, including later ones. */
  scope: ToolScope;
};

/**
 * One ClassCheck binding. Follows the new-gatekeeper observer contract: every read reports
 * `server/classcheck`, `verifyObserverAccess()` holds every check, `getHistoricalSubresources()`
 * returns `[]`, and `addObserver()` / `removeObserver()` are no-ops.
 */
export class McpGatekeeperImpl
  extends McpFacetBase<Env, ClassCheckGatekeeperProps, McpSessionImpl> {

  protected get log() {
    return logger.with({ serverHost: hostOf(this.ctx.props.endpoint) });
  }

  /**
   * Namespaces action-kind tags by the exact endpoint, so an always-approve decision cannot follow
   * a reconfigured endpoint to another server.
   */
  protected get actionScopeTag(): string {
    return `classcheck:${endpointTag(this.ctx.props.endpoint)}`;
  }

  protected account(): ConnectionAccount {
    return this.ctx.exports.McpAccount.get(
      this.ctx.exports.McpAccount.idFromString(this.ctx.props.accountObjectId));
  }

  protected get trust(): ServerTrust {
    return TRUST;
  }

  protected get sessionClass() {
    return McpSessionImpl;
  }

  protected get observerName(): string {
    return CLASSCHECK_NAME;
  }

  get serverName(): string {
    return CLASSCHECK_NAME;
  }

  /**
   * Every read through this binding, empty and cached results included, reports
   * `server/classcheck`: what it returns was read with this binding's account's ClassCheck
   * credentials.
   */
  get observationSubresources(): string[] {
    return [SERVER_SUBRESOURCE_ID];
  }

  /** Compatibility-only no-op; `verifyObserverAccess()` holds every check. */
  override async addObserver(_id: string, _user: Fetcher<GatekeeperUserVerifier>): Promise<void> {}

  /** Compatibility-only no-op; no observer state is kept. */
  override async removeObserver(_id: string): Promise<void> {}

  /** No legacy requirements: this gatekeeper reported subresources from its first read. */
  async getHistoricalSubresources(): Promise<string[]> {
    return [];
  }

  /**
   * Admits only observers whose verifier stands for the account this binding reads with: they see
   * nothing they could not read with their own credentials. Anyone else is refused, another
   * ClassCheck account of the same person included, since ClassCheck data is per account (a teacher's
   * classes and students' transcripts). Any ID other than `server/classcheck` fails the whole call.
   */
  async verifyObserverAccess(
    observers: { id: string; verifier: Fetcher<GatekeeperUserVerifier> }[],
    subresources: string[],
  ): Promise<{ allowedObserverIds: string[] }> {
    for (const id of subresources) {
      const { namespace, fragments: [server, ...rest] } = parseSubresourceId(id);
      if (namespace !== undefined || rest.length > 0 || server?.name !== SERVER_SUBRESOURCE
          || server.id !== CLASSCHECK_SERVER_ID) {
        throw new Error("Not a ClassCheck subresource ID.");
      }
    }
    return this.#verifyAccess(observers, subresources);
  }

  readonly #verifyAccess = observerAccessVerifier({
    hasCollectionAccess: async (verifier: Fetcher<ClassCheckVerifier>, subresources) => {
      const admitted = await verifier.getAccountObjectId() === this.ctx.props.accountObjectId;
      return subresources.map(() => admitted);
    },
  });

  async describe(): Promise<ResourceDescription> {
    const tools = await this.tools();
    const reads = tools.filter(entry => entry.mode === "read").length;
    const { scope } = this.ctx.props;
    const counts = `${reads} read-only, ${tools.length - reads} requiring approval`;
    const snippet = scope.tools
      ? `${scope.tools.length} named ClassCheck tool${scope.tools.length === 1 ? "" : "s"} ` +
        `— ${counts}. Other tools are refused.`
      : `All ClassCheck tools; ${tools.length} tool definition${tools.length === 1 ? "" : "s"} ` +
        `shown here (${counts}).`;

    return {
      url: this.resourceUrl,
      title: scope.tools?.length === 1 ? `${CLASSCHECK_NAME}: ${scope.tools[0]}` : CLASSCHECK_NAME,
      snippet,
      suggestedBindingName: bindingNameFragment(CLASSCHECK_SERVER_ID),
      tsType: sessionTypeName(CLASSCHECK_SERVER_ID, this.resourceUrl),
    };
  }

  async getTypeScriptTypes(): Promise<string> {
    return generateSessionTypes({
      baseTypes: MCP_BASE_TYPES,
      serverId: CLASSCHECK_SERVER_ID,
      serverName: CLASSCHECK_NAME,
      endpoint: this.ctx.props.endpoint,
      discriminator: this.resourceUrl,
      trust: TRUST,
      tools: await this.tools(),
    });
  }
}

// ---------------------------------------------------------------------------
// Session — the capability handed to the Gadget

// Subclassed rather than used directly so `@validateRpc()` is applied in the file that hands the
// class to a Gadget, where it can be seen.
@validateRpc()
class McpSessionImpl extends McpSessionBase {}
