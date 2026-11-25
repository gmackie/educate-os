import type { AcademicStore } from "@educateos/academics";
import { checkDirectoryIntegrity, EducateOsError, type PrincipalId, type VerifiedIdentity } from "@educateos/contracts";
import type { DistrictSqlStorage } from "@educateos/district-app/durable-stores";
import { createLogger } from "@gadgets/observability/logger";
import { createDirectoryPrincipalResolver } from "@educateos/identity";
import { createBrowserAuth } from "./browser-auth.ts";
import type { BrowserAuthBinding } from "./browser-auth-http.ts";
import { districtBrowserSessions } from "./district-browser-sessions.ts";

/** Installer bindings belonging exclusively to this district's browser client. */
export interface DistrictBrowserOptions {
  origin: string;
  clientId: string;
  clientSecret: string;
  auth: BrowserAuthBinding;
  access: { resolveAccess(input: { subject: string }): Promise<{ allowed: boolean }> };
  provision: { provision(input: { externalId: string; email: string }): Promise<{ sub: string } | { error: string }> };
}

const logger = createLogger({ component: "educateos.district.browser-admission" });

export interface BrowserAdmission { principalId: PrincipalId; email: string }

/** Provision only deployment-named, existing people. A completed admission never reinstates a removed link. */
export async function admitDistrictBrowserPeople(options: DistrictBrowserOptions, directory: AcademicStore,
  storage: DistrictSqlStorage, admissions: readonly BrowserAdmission[]): Promise<void> {
  const issuer = options.origin + "/api/auth";
  const sql = storage.sql;
  sql.exec("CREATE TABLE IF NOT EXISTS educateos_browser_admissions (issuer TEXT, principal TEXT, PRIMARY KEY(issuer,principal))");
  for (const { principalId, email } of admissions) {
    const completed = () => sql.exec("SELECT 1 FROM educateos_browser_admissions WHERE issuer=? AND principal=?", issuer, principalId).toArray().length > 0;
    if (completed()) continue;
    const eligible = (p: { id: string; status: string; kind: string }) => p.id === principalId && p.status === "active" && p.kind !== "service";
    if (!(await directory.load()).snapshot.principals.some(eligible)) throw new Error("Browser admission needs an active district person");
    const provision = await options.provision.provision({ externalId: principalId, email });
    if (!("sub" in provision) || typeof provision.sub !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(provision.sub)) throw new Error("Browser admission was refused");
    if (completed()) continue;
    const { snapshot, version } = await directory.load();
    const principal = snapshot.principals.find(eligible);
    if (!principal || !snapshot.district.trustedIssuers.includes(issuer)) throw new Error("Browser admission is no longer eligible");
    const existing = principal.externalIdentities.filter(link => link.issuer === issuer);
    if (existing.some(link => link.subject !== provision.sub)) throw new Error("Browser admission conflicts with a district identity");
    if (!existing.length) {
      const link = { districtId: snapshot.district.id, issuer, subject: provision.sub };
      const next = { ...snapshot, principals: snapshot.principals.map(p => p.id !== principalId ? p :
        { ...p, externalIdentities: [...p.externalIdentities, link] }) };
      if (checkDirectoryIntegrity(next).length) throw new Error("Browser admission would invalidate the directory");
      await directory.commit(next, version);
    }
    sql.exec("INSERT OR IGNORE INTO educateos_browser_admissions VALUES (?,?)", issuer, principalId);
  }
}

/** Compose the private OIDC client and the district's local authorization. */
export function districtBrowser(options: DistrictBrowserOptions, directory: AcademicStore, storage: DistrictSqlStorage,
  admissions: readonly BrowserAdmission[]) {
  const sessions = districtBrowserSessions(storage, {
    origin: options.origin, clientId: options.clientId,
    async principalFor(identity: VerifiedIdentity) {
      const resolver = createDirectoryPrincipalResolver((await directory.load()).snapshot);
      try { return (await resolver.resolve(identity)).principalId; }
      catch (error) {
        if (error instanceof EducateOsError && error.code === "unauthenticated") return null;
        throw error;
      }
    },
    allowed: async subject => (await options.access.resolveAccess({ subject })).allowed === true,
  });
  return {
    verify: sessions.verify,
    fetch: createBrowserAuth({ ...options, binding: options.auth, sessions }),
    // Each approved directory record can be retried independently of public sign-in.
    async admit() {
      for (const admission of admissions) {
        try { await admitDistrictBrowserPeople(options, directory, storage, [admission]); }
        catch { logger.warn("Could not admit a configured district browser identity", { event: "district.browser-admission.failed" }); }
      }
    },
  };
}
