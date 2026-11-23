// The district's Comprehensive Learner Record issuer (ADR-0009, ADR-0017), when it configures one:
// `DISTRICT_CONFIG.clr` names the origin it issues from, and the `CLR_SIGNING_KEY` secret holds its
// active Ed25519 key (K1 custody); `CLR_RETIRED_KEYS` keeps the keys it rotated away from published.
//
// It serves the public verification documents on the district's own origin (ADR-0014), with no
// sign-in, so a deployment exempts these paths from Access:
//
// - `/.well-known/did.json`: the `did:web` document, every key under the issuer profile's id;
// - `/credentials/issuer`: the issuer profile;
// - `/credentials/jwks.json`: the JWK Set. Not `/.well-known/jwks.json`, which the built-in MCP
//   OAuth server already serves with its own token keys;
// - `/credentials/status/1`: the signed Bitstring Status List credential every CLR names.
//
// The status list lives in the district's own storage: one row per issued credential, its index
// chosen at random, and whether it is revoked. Nothing about the learner is stored with it.
import { EducateOsError } from "@educateos/contracts";
import type { DistrictClr } from "@educateos/district-app";
import type { DistrictSqlStorage } from "@educateos/district-app/durable-stores";
import {
  allocateRandomStatusIndex,
  BITSTRING_MIN_ENTRIES,
  DistrictClrIssuer,
  importClrSigningKey,
  parseClrRetiredKeys,
  type ClrJwk,
  type ClrPublicKey,
  type ClrSigningKey,
  type ClrStatusList,
} from "@educateos/portability";
import type { DistrictWorkerConfig } from "./config.ts";

/** The public paths a district with an issuer serves. */
export const CLR_PUBLIC_PATHS = {
  did: "/.well-known/did.json",
  issuer: "/credentials/issuer",
  jwks: "/credentials/jwks.json",
  status: "/credentials/status/1",
} as const;

/** Every public CLR path, for the Worker's router. */
export const CLR_PATHS: readonly string[] = Object.values(CLR_PUBLIC_PATHS);

const TABLE = "educateos_clr_status";

/** The district's status list in its Durable Object's storage. */
export class DurableObjectClrStatusList implements ClrStatusList {
  readonly listUrl: string;
  readonly #storage: DistrictSqlStorage;
  readonly #now: () => number;
  #ready = false;

  constructor(storage: DistrictSqlStorage, listUrl: string, now: () => number = Date.now) {
    this.#storage = storage;
    this.listUrl = listUrl;
    this.#now = now;
  }

  #tx<T>(fn: (sql: DistrictSqlStorage["sql"]) => T): T {
    return this.#storage.transactionSync(() => {
      if (!this.#ready) {
        this.#storage.sql.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (status_index INTEGER PRIMARY KEY, credential_id TEXT NOT NULL UNIQUE, issued_at INTEGER NOT NULL, revoked_at INTEGER)`);
        this.#ready = true;
      }
      return fn(this.#storage.sql);
    });
  }

  async allocate(credentialId: string): Promise<number> {
    return this.#tx((sql) => {
      const [count] = sql.exec(`SELECT COUNT(*) AS n FROM ${TABLE}`).toArray();
      const used = (index: number) => sql.exec(`SELECT 1 FROM ${TABLE} WHERE status_index = ?`, index).toArray().length > 0;
      const index = allocateRandomStatusIndex(BITSTRING_MIN_ENTRIES, used, Number(count?.n ?? 0));
      sql.exec(`INSERT INTO ${TABLE} (status_index, credential_id, issued_at) VALUES (?, ?, ?)`, index, credentialId, this.#now());
      return index;
    });
  }

  /** Sets the bit of `credentialId`; `not-found` for a credential this list never allocated. */
  async revoke(credentialId: string): Promise<{ alreadyRevoked: boolean }> {
    return this.#tx((sql) => {
      const [row] = sql.exec(`SELECT revoked_at FROM ${TABLE} WHERE credential_id = ?`, credentialId).toArray();
      if (row === undefined) throw new EducateOsError("not-found", "The district issued no credential with that ID.");
      if (row.revoked_at !== null) return { alreadyRevoked: true };
      sql.exec(`UPDATE ${TABLE} SET revoked_at = ? WHERE credential_id = ?`, this.#now(), credentialId);
      return { alreadyRevoked: false };
    });
  }

  /** The indices of every revoked credential. */
  async revokedIndices(): Promise<number[]> {
    return this.#tx((sql) => sql.exec(`SELECT status_index FROM ${TABLE} WHERE revoked_at IS NOT NULL`).toArray().map((r) => Number(r.status_index)));
  }
}

/** What the district Worker reads to configure its issuer. */
export interface DistrictClrSettings {
  /** `DISTRICT_CONFIG.clr`. */
  config: DistrictWorkerConfig["clr"];
  /** The district's name as its directory has it, for the issuer profile unless the config names one. */
  districtName: string;
  /** `CLR_SIGNING_KEY`, the active private Ed25519 JWK with its `kid`. */
  signingKey: string | undefined;
  /** `CLR_RETIRED_KEYS`, the public JWKs of rotated keys. */
  retiredKeys: string | undefined;
}

/** The district's issuer: issuance for the application, and the public documents for the Worker. */
export interface DistrictClrService extends DistrictClr {
  /** Answers a public CLR path, or `undefined` for any other path. */
  serve(request: Request): Promise<Response | undefined>;
}

/**
 * Parses `CLR_SIGNING_KEY`. A malformed key fails the district's start, so a misconfigured key is
 * never mistaken for none. The error never quotes the value.
 */
async function readSigningKey(text: string): Promise<ClrSigningKey> {
  let jwk: unknown;
  try {
    jwk = JSON.parse(text);
  } catch {
    throw new Error("CLR_SIGNING_KEY is not JSON");
  }
  if (typeof jwk !== "object" || jwk === null || Array.isArray(jwk)) throw new Error("CLR_SIGNING_KEY is not a JWK");
  try {
    return await importClrSigningKey(jwk as ClrJwk);
  } catch {
    throw new Error("CLR_SIGNING_KEY is not a private Ed25519 JWK with a kid");
  }
}

/**
 * The district's CLR issuer, or `undefined` when it has none: no `DISTRICT_CONFIG.clr`, or no
 * `CLR_SIGNING_KEY` secret. Either way the application then refuses CLRs with `unavailable` and
 * the public paths answer 404. A malformed key or retired-key list fails the start.
 */
export async function startDistrictClr(storage: DistrictSqlStorage, settings: DistrictClrSettings): Promise<DistrictClrService | undefined> {
  if (settings.config === undefined || settings.signingKey === undefined || settings.signingKey === "") return undefined;
  const { origin } = settings.config;
  const activeKey = await readSigningKey(settings.signingKey);
  let retiredKeys: ClrPublicKey[];
  try {
    retiredKeys = parseClrRetiredKeys(settings.retiredKeys);
  } catch {
    throw new Error("CLR_RETIRED_KEYS is not a list of public Ed25519 JWKs with kids");
  }
  const statusList = new DurableObjectClrStatusList(storage, `${origin}${CLR_PUBLIC_PATHS.status}`);
  const issuerFor = (resolveSubject: ConstructorParameters<typeof DistrictClrIssuer>[0]["resolveSubject"]) => new DistrictClrIssuer({
    districtOrigin: origin,
    districtName: settings.config!.issuerName ?? settings.districtName,
    activeKey,
    retiredKeys,
    statusList,
    resolveSubject,
  });
  // The public documents need no learner, so their issuer resolves none.
  const publisher = issuerFor(async () => {
    throw new EducateOsError("forbidden", "The publishing issuer issues nothing.");
  });
  const json = (body: unknown, type = "application/json") =>
    new Response(JSON.stringify(body), { headers: { "content-type": type, "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } });
  return {
    issuer: issuerFor,
    revoke: (credentialId) => statusList.revoke(credentialId),
    ...(settings.config.selfService === undefined ? {} : { selfService: settings.config.selfService }),
    async serve(request) {
      const { pathname } = new URL(request.url);
      if (!CLR_PATHS.includes(pathname)) return undefined;
      if (request.method !== "GET" && request.method !== "HEAD") {
        await request.body?.cancel();
        return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
      }
      switch (pathname) {
        case CLR_PUBLIC_PATHS.did: return json(publisher.didDocument(), "application/did+json");
        case CLR_PUBLIC_PATHS.issuer: return json(publisher.issuerProfile(), "application/ld+json");
        case CLR_PUBLIC_PATHS.jwks: return json(publisher.jwksDocument(), "application/jwk-set+json");
        default: {
          // Signed on each read, so a revocation shows within the cache lifetime.
          const credential = await publisher.statusListCredential(await statusList.revokedIndices());
          return new Response(credential, { headers: { "content-type": "application/vc+jwt", "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } });
        }
      }
    },
  };
}
