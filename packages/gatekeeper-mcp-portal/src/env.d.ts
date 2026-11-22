// Project-specific Env/ctx.exports augmentation for Wrangler's generated types.

declare namespace Cloudflare {
  interface Env {
    BASE_URL?: string;
    MCP_PORTAL_URL?: string;
    MCP_PORTAL_NAME?: string;
    MCP_PORTAL_AUTH?: string;
    MCP_PORTAL_TOKEN?: string;
    MCP_PORTAL_TRUST_ANNOTATIONS?: string;
    MCP_PORTAL_HIDDEN_SERVER_IDS?: string;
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
    mainModule: typeof import("./portal.js");
    durableNamespaces: "McpAccount" | "McpGatekeeperImpl";
  }
}

interface Env extends Cloudflare.Env {}
