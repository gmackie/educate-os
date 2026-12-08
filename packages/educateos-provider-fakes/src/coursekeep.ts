// An in-memory fake of CourseKeep's entrypoint (ADR-0018 amendment 3): `forDistrict(grant)` answers the
// record read queries over records the test supplies, only after verifying the district grant as
// CourseKeep must (docs/educateos/product-contracts/identity.md, "District grants"). It imports no
// EducateOS package, so the records are any object with the query methods.
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify, type JSONWebKeySet, type JWTPayload } from "jose";

/** The JWS `typ` of a district grant. */
const GRANT_TYPE = "district-grant+jwt";
/** The scope a district grant must carry. */
const GRANT_SCOPE = "lms:records.read";
/** The longest a grant may live, `exp - iat`, in seconds. */
const MAX_LIFETIME_SECONDS = 300;
/** The clock skew allowed on `exp` and `iat`, in seconds. */
const CLOCK_SKEW_SECONDS = 30;

/** The record queries a district grant opens, and nothing else. */
export const COURSEKEEP_RECORD_QUERIES = [
  "studentSubmissions", "studentGradeVersions", "officialGradeVersion", "counts",
  "assignmentOffering", "submissionOwner", "assignmentsIn", "courseOutline", "discussionBoards",
  "exportAssessment", "exportOffering",
] as const;

/** One of {@link COURSEKEEP_RECORD_QUERIES}. */
export type CourseKeepRecordQuery = (typeof COURSEKEEP_RECORD_QUERIES)[number];

/** Records answering every query: what the fake reads once a grant is verified. */
export type FakeCourseKeepRecords = { readonly [K in CourseKeepRecordQuery]: (...args: never[]) => Promise<unknown> };

/** What {@link fakeCourseKeep} trusts and serves. */
export interface FakeCourseKeepOptions<R extends FakeCourseKeepRecords> {
  /** The district's EducateOS issuer, compared exactly with `iss`. */
  readonly issuer: string;
  /** The issuer's JWKS, the only keys grants verify under. */
  readonly jwks: JSONWebKeySet;
  /** This CourseKeep's URL: a grant's only `aud`. */
  readonly audience: string;
  /** The one district this CourseKeep holds. */
  readonly district: string;
  /** The district's records, read once a grant is verified. */
  readonly records: R;
  /** The clock, in milliseconds. */
  readonly now?: () => number;
}

/** A grant the fake accepted, as recorded for the test to inspect. */
export interface FakeCourseKeepCall {
  /** The query answered. */
  readonly query: CourseKeepRecordQuery;
  /** The person the grant named, or `undefined` for a background job. */
  readonly sub: string | undefined;
  /** The grant's ID. */
  readonly jti: string;
}

/** Why the fake refused a grant. */
export class DistrictGrantRefusedError extends Error {
  constructor(reason: string) {
    super(`The district grant was refused: ${reason}.`);
    this.name = "DistrictGrantRefusedError";
  }
}

/** The fake entrypoint, with the grants it accepted. */
export interface FakeCourseKeep<R extends FakeCourseKeepRecords> {
  /** As CourseKeep's entrypoint: the record queries under `grant`, each refused unless it verifies. */
  forDistrict(grant: string): Pick<R, CourseKeepRecordQuery>;
  /** Every query answered, in order. */
  readonly calls: readonly FakeCourseKeepCall[];
}

/** Verifies `grant` as CourseKeep does, returning its claims or throwing {@link DistrictGrantRefusedError}. */
export async function verifyDistrictGrant(
  grant: string,
  options: Pick<FakeCourseKeepOptions<FakeCourseKeepRecords>, "issuer" | "jwks" | "audience" | "district" | "now">,
): Promise<JWTPayload & { sub?: string; jti: string }> {
  let header;
  try {
    header = decodeProtectedHeader(grant);
  } catch {
    throw new DistrictGrantRefusedError("malformed");
  }
  if (header.typ !== GRANT_TYPE) throw new DistrictGrantRefusedError("not a district grant");
  if (typeof header.kid !== "string" || header.kid === "") throw new DistrictGrantRefusedError("no kid");
  const now = options.now ?? Date.now;
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(grant, createLocalJWKSet(options.jwks), {
      algorithms: ["EdDSA", "ES256"],
      typ: GRANT_TYPE,
      issuer: options.issuer,
      audience: options.audience,
      clockTolerance: CLOCK_SKEW_SECONDS,
      currentDate: new Date(now()),
      requiredClaims: ["iat", "exp", "jti"],
    }));
  } catch {
    throw new DistrictGrantRefusedError("not verified");
  }
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (aud.length !== 1) throw new DistrictGrantRefusedError("more than one audience");
  if (payload.district !== options.district) throw new DistrictGrantRefusedError("another district");
  if (payload.scope !== GRANT_SCOPE) throw new DistrictGrantRefusedError("not the records scope");
  if (typeof payload.jti !== "string" || payload.jti === "") throw new DistrictGrantRefusedError("no jti");
  if (typeof payload.iat !== "number" || typeof payload.exp !== "number" || payload.exp - payload.iat > MAX_LIFETIME_SECONDS) {
    throw new DistrictGrantRefusedError("lives too long");
  }
  if (payload.iat > Math.floor(now() / 1000) + CLOCK_SKEW_SECONDS) throw new DistrictGrantRefusedError("issued in the future");
  if (payload.sub !== undefined && (typeof payload.sub !== "string" || payload.sub === "")) throw new DistrictGrantRefusedError("malformed sub");
  return payload as JWTPayload & { sub?: string; jti: string };
}

/**
 * A fake CourseKeep entrypoint over `records`. `forDistrict` returns at once, as a Workers RPC stub
 * would; each query verifies the grant first and refuses with {@link DistrictGrantRefusedError}.
 * Only the record queries are present on the target.
 */
export function fakeCourseKeep<R extends FakeCourseKeepRecords>(options: FakeCourseKeepOptions<R>): FakeCourseKeep<R> {
  const calls: FakeCourseKeepCall[] = [];
  return {
    calls,
    forDistrict(grant) {
      const verified = verifyDistrictGrant(grant, options);
      // Refused grants surface on the query; never as an unhandled rejection.
      verified.catch(() => undefined);
      const target: Partial<Record<CourseKeepRecordQuery, (...args: unknown[]) => Promise<unknown>>> = {};
      for (const query of COURSEKEEP_RECORD_QUERIES) {
        target[query] = async (...args) => {
          const claims = await verified;
          calls.push({ query, sub: claims.sub, jti: claims.jti });
          const method = options.records[query] as (...args: unknown[]) => Promise<unknown>;
          return structuredClone(await method.apply(options.records, args));
        };
      }
      return target as Pick<R, CourseKeepRecordQuery>;
    },
  };
}
