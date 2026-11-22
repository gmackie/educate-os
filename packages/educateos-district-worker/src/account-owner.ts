// Single-use tickets naming the owner of a new connector account (the Workshop kernel's
// `PrincipalResolver.issueAccountOwnerTicket`). The Workshop backend, which alone holds the
// principal resolver, asks for one for the principal a person signed in as, and hands it to the
// connector's `createAccount`; the connector redeems it here, through its own district binding, to
// learn whom the account acts as. So the School account a person gets by default is bound to the
// principal the district resolved from their own sign-in, and nothing in between can name another.
//
// A ticket is 32 random bytes. Only its SHA-256 is stored, with its audience (the connector's vendor
// ID) and expiry, so storage holds nothing a caller could redeem. Redeeming deletes it first.

import type { DistrictSqlStorage } from "@educateos/district-app/durable-stores";

/** How long a ticket can be redeemed for. The Workshop redeems it within one provisioning call. */
export const ACCOUNT_OWNER_TICKET_TTL_MS = 2 * 60 * 1000;

const TABLE = "educateos_account_owner_tickets";
const PREFIX = "eaot_";
const TICKET = /^eaot_[A-Za-z0-9_-]{43}$/;

/**
 * What the Workshop's principal resolver answers for a ticket (the kernel's `AccountOwnerTicket`,
 * matched by hand: ADR-0002).
 */
export type AccountOwnerTicket = { outcome: "issued"; ticket: string } | { outcome: "refused" };

/** The district's account owner tickets. */
export interface AccountOwnerTickets {
  /** Issues a ticket naming `principalId` as the owner of one new account of connector `audience`. */
  issue(principalId: string, audience: string): Promise<string>;
  /**
   * The principal `ticket` names, if it is a live ticket for `audience`, and `null` otherwise.
   * A ticket is consumed by its first redemption, whatever the outcome.
   */
  redeem(ticket: unknown, audience: string): Promise<string | null>;
}

async function digest(ticket: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ticket));
  return new Uint8Array(hash).toHex();
}

/** Account owner tickets kept in the district's own storage. */
export function accountOwnerTickets(storage: DistrictSqlStorage, now: () => number = Date.now): AccountOwnerTickets {
  let ready = false;
  const tx = <T,>(fn: (sql: DistrictSqlStorage["sql"]) => T): T => storage.transactionSync(() => {
    if (!ready) {
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (hash TEXT PRIMARY KEY, principal_id TEXT NOT NULL, audience TEXT NOT NULL, expires_at INTEGER NOT NULL)`);
      ready = true;
    }
    return fn(storage.sql);
  });
  return {
    async issue(principalId, audience) {
      const ticket = PREFIX + crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: "base64url", omitPadding: true });
      const hash = await digest(ticket);
      tx((sql) => {
        // Tickets nobody redeemed go with the next issue, so the table holds only live ones.
        sql.exec(`DELETE FROM ${TABLE} WHERE expires_at <= ?`, now());
        sql.exec(`INSERT INTO ${TABLE} (hash, principal_id, audience, expires_at) VALUES (?, ?, ?, ?)`,
          hash, principalId, audience, now() + ACCOUNT_OWNER_TICKET_TTL_MS);
      });
      return ticket;
    },
    async redeem(ticket, audience) {
      if (typeof ticket !== "string" || !TICKET.test(ticket)) return null;
      const hash = await digest(ticket);
      const row = tx((sql) => {
        const [found] = sql.exec(`SELECT principal_id, audience, expires_at FROM ${TABLE} WHERE hash = ?`, hash).toArray();
        if (found !== undefined) sql.exec(`DELETE FROM ${TABLE} WHERE hash = ?`, hash);
        return found;
      });
      if (row === undefined || row.audience !== audience || Number(row.expires_at) <= now()) return null;
      return String(row.principal_id);
    },
  };
}
