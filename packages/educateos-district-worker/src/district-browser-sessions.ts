import type { VerifiedIdentity } from "@educateos/contracts";
import type { RequestVerifier } from "@educateos/district-app";
import type { DistrictSqlStorage } from "@educateos/district-app/durable-stores";
import { BROWSER_SESSION_SECONDS, browserSessionToken, type BrowserSessions } from "./browser-auth.ts";

interface Options {
  origin: string;
  clientId: string;
  principalFor(identity: VerifiedIdentity): Promise<string | null>;
  allowed(subject: string): Promise<boolean>;
  now?: () => number;
}

async function digest(value: string): Promise<string> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).toHex();
}

/** Opaque district sessions. Re-resolve the current app grant and the original district principal on every use. */
export function districtBrowserSessions(storage: DistrictSqlStorage, options: Options): BrowserSessions & { verify: RequestVerifier } {
  const issuer = options.origin + "/api/auth";
  const client = options.clientId;
  const sql = storage.sql;
  const now = () => Math.floor((options.now ?? Date.now)() / 1000);
  sql.exec(`CREATE TABLE IF NOT EXISTS educateos_browser_sessions (
    hash TEXT PRIMARY KEY, issuer TEXT NOT NULL, client TEXT NOT NULL, sub TEXT NOT NULL,
    principal TEXT NOT NULL, sid TEXT NOT NULL, issued INTEGER NOT NULL, expires INTEGER NOT NULL)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS educateos_browser_logouts (
    issuer TEXT NOT NULL, client TEXT NOT NULL, sub TEXT NOT NULL, sid TEXT NOT NULL,
    cutoff INTEGER NOT NULL, PRIMARY KEY(issuer,client,sub,sid))`);
  const live = (hash: string) => sql.exec("SELECT sub, principal FROM educateos_browser_sessions WHERE hash=? AND issuer=? AND client=? AND expires>?",
    hash, issuer, client, now()).toArray()[0];
  return {
    async issue(proof) {
      if (proof.issuer !== issuer || proof.clientId !== client) return null;
      const identity: VerifiedIdentity = { issuer, subject: proof.subject, credential: "person" };
      const principal = await options.principalFor(identity);
      if (!principal || !await options.allowed(proof.subject)) return null;
      const token = crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: "base64url", omitPadding: true });
      const hash = await digest(token);
      return storage.transactionSync(() => {
        sql.exec("DELETE FROM educateos_browser_sessions WHERE expires<=?", now());
        // No still-valid OIDC callback can use a proof older than a whole district session.
        sql.exec("DELETE FROM educateos_browser_logouts WHERE cutoff<?", now() - BROWSER_SESSION_SECONDS);
        const revoked = sql.exec(`SELECT 1 FROM educateos_browser_logouts WHERE issuer=? AND client=? AND sub=?
          AND (sid=? OR (sid='' AND cutoff>=?)) LIMIT 1`, issuer, client, proof.subject, proof.sid, proof.issuedAt).toArray();
        if (revoked.length) return null;
        sql.exec("INSERT INTO educateos_browser_sessions VALUES(?,?,?,?,?,?,?,?)", hash, issuer, client,
          proof.subject, principal, proof.sid, proof.issuedAt, now() + BROWSER_SESSION_SECONDS);
        return token;
      });
    },
    async verify(request) {
      if (new URL(request.url).origin !== options.origin) return undefined;
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && request.headers.get("origin") !== options.origin) return undefined;
      const token = browserSessionToken(request);
      if (!token) return undefined;
      const hash = await digest(token);
      const row = live(hash);
      if (typeof row?.sub !== "string") return undefined;
      const identity: VerifiedIdentity = { issuer, subject: row.sub, credential: "person" };
      if (!await options.allowed(row.sub)) return undefined;
      if (await options.principalFor(identity) !== row.principal) return undefined;
      // Logout can arrive while the remote grant check yields.
      return live(hash) ? identity : undefined;
    },
    async revoke(token) {
      sql.exec("DELETE FROM educateos_browser_sessions WHERE hash=?", await digest(token));
    },
    async backchannel(event) {
      if (event.issuer !== issuer || event.clientId !== client) throw new Error("Unexpected browser logout recipient");
      storage.transactionSync(() => {
        // The maximum cutoff makes redelivery and out-of-order events idempotent.
        sql.exec(`INSERT INTO educateos_browser_logouts VALUES (?,?,?,?,?) ON CONFLICT(issuer,client,sub,sid)
          DO UPDATE SET cutoff=MAX(cutoff,excluded.cutoff)`, issuer, client, event.subject, event.sid ?? "", event.eventTime);
        sql.exec(`DELETE FROM educateos_browser_sessions WHERE issuer=? AND client=? AND sub=?
          AND (sid=? OR (?='' AND issued<=?))`, issuer, client, event.subject, event.sid ?? "", event.sid ?? "", event.eventTime);
      });
    },
  };
}
