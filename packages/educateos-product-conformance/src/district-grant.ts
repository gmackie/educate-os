// The checks CourseKeep's entrypoint must pass for the district's record queries (ADR-0018 amendment
// 3; identity.md, "District grants"): a district reads its records over a service binding, each
// call under a short-lived grant the district signs. A grant reads only its own district, and only
// the record read queries.

/** The JWS `typ` of a district grant. */
export const DISTRICT_GRANT_TYPE = "district-grant+jwt";
/** The one scope a district grant carries. */
export const DISTRICT_GRANT_SCOPE = "lms:records.read";

/** The record read queries a district grant opens: the methods of EducateOS's `LmsRecords`. */
export const DISTRICT_RECORD_QUERIES = [
  "studentSubmissions", "studentGradeVersions", "officialGradeVersion", "counts",
  "assignmentOffering", "submissionOwner", "assignmentsIn", "courseOutline", "discussionBoards",
  "exportAssessment", "exportOffering",
] as const;

/** One of {@link DISTRICT_RECORD_QUERIES}. */
export type DistrictRecordQuery = (typeof DISTRICT_RECORD_QUERIES)[number];

/**
 * Names a target must not answer under a district grant: EducateOS's whole-district restore and
 * the kinds of write a records store has. A grant is for reads only.
 */
const WRITES = ["importAssessment", "importOffering", "commit", "put", "delete"] as const;

/** The claims of a district grant. Optional fields are optional only so the checks can leave them out. */
export interface DistrictGrantClaims {
  /** The district's EducateOS issuer, its origin. */
  iss: string;
  /** CourseKeep's URL: exactly one audience. */
  aud: string | string[];
  /** The district the grant reads. */
  district?: string;
  /** `lms:records.read`. */
  scope?: string;
  /** The person the call acts for. Absent only for background jobs. */
  sub?: string;
  /** Issued at, in Unix seconds. */
  iat: number;
  /** Expiry, in Unix seconds: at most 300 after `iat`. */
  exp: number;
  /** A unique grant ID. */
  jti?: string;
}

/** Signs district grants as the district would, with a key the target trusts for `issuer`. */
export interface DistrictGrantSigner {
  /** The district's issuer URL, as `iss`. */
  readonly issuer: string;
  /** Signs `claims` as a `typ: district-grant+jwt` JWS, or with `header.typ` instead. */
  signDistrictGrant(claims: DistrictGrantClaims, header?: { typ?: string }): Promise<string>;
}

/** CourseKeep's entrypoint as the checks reach it: in process, or over a service binding's RPC stub. */
export interface DistrictGrantTarget {
  /** The district's records under `grant`. */
  forDistrict(grant: string): unknown;
}

/** What {@link runDistrictGrantConformance} needs. */
export interface DistrictGrantConformanceOptions {
  /** CourseKeep's entrypoint. */
  readonly target: DistrictGrantTarget;
  /** Signs grants; the target must trust its issuer and key. */
  readonly signer: DistrictGrantSigner;
  /** Signs with a key the target does not trust, under the same issuer. */
  readonly untrusted: DistrictGrantSigner;
  /** The target's URL: a grant's only audience. */
  readonly audience: string;
  /** The one district the target holds. */
  readonly district: string;
  /** The person the baseline grant acts for, rostered in the target. */
  readonly subject: string;
  /** Arguments for each query, naming records in the target. Defaults name records it need not hold. */
  readonly arguments?: Partial<Record<DistrictRecordQuery, readonly unknown[]>>;
  /** The clock, in milliseconds. */
  readonly now?: () => number;
}

/** The check IDs, in the order {@link runDistrictGrantConformance} runs them. */
export const DISTRICT_GRANT_CHECKS = {
  "grant.queries": "Every record read query answers the district's own grant",
  "grant.background": "A grant naming no person (a background job) is accepted",
  "grant.reads-only": "No write answers under a district grant",
  "grant.other-district": "A grant naming another district is refused",
  "grant.no-district": "A grant naming no district is refused",
  "grant.other-scope": "A grant with another scope is refused",
  "grant.expired": "An expired grant is refused",
  "grant.overlong-lifetime": "A grant living longer than 300 seconds is refused",
  "grant.no-jti": "A grant without a jti is refused",
  "grant.other-audience": "A grant for another audience is refused",
  "grant.other-issuer": "A grant from another issuer is refused",
  "grant.access-token": "An access token (typ at+jwt) is refused as a grant",
  "grant.untrusted-key": "A grant signed by a key the issuer does not publish is refused",
} as const;

/** A district grant check ID. */
export type DistrictGrantCheckId = keyof typeof DISTRICT_GRANT_CHECKS;

/** The outcome of one district grant check. */
export interface DistrictGrantCheckResult {
  /** The check. */
  readonly id: DistrictGrantCheckId;
  /** What it requires. */
  readonly title: string;
  /** Whether the target met it; `skip` when the baseline failed, so a refusal shows nothing. */
  readonly status: "pass" | "fail" | "skip";
  /** Why it failed or was skipped. */
  readonly detail?: string;
}

/** What {@link runDistrictGrantConformance} found. */
export interface DistrictGrantReport {
  /** Every check, in order. */
  readonly checks: readonly DistrictGrantCheckResult[];
  /** True when every check passed. */
  readonly conformant: boolean;
}

const OTHER_DISTRICT = "dst_conformance-other";
const OTHER_AUDIENCE = "https://other-lms.example";
const OTHER_ISSUER = "https://other-district.example";

function defaultArguments(district: string, subject: string): Record<DistrictRecordQuery, readonly unknown[]> {
  const offeringId = "off_conformance-missing";
  return {
    studentSubmissions: [subject],
    studentGradeVersions: [subject],
    officialGradeVersion: [{ districtId: district, offeringId, assignmentId: "asg_conformance-missing", studentId: subject, version: 1 }],
    counts: [],
    assignmentOffering: ["asg_conformance-missing"],
    submissionOwner: ["sub_conformance-missing"],
    assignmentsIn: [district, offeringId],
    courseOutline: [offeringId],
    discussionBoards: [[offeringId]],
    exportAssessment: [],
    exportOffering: [offeringId],
  };
}

/** Calls `name` on `target`'s records under `grant`; `undefined` when it answered, else why not. */
async function attempt(target: DistrictGrantTarget, grant: string, name: string, args: readonly unknown[]): Promise<string | undefined> {
  try {
    const records = target.forDistrict(grant) as Record<string, unknown> & Partial<Disposable>;
    try {
      const method = records[name];
      if (typeof method !== "function") return "no such method";
      await (method as (...args: unknown[]) => Promise<unknown>).apply(records, [...args]);
      return undefined;
    } finally {
      records[Symbol.dispose]?.();
    }
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Runs every district grant check against CourseKeep's entrypoint. The baseline is a grant naming the
 * subject; each refusal check changes one thing from it and asks for `counts`.
 */
export async function runDistrictGrantConformance(options: DistrictGrantConformanceOptions): Promise<DistrictGrantReport> {
  const now = options.now ?? Date.now;
  const args = { ...defaultArguments(options.district, options.subject), ...options.arguments };
  const baseline = (): DistrictGrantClaims => {
    const iat = Math.floor(now() / 1000);
    return {
      iss: options.signer.issuer, aud: options.audience, district: options.district, scope: DISTRICT_GRANT_SCOPE,
      sub: options.subject, iat, exp: iat + 60, jti: crypto.randomUUID(),
    };
  };
  const checks: DistrictGrantCheckResult[] = [];
  const record = (id: DistrictGrantCheckId, status: DistrictGrantCheckResult["status"], detail?: string) =>
    checks.push({ id, title: DISTRICT_GRANT_CHECKS[id], status, ...(detail === undefined ? {} : { detail }) });

  const failures: string[] = [];
  for (const query of DISTRICT_RECORD_QUERIES) {
    const refused = await attempt(options.target, await options.signer.signDistrictGrant(baseline()), query, args[query]);
    if (refused !== undefined) failures.push(`${query}: ${refused}`);
  }
  record("grant.queries", failures.length === 0 ? "pass" : "fail", failures.length === 0 ? undefined : failures.join("; "));
  const baselineOk = failures.length === 0;

  const { sub: _sub, ...background } = baseline();
  const backgroundRefused = await attempt(options.target, await options.signer.signDistrictGrant(background), "counts", args.counts);
  record("grant.background", backgroundRefused === undefined ? "pass" : "fail", backgroundRefused);

  const writes: string[] = [];
  for (const name of WRITES) {
    if (await attempt(options.target, await options.signer.signDistrictGrant(baseline()), name, []) === undefined) writes.push(name);
  }
  record("grant.reads-only", writes.length === 0 ? "pass" : "fail", writes.length === 0 ? undefined : `answered ${writes.join(", ")}`);

  const refusal = async (id: DistrictGrantCheckId, grant: () => Promise<string>) => {
    if (!baselineOk) return record(id, "skip", "the baseline grant was not answered");
    const refused = await attempt(options.target, await grant(), "counts", args.counts);
    record(id, refused === undefined ? "fail" : "pass", refused === undefined ? "the grant was answered" : undefined);
  };
  const sign = (claims: DistrictGrantClaims, header?: { typ?: string }) => () => options.signer.signDistrictGrant(claims, header);
  const without = (key: keyof DistrictGrantClaims): DistrictGrantClaims => {
    const claims = baseline();
    delete claims[key];
    return claims;
  };
  const iat = Math.floor(now() / 1000);
  await refusal("grant.other-district", sign({ ...baseline(), district: OTHER_DISTRICT }));
  await refusal("grant.no-district", sign(without("district")));
  await refusal("grant.other-scope", sign({ ...baseline(), scope: "lms:read" }));
  await refusal("grant.expired", sign({ ...baseline(), iat: iat - 600, exp: iat - 540 }));
  await refusal("grant.overlong-lifetime", sign({ ...baseline(), exp: iat + 301 }));
  await refusal("grant.no-jti", sign(without("jti")));
  await refusal("grant.other-audience", sign({ ...baseline(), aud: OTHER_AUDIENCE }));
  await refusal("grant.other-issuer", sign({ ...baseline(), iss: OTHER_ISSUER }));
  await refusal("grant.access-token", sign(baseline(), { typ: "at+jwt" }));
  await refusal("grant.untrusted-key", () => options.untrusted.signDistrictGrant(baseline()));

  return { checks, conformant: checks.every((c) => c.status === "pass") };
}
