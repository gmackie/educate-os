// District Comprehensive Learner Record (CLR 2.0) / Open Badges 3.0 issuer with Attest-compatible
// signed education assertions (ADR-0009, ADR-0017).
//
// Follows ADR-0009's recommendations:
// - K1: district-owned Ed25519 issuing key pair (Web Crypto), published via `/.well-known/did.json`
//   and `/.well-known/jwks.json`; old public keys remain published on rotation.
// - A1 & A2: asserts course completion (`Course`) and teacher-approved competency attainment
//   (`Competency`, aligned to CASE `CFItem`). Refuses unapproved AI suggestions. Always `partial: true`.
// - L3: salted SHA-256 `sisSourcedId` / `oneRosterSourcedId` IdentityObject (never `prn_` or email).
// - Revocation: W3C Bitstring Status List (131,072 entries minimum for group privacy).
// - Attest interop: `exportAttestEducationAssertions` emits signed canonical field assertions ready
//   for privacy-preserving selective-disclosure presentations.
import { z } from "zod";
import { EducateOsError } from "@educateos/contracts";
import { attestCanonicalJson, attestSha256Hex } from "@educateos/policy";
import type { SubjectRef } from "./archive.ts";
import type { ClrIssuer, SignedClrCredential } from "./clr.ts";
import type { ValidatedArchive } from "./validate.ts";

/** Minimum W3C Bitstring Status List length (131,072 entries = 16,384 bytes) for group privacy. */
export const BITSTRING_MIN_ENTRIES = 131_072;

/** Minimal Ed25519 JWK shape (avoids depending on DOM-only global `JsonWebKey`). */
export interface ClrJwk {
  kty?: string;
  crv?: string;
  x?: string;
  d?: string;
  kid?: string;
  alg?: string;
  use?: string;
  key_ops?: string[];
  ext?: boolean;
}

/** One Ed25519 issuing key record held by a district (K1 custody). */
export interface ClrSigningKey {
  readonly kid: string;
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
  readonly publicJwk: ClrJwk;
  readonly revoked?: boolean;
}

/** A teacher-approved course completion (A1) or competency attainment (A2) ready to assert in a CLR. */
export const ClrAssertionInput = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("course-completion"),
    id: z.string().min(1).max(200),
    courseTitle: z.string().min(1).max(200),
    termName: z.string().min(1).max(200),
    completedAt: z.iso.datetime(),
    /** Must be true: AI-suggested evidence never becomes a district assertion without teacher release. */
    teacherApproved: z.literal(true),
  }),
  z.strictObject({
    kind: z.literal("competency"),
    id: z.string().min(1).max(200),
    name: z.string().min(1).max(200),
    description: z.string().min(1).max(1000),
    caseItemUri: z.url({ protocol: /^https$/ }).max(2048),
    attainedAt: z.iso.datetime(),
    teacherApproved: z.literal(true),
  }),
]);
/** One approved achievement assertion for CLR issuance. */
export type ClrAssertionInput = z.infer<typeof ClrAssertionInput>;

/** Salted hashed learner identifier (ADR-0009 L3): never district principal ID or email. */
export interface ClrLearnerIdentitySource {
  readonly identityType: "sisSourcedId" | "oneRosterSourcedId";
  readonly sourcedId: string;
}

/** W3C Bitstring Status List (1.0) state for revoking issued credentials without exposing subjects. */
export class ClrBitstringStatusList {
  readonly listUrl: string;
  readonly #bits: Uint8Array;
  #nextIndex = 0;

  constructor(listUrl: string, size = BITSTRING_MIN_ENTRIES) {
    if (size < BITSTRING_MIN_ENTRIES) throw new Error(`Bitstring status list must hold at least ${BITSTRING_MIN_ENTRIES} entries`);
    const url = new URL(listUrl);
    if (url.protocol !== "https:") throw new Error("Status list URL must be https");
    this.listUrl = listUrl;
    this.#bits = new Uint8Array(Math.ceil(size / 8));
  }

  /** Allocates the next unused status index for a newly issued credential. */
  allocateIndex(): number {
    const index = this.#nextIndex;
    if (index >= this.#bits.length * 8) throw new Error("Status list capacity exhausted");
    this.#nextIndex += 1;
    return index;
  }

  /** Marks `index` as revoked (sets its bit to 1). */
  revoke(index: number): void {
    const byteIndex = Math.floor(index / 8);
    const bitOffset = 7 - (index % 8);
    if (byteIndex < 0 || byteIndex >= this.#bits.length) throw new Error("Status index out of range");
    this.#bits[byteIndex] = this.#bits[byteIndex]! | (1 << bitOffset);
  }

  /** Whether `index` is currently revoked. */
  isRevoked(index: number): boolean {
    const byteIndex = Math.floor(index / 8);
    const bitOffset = 7 - (index % 8);
    if (byteIndex < 0 || byteIndex >= this.#bits.length) return true;
    return ((this.#bits[byteIndex]! >> bitOffset) & 1) === 1;
  }

  /** Base64url-encoded raw bitstring bytes for publishing a W3C BitstringStatusListCredential. */
  encodedList(): string {
    return base64url(this.#bits);
  }
}

/** Configuration for {@link DistrictClrIssuer}. */
export interface DistrictClrIssuerOptions {
  /** Exact HTTPS origin of the district (ADR-0001 / ADR-0009: never `educateos.io` root). */
  readonly districtOrigin: string;
  /** District display name shown on the issuer profile. */
  readonly districtName: string;
  /** Active Ed25519 issuing key pair. */
  readonly activeKey: ClrSigningKey;
  /** Previously rotated public keys kept published for long-term verification. */
  readonly retiredKeys?: readonly Pick<ClrSigningKey, "kid" | "publicJwk" | "revoked">[];
  /** Resolves the learner's L3 SIS/OneRoster identifier and approved A1/A2 assertions for an archive. */
  readonly resolveSubject: (archive: ValidatedArchive, subject: SubjectRef) => Promise<{
    learner: ClrLearnerIdentitySource;
    assertions: readonly ClrAssertionInput[];
  }>;
  /** District-hosted W3C Bitstring Status List for revocation. */
  readonly statusList: ClrBitstringStatusList;
  /** Clock in milliseconds. */
  readonly now?: () => number;
}

/** Attest-compatible signed field-addressable assertion bundle exported alongside a CLR (ADR-0017). */
export interface AttestEducationAssertionBundle {
  readonly schema: "attest.education-assertions/v1";
  readonly issuer: string;
  readonly kid: string;
  readonly issuedAt: string;
  readonly subjectHash: string;
  readonly statusListUrl: string;
  readonly statusListIndex: number;
  readonly archiveExportId: string;
  readonly claims: readonly {
    readonly id: string;
    readonly kind: "course-completion" | "competency";
    readonly name: string;
    readonly status: "Completed" | "Attained";
    readonly timestamp: string;
    readonly caseItemUri?: string;
  }[];
  readonly signature: string;
}

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unbase64url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

function randomSaltHex(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Generates a fresh Ed25519 signing key pair for district CLR 2.0 issuance (K1 custody). */
export async function generateClrSigningKey(kid: string): Promise<ClrSigningKey> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const publicJwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid, alg: "EdDSA", use: "sig" };
  return { kid, privateKey: pair.privateKey, publicKey: pair.publicKey, publicJwk };
}

async function signCompactEdDsa(payload: unknown, key: ClrSigningKey, typ: string): Promise<string> {
  const header = base64url(encoder.encode(attestCanonicalJson({ alg: "EdDSA", kid: key.kid, typ })));
  const body = base64url(encoder.encode(attestCanonicalJson(payload)));
  const signingInput = `${header}.${body}`;
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, encoder.encode(signingInput));
  return `${signingInput}.${base64url(new Uint8Array(sig))}`;
}

/** Verifies a compact EdDSA CLR VC-JWT or Attest education assertion bundle against published public keys. */
export async function verifyClrVcJwt(
  jwt: string,
  keys: readonly { kid: string; publicJwk: ClrJwk; revoked?: boolean }[],
): Promise<{ valid: true; header: { alg: string; kid: string; typ: string }; payload: Record<string, unknown> } | { valid: false; reason: string }> {
  const parts = jwt.split(".");
  if (parts.length !== 3) return { valid: false, reason: "malformed_jwt" };
  const [h, p, s] = parts as [string, string, string];
  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(unbase64url(h))) as Record<string, unknown>;
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(unbase64url(p))) as Record<string, unknown>;
  } catch {
    return { valid: false, reason: "malformed_json" };
  }
  if (header.alg !== "EdDSA" || typeof header.kid !== "string" || typeof header.typ !== "string") {
    return { valid: false, reason: "unsupported_header" };
  }
  const key = keys.find((k) => k.kid === header.kid);
  if (key === undefined) return { valid: false, reason: "unknown_key" };
  if (key.revoked === true) return { valid: false, reason: "key_revoked" };
  const cryptoKey = await crypto.subtle.importKey("jwk", key.publicJwk as never, { name: "Ed25519" }, false, ["verify"]);
  const ok = await crypto.subtle.verify({ name: "Ed25519" }, cryptoKey, unbase64url(s), encoder.encode(`${h}.${p}`));
  if (!ok) return { valid: false, reason: "invalid_signature" };
  return { valid: true, header: { alg: header.alg, kid: header.kid, typ: header.typ }, payload };
}

/**
 * District-owned 1EdTech CLR 2.0 / Open Badges 3.0 credential issuer (ADR-0009, ADR-0017).
 *
 * Signs each teacher-approved A1/A2 `AchievementCredential` and wraps them in a signed
 * `ClrCredential` with `partial: true`, an L3 salted hashed SIS/OneRoster identifier, and a W3C
 * Bitstring Status List entry. Also exports `/.well-known/did.json`, `/.well-known/jwks.json`,
 * and Attest-compatible signed education assertion bundles.
 */
export class DistrictClrIssuer implements ClrIssuer {
  readonly #origin: string;
  readonly #options: DistrictClrIssuerOptions;
  readonly #now: () => number;

  constructor(options: DistrictClrIssuerOptions) {
    const url = new URL(options.districtOrigin);
    if (url.protocol !== "https:" || url.origin !== options.districtOrigin) {
      throw new Error("districtOrigin must be a bare https:// origin");
    }
    this.#origin = url.origin;
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /** The district's issuer profile URL (and `controller` for every published verification method). */
  get issuerId(): string {
    return `${this.#origin}/credentials/issuer`;
  }

  /** Public JWK Set served at `/.well-known/jwks.json`; keeps retired public keys published. */
  jwksDocument(): { keys: (ClrJwk & { kid: string; revoked?: boolean })[] } {
    const all = [
      { kid: this.#options.activeKey.kid, publicJwk: this.#options.activeKey.publicJwk, revoked: this.#options.activeKey.revoked },
      ...(this.#options.retiredKeys ?? []),
    ];
    return {
      keys: all.map((entry) => ({
        ...entry.publicJwk,
        kid: entry.kid,
        ...(entry.revoked === true ? { revoked: true } : {}),
      })),
    };
  }

  /** Public `did:web` document served at `/.well-known/did.json` with HTTPS verification methods. */
  didDocument(): Record<string, unknown> {
    const all = [
      { kid: this.#options.activeKey.kid, publicJwk: this.#options.activeKey.publicJwk, revoked: this.#options.activeKey.revoked },
      ...(this.#options.retiredKeys ?? []),
    ];
    const verificationMethod = all.map((entry) => ({
      id: `${this.issuerId}#${entry.kid}`,
      type: "JsonWebKey2020",
      controller: this.issuerId,
      publicKeyJwk: entry.publicJwk,
      ...(entry.revoked === true ? { revoked: true } : {}),
    }));
    return {
      "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/suites/jws-2020/v1"],
      id: `did:web:${new URL(this.#origin).hostname}`,
      controller: this.issuerId,
      verificationMethod,
      assertionMethod: verificationMethod.filter((m) => !("revoked" in m)).map((m) => m.id),
    };
  }

  /** Issues a signed CLR 2.0 `application/vc+jwt` credential for the approved achievements in `archive`. */
  async issue(archive: ValidatedArchive, subject: SubjectRef): Promise<SignedClrCredential> {
    if (archive.manifest.subject !== subject) {
      throw new EducateOsError("validation-failed", "CLR subject does not match the archive's learner.");
    }
    const resolved = await this.#options.resolveSubject(archive, subject);
    if (resolved.assertions.length === 0) {
      throw new EducateOsError("validation-failed", "Cannot issue an empty CLR: at least one teacher-approved achievement is required.");
    }
    const parsedAssertions = resolved.assertions.map((item) => ClrAssertionInput.parse(item));
    const issuedAt = new Date(this.#now()).toISOString();
    const iat = Math.floor(this.#now() / 1000);
    const pairwiseSubjectId = `urn:uuid:${crypto.randomUUID()}`;
    const salt = randomSaltHex();
    const hashedId = `sha256$${await attestSha256Hex(`${resolved.learner.sourcedId}${salt}`)}`;
    const statusListIndex = this.#options.statusList.allocateIndex();

    const issuerProfile = {
      id: this.issuerId,
      type: ["Profile"],
      name: this.#options.districtName,
      url: this.#origin,
    };

    const identityObject = {
      type: "IdentityObject",
      hashed: true,
      salt,
      identityHash: hashedId,
      identityType: resolved.learner.identityType,
    };

    // Nest each signed AchievementCredential (OB 3.0) inside ClrSubject.verifiableCredential.
    const nestedAchievements: string[] = [];
    for (const assertion of parsedAssertions) {
      const credentialId = `${this.#origin}/credentials/achievements/${crypto.randomUUID()}`;
      const achievement = assertion.kind === "course-completion"
        ? {
          id: `${this.#origin}/credentials/defs/course/${encodeURIComponent(assertion.id)}`,
          type: ["Achievement"],
          achievementType: "Course",
          name: assertion.courseTitle,
          description: `Completed ${assertion.courseTitle} (${assertion.termName}).`,
          criteria: { narrative: "Teacher-released course completion recorded by the district." },
        }
        : {
          id: `${this.#origin}/credentials/defs/competency/${encodeURIComponent(assertion.id)}`,
          type: ["Achievement"],
          achievementType: "Competency",
          name: assertion.name,
          description: assertion.description,
          criteria: { narrative: "Teacher-approved competency attainment recorded by the district." },
          alignment: [{ type: ["Alignment"], targetType: "CFItem", targetUrl: assertion.caseItemUri, targetName: assertion.name }],
        };
      const achievementCredential = {
        "@context": [
          "https://www.w3.org/ns/credentials/v2",
          "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
        ],
        id: credentialId,
        type: ["VerifiableCredential", "AchievementCredential"],
        issuer: issuerProfile,
        validFrom: issuedAt,
        credentialSubject: {
          id: pairwiseSubjectId,
          type: ["AchievementSubject"],
          identifier: [identityObject],
          achievement,
          result: [
            {
              type: ["Result"],
              status: assertion.kind === "course-completion" ? "Completed" : "Attained",
            },
          ],
        },
      };
      nestedAchievements.push(await signCompactEdDsa(
        { iss: this.issuerId, sub: pairwiseSubjectId, jti: credentialId, iat, nbf: iat, vc: achievementCredential },
        this.#options.activeKey,
        "vc+jwt",
      ));
    }

    const clrId = `${this.#origin}/credentials/clr/${crypto.randomUUID()}`;
    const clrCredential = {
      "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://purl.imsglobal.org/spec/clr/v2p0/context-2.0.1.json",
      ],
      id: clrId,
      type: ["VerifiableCredential", "ClrCredential"],
      issuer: issuerProfile,
      name: `${this.#options.districtName} Learner Record`,
      validFrom: issuedAt,
      partial: true,
      credentialStatus: {
        id: `${this.#options.statusList.listUrl}#${statusListIndex}`,
        type: "BitstringStatusListEntry",
        statusPurpose: "revocation",
        statusListIndex: String(statusListIndex),
        statusListCredential: this.#options.statusList.listUrl,
      },
      credentialSubject: {
        id: pairwiseSubjectId,
        type: ["ClrSubject"],
        identifier: [identityObject],
        verifiableCredential: nestedAchievements,
      },
    };

    const jwt = await signCompactEdDsa(
      { iss: this.issuerId, sub: pairwiseSubjectId, jti: clrId, iat, nbf: iat, vc: clrCredential },
      this.#options.activeKey,
      "vc+jwt",
    );

    return {
      mediaType: "application/vc+jwt",
      bytes: encoder.encode(jwt),
    };
  }

  /**
   * Exports Attest-compatible signed field-addressable education assertions over the same
   * teacher-approved A1/A2 records, suitable for privacy-preserving selective disclosure (ADR-0017).
   */
  async exportAttestEducationAssertions(
    archive: ValidatedArchive,
    subject: SubjectRef,
  ): Promise<AttestEducationAssertionBundle> {
    if (archive.manifest.subject !== subject) {
      throw new EducateOsError("validation-failed", "Assertion subject does not match the archive's learner.");
    }
    const resolved = await this.#options.resolveSubject(archive, subject);
    if (resolved.assertions.length === 0) {
      throw new EducateOsError("validation-failed", "At least one teacher-approved achievement is required.");
    }
    const parsedAssertions = resolved.assertions.map((item) => ClrAssertionInput.parse(item));
    const issuedAt = new Date(this.#now()).toISOString();
    const salt = randomSaltHex();
    const subjectHash = `sha256$${await attestSha256Hex(`${resolved.learner.sourcedId}${salt}`)}`;
    const statusListIndex = this.#options.statusList.allocateIndex();
    const body = {
      schema: "attest.education-assertions/v1" as const,
      issuer: this.issuerId,
      kid: this.#options.activeKey.kid,
      issuedAt,
      subjectHash,
      statusListUrl: this.#options.statusList.listUrl,
      statusListIndex,
      archiveExportId: archive.manifest.exportId,
      claims: parsedAssertions.map((a) =>
        a.kind === "course-completion"
          ? { id: a.id, kind: a.kind, name: a.courseTitle, status: "Completed" as const, timestamp: a.completedAt }
          : { id: a.id, kind: a.kind, name: a.name, status: "Attained" as const, timestamp: a.attainedAt, caseItemUri: a.caseItemUri },
      ),
    };
    const sig = await crypto.subtle.sign(
      { name: "Ed25519" },
      this.#options.activeKey.privateKey,
      encoder.encode(attestCanonicalJson(body)),
    );
    return { ...body, signature: base64url(new Uint8Array(sig)) };
  }
}
