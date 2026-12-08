// The remote LmsProvider (ADR-0018 amendment 3, Phase 4b): the district's course records are read
// from CourseKeep, the district's own LMS Worker, over a service binding. The binding is the transport,
// not the credential: every call carries a fresh district grant, a short-lived JWT the district signs
// with its issuer key, naming the district, the read scope and, whenever there is one, the person
// the call serves. docs/educateos/product-contracts/identity.md, "District grants", is the contract.
import { SignJWT } from "jose";
import { EducateOsError, type DistrictId, type GradeRouteReader, type PrincipalId } from "@educateos/contracts";
import { officialGradesBinding, type LmsProvider, type LmsRecords } from "./lms-provider.ts";

/** The JWS `typ` of a district grant. */
export const DISTRICT_GRANT_TYPE = "district-grant+jwt";
/** The one scope a district grant carries: CourseKeep's record read queries. */
export const DISTRICT_GRANT_SCOPE = "lms:records.read";
/** The longest a district grant may live, in seconds: `exp - iat` never exceeds it. */
export const DISTRICT_GRANT_MAX_SECONDS = 300;
/** How long the grants EducateOS mints live, in seconds: one call's worth. */
export const DISTRICT_GRANT_SECONDS = 60;

/**
 * The record queries CourseKeep answers under a district grant: exactly the methods of
 * {@link LmsRecords}. Nothing else is reachable through the grant.
 */
export const LMS_RECORD_QUERIES = [
  "studentSubmissions", "studentGradeVersions", "officialGradeVersion", "counts",
  "assignmentOffering", "submissionOwner", "assignmentsIn", "courseOutline", "discussionBoards",
  "exportAssessment", "exportOffering",
] as const satisfies readonly (keyof LmsRecords)[];

// Every query of LmsRecords is listed, so a new one cannot be left off the remote provider.
type Unlisted = Exclude<keyof LmsRecords, (typeof LMS_RECORD_QUERIES)[number]>;
const allListed: [Unlisted] extends [never] ? true : Unlisted = true;
void allListed;

/**
 * The district's records in CourseKeep under one grant: the `RpcTarget` its entrypoint's
 * `forDistrict` returns. Over Workers RPC it is a stub, released after the call.
 */
export type CourseKeepDistrictRecords = LmsRecords & Partial<Disposable>;

/**
 * CourseKeep's `WorkerEntrypoint`, as the district reaches it over the `COURSEKEEP` service binding.
 * `forDistrict` verifies the grant against the district issuer's JWKS before answering any query.
 */
export interface CourseKeepService {
  /** The district's record queries, under `grant` (a signed {@link DISTRICT_GRANT_TYPE} JWT). */
  forDistrict(grant: string): CourseKeepDistrictRecords;
}

/**
 * Mints a fresh district grant for one call, naming `actingFor` as its `sub`, or no person for a
 * background job.
 */
export type DistrictGrants = (actingFor: PrincipalId | undefined) => Promise<string>;

/** The district's signing key: the key its RFC 9068 access tokens are signed with, published in its JWKS. */
export interface DistrictSigningKey {
  /** The key's ID, in the district's JWKS. */
  readonly kid: string;
  /** The JWS algorithm it signs with. */
  readonly alg: "ES256" | "EdDSA";
  /** The private key. */
  readonly privateKey: CryptoKey;
}

/** What {@link districtGrants} signs with and names. */
export interface DistrictGrantOptions {
  /** The district's EducateOS issuer, its origin: the grant's `iss`, whose JWKS CourseKeep trusts. */
  readonly issuer: string;
  /** The configured CourseKeep URL: the grant's only `aud`. */
  readonly audience: string;
  /** The district the grant reads: its `district`. */
  readonly districtId: DistrictId;
  /** The district's signing key, loaded (or created) on first use. */
  readonly signingKey: () => Promise<DistrictSigningKey>;
  /** The clock, in milliseconds. */
  readonly now?: () => number;
}

/** {@link DistrictGrants} signed with the district's own key, one grant per call. */
export function districtGrants(options: DistrictGrantOptions): DistrictGrants {
  const now = options.now ?? Date.now;
  return async (actingFor) => {
    const key = await options.signingKey();
    const iat = Math.floor(now() / 1000);
    return new SignJWT({
      iss: options.issuer,
      aud: options.audience,
      district: options.districtId,
      scope: DISTRICT_GRANT_SCOPE,
      ...(actingFor === undefined ? {} : { sub: actingFor }),
      iat,
      exp: iat + DISTRICT_GRANT_SECONDS,
      jti: crypto.randomUUID(),
    })
      .setProtectedHeader({ alg: key.alg, typ: DISTRICT_GRANT_TYPE, kid: key.kid })
      .sign(key.privateKey);
  };
}

/** What {@link remoteLmsProvider} reaches CourseKeep with. */
export interface RemoteLmsOptions {
  /** CourseKeep's entrypoint, over the `COURSEKEEP` service binding. */
  readonly service: CourseKeepService;
  /** Mints the grant each call carries. */
  readonly grants: DistrictGrants;
  /**
   * The offerings' grade routes, which stay in EducateOS. Without them every offering's official
   * grades are `unset`, as for LMS-lite.
   */
  readonly gradeRoutes?: GradeRouteReader;
}

/**
 * The {@link LmsProvider} over CourseKeep. Each record query mints a fresh grant (naming the person the
 * call serves, if any) and asks CourseKeep's `forDistrict(grant)` target over the binding. Where an
 * offering's official grades go is still read from EducateOS's own grade routes.
 *
 * The whole-district import writes into LMS-lite's stores only: `restore` refuses here, since
 * CourseKeep takes no writes under a district grant.
 */
export function remoteLmsProvider(options: RemoteLmsOptions): LmsProvider {
  const { service, grants } = options;

  async function query<K extends keyof LmsRecords>(
    actingFor: PrincipalId | undefined,
    name: K,
    args: Parameters<LmsRecords[K]>,
  ): Promise<Awaited<ReturnType<LmsRecords[K]>>> {
    const grant = await grants(actingFor);
    // Pipelined: the query is sent with `forDistrict`, not after it answers.
    const target = service.forDistrict(grant);
    try {
      const method = target[name] as (...args: Parameters<LmsRecords[K]>) => ReturnType<LmsRecords[K]>;
      return await method.apply(target, args);
    } finally {
      target[Symbol.dispose]?.();
    }
  }

  function records(actingFor: PrincipalId | undefined): LmsRecords {
    return {
      studentSubmissions: (...args) => query(actingFor, "studentSubmissions", args),
      studentGradeVersions: (...args) => query(actingFor, "studentGradeVersions", args),
      officialGradeVersion: (...args) => query(actingFor, "officialGradeVersion", args),
      counts: (...args) => query(actingFor, "counts", args),
      assignmentOffering: (...args) => query(actingFor, "assignmentOffering", args),
      submissionOwner: (...args) => query(actingFor, "submissionOwner", args),
      assignmentsIn: (...args) => query(actingFor, "assignmentsIn", args),
      courseOutline: (...args) => query(actingFor, "courseOutline", args),
      discussionBoards: (...args) => query(actingFor, "discussionBoards", args),
      exportAssessment: (...args) => query(actingFor, "exportAssessment", args),
      exportOffering: (...args) => query(actingFor, "exportOffering", args),
    };
  }

  const refuseRestore = async (): Promise<never> => {
    throw new EducateOsError("conflict", "This district's course records are in CourseKeep; a district import restores only into LMS-lite.");
  };
  return {
    kind: "coursekeep",
    records: records(undefined),
    recordsFor: (actingFor) => records(actingFor),
    restore: { importAssessment: refuseRestore, importOffering: refuseRestore },
    async bindingFor(offeringId) {
      return { offeringId, records: "coursekeep", officialGrades: officialGradesBinding(await options.gradeRoutes?.routeFor(offeringId)) };
    },
  };
}
