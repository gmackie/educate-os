// The one endpoint this connector talks to, as the deployment configured it.
//
// What separates this connector from the generic MCP one is that the endpoint is never user input:
// there is no connect form, the only resource type is the configured endpoint itself, and a grant
// naming any other URL is refused here, at the boundary where the facet is minted. An unconfigured
// deployment hides the connector instead of offering a dead end. See the README.

import { matchesResourceUrlPattern, type SupportedResource } from "@gadgets/workshop-shared/gatekeeper";
import type { ConnectedServer } from "@gadgets/mcp-shared/account";
import { fetchOptions } from "@gadgets/mcp-shared/fetch";
import { endpointOfResourceUrl, sameEndpoint } from "@gadgets/mcp-shared/scope";

/** The connector's display name, in the connector list and every approval prompt. */
export const CLASSCHECK_NAME = "ClassCheck";

/** Stable slug used in binding names, subresource IDs and generated type names. */
export const CLASSCHECK_SERVER_ID = "classcheck";

/** The configured endpoint, once the deployment's vars have been read and validated. */
export type ClassCheckConfig = {
  /** ClassCheck's MCP endpoint URL (Streamable HTTP), normalized and without a fragment. */
  endpoint: string;
  /** District OAuth issuer when product token exchange is enabled. */
  issuer?: string;
};

/**
 * Reads `CLASSCHECK_MCP_URL`, or null when it is unset or unusable, so the connector advertises no
 * resources and the Workshop hides it. Unusable means unparseable, not `https:` (unless
 * `MCP_ALLOW_INSECURE` permits `http:` for local development), or carrying URL credentials, which
 * fetch could copy into requests and which the account would persist and show.
 */
export function readClassCheckConfig(env: Env): ClassCheckConfig | null {
  const raw = env.CLASSCHECK_MCP_URL?.trim();
  if (!raw) return null;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && !(fetchOptions(env).allowInsecure && url.protocol === "http:")) {
    return null;
  }
  if (url.username || url.password) return null;
  url.hash = "";
  const issuer = env.EDUCATEOS_MCP_ISSUER?.trim();
  if (issuer) {
    try {
      const configured = new URL(issuer);
      if (configured.protocol !== "https:" || configured.origin !== issuer) return null;
    } catch {
      return null;
    }
  }
  return { endpoint: url.toString(), ...(issuer ? { issuer } : {}) };
}

/**
 * The single resource type this connector offers: exactly the configured endpoint. URLPattern
 * matches the endpoint and its `#tool=` scopes, but not another path on the same host
 * (`/mcp-v2`), another port, or another host, so a teacher grant written against this pattern
 * reaches nothing else.
 */
export function classCheckResource(config: ClassCheckConfig): SupportedResource {
  return {
    urlPattern: config.endpoint,
    title: CLASSCHECK_NAME,
    description:
      "Your ClassCheck attendance marks and absence reports. Reads happen straight away; " +
      "anything that changes ClassCheck waits for your approval.",
  };
}

/**
 * The connected-server record stored on an account, derived entirely from configuration.
 * `provenance: "deployment"` keeps the server from renaming itself over "ClassCheck" in approval
 * prompts, and is what lets a reconfigured endpoint replace the account's on reconnect.
 */
export function classCheckServer(config: ClassCheckConfig): ConnectedServer {
  return {
    endpoint: config.endpoint,
    provenance: "deployment",
    ...(config.issuer ? { districtGrant: { issuer: config.issuer, scope: "mcp:tools attendance:read attendance:write" } } : {}),
    // A guess `beginConnect` corrects to "none" if the endpoint turns out to be public.
    auth: "oauth",
    serverId: CLASSCHECK_SERVER_ID,
    serverName: CLASSCHECK_NAME,
  };
}

/**
 * Refuses any resource URL that is not the configured endpoint (optionally with a `#tool=`
 * scope), returning it parsed. Relative URLs are refused rather than resolved against the
 * endpoint, so nothing but a whole, matching URL is accepted. This is the enforcement: the
 * configurator only ever emits the endpoint, but an agent can name any URL in a connection request.
 */
export function requireClassCheckResourceUrl(config: ClassCheckConfig, resourceUrl: string): URL {
  let requested: URL;
  try {
    requested = new URL(resourceUrl);
  } catch {
    throw new Error(`"${resourceUrl}" is not a ClassCheck resource URL.`);
  }
  if (!sameEndpoint(requested.toString(), config.endpoint)
      || !matchesResourceUrlPattern(classCheckResource(config).urlPattern, requested.toString())) {
    throw new Error(
      `This connector reaches only ${config.endpoint}, not ${endpointOfResourceUrl(requested)}.`);
  }
  return requested;
}
