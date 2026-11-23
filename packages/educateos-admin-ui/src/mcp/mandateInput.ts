// Reads what an administrator pasted to name an Attest agent mandate (ADR-0017): its payload digest,
// or the compact JWS itself. A JWS is decoded here only to show the administrator what they are about
// to revoke; its signature is not checked, because the district works out the digest and decides.

/** The fields of a mandate's payload worth showing before it is revoked. */
export interface MandatePreview {
  issuer: string;
  subject: string;
  tenant: string;
  delegate: string;
  actions: string[];
  resources: string[];
  purposes: string[];
  /** When it stops being valid, in Unix milliseconds, as `validUntil` carries it. */
  validUntil: number;
}

/** What the pasted text names, or why it names nothing. */
export type MandateInput =
  | { kind: "empty" }
  | { kind: "digest"; digest: string }
  | { kind: "jws"; jws: string; preview: MandatePreview }
  | { kind: "invalid"; message: string };

const DIGEST = /^[a-f0-9]{64}$/;
const JWS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_JWS_LENGTH = 100_000;

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);

const decodePayload = (jws: string): unknown => {
  const encoded = jws.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/");
  const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
};

const previewOf = (payload: unknown): MandatePreview | undefined => {
  if (typeof payload !== "object" || payload === null) return undefined;
  const p = payload as Record<string, unknown>;
  const delegate = p.delegate as Record<string, unknown> | undefined;
  const constraints = p.constraints as Record<string, unknown> | undefined;
  if (p.schema !== "attest.agent-mandate/v1") return undefined;
  if (!isText(p.issuer) || !isText(p.subject) || !isText(p.tenant) || !isText(delegate?.clientId)) return undefined;
  if (!isTextList(p.actions) || !isTextList(constraints?.resources) || !isTextList(constraints?.purposes)) return undefined;
  if (typeof p.validUntil !== "number" || !Number.isFinite(p.validUntil)) return undefined;
  return {
    issuer: p.issuer,
    subject: p.subject,
    tenant: p.tenant,
    delegate: delegate.clientId,
    actions: p.actions,
    resources: constraints.resources,
    purposes: constraints.purposes,
    validUntil: p.validUntil,
  };
};

/** Reads pasted text as a mandate digest or a mandate JWS. */
export const readMandateInput = (raw: string): MandateInput => {
  const text = raw.trim();
  if (text === "") return { kind: "empty" };
  if (DIGEST.test(text)) return { kind: "digest", digest: text };
  if (/^[A-Fa-f0-9]{64}$/.test(text)) return { kind: "digest", digest: text.toLowerCase() };
  if (/^[A-Fa-f0-9]+$/.test(text)) return { kind: "invalid", message: "A mandate digest is 64 hexadecimal characters (a SHA-256)." };
  if (text.length > MAX_JWS_LENGTH || !JWS.test(text)) {
    return { kind: "invalid", message: "Paste a 64-character mandate digest, or the mandate itself as a compact JWS (three dot-separated parts)." };
  }
  let preview: MandatePreview | undefined;
  try {
    preview = previewOf(decodePayload(text));
  } catch {
    preview = undefined;
  }
  return preview === undefined
    ? { kind: "invalid", message: "That JWS is not an Attest agent mandate (attest.agent-mandate/v1)." }
    : { kind: "jws", jws: text, preview };
};
