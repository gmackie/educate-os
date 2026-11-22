import {
  DEFAULT_GATEKEEPER_WRANGLER, OBSERVABILITY, bindings, defineGadgetsWorker,
  type DurableObjectMigration,
} from "@gadgets/scripts/worker-config";

export default defineGadgetsWorker({
  name: "gatekeeper-mcp",
  entrypoint: ".wrangler/validate/src/mcp.ts",

  // `global_fetch_strictly_public` is the real SSRF boundary for this Worker. Endpoints here are
  // user-supplied, and the hostname blocklist in `endpoint.ts` cannot see through a public hostname
  // that resolves (or rebinds) to a private address. This flag makes workerd reject reserved ranges
  // -- loopback, RFC1918, link-local, cloud metadata -- *after* DNS resolution, which is the only
  // place the check can be sound. The blocklist stays as a fast, legible rejection at connect time.
  //
  // `wrangler dev` reconfigures its global outbound to permit any address, so this takes effect in
  // production only; that is what keeps `MCP_ALLOW_INSECURE` usable against a localhost server.
  compatibilityFlags: ["allow_irrevocable_stub_storage", "global_fetch_strictly_public"],

  // Outbound tool-call policy (optional; see mcp-shared `pdp.ts` and README). Deployment
  // configuration only, so none is set here: with no `MCP_PDP_*` var set, calls behave exactly as
  // without it. Set any of them and every tool call is first checked with a Gatekeeper PDP, whose
  // verdict can only narrow (deny, or force approval); a partial or invalid configuration, an
  // outage, or any unclear answer refuses the call.
  //
  //   MCP_PDP_ORIGIN           Bare https:// origin of the Gatekeeper Worker.
  //   MCP_PDP_TENANT           Gatekeeper tenant the calls are evaluated in.
  //   MCP_PDP_TOKEN (secret)   Bearer credential of this Worker's own PEP principal at Gatekeeper.
  //   MCP_PDP_PROTOCOL         "tenant-authorize" (default) or "authzen".
  //   MCP_PDP_AUTHZEN_SUBJECT  AuthZEN only: the verified subject id the PEP credential represents.
  //   MCP_PDP_ACTION_PREFIX    Action key prefix; default "workshop.mcp".
  //   MCP_PDP (service)        Optional service binding to the Gatekeeper Worker; requests still
  //                            name MCP_PDP_ORIGIN.
  env: {
    // Set to "true" to permit http:// and private-network endpoints. Local development only.
    MCP_ALLOW_INSECURE: bindings.text("false"),
  },

  observability: OBSERVABILITY,
});

export const wrangler = DEFAULT_GATEKEEPER_WRANGLER;

export const migrations: DurableObjectMigration[] = [
  { tag: "v0", new_sqlite_classes: ["McpAccount", "McpGatekeeperImpl"] },
];
