// Attest cryptographic delegation, exact transaction approval, and verification-result codecs
// (ADR-0017). Wire-compatible with `@attest/mandates` (`attest.agent-mandate/v1`,
// `attest.agent-approval/v1`) and Gatekeeper's Attest PEP (`attest.verification-result/v1`,
// GATE-10/GATE-11). Pure Web Crypto (ES256 / P-256 IEEE P1363), zero runtime/Node dependencies.

/** Schema tag for signed operational agent mandates (`@attest/mandates`). */
export const ATTEST_MANDATE_SCHEMA = "attest.agent-mandate/v1";
/** Schema tag for signed exact human transaction approvals (`@attest/mandates`). */
export const ATTEST_APPROVAL_SCHEMA = "attest.agent-approval/v1";
/** Schema tag for verifier-signed assurance results (GATE-10/GATE-11). */
export const ATTEST_VERIFICATION_RESULT_SCHEMA = "attest.verification-result/v1";
/** Maximum lifetime of a verification result assertion: five minutes. */
export const MAX_VERIFICATION_RESULT_TTL_MS = 300_000;

/** Plain JSON value accepted by Attest's canonicalizer. */
export type AttestJson = null | boolean | number | string | AttestJson[] | { [key: string]: AttestJson };

/** Minimal Web Crypto JWK shape (avoids depending on DOM-only global `JsonWebKey`). */
export interface AttestJwk {
  kty?: string;
  crv?: string;
  x?: string;
  y?: string;
  d?: string;
  kid?: string;
  alg?: string;
  use?: string;
  key_ops?: string[];
  ext?: boolean;
}

/** One closed-shape rule over a single business term key. */
export type MandateTermRule = { equals: AttestJson } | { oneOf: AttestJson[] } | { any: true };

/** An agent identity bound to an HTTPS client ID and RFC 7638 P-256 JWK thumbprint. */
export interface MandateAgentKey {
  clientId: string;
  keyThumbprint: string;
}

/** Optional per-action and aggregate spend ceiling in safe-integer minor units. */
export interface MandateMoneyLimit {
  currency: string;
  maxPerActionMinor: number;
  maxTotalMinor: number;
}

/** Signed operational delegation credential (`attest.agent-mandate/v1`). */
export interface AgentMandate {
  schema: typeof ATTEST_MANDATE_SCHEMA;
  id: string;
  issuer: string;
  subject: string;
  tenant: string;
  delegate: MandateAgentKey;
  audience: string;
  actions: string[];
  constraints: {
    resources: string[];
    purposes: string[];
    terms: Record<string, MandateTermRule>;
    money?: MandateMoneyLimit;
  };
  issuedAt: number;
  validFrom: number;
  validUntil: number;
  statusRef: string;
  mayDelegate: boolean;
  maxDelegationDepth: number;
  parentDigest?: string;
}

/** Signed exact approval credential bound to one operation ID, revision, and canonical digest. */
export interface TransactionApproval {
  schema: typeof ATTEST_APPROVAL_SCHEMA;
  id: string;
  issuer: string;
  subject: string;
  tenant: string;
  delegate: MandateAgentKey;
  audience: string;
  mandateDigest: string;
  operationId: string;
  revision: number;
  operationDigest: string;
  issuedAt: number;
  validUntil: number;
  statusRef: string;
}

/** Server-resolved operation context checked against a verified mandate chain. */
export interface MandateOperationContext {
  subject: string;
  tenant: string;
  actor: MandateAgentKey;
  audience: string;
  action: string;
  resource: string;
  purpose: string;
  terms: { [key: string]: AttestJson };
  money?: { currency: string; amountMinor: number };
}

/** Authoritative digest-bound status observation for one mandate or approval. */
export interface AttestLiveStatus {
  digest: string;
  status: "active" | "revoked" | "superseded";
  observedAt: number;
  validUntil: number;
}

/** Trusted ports supplied by the host verifier; caller URLs are never fetched. */
export interface MandateVerificationPorts {
  /** Trusted issuer-key registry. */
  resolveKey(issuer: string, keyId: string): Promise<AttestJwk | null>;
  /** Independent issuer authority check distinguishing mandates from approvals. */
  authorizedIssuer(issuer: string, subject: string, kind: "mandate" | "approval"): Promise<boolean>;
  /** Digest-bound live status lookup with bounded freshness. */
  status(statusRef: string, digest: string): Promise<AttestLiveStatus | null>;
  /** Current clock in Unix milliseconds. */
  now(): number;
  /** Maximum accepted status observation age in milliseconds (1..60000). */
  maxStatusAgeMs: number;
}

/** Verified root-to-leaf mandate chain and its earliest effective expiry. */
export interface VerifiedMandateChain {
  mandates: AgentMandate[];
  digests: string[];
  expiresAt: number;
}

/** Already-verified OAuth access token facts intersected with a mandate chain (`@attest/mandates/oauth`). */
export interface VerifiedOAuthContext {
  subject: string;
  tenant: string;
  audience: string;
  clientId: string;
  keyThumbprint: string;
  scopes: readonly string[];
  expiresAt: number;
}

/** Issuer-qualified subject reference carried by Attest proof requests and results. */
export interface AttestSubjectRef {
  issuer: string;
  subject: string;
}

/** Status evidence recorded by an Attest verifier. */
export interface AttestStatusEvidence {
  source: "chain" | "registry";
  observedAt: number;
  chainId?: number;
  blockNumber?: number;
  blockHash?: string;
}

/** Short-lived verifier assertion (`attest.verification-result/v1`, GATE-10/11). */
export interface AttestVerificationResult {
  schema: typeof ATTEST_VERIFICATION_RESULT_SCHEMA;
  id: string;
  issuer: string;
  audience: string;
  requestId: string;
  requestDigest: string;
  decisionId?: string;
  subject: AttestSubjectRef;
  credentialSubject: string;
  requirement: { id: string; digest: string };
  credentialIssuer: string;
  status: AttestStatusEvidence;
  issuedAt: number;
  expiresAt: number;
}

/** Options for verifying an `attest.verification-result/v1` JWS against a pending challenge. */
export interface AttestResultVerificationOptions {
  resolveKey(verifier: string, kid: string): Promise<AttestJwk | null>;
  trustedVerifier(verifier: string, requirementId: string): Promise<boolean>;
  audience: string;
  now: number;
  expected: {
    requestDigest: string;
    subject: AttestSubjectRef;
    credentialSubject: string;
    requirement: { id: string; digest: string };
    decisionId?: string;
  };
}

/** Structured error thrown on Attest codec or verification failure. */
export class AttestMandateError extends Error {
  readonly _tag = "MandateError";
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "AttestMandateError";
    this.code = code;
  }
}

function demand(condition: unknown, code: string): asserts condition {
  if (!condition) throw new AttestMandateError(code);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) <= 0x1f) return true;
  }
  return false;
}
const isText = (v: unknown, max = 2048): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max && !hasControlChar(v);
const isTime = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const DIGEST_RE = /^[a-f0-9]{64}$/;
const THUMBPRINT_RE = /^[A-Za-z0-9_-]{43}$/;
const encoder = new TextEncoder();

function isHttpsUrl(v: unknown): v is string {
  if (!isText(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password && !u.hash;
  } catch {
    return false;
  }
}

function assertShape(v: unknown, required: readonly string[], optional: readonly string[] = []): asserts v is Record<string, unknown> {
  demand(
    isRecord(v) &&
      required.every((k) => Object.hasOwn(v, k)) &&
      Object.keys(v).every((k) => required.includes(k) || optional.includes(k)),
    "invalid_shape",
  );
}

function isStringList(v: unknown): v is string[] {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.length <= 64 &&
    v.every((x) => isText(x)) &&
    new Set(v).size === v.length &&
    v.every((x) => !x.includes("*"))
  );
}

/**
 * Deterministic canonical JSON matching `@attest/mandates` and Gatekeeper's decision ledger:
 * UTF-16 object-key order, dense plain arrays/objects, no `-0`, symbols, getters, or prototype gadgets.
 */
export function attestCanonicalJson(value: unknown): string {
  const seen = new Set<object>();
  let nodes = 0;
  const visit = (v: unknown, depth: number): AttestJson => {
    demand(++nodes <= 10_000 && depth <= 16, "json_budget");
    if (v === null || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "number") {
      demand(Number.isFinite(v) && !Object.is(v, -0), "invalid_json_number");
      return v;
    }
    demand(isRecord(v) || Array.isArray(v), "invalid_json");
    demand(!seen.has(v) && Object.getOwnPropertySymbols(v).length === 0, "invalid_json");
    demand(Array.isArray(v) || [Object.prototype, null].includes(Object.getPrototypeOf(v)), "invalid_json");
    seen.add(v);
    for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(v))) {
      if (Array.isArray(v) && k === "length") continue;
      demand(
        Object.hasOwn(d, "value") &&
          d.enumerable &&
          !["__proto__", "constructor", "prototype"].includes(k),
        "invalid_json",
      );
    }
    let result: AttestJson;
    if (Array.isArray(v)) {
      demand(Object.keys(v).length === v.length && Object.keys(v).every((k, i) => k === String(i)), "invalid_json");
      result = v.map((x) => visit(x, depth + 1));
    } else {
      result = Object.fromEntries(Object.keys(v).toSorted().map((k) => [k, visit(v[k], depth + 1)]));
    }
    seen.delete(v);
    return result;
  };
  const serialize = (v: AttestJson): string =>
    Array.isArray(v)
      ? "[" + v.map(serialize).join(",") + "]"
      : v !== null && typeof v === "object"
        ? "{" + Object.keys(v).toSorted().map((k) => JSON.stringify(k) + ":" + serialize(v[k]!)).join(",") + "}"
        : JSON.stringify(v);
  const json = serialize(visit(value, 0));
  demand(encoder.encode(json).length <= 65_536, "json_budget");
  return json;
}

/** Lowercase hex SHA-256 digest of a UTF-8 string. */
export async function attestSha256Hex(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

function b64url(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (x) => String.fromCharCode(x)).join(""))
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function unb64url(value: string): Uint8Array<ArrayBuffer> {
  demand(value.length > 0 && /^[A-Za-z0-9_-]+$/.test(value), "invalid_jws");
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  } catch {
    throw new AttestMandateError("invalid_jws");
  }
  demand(b64url(bytes) === value, "invalid_jws");
  return bytes;
}

function assertAgentKey(value: unknown): asserts value is MandateAgentKey {
  assertShape(value, ["clientId", "keyThumbprint"]);
  demand(isHttpsUrl(value.clientId) && typeof value.keyThumbprint === "string" && THUMBPRINT_RE.test(value.keyThumbprint), "invalid_agent_key");
}

function validateTermRules(value: unknown): void {
  demand(isRecord(value) && Object.keys(value).length <= 64, "invalid_term_rules");
  for (const [key, rule] of Object.entries(value)) {
    demand(isText(key) && isRecord(rule), "invalid_term_rules");
    if (Object.hasOwn(rule, "equals")) {
      assertShape(rule, ["equals"]);
    } else if (Object.hasOwn(rule, "oneOf")) {
      assertShape(rule, ["oneOf"]);
      demand(
        Array.isArray(rule.oneOf) &&
          rule.oneOf.length > 0 &&
          rule.oneOf.length <= 64 &&
          new Set(rule.oneOf.map(attestCanonicalJson)).size === rule.oneOf.length,
        "invalid_term_rules",
      );
    } else {
      assertShape(rule, ["any"]);
      demand(rule.any === true, "invalid_term_rules");
    }
  }
}

/** Validates and clones an `attest.agent-mandate/v1` payload. */
export function parseAgentMandate(value: unknown): AgentMandate {
  attestCanonicalJson(value);
  assertShape(
    value,
    ["schema", "id", "issuer", "subject", "tenant", "delegate", "audience", "actions", "constraints", "issuedAt", "validFrom", "validUntil", "statusRef", "mayDelegate", "maxDelegationDepth"],
    ["parentDigest"],
  );
  demand(value.schema === ATTEST_MANDATE_SCHEMA, "unsupported_mandate_schema");
  for (const k of ["id", "issuer", "subject", "tenant", "statusRef"]) demand(isText(value[k]), "invalid_mandate_field");
  assertAgentKey(value.delegate);
  demand(isHttpsUrl(value.audience) && isStringList(value.actions), "invalid_mandate_scope");
  assertShape(value.constraints, ["resources", "purposes", "terms"], ["money"]);
  demand(isStringList(value.constraints.resources) && isStringList(value.constraints.purposes), "invalid_mandate_scope");
  validateTermRules(value.constraints.terms);
  if (Object.hasOwn(value.constraints, "money")) {
    const m = value.constraints.money;
    assertShape(m, ["currency", "maxPerActionMinor", "maxTotalMinor"]);
    demand(
      typeof m.currency === "string" &&
        /^[A-Z]{3}$/.test(m.currency) &&
        isTime(m.maxPerActionMinor) &&
        isTime(m.maxTotalMinor) &&
        m.maxPerActionMinor <= m.maxTotalMinor,
      "invalid_money_limit",
    );
  }
  demand(
    isTime(value.issuedAt) &&
      isTime(value.validFrom) &&
      isTime(value.validUntil) &&
      value.issuedAt <= value.validFrom &&
      value.validFrom < value.validUntil,
    "invalid_mandate_time",
  );
  demand(
    typeof value.mayDelegate === "boolean" &&
      isTime(value.maxDelegationDepth) &&
      value.maxDelegationDepth <= 8 &&
      (value.mayDelegate ? value.maxDelegationDepth > 0 : value.maxDelegationDepth === 0),
    "invalid_delegation_depth",
  );
  demand(
    !Object.hasOwn(value, "parentDigest") ||
      (typeof value.parentDigest === "string" && DIGEST_RE.test(value.parentDigest)),
    "invalid_parent_digest",
  );
  return structuredClone(value) as unknown as AgentMandate;
}

/** Validates and clones an `attest.agent-approval/v1` payload. */
export function parseTransactionApproval(value: unknown): TransactionApproval {
  attestCanonicalJson(value);
  assertShape(value, [
    "schema", "id", "issuer", "subject", "tenant", "delegate", "audience",
    "mandateDigest", "operationId", "revision", "operationDigest", "issuedAt", "validUntil", "statusRef",
  ]);
  demand(value.schema === ATTEST_APPROVAL_SCHEMA, "unsupported_approval_schema");
  for (const k of ["id", "issuer", "subject", "tenant", "operationId", "statusRef"]) demand(isText(value[k]), "invalid_approval_field");
  assertAgentKey(value.delegate);
  demand(
    isHttpsUrl(value.audience) &&
      typeof value.mandateDigest === "string" && DIGEST_RE.test(value.mandateDigest) &&
      typeof value.operationDigest === "string" && DIGEST_RE.test(value.operationDigest) &&
      isTime(value.revision) && value.revision > 0 &&
      isTime(value.issuedAt) && isTime(value.validUntil) &&
      value.issuedAt < value.validUntil,
    "invalid_approval_binding",
  );
  return structuredClone(value) as unknown as TransactionApproval;
}

/** Payload commitment for a mandate or approval, stable across fresh or malleated signatures. */
export const attestDocumentDigest = (value: AgentMandate | TransactionApproval): Promise<string> =>
  attestSha256Hex(attestCanonicalJson(value.schema === ATTEST_MANDATE_SCHEMA ? parseAgentMandate(value) : parseTransactionApproval(value)));

/** RFC 7638 thumbprint for an EC P-256 JWK. */
export async function attestKeyThumbprint(key: AttestJwk): Promise<string> {
  demand(key.kty === "EC" && key.crv === "P-256" && typeof key.x === "string" && typeof key.y === "string", "invalid_signing_key");
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(attestCanonicalJson({ crv: key.crv, kty: key.kty, x: key.x, y: key.y })));
  return b64url(new Uint8Array(bytes));
}

async function importP256Key(key: AttestJwk, usage: "sign" | "verify"): Promise<CryptoKey> {
  await attestKeyThumbprint(key);
  demand(usage === "sign" ? typeof key.d === "string" : key.d === undefined, "invalid_signing_key");
  try {
    return await crypto.subtle.importKey("jwk", key as never, { name: "ECDSA", namedCurve: "P-256" }, false, [usage]);
  } catch {
    throw new AttestMandateError("invalid_signing_key");
  }
}

async function signCanonicalJws(typ: string, payload: unknown, keyId: string, privateKey: AttestJwk): Promise<string> {
  demand(isText(keyId), "invalid_key_id");
  const input = `${b64url(encoder.encode(attestCanonicalJson({ alg: "ES256", kid: keyId, typ })))}.${b64url(encoder.encode(attestCanonicalJson(payload)))}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await importP256Key(privateKey, "sign"), encoder.encode(input));
  return `${input}.${b64url(new Uint8Array(signature))}`;
}

/** Signs an `attest.agent-mandate/v1` or `attest.agent-approval/v1` document as canonical compact ES256 JWS. */
export async function signAttestDocument(value: AgentMandate | TransactionApproval, keyId: string, privateKey: AttestJwk): Promise<string> {
  const document = value.schema === ATTEST_MANDATE_SCHEMA ? parseAgentMandate(value) : parseTransactionApproval(value);
  return signCanonicalJws(document.schema, document, keyId, privateKey);
}

async function parseAndVerifyCanonicalJws(token: string, expectedSchema: string): Promise<{
  header: { alg: "ES256"; kid: string; typ: string };
  payload: unknown;
  signingInput: string;
  signature: Uint8Array<ArrayBuffer>;
  encodedHeader: string;
  encodedPayload: string;
}> {
  demand(typeof token === "string" && token.length <= 100_000, "invalid_jws");
  const parts = token.split(".");
  demand(parts.length === 3, "invalid_jws");
  const [h, p, s] = parts as [string, string, string];
  const decodePart = (part: string): unknown => {
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(unb64url(part)));
    } catch {
      throw new AttestMandateError("invalid_jws");
    }
  };
  const header = decodePart(h);
  assertShape(header, ["alg", "kid", "typ"]);
  demand(header.alg === "ES256" && header.typ === expectedSchema && isText(header.kid), "unsupported_jws");
  const payload = decodePart(p);
  const signature = unb64url(s);
  demand(signature.length === 64, "invalid_signature");
  return {
    header: { alg: "ES256", kid: header.kid, typ: header.typ as string },
    payload,
    signingInput: `${h}.${p}`,
    signature,
    encodedHeader: h,
    encodedPayload: p,
  };
}

async function verifyDocument(token: string, schema: typeof ATTEST_MANDATE_SCHEMA | typeof ATTEST_APPROVAL_SCHEMA, ports: MandateVerificationPorts): Promise<{
  document: AgentMandate | TransactionApproval;
  digest: string;
  signingThumbprint: string;
  statusExpiresAt: number;
}> {
  const parsed = await parseAndVerifyCanonicalJws(token, schema);
  const document = schema === ATTEST_MANDATE_SCHEMA ? parseAgentMandate(parsed.payload) : parseTransactionApproval(parsed.payload);
  demand(
    b64url(encoder.encode(attestCanonicalJson(parsed.header))) === parsed.encodedHeader &&
      b64url(encoder.encode(attestCanonicalJson(document))) === parsed.encodedPayload,
    "noncanonical_jws",
  );
  const key = await ports.resolveKey(document.issuer, parsed.header.kid);
  demand(key, "issuer_key_unavailable");
  const valid = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    await importP256Key(key, "verify"),
    parsed.signature,
    encoder.encode(parsed.signingInput),
  );
  demand(valid, "invalid_signature");
  const digest = await attestDocumentDigest(document);
  demand(isTime(ports.now()) && isTime(ports.maxStatusAgeMs) && ports.maxStatusAgeMs > 0 && ports.maxStatusAgeMs <= 60_000, "invalid_verification_clock");
  const status = await ports.status(document.statusRef, digest);
  const now = ports.now();
  demand(
    status &&
      status.digest === digest &&
      status.status === "active" &&
      isTime(status.observedAt) &&
      isTime(status.validUntil) &&
      status.observedAt <= now &&
      now < status.validUntil &&
      now - status.observedAt < ports.maxStatusAgeMs,
    "status_unavailable",
  );
  demand(document.issuedAt <= now && now < document.validUntil, "document_expired");
  return {
    document,
    digest,
    signingThumbprint: await attestKeyThumbprint(key),
    statusExpiresAt: Math.min(status.validUntil, status.observedAt + ports.maxStatusAgeMs),
  };
}

const jsonEqual = (a: AttestJson, b: AttestJson): boolean => attestCanonicalJson(a) === attestCanonicalJson(b);

function coversTerm(rule: MandateTermRule, value: AttestJson): boolean {
  return "any" in rule || ("equals" in rule ? jsonEqual(rule.equals, value) : rule.oneOf.some((v) => jsonEqual(v, value)));
}

function narrowsTerm(child: MandateTermRule, parent: MandateTermRule): boolean {
  if ("any" in parent) return true;
  if ("any" in child) return false;
  return ("equals" in child ? [child.equals] : child.oneOf).every((v) => coversTerm(parent, v));
}

function assertAttenuation(parent: AgentMandate, child: AgentMandate): void {
  demand(
    parent.mayDelegate &&
      child.maxDelegationDepth < parent.maxDelegationDepth &&
      child.issuedAt >= parent.issuedAt &&
      child.validFrom >= parent.validFrom &&
      child.validUntil <= parent.validUntil &&
      child.subject === parent.subject &&
      child.tenant === parent.tenant &&
      child.audience === parent.audience,
    "delegation_not_narrowed",
  );
  const subset = (a: string[], b: string[]) => a.every((x) => b.includes(x));
  demand(
    subset(child.actions, parent.actions) &&
      subset(child.constraints.resources, parent.constraints.resources) &&
      subset(child.constraints.purposes, parent.constraints.purposes),
    "delegation_not_narrowed",
  );
  const p = parent.constraints.terms;
  const c = child.constraints.terms;
  demand(
    Object.keys(p).length === Object.keys(c).length &&
      Object.entries(p).every(([k, rule]) => Object.hasOwn(c, k) && narrowsTerm(c[k]!, rule)),
    "delegation_not_narrowed",
  );
  const pm = parent.constraints.money;
  const cm = child.constraints.money;
  demand(
    pm
      ? cm && cm.currency === pm.currency && cm.maxPerActionMinor <= pm.maxPerActionMinor && cm.maxTotalMinor <= pm.maxTotalMinor
      : !cm,
    "delegation_not_narrowed",
  );
}

/** Verifies an ordered root-to-leaf `attest.agent-mandate/v1` delegation chain (1..9 credentials). */
export async function verifyMandateChain(tokens: readonly string[], ports: MandateVerificationPorts): Promise<VerifiedMandateChain> {
  demand(Array.isArray(tokens) && tokens.length > 0 && tokens.length <= 9, "invalid_mandate_chain");
  const mandates: AgentMandate[] = [];
  const digests: string[] = [];
  const leases: number[] = [];
  for (const token of tokens) {
    const verified = await verifyDocument(token, ATTEST_MANDATE_SCHEMA, ports);
    const m = verified.document as AgentMandate;
    demand(m.validFrom <= ports.now() && !digests.includes(verified.digest) && !mandates.some((x) => x.id === m.id), "invalid_mandate_chain");
    if (mandates.length === 0) {
      demand(m.parentDigest === undefined && (await ports.authorizedIssuer(m.issuer, m.subject, "mandate")), "unauthorized_mandate_issuer");
    } else {
      const parent = mandates[mandates.length - 1]!;
      demand(
        m.parentDigest === digests[digests.length - 1] &&
          m.issuer === parent.delegate.clientId &&
          verified.signingThumbprint === parent.delegate.keyThumbprint,
        "invalid_delegation_link",
      );
      assertAttenuation(parent, m);
    }
    mandates.push(m);
    digests.push(verified.digest);
    leases.push(verified.statusExpiresAt);
  }
  const now = ports.now();
  demand(mandates.every((m) => m.validFrom <= now && now < m.validUntil), "document_expired");
  const expiresAt = Math.min(...mandates.map((m) => m.validUntil), ...leases);
  demand(now < expiresAt, "status_unavailable");
  return { mandates, digests, expiresAt };
}

/** Checks a server-resolved operation against every mandate in a verified chain. */
export function assertMandateContext(chain: VerifiedMandateChain, value: MandateOperationContext, now: number): void {
  attestCanonicalJson(value);
  assertShape(value, ["subject", "tenant", "actor", "audience", "action", "resource", "purpose", "terms"], ["money"]);
  assertAgentKey(value.actor);
  for (const k of ["subject", "tenant", "action", "resource", "purpose"]) demand(isText(value[k]), "invalid_operation_context");
  demand(
    isHttpsUrl(value.audience) &&
      isRecord(value.terms) &&
      isTime(now) &&
      chain.mandates.length > 0 &&
      chain.mandates.length === chain.digests.length &&
      now < chain.expiresAt,
    "invalid_operation_context",
  );
  if (value.money) {
    assertShape(value.money, ["currency", "amountMinor"]);
    demand(/^[A-Z]{3}$/.test(value.money.currency) && isTime(value.money.amountMinor), "invalid_operation_money");
  }
  const leaf = chain.mandates[chain.mandates.length - 1]!;
  demand(leaf.delegate.clientId === value.actor.clientId && leaf.delegate.keyThumbprint === value.actor.keyThumbprint, "delegate_mismatch");
  for (const m of chain.mandates) {
    demand(m.validFrom <= now && now < m.validUntil && m.subject === value.subject && m.tenant === value.tenant && m.audience === value.audience, "mandate_binding_mismatch");
    demand(m.actions.includes(value.action) && m.constraints.resources.includes(value.resource) && m.constraints.purposes.includes(value.purpose), "mandate_scope_denied");
    const rules = m.constraints.terms;
    demand(
      Object.keys(rules).length === Object.keys(value.terms).length &&
        Object.entries(value.terms).every(([key, term]) => Object.hasOwn(rules, key) && coversTerm(rules[key]!, term)),
      "mandate_terms_denied",
    );
    if (value.money) {
      const money = m.constraints.money;
      demand(money && value.money.currency === money.currency && value.money.amountMinor <= money.maxPerActionMinor, "mandate_amount_denied");
    }
  }
}

/**
 * Conjunctive OAuth + Attest mandate intersection (`@attest/mandates/oauth`).
 * A mandate can never widen OAuth scopes, swap subjects/tenants/audiences, or bypass expiry.
 */
export function assertOAuthMandateIntersection(
  oauth: VerifiedOAuthContext,
  chain: VerifiedMandateChain,
  operation: MandateOperationContext,
  requiredScopes: readonly string[],
  now: number,
): void {
  demand(isTime(now) && isTime(oauth.expiresAt) && now < oauth.expiresAt, "oauth_token_expired");
  demand(
    oauth.subject === operation.subject &&
      oauth.tenant === operation.tenant &&
      oauth.audience === operation.audience &&
      oauth.clientId === operation.actor.clientId &&
      oauth.keyThumbprint === operation.actor.keyThumbprint,
    "oauth_mandate_binding_mismatch",
  );
  demand(requiredScopes.every((scope) => oauth.scopes.includes(scope)), "oauth_scope_denied");
  assertMandateContext(chain, operation, now);
}

/** Verifies a signed `attest.agent-approval/v1` JWS bound to one exact operation commitment. */
export async function verifyTransactionApproval(
  token: string,
  expected: {
    context: MandateOperationContext;
    mandateDigest: string;
    operationId: string;
    revision: number;
    operationDigest: string;
  },
  ports: MandateVerificationPorts,
): Promise<TransactionApproval> {
  const { document, statusExpiresAt } = await verifyDocument(token, ATTEST_APPROVAL_SCHEMA, ports);
  const a = document as TransactionApproval;
  const c = expected.context;
  demand(await ports.authorizedIssuer(a.issuer, a.subject, "approval"), "unauthorized_approval_issuer");
  demand(
    a.subject === c.subject &&
      a.tenant === c.tenant &&
      a.audience === c.audience &&
      a.delegate.clientId === c.actor.clientId &&
      a.delegate.keyThumbprint === c.actor.keyThumbprint &&
      a.mandateDigest === expected.mandateDigest &&
      a.operationId === expected.operationId &&
      a.revision === expected.revision &&
      a.operationDigest === expected.operationDigest,
    "approval_binding_mismatch",
  );
  demand(ports.now() < Math.min(a.validUntil, statusExpiresAt), "document_expired");
  return a;
}

// ---- attest.verification-result/v1 (GATE-10/GATE-11) -------------------------------------------

function parseStatusEvidence(value: unknown): AttestStatusEvidence {
  assertShape(value, ["source", "observedAt"], ["chainId", "blockNumber", "blockHash"]);
  demand((value.source === "chain" || value.source === "registry") && isTime(value.observedAt), "invalid_status_evidence");
  const chain = value.source === "chain";
  demand(
    chain === Object.hasOwn(value, "chainId") &&
      chain === Object.hasOwn(value, "blockNumber") &&
      chain === Object.hasOwn(value, "blockHash"),
    "invalid_status_evidence",
  );
  if (chain) {
    demand(
      isTime(value.chainId) &&
        (value.chainId as number) > 0 &&
        isTime(value.blockNumber) &&
        typeof value.blockHash === "string" &&
        /^0x[a-f0-9]{64}$/.test(value.blockHash),
      "invalid_status_evidence",
    );
  }
  return {
    source: value.source as AttestStatusEvidence["source"],
    observedAt: value.observedAt,
    ...(chain
      ? { chainId: value.chainId as number, blockNumber: value.blockNumber as number, blockHash: value.blockHash as string }
      : {}),
  };
}

/** Validates an `attest.verification-result/v1` payload. */
export function parseAttestVerificationResult(value: unknown): AttestVerificationResult {
  attestCanonicalJson(value);
  assertShape(
    value,
    ["schema", "id", "issuer", "audience", "requestId", "requestDigest", "subject", "credentialSubject", "requirement", "credentialIssuer", "status", "issuedAt", "expiresAt"],
    ["decisionId"],
  );
  demand(value.schema === ATTEST_VERIFICATION_RESULT_SCHEMA, "unsupported_result_schema");
  demand(
    isText(value.id, 256) &&
      isHttpsUrl(value.issuer) &&
      isHttpsUrl(value.audience) &&
      isText(value.requestId, 256) &&
      typeof value.requestDigest === "string" && DIGEST_RE.test(value.requestDigest) &&
      isText(value.credentialIssuer, 256),
    "invalid_result_binding",
  );
  demand(!Object.hasOwn(value, "decisionId") || isText(value.decisionId, 256), "invalid_result_binding");
  assertShape(value.subject, ["issuer", "subject"]);
  demand(isHttpsUrl(value.subject.issuer) && isText(value.subject.subject, 512), "invalid_result_binding");
  demand(isText(value.credentialSubject, 512), "invalid_result_binding");
  assertShape(value.requirement, ["id", "digest"]);
  demand(isText(value.requirement.id, 256) && typeof value.requirement.digest === "string" && DIGEST_RE.test(value.requirement.digest), "invalid_result_binding");
  const status = parseStatusEvidence(value.status);
  demand(
    isTime(value.issuedAt) &&
      isTime(value.expiresAt) &&
      value.issuedAt < value.expiresAt &&
      value.expiresAt - value.issuedAt <= MAX_VERIFICATION_RESULT_TTL_MS &&
      status.observedAt <= value.issuedAt,
    "invalid_result_time",
  );
  return {
    schema: ATTEST_VERIFICATION_RESULT_SCHEMA,
    id: value.id,
    issuer: value.issuer,
    audience: value.audience,
    requestId: value.requestId,
    requestDigest: value.requestDigest,
    ...(Object.hasOwn(value, "decisionId") ? { decisionId: value.decisionId as string } : {}),
    subject: { issuer: value.subject.issuer as string, subject: value.subject.subject as string },
    credentialSubject: value.credentialSubject,
    requirement: { id: value.requirement.id as string, digest: value.requirement.digest as string },
    credentialIssuer: value.credentialIssuer,
    status,
    issuedAt: value.issuedAt,
    expiresAt: value.expiresAt,
  };
}

/** Signs an `attest.verification-result/v1` document as canonical compact ES256 JWS. */
export async function signAttestVerificationResult(
  result: AttestVerificationResult,
  kid: string,
  privateKey: AttestJwk,
): Promise<string> {
  return signCanonicalJws(ATTEST_VERIFICATION_RESULT_SCHEMA, parseAttestVerificationResult(result), kid, privateKey);
}

/** Verifies an `attest.verification-result/v1` JWS against an enforcement point's exact pending challenge. */
export async function verifyAttestVerificationResult(
  token: string,
  options: AttestResultVerificationOptions,
): Promise<AttestVerificationResult> {
  const parsed = await parseAndVerifyCanonicalJws(token, ATTEST_VERIFICATION_RESULT_SCHEMA);
  const result = parseAttestVerificationResult(parsed.payload);
  demand(
    b64url(encoder.encode(attestCanonicalJson(parsed.header))) === parsed.encodedHeader &&
      b64url(encoder.encode(attestCanonicalJson(result))) === parsed.encodedPayload,
    "noncanonical_jws",
  );
  const key = await options.resolveKey(result.issuer, parsed.header.kid);
  demand(key, "verifier_key_unavailable");
  const valid = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    await importP256Key(key, "verify"),
    parsed.signature,
    encoder.encode(parsed.signingInput),
  );
  demand(valid, "invalid_signature");
  demand(await options.trustedVerifier(result.issuer, result.requirement.id), "untrusted_verifier");
  demand(result.audience === options.audience, "result_audience_mismatch");
  demand(isTime(options.now) && result.issuedAt <= options.now, "result_not_yet_valid");
  demand(options.now < result.expiresAt, "result_expired");
  const e = options.expected;
  demand(
    result.requestDigest === e.requestDigest &&
      result.subject.issuer === e.subject.issuer &&
      result.subject.subject === e.subject.subject &&
      result.credentialSubject === e.credentialSubject &&
      result.requirement.id === e.requirement.id &&
      result.requirement.digest === e.requirement.digest &&
      result.decisionId === e.decisionId,
    "result_binding_mismatch",
  );
  return result;
}
