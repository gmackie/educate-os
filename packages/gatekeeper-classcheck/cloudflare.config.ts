import {
  DEFAULT_GATEKEEPER_WRANGLER, OBSERVABILITY, bindings, defineGadgetsWorker,
  type DurableObjectMigration,
} from "@gadgets/scripts/worker-config";

export default defineGadgetsWorker({
  name: "gatekeeper-classcheck",
  entrypoint: ".wrangler/validate/src/classcheck.ts",

  // See `gatekeeper-mcp`'s cloudflare.config.ts. The endpoint is deployment configuration, but the
  // OAuth URLs reached from it are not: discovery follows a `WWW-Authenticate` header and then an
  // issuer, both chosen by the far side. `global_fetch_strictly_public` makes workerd reject
  // reserved IP ranges after DNS resolution, which no hostname check can do.
  compatibilityFlags: ["allow_irrevocable_stub_storage", "global_fetch_strictly_public"],

  // `CLASSCHECK_MCP_URL` is the connector's one endpoint and is deliberately unset here, so a dev
  // server or a deployment that has not chosen it hides the connector rather than sending people's
  // sign-ins anywhere. schoolos.gmac.io sets it in scripts/production/schoolos-gmac-io.ts; a
  // release-based install asks for it (deploy-inputs.json).
  //
  //   CLASSCHECK_MCP_URL
  //     ClassCheck's MCP endpoint (Streamable HTTP, https://), as configured by your ClassCheck administrator.
  //     The whole configuration of this connector: nobody types a URL, and a grant for any other
  //     URL is refused.
  //
  // Outbound tool-call policy (optional; see mcp-shared `pdp.ts` and README). Deployment
  // configuration only, so none is set here; see `gatekeeper-mcp`'s cloudflare.config.ts for the
  // `MCP_PDP_*` vars.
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
