// The narrow MCP client the checks speak: JSON-RPC over Streamable HTTP POST, protocol 2025-11-25,
// with an optional session and DPoP nonce retry. It reads JSON and single-message SSE answers.
import type { Credential } from "./tokens.ts";

/** The MCP protocol revision the checks speak. Products must serve it (stateless or with a session). */
export const MCP_PROTOCOL_VERSION = "2025-11-25";

/** One HTTP exchange with the product's MCP endpoint. */
export interface McpExchange {
  /** The HTTP status. */
  readonly status: number;
  /** The response headers. */
  readonly headers: Headers;
  /** The JSON-RPC response, when the body held one. */
  readonly message?: { result?: unknown; error?: { code: number; message: string } };
}

/** A JSON-RPC session with one MCP endpoint, presenting one credential. */
export class McpProbeClient {
  readonly #url: string;
  readonly #fetch: typeof fetch;
  readonly #credential: Credential;
  #session: string | undefined;
  #nonce: string | undefined;
  #id = 0;

  constructor(url: string, fetchImpl: typeof fetch, credential: Credential) {
    this.#url = url;
    this.#fetch = fetchImpl;
    this.#credential = credential;
  }

  /** `initialize` then `notifications/initialized`, keeping any `Mcp-Session-Id` the server assigns. */
  async initialize(): Promise<McpExchange> {
    const exchange = await this.request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "educateos-product-conformance", version: "1" },
    });
    this.#session = exchange.headers.get("mcp-session-id") ?? undefined;
    if (exchange.status === 200) await this.#post({ jsonrpc: "2.0", method: "notifications/initialized" });
    return exchange;
  }

  /** Sends one JSON-RPC request. */
  async request(method: string, params?: Record<string, unknown>): Promise<McpExchange> {
    this.#id += 1;
    const id = this.#id;
    const response = await this.#post({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
    return { status: response.status, headers: response.headers, ...(await readMessage(response, id)) };
  }

  async #post(body: unknown, retried = false): Promise<Response> {
    const headers = new Headers({
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": MCP_PROTOCOL_VERSION,
    });
    if (this.#session !== undefined) headers.set("mcp-session-id", this.#session);
    const credential = this.#credential;
    if (credential.kind === "bearer") headers.set("authorization", `Bearer ${credential.token}`);
    if (credential.kind === "dpop") {
      headers.set("authorization", `DPoP ${credential.token}`);
      headers.set("dpop", await credential.key.proof({
        method: "POST",
        url: this.#url,
        accessToken: credential.token,
        ...(this.#nonce === undefined ? {} : { nonce: this.#nonce }),
      }));
    }
    const response = await this.#fetch(this.#url, { method: "POST", headers, body: JSON.stringify(body) });
    const nonce = response.headers.get("dpop-nonce");
    if (nonce !== null) this.#nonce = nonce;
    // RFC 9449 §8: a server that wants a nonce answers `use_dpop_nonce` once; retry with it.
    if (
      credential.kind === "dpop" && !retried && response.status === 401 && nonce !== null &&
      (response.headers.get("www-authenticate") ?? "").includes("use_dpop_nonce")
    ) {
      await response.body?.cancel();
      return this.#post(body, true);
    }
    return response;
  }
}

async function readMessage(response: Response, id: number): Promise<Pick<McpExchange, "message">> {
  const text = await response.text();
  if (text === "") return {};
  const type = response.headers.get("content-type") ?? "";
  const candidates: unknown[] = [];
  try {
    if (type.includes("text/event-stream")) {
      for (const line of text.split(/\r?\n/)) if (line.startsWith("data:")) candidates.push(JSON.parse(line.slice(5).trim()));
    } else {
      const parsed: unknown = JSON.parse(text);
      candidates.push(...(Array.isArray(parsed) ? parsed : [parsed]));
    }
  } catch {
    return {};
  }
  const message = candidates.find((c): c is McpExchange["message"] & { id: unknown } =>
    c !== null && typeof c === "object" && (c as { id?: unknown }).id === id);
  return message === undefined ? {} : { message };
}
