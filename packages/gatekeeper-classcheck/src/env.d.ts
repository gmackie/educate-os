// Project-specific Env/ctx.exports augmentation for Wrangler's generated types.

declare namespace Cloudflare {
  interface Env {
    BASE_URL?: string;
    CLASSCHECK_MCP_URL?: string;
    EDUCATEOS_MCP_ISSUER?: string;
    MCP_CLIENT_NAME?: string;
    MCP_PDP_ORIGIN?: string;
    MCP_PDP_TENANT?: string;
    MCP_PDP_TOKEN?: string;
    MCP_PDP_PROTOCOL?: string;
    MCP_PDP_AUTHZEN_SUBJECT?: string;
    MCP_PDP_ACTION_PREFIX?: string;
    MCP_PDP?: Fetcher;
    MCP_ALLOW_INSECURE?: string;
  }

  interface GlobalProps {
    mainModule: typeof import("./classcheck.js");
    durableNamespaces: "McpAccount" | "McpGatekeeperImpl";
  }
}

interface Env extends Cloudflare.Env {}
