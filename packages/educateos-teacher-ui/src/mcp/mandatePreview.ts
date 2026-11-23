// Reading an Attest agent mandate (`attest.agent-mandate/v1`, ADR-0017) so a teacher can see what
// they are about to revoke. This only decodes the payload for display: it does not check the
// signature, and decides nothing. The district verifies the mandate, and that its subject is the
// teacher, when it is sent to be revoked.

/** What a teacher is shown of a mandate before revoking it. */
export interface MandatePreview {
  /** The principal it was issued for; the district refuses a revocation by anyone else. */
  subject: string;
  issuer: string;
  /** The agent it delegates to, by its OAuth client ID. */
  delegate: string;
  /** What it lets the agent do. */
  actions: string[];
  /** Where it lets the agent do it. */
  resources: string[];
  purposes: string[];
  /** When it stops being valid. */
  validUntil: Date;
}

/** Why a pasted value could not be read as a mandate. */
export type MandatePreviewProblem = "not-jws" | "not-mandate";

const COMPACT_JWS = /^[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$/;

const base64UrlJson = (segment: string): unknown => {
  const base64 = segment.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(segment.length / 4) * 4, "=");
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
};

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((v) => typeof v === "string") ? value : undefined;

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/**
 * Reads the payload of a compact mandate JWS, without verifying it, or says why it can't. Surrounding
 * whitespace (a stray newline from pasting) is ignored.
 */
export const previewMandate = (jws: string): { ok: true; mandate: MandatePreview } | { ok: false; problem: MandatePreviewProblem } => {
  const payloadSegment = COMPACT_JWS.exec(jws.trim())?.[1];
  if (payloadSegment === undefined) return { ok: false, problem: "not-jws" };
  let payload: Record<string, unknown> | undefined;
  try {
    payload = record(base64UrlJson(payloadSegment));
  } catch {
    return { ok: false, problem: "not-jws" };
  }
  const delegate = record(payload?.delegate);
  const constraints = record(payload?.constraints);
  const actions = strings(payload?.actions);
  const resources = strings(constraints?.resources);
  const purposes = strings(constraints?.purposes);
  if (
    payload?.schema !== "attest.agent-mandate/v1" ||
    typeof payload.subject !== "string" ||
    typeof payload.issuer !== "string" ||
    typeof delegate?.clientId !== "string" ||
    actions === undefined || resources === undefined || purposes === undefined ||
    !Number.isSafeInteger(payload.validUntil)
  ) {
    return { ok: false, problem: "not-mandate" };
  }
  return {
    ok: true,
    mandate: {
      subject: payload.subject,
      issuer: payload.issuer,
      delegate: delegate.clientId,
      actions,
      resources,
      purposes,
      // Attest times are Unix milliseconds.
      validUntil: new Date(payload.validUntil as number),
    },
  };
};
