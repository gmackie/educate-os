// Live Attest agent mandate revocations (ADR-0017). A revocation names a mandate by its payload
// digest (`attestDocumentDigest`, lowercase SHA-256 hex over the canonical payload) and records who
// ended it and when, nothing more: the district never keeps a mandate's contents. The district's
// `AttestMandateGate` reads this list on every `/mcp` call carrying a chain, so a revocation takes
// effect on the very next call. A revocation is final: nothing un-revokes a digest.
import { z } from "zod";
import { PrincipalId, UtcTimestamp } from "@educateos/contracts";

/** A mandate payload digest: lowercase SHA-256 hex. */
export const AgentMandateDigest = z.string().regex(/^[a-f0-9]{64}$/, "expected a lowercase SHA-256 hex digest");

/** The longest compact mandate JWS a revocation request may carry. */
export const MAX_AGENT_MANDATE_JWS_LENGTH = 100_000;

/** A compact `attest.agent-mandate/v1` JWS, as an MCP client sent it in `_meta["attest.mandates"]`. */
export const AgentMandateJws = z.string().min(1).max(MAX_AGENT_MANDATE_JWS_LENGTH).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, "expected a compact JWS");

/**
 * One revoked mandate. `via` says what the revoker showed: `subject` (the mandate itself, naming
 * them as its subject) or `admin` (a district admin's authority, by digest or by mandate).
 */
export const AgentMandateRevocation = z.strictObject({
  /** The revoked mandate's payload digest. */
  digest: AgentMandateDigest,
  /** Who revoked it. */
  revokedBy: PrincipalId,
  /** When it was revoked. */
  revokedAt: UtcTimestamp,
  /** On what authority. */
  via: z.enum(["subject", "admin"]),
});
/** A mandate revocation. */
export type AgentMandateRevocation = z.infer<typeof AgentMandateRevocation>;

/** Where a district's mandate revocations live. Rows are never deleted or changed once written. */
export interface AgentMandateRevocationStore {
  /** The revocation of one digest, if any. One indexed lookup: it runs on every mandated call. */
  get(digest: string): Promise<AgentMandateRevocation | undefined>;
  /** Records a revocation unless the digest is already revoked; returns whichever is stored. */
  revoke(record: AgentMandateRevocation): Promise<AgentMandateRevocation>;
  /** Every revocation, oldest first. */
  list(): Promise<AgentMandateRevocation[]>;
}

/** In-memory {@link AgentMandateRevocationStore} for tests and the local harness. */
export class InMemoryAgentMandateRevocationStore implements AgentMandateRevocationStore {
  readonly #records = new Map<string, AgentMandateRevocation>();

  async get(digest: string): Promise<AgentMandateRevocation | undefined> {
    const found = this.#records.get(digest);
    return found === undefined ? undefined : structuredClone(found);
  }

  async revoke(record: AgentMandateRevocation): Promise<AgentMandateRevocation> {
    const parsed = AgentMandateRevocation.parse(record);
    const existing = this.#records.get(parsed.digest);
    if (existing !== undefined) return structuredClone(existing);
    this.#records.set(parsed.digest, parsed);
    return structuredClone(parsed);
  }

  async list(): Promise<AgentMandateRevocation[]> {
    return [...this.#records.values()].map((r) => structuredClone(r));
  }
}
