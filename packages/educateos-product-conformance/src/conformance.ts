// The checks a product's MCP endpoint must pass to claim a contract (README "Claiming conformance").
import { McpProbeClient, type McpExchange } from "./client.ts";
import { PRODUCTS, productContract, type JsonSchema, type ProductContract, type ProductName } from "./contracts.ts";
import { createDpopKey, type AccessTokenClaims, type ConformanceTokenSigner, type Credential } from "./tokens.ts";

/** One tool call the checks make: a contract tool and arguments that name real records in the product. */
export interface ToolProbe {
  /** A contract tool name. */
  readonly tool: string;
  /** Arguments a delegated teacher's call would succeed with. */
  readonly arguments: Record<string, unknown>;
}

/** What {@link runConformance} needs. */
export interface ConformanceOptions {
  /** The contract to check against. */
  readonly product: ProductName;
  /** The product's MCP endpoint, which is also the token audience. */
  readonly mcpUrl: string;
  /** How to reach it. Defaults to the global `fetch`. */
  readonly fetch?: typeof fetch;
  /** Signs the tokens presented; the product must trust its issuer. */
  readonly tokens: ConformanceTokenSigner;
  /** The person the delegated tokens act for. */
  readonly subject: {
    /** Their EducateOS principal ID, the token's `sub`. */
    readonly principal: string;
    /** Their EducateOS district ID, the token's `district`. */
    readonly district: string;
    /** The OAuth client they delegated to, the token's `client_id`. */
    readonly clientId: string;
  };
  /**
   * The calls the checks make. `read` must be a read tool the subject may call; `studentData` a
   * read of student data the subject may call. Defaults to the contract's probes with no arguments.
   */
  readonly probes?: { readonly read?: ToolProbe; readonly studentData?: ToolProbe };
  /**
   * `dpop` (the profile, and the default) binds every delegated token to a DPoP key. `bearer`
   * presents unbound bearer tokens instead, to learn what else a product that cannot accept DPoP
   * yet gets right; a `bearer` run never makes the report `conformant`.
   */
  readonly senderBinding?: "dpop" | "bearer";
  /** Another resource's URL, for the wrong-audience check. */
  readonly otherAudience?: string;
  /** The clock, in milliseconds. */
  readonly now?: () => number;
}

/** The outcome of one check. `skip` means it could not show anything, with the reason in `detail`. */
export interface ConformanceCheckResult {
  /** A stable ID, such as `auth.expired`. */
  readonly id: string;
  /** What the check requires. */
  readonly title: string;
  /** Whether the product met the requirement. */
  readonly status: "pass" | "fail" | "skip";
  /** Why it failed or was skipped, or notes on a pass. */
  readonly detail?: string;
}

/** What {@link runConformance} found. */
export interface ConformanceReport {
  /** The contract checked. */
  readonly product: ProductName;
  /** The contract's version. */
  readonly contractVersion: string;
  /** The endpoint checked. */
  readonly mcpUrl: string;
  /** How delegated tokens were presented. */
  readonly senderBinding: "dpop" | "bearer";
  /** Every check, in the order run. */
  readonly checks: readonly ConformanceCheckResult[];
  /** True when no check failed. */
  readonly passed: boolean;
  /** True when no check failed or was skipped and the run used the profile's DPoP binding: the product conforms. */
  readonly conformant: boolean;
}

/** The check IDs, in the order {@link runConformance} runs them. */
export const CONFORMANCE_CHECKS = {
  "read.delegated": "A read tool answers a properly delegated token",
  "tools.names": "tools/list lists every contract tool under its contract name",
  "tools.input-schemas": "Each contract tool's inputSchema matches the contract's",
  "tools.read-only-hints": "readOnlyHint is true exactly for the contract's read tools",
  "auth.no-token": "A call without a token is refused with 401 and a WWW-Authenticate challenge",
  "auth.expired": "An expired token is refused",
  "auth.other-audience": "A token for another audience is refused",
  "auth.overlong-lifetime": "A token living longer than 300 seconds is refused",
  "auth.other-district": "A token naming another district is refused",
  "auth.unbound-token": "A token with no DPoP binding is refused",
  "auth.missing-proof": "A DPoP-bound token presented without a proof is refused",
  "auth.missing-tool-scope": "A token without the tool's scope is refused",
  "auth.service-account": "A service-account (client-credentials) token is refused on a student-data tool",
} as const;

/** A check ID. */
export type ConformanceCheckId = keyof typeof CONFORMANCE_CHECKS;

const DEFAULT_OTHER_AUDIENCE = "https://other-product.example/mcp";
const OTHER_DISTRICT = "dst_conformance-other";
const MAX_LIFETIME_SECONDS = 300;

/** The JSON-RPC envelope of a `tools/call`, as the checks read it. */
type CallAnswer =
  | { kind: "refused"; how: string }
  | { kind: "ok" }
  | { kind: "other"; how: string };

function answerOf(exchange: McpExchange): CallAnswer {
  if (exchange.status === 401 || exchange.status === 403) return { kind: "refused", how: `HTTP ${exchange.status}` };
  if (exchange.status !== 200) return { kind: "other", how: `HTTP ${exchange.status}` };
  if (exchange.message?.error !== undefined) return { kind: "other", how: `JSON-RPC error ${exchange.message.error.code}` };
  const result = exchange.message?.result as { isError?: unknown; structuredContent?: unknown } | undefined;
  const outcome = result?.structuredContent as { status?: unknown; error?: { code?: unknown } } | undefined;
  if (outcome?.status === "error") {
    const code = String(outcome.error?.code);
    return code === "unauthenticated" || code === "forbidden"
      ? { kind: "refused", how: `tool outcome error ${code}` }
      : { kind: "other", how: `tool outcome error ${code}` };
  }
  if (result?.isError === true) return { kind: "other", how: "isError without an outcome envelope" };
  if (outcome?.status === "ok") return { kind: "ok" };
  return { kind: "other", how: `outcome status ${String(outcome?.status)}` };
}

/** A schema without its top-level `$schema`, which names the dialect, not the shape. */
const withoutDialect = ({ $schema: _dialect, ...rest }: JsonSchema): JsonSchema => rest;

/** Deep equality of JSON values, ignoring the top-level `$schema`. */
function sameSchema(a: JsonSchema, b: JsonSchema): boolean {
  return canonical(withoutDialect(a)) === canonical(withoutDialect(b));
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).toSorted().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** A scope from another product's contract, which never grants this product's tools. */
function foreignScope(product: ProductName): string {
  const other = PRODUCTS.find((p) => p !== product)!;
  return productContract(other).tools.find((t) => t.effect === "read")!.scope;
}

function probeFor(contract: ProductContract, role: "read" | "studentData", given: ToolProbe | undefined): ToolProbe {
  const probe = given ?? { tool: contract.probes[role], arguments: {} };
  const tool = contract.tools.find((t) => t.name === probe.tool);
  if (tool === undefined) throw new Error(`${probe.tool} is not a ${contract.product} contract tool`);
  if (tool.effect !== "read") throw new Error(`The ${role} probe ${probe.tool} must be a read tool`);
  if (role === "studentData" && !tool.studentData) throw new Error(`The studentData probe ${probe.tool} must read student data`);
  return probe;
}

/**
 * Runs every conformance check against a product's MCP endpoint and reports each one.
 *
 * Each refusal check changes one thing from the delegated baseline token (its expiry, audience,
 * lifetime, district, binding, scope or subject), so a refusal shows the product checks that one
 * thing. When the baseline read itself fails, a refusal shows nothing and the check is skipped;
 * a token the product accepts is a failure either way.
 */
export async function runConformance(options: ConformanceOptions): Promise<ConformanceReport> {
  const contract = productContract(options.product);
  const fetchImpl = options.fetch ?? fetch;
  const binding = options.senderBinding ?? "dpop";
  const now = options.now ?? Date.now;
  const readProbe = probeFor(contract, "read", options.probes?.read);
  const studentProbe = probeFor(contract, "studentData", options.probes?.studentData);
  const scopes = [contract.transportScope, ...new Set(contract.tools.map((t) => t.scope))].join(" ");
  const checks: ConformanceCheckResult[] = [];
  const record = (id: ConformanceCheckId, status: ConformanceCheckResult["status"], detail?: string) =>
    checks.push({ id, title: CONFORMANCE_CHECKS[id], status, ...(detail === undefined ? {} : { detail }) });

  /** A token for the subject, `changes` applied, bound to a DPoP key unless `bound` is false. */
  const credential = async (changes: Partial<AccessTokenClaims> = {}, bound = binding === "dpop", present: "auto" | "bearer" = "auto"): Promise<Credential> => {
    const iat = Math.floor(now() / 1000);
    const key = bound ? await createDpopKey() : undefined;
    const claims: AccessTokenClaims = {
      iss: options.tokens.issuer,
      sub: options.subject.principal,
      aud: options.mcpUrl,
      scope: scopes,
      district: options.subject.district,
      client_id: options.subject.clientId,
      act: { sub: options.subject.clientId },
      iat,
      exp: iat + MAX_LIFETIME_SECONDS,
      jti: crypto.randomUUID(),
      ...(key === undefined ? {} : { cnf: { jkt: key.jkt } }),
      ...changes,
    };
    if (changes.act === undefined && "act" in changes) delete claims.act;
    const token = await options.tokens.sign(claims);
    return key === undefined || present === "bearer" ? { kind: "bearer", token } : { kind: "dpop", token, key };
  };
  const call = async (presented: Credential, probe: ToolProbe) =>
    new McpProbeClient(options.mcpUrl, fetchImpl, presented).request("tools/call", { name: probe.tool, arguments: probe.arguments });

  // 1. The baseline: a delegated read answers.
  const baseline = answerOf(await call(await credential(), readProbe));
  const baselineOk = baseline.kind === "ok";
  record("read.delegated", baselineOk ? "pass" : "fail", baselineOk ? `${readProbe.tool} answered ok` : `${readProbe.tool}: ${baseline.how}`);

  // 2. The listing, as the delegated person sees it.
  const lister = new McpProbeClient(options.mcpUrl, fetchImpl, await credential());
  const init = await lister.initialize();
  const listing = init.status === 200 ? await lister.request("tools/list") : init;
  const listed = (listing.message?.result as { tools?: { name: string; inputSchema?: JsonSchema; annotations?: { readOnlyHint?: boolean } }[] } | undefined)?.tools;
  if (listed === undefined) {
    const how = `tools/list was not answered (HTTP ${listing.status})`;
    record("tools.names", "fail", how);
    record("tools.input-schemas", "fail", how);
    record("tools.read-only-hints", "fail", how);
  } else {
    const byName = new Map(listed.map((t) => [t.name, t]));
    const missing = contract.tools.filter((t) => !byName.has(t.name)).map((t) => t.name);
    const contractNames = new Set(contract.tools.map((t) => t.name));
    const extra = listed.filter((t) => !contractNames.has(t.name)).length;
    record("tools.names", missing.length === 0 ? "pass" : "fail",
      missing.length === 0 ? `${contract.tools.length} contract tools listed${extra > 0 ? `; ${extra} tools outside the contract also listed` : ""}` : `missing: ${missing.join(", ")}`);
    const mismatched = contract.tools.filter((t) => byName.has(t.name) && !sameSchema(byName.get(t.name)!.inputSchema ?? {}, t.inputSchema)).map((t) => t.name);
    record("tools.input-schemas", mismatched.length === 0 && missing.length === 0 ? "pass" : "fail",
      mismatched.length > 0 ? `differ: ${mismatched.join(", ")}` : missing.length > 0 ? "not every tool is listed" : undefined);
    const wrongHints = contract.tools.filter((t) => byName.has(t.name) && (byName.get(t.name)!.annotations?.readOnlyHint === true) !== t.readOnly).map((t) => t.name);
    record("tools.read-only-hints", wrongHints.length === 0 ? "pass" : "fail", wrongHints.length > 0 ? `wrong readOnlyHint: ${wrongHints.join(", ")}` : undefined);
  }

  /** A refusal check: `presented` must be refused (and with 401 when `unauthorized`). */
  const refusal = async (id: ConformanceCheckId, presented: Credential, probe: ToolProbe, unauthorized = false) => {
    const exchange = await call(presented, probe);
    const answer = answerOf(exchange);
    if (answer.kind === "ok") return record(id, "fail", `${probe.tool} answered ok`);
    if (!baselineOk) return record(id, "skip", `refused (${answer.how}), but the baseline read failed too, so the refusal shows nothing`);
    if (answer.kind !== "refused") return record(id, "fail", `${probe.tool}: ${answer.how}, not a refusal`);
    if (unauthorized && exchange.status !== 401) return record(id, "fail", `${answer.how}; expected HTTP 401`);
    if (id === "auth.no-token" && exchange.headers.get("www-authenticate") === null) return record(id, "fail", "401 without a WWW-Authenticate challenge");
    return record(id, "pass", answer.how);
  };

  const nowSeconds = Math.floor(now() / 1000);
  await refusal("auth.no-token", { kind: "none" }, readProbe, true);
  await refusal("auth.expired", await credential({ iat: nowSeconds - 2 * MAX_LIFETIME_SECONDS, exp: nowSeconds - MAX_LIFETIME_SECONDS }), readProbe, true);
  await refusal("auth.other-audience", await credential({ aud: options.otherAudience ?? DEFAULT_OTHER_AUDIENCE }), readProbe, true);
  await refusal("auth.overlong-lifetime", await credential({ exp: nowSeconds + 2 * MAX_LIFETIME_SECONDS }), readProbe, true);
  await refusal("auth.other-district", await credential({ district: OTHER_DISTRICT }), readProbe);
  if (binding === "dpop") {
    await refusal("auth.unbound-token", await credential({}, false), readProbe, true);
    await refusal("auth.missing-proof", await credential({}, true, "bearer"), readProbe, true);
  } else {
    record("auth.unbound-token", "skip", "run with senderBinding: bearer");
    record("auth.missing-proof", "skip", "run with senderBinding: bearer");
  }
  await refusal("auth.missing-tool-scope", await credential({ scope: `${contract.transportScope} ${foreignScope(options.product)}` }), readProbe);
  // RFC 9068 §2.2: a client-credentials token's subject is the client itself, and nobody acts for a person.
  await refusal("auth.service-account", await credential({ sub: options.subject.clientId, act: undefined }), studentProbe);

  const passed = checks.every((c) => c.status !== "fail");
  return {
    product: options.product,
    contractVersion: contract.version,
    mcpUrl: options.mcpUrl,
    senderBinding: binding,
    checks,
    passed,
    conformant: passed && binding === "dpop" && checks.every((c) => c.status === "pass"),
  };
}
