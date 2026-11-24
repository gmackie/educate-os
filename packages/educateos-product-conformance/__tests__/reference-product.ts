// A small in-test product MCP server that follows the delegated identity profile, to run the kit
// against for the attendance and play contracts. Its `faults` switch individual rules off, so the
// tests can show each check catches the rule it names.
import { createLocalJWKSet, decodeProtectedHeader, EmbeddedJWK, calculateJwkThumbprint, jwtVerify, type JWK } from "jose";
import { toFetch } from "@educateos/provider-fakes";
import { productContract, type ProductName } from "../src/index.ts";

/** A rule the reference product can be told to break. */
export type ReferenceFault = "accept-service-accounts" | "ignore-district" | "ignore-tool-scope" | "accept-bearer" | "long-lifetimes";

/** What the reference product is built from. */
export interface ReferenceProductOptions {
  product: ProductName;
  /** Its MCP endpoint, the only audience it accepts. */
  mcpUrl: string;
  /** The district it is installed for. */
  district: string;
  /** The EducateOS issuer it trusts, and that issuer's JWKS. */
  issuer: { issuer: string; jwks: { keys: JWK[] } };
  /** Principals rostered as teachers here: only they get answers. */
  teachers: readonly string[];
  /** Each tool's `ok` value. */
  answers: Readonly<Record<string, unknown>>;
  faults?: readonly ReferenceFault[];
}

const unauthorized = (error = "invalid_token") =>
  new Response(null, { status: 401, headers: { "www-authenticate": `DPoP error="${error}", algs="ES256"` } });

async function sha256Base64Url(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The reference product, as a `fetch`. */
export function referenceProduct(options: ReferenceProductOptions): typeof fetch {
  const contract = productContract(options.product);
  const faults = new Set(options.faults ?? []);
  const keys = createLocalJWKSet(options.issuer.jwks);
  const seenProofs = new Set<string>();

  /** The verified token's claims, or the refusal to send. */
  async function authenticate(request: Request): Promise<Record<string, unknown> | Response> {
    const match = /^(Bearer|DPoP) (\S+)$/.exec(request.headers.get("authorization") ?? "");
    if (match === null) return new Response(null, { status: 401, headers: { "www-authenticate": 'DPoP algs="ES256"' } });
    const scheme = match[1]!;
    const token = match[2]!;
    let claims: Record<string, unknown>;
    try {
      ({ payload: claims } = await jwtVerify(token, keys, {
        issuer: options.issuer.issuer,
        audience: options.mcpUrl,
        algorithms: ["ES256", "EdDSA"],
        typ: "at+jwt",
        requiredClaims: ["sub", "iat", "exp", "jti", "client_id", "scope", "district"],
      }));
    } catch {
      return unauthorized();
    }
    const { iat, exp, aud } = claims as { iat: number; exp: number; aud: unknown };
    if (Array.isArray(aud) && aud.length !== 1) return unauthorized();
    if (!faults.has("long-lifetimes") && exp - iat > 300) return unauthorized();
    if (!faults.has("ignore-district") && claims.district !== options.district) return unauthorized();
    const jkt = (claims.cnf as { jkt?: unknown } | undefined)?.jkt;
    if (faults.has("accept-bearer") && scheme === "Bearer") return claims;
    if (scheme !== "DPoP" || typeof jkt !== "string") return unauthorized();
    const proof = request.headers.get("dpop");
    if (proof === null) return unauthorized("invalid_dpop_proof");
    try {
      if (decodeProtectedHeader(proof).typ !== "dpop+jwt") throw new Error("typ");
      const { payload, protectedHeader } = await jwtVerify(proof, EmbeddedJWK, { algorithms: ["ES256"], maxTokenAge: 60 });
      const url = new URL(request.url);
      url.search = "";
      if (
        payload.htm !== request.method || payload.htu !== url.href ||
        payload.ath !== (await sha256Base64Url(token)) ||
        (await calculateJwkThumbprint(protectedHeader.jwk!)) !== jkt ||
        typeof payload.jti !== "string" || seenProofs.has(payload.jti)
      ) {
        throw new Error("mismatch");
      }
      seenProofs.add(payload.jti);
    } catch {
      return unauthorized("invalid_dpop_proof");
    }
    return claims;
  }

  return toFetch(async (request) => {
    if (new URL(request.url).href !== options.mcpUrl || request.method !== "POST") return new Response(null, { status: 404 });
    const claims = await authenticate(request);
    if (claims instanceof Response) return claims;
    const scopes = String(claims.scope).split(" ");
    if (!scopes.includes(contract.transportScope)) {
      return new Response(null, { status: 403, headers: { "www-authenticate": 'DPoP error="insufficient_scope"' } });
    }
    const message = (await request.json()) as { id?: number; method: string; params?: { name?: string; arguments?: Record<string, unknown> } };
    if (message.id === undefined) return new Response(null, { status: 202 });
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id, result });
    const outcome = (value: Record<string, unknown>) => reply({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError: value.status === "error" });
    const refuse = (code: string) => outcome({ status: "error", error: { code, message: "Refused." } });
    switch (message.method) {
      case "initialize":
        return reply({ protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: `reference-${options.product}`, version: "1" } });
      case "tools/list":
        return reply({
          tools: contract.tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: { readOnlyHint: t.readOnly },
          })),
        });
      case "tools/call": {
        const tool = contract.tools.find((t) => t.name === message.params?.name);
        if (tool === undefined) return Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "Unknown tool" } });
        if (!faults.has("ignore-tool-scope") && !scopes.includes(tool.scope)) return refuse("forbidden");
        const service = claims.sub === claims.client_id || claims.act === undefined;
        if (service && tool.studentData && !faults.has("accept-service-accounts")) return refuse("forbidden");
        if (!service && !options.teachers.includes(String(claims.sub))) return refuse("not-found");
        if (tool.effect !== "read") return outcome({ status: "approval-required", approvalId: crypto.randomUUID(), needs: "approval" });
        return outcome({ status: "ok", value: options.answers[tool.name] ?? {} });
      }
      default:
        return Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
    }
  });
}
