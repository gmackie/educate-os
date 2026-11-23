// District Comprehensive Learner Record (CLR 2.0) / Open Badges 3.0 issuer with Attest-compatible
// signed education assertions (ADR-0009, ADR-0017).
//
// Follows ADR-0009's recommendations:
// - K1: district-owned Ed25519 issuing keys (Web Crypto), published via `/.well-known/did.json`,
//   the JWK Set and the issuer profile (as `Multikey` verification methods); retired public keys stay
//   published, so old credentials verify.
// - A1 & A2: asserts course completion (`Course`) and competency attainment (`Competency`, aligned
//   to a CASE `CFItem`), only those a teacher approved: anything else the district's resolver hands
//   over is left out, and with nothing left there is no CLR. Always `partial: true`.
// - L3: a salted SHA-256 `sisSourcedId` / `oneRosterSourcedId` IdentityObject, fresh salt per
//   credential (never `prn_` or email).
// - Revocation: a W3C Bitstring Status List of at least 131,072 entries, randomly allocated, whose
//   GZIP-compressed, multibase-encoded list the district publishes as a signed
//   `BitstringStatusListCredential`. Nested achievement credentials share their CLR's entry, so a
//   revoked CLR's achievements do not verify on their own either.
// - Proof: either an embedded `eddsa-rdfc-2022` Data Integrity proof (`application/vc+ld+json`,
//   ADR-0009 P1, see data-integrity.ts) or a compact VC-JWT signed `EdDSA` (`application/vc+jwt`),
//   as the request asks; the JWT stays the default. CLR 2.0 allows JWT algorithms beyond its
//   `RS256` minimum, at a cost in interoperability; ADR-0009 records this.
// - Attest interop: `exportAttestEducationAssertions` emits signed canonical field assertions ready
//   for privacy-preserving selective-disclosure presentations.
import { z } from "zod";
import { EducateOsError } from "@educateos/contracts";
import { attestCanonicalJson, attestSha256Hex } from "@educateos/policy";
import type { SubjectRef } from "./archive.ts";
import type { ClrIssueOptions, ClrIssuer, SignedClrCredential } from "./clr.ts";
import { addEddsaRdfc2022Proof, ed25519PublicKeyMultibase, type JsonLdDocument } from "./data-integrity.ts";
import { CLR_JSONLD_CONTEXTS, CLR_V2_CONTEXT_URL, OB_V3_CONTEXT_URL, VC_V2_CONTEXT_URL } from "./jsonld-contexts.ts";
import type { ValidatedArchive } from "./validate.ts";

/** Minimum W3C Bitstring Status List length (131,072 entries = 16,384 bytes) for group privacy. */
export const BITSTRING_MIN_ENTRIES = 131_072;

/** The most achievements one CLR asserts. */
export const CLR_MAX_ASSERTIONS = 500;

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

/** An Ed25519 public JWK exactly as the district publishes it: never anything else a JWK may carry. */
export interface ClrPublicJwk {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
  kid: string;
  alg: "EdDSA";
  use: "sig";
}

/** A published issuing key: the active one, or a retired one kept so old credentials still verify. */
export interface ClrPublicKey {
  readonly kid: string;
  readonly publicJwk: ClrJwk;
  /** Set on a key known to be compromised: it stays published, but nothing it signed verifies. */
  readonly revoked?: boolean;
}

/** One Ed25519 issuing key record held by a district (K1 custody). */
export interface ClrSigningKey extends ClrPublicKey {
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
}

/** A key ID: short, and safe in a URL fragment and a JOSE header. */
const ClrKeyId = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/, "expected a key ID");
const Ed25519X = z.string().regex(/^[A-Za-z0-9_-]{43}$/, "expected a 32-byte base64url Ed25519 public key");

/**
 * The public half of an Ed25519 JWK as the district publishes it. Only `kty`, `crv` and `x` are
 * read, so a private `d` or anything else a configured JWK carries is never published.
 */
export function publicClrJwk(jwk: ClrJwk, kid: string): ClrPublicJwk {
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || !Ed25519X.safeParse(jwk.x).success || !ClrKeyId.safeParse(kid).success) {
    throw new Error("expected an Ed25519 public JWK with a key ID");
  }
  return { kty: "OKP", crv: "Ed25519", x: jwk.x!, kid, alg: "EdDSA", use: "sig" };
}

/** A teacher-approved course completion (A1) or competency attainment (A2) ready to assert in a CLR. */
export const ClrAssertionInput = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("course-completion"),
    /** The achievement definition: a catalog course, never a learner's record ID. */
    id: z.string().min(1).max(200),
    courseTitle: z.string().min(1).max(200),
    termName: z.string().min(1).max(200),
    completedAt: z.iso.datetime(),
    /** Only `true` is asserted: AI-suggested or unreleased evidence never becomes a district assertion. */
    teacherApproved: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("competency"),
    id: z.string().min(1).max(200),
    name: z.string().min(1).max(200),
    description: z.string().min(1).max(1000),
    /**
     * The CASE `CFItem` the competency is, as the district's approved standards release names it:
     * the publisher's `https` URI, or the `urn:` the built-in catalog gives the items it ships.
     */
    caseItemUri: z.union([z.url({ protocol: /^https$/ }), z.string().regex(/^urn:[A-Za-z0-9][A-Za-z0-9-]{0,31}:[!-~]+$/, "expected a URN")]).refine((uri) => uri.length <= 2048),
    /** The item's code (CASE `humanCodingScheme`, or the district's label for it), as the alignment's `targetCode`. */
    code: z.string().min(1).max(200).optional(),
    attainedAt: z.iso.datetime(),
    /** Only `true` is asserted: AI-suggested or unreleased evidence never becomes a district assertion. */
    teacherApproved: z.boolean(),
  }),
]);
/** One achievement assertion offered for CLR issuance; only teacher-approved ones are asserted. */
export type ClrAssertionInput = z.infer<typeof ClrAssertionInput>;

/** Salted hashed learner identifier (ADR-0009 L3): never district principal ID or email. */
export interface ClrLearnerIdentitySource {
  readonly identityType: "sisSourcedId" | "oneRosterSourcedId";
  readonly sourcedId: string;
}

const ClrLearnerIdentity = z.strictObject({
  identityType: z.enum(["sisSourcedId", "oneRosterSourcedId"]),
  sourcedId: z.string().min(1).max(255),
});

/**
 * Where an issuer allocates the W3C Bitstring Status List entry of each credential it issues. The
 * district keeps the allocations, so it can revoke a credential later by its ID alone.
 */
export interface ClrStatusList {
  /** The `https` URL the list's `BitstringStatusListCredential` is published at. */
  readonly listUrl: string;
  /** Allocates an unused index for the credential `credentialId`. */
  allocate(credentialId: string): Promise<number>;
}

function statusIndexBounds(index: number, size: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= size) throw new Error("Status index out of range");
}

/** A random integer in `[0, bound)`, without modulo bias. */
function randomBelow(bound: number): number {
  const limit = Math.floor(0x1_0000_0000 / bound) * bound;
  const buffer = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buffer);
    if (buffer[0]! < limit) return buffer[0]! % bound;
  }
}

/** A random unused index of a list of `size` entries, or an error when the list is full. */
export function allocateRandomStatusIndex(size: number, used: (index: number) => boolean, usedCount: number): number {
  if (usedCount >= size) throw new EducateOsError("unavailable", "The credential status list is full.");
  // Random allocation keeps an index from saying when, or in what order, a credential was issued.
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const index = randomBelow(size);
    if (!used(index)) return index;
  }
  for (let index = 0; index < size; index += 1) if (!used(index)) return index;
  throw new EducateOsError("unavailable", "The credential status list is full.");
}

/** W3C Bitstring Status List (1.0) state held in memory, for tests and the harness. */
export class ClrBitstringStatusList implements ClrStatusList {
  readonly listUrl: string;
  readonly size: number;
  readonly #bits: Uint8Array;
  readonly #allocated = new Map<number, string>();

  constructor(listUrl: string, size = BITSTRING_MIN_ENTRIES) {
    if (!Number.isInteger(size) || size < BITSTRING_MIN_ENTRIES || size % 8 !== 0) {
      throw new Error(`Bitstring status list must hold a multiple of 8 entries, at least ${BITSTRING_MIN_ENTRIES}`);
    }
    if (new URL(listUrl).protocol !== "https:") throw new Error("Status list URL must be https");
    this.listUrl = listUrl;
    this.size = size;
    this.#bits = new Uint8Array(size / 8);
  }

  async allocate(credentialId: string): Promise<number> {
    const index = allocateRandomStatusIndex(this.size, (i) => this.#allocated.has(i), this.#allocated.size);
    this.#allocated.set(index, credentialId);
    return index;
  }

  /** The index allocated to `credentialId`, if any. */
  indexOf(credentialId: string): number | undefined {
    for (const [index, id] of this.#allocated) if (id === credentialId) return index;
    return undefined;
  }

  /** Marks `index` as revoked (sets its bit to 1). */
  revoke(index: number): void {
    statusIndexBounds(index, this.size);
    this.#bits[Math.floor(index / 8)]! |= 1 << (7 - (index % 8));
  }

  /** Whether `index` is currently revoked. */
  isRevoked(index: number): boolean {
    return statusBitSet(this.#bits, index);
  }

  /** The revoked indices. */
  revokedIndices(): number[] {
    const indices: number[] = [];
    for (let index = 0; index < this.size; index += 1) if (statusBitSet(this.#bits, index)) indices.push(index);
    return indices;
  }

  /** The list's `encodedList`, as its status list credential publishes it. */
  encodedList(): Promise<string> {
    return encodeBitstringStatusList(this.revokedIndices(), this.size);
  }
}

/** Whether entry `index` of a raw (decoded) bitstring is set. Index 0 is the first byte's high bit. */
export function statusBitSet(bits: Uint8Array, index: number): boolean {
  statusIndexBounds(index, bits.length * 8);
  return ((bits[Math.floor(index / 8)]! >> (7 - (index % 8))) & 1) === 1;
}

async function pipeBytes(bytes: Uint8Array<ArrayBuffer>, transform: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * The `encodedList` of a W3C Bitstring Status List with `revoked` set: the bitstring, GZIP-compressed,
 * base64url-encoded without padding, with the multibase `u` prefix, as Bitstring Status List 1.0 §2.1
 * requires.
 */
export async function encodeBitstringStatusList(revoked: Iterable<number>, size = BITSTRING_MIN_ENTRIES): Promise<string> {
  if (!Number.isInteger(size) || size < BITSTRING_MIN_ENTRIES || size % 8 !== 0) throw new Error("Status list too small");
  const bits = new Uint8Array(size / 8);
  for (const index of revoked) {
    statusIndexBounds(index, size);
    bits[Math.floor(index / 8)]! |= 1 << (7 - (index % 8));
  }
  return `u${base64url(await pipeBytes(bits, new CompressionStream("gzip")))}`;
}

/** Decodes an `encodedList` back to the raw bitstring, for verifiers and tests. */
export async function decodeBitstringStatusList(encoded: string): Promise<Uint8Array<ArrayBuffer>> {
  if (!encoded.startsWith("u")) throw new Error("encodedList must be multibase base64url (u)");
  return pipeBytes(unbase64url(encoded.slice(1)), new DecompressionStream("gzip"));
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
  readonly retiredKeys?: readonly ClrPublicKey[];
  /** Resolves the learner's L3 SIS/OneRoster identifier and the achievements offered for an archive. */
  readonly resolveSubject: (archive: ValidatedArchive, subject: SubjectRef) => Promise<{
    learner: ClrLearnerIdentitySource;
    assertions: readonly ClrAssertionInput[];
  }>;
  /** District-hosted W3C Bitstring Status List for revocation. */
  readonly statusList: ClrStatusList;
  /** Clock in milliseconds. */
  readonly now?: () => number;
}

/** Attest-compatible signed field-addressable assertion bundle exported alongside a CLR (ADR-0017). */
export interface AttestEducationAssertionBundle {
  readonly schema: "attest.education-assertions/v1";
  /** The bundle's own ID, under which its status entry is allocated. */
  readonly id: string;
  readonly issuer: string;
  readonly kid: string;
  readonly issuedAt: string;
  readonly subjectHash: string;
  readonly subjectSalt: string;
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

async function importPublicKey(jwk: ClrPublicJwk): Promise<CryptoKey> {
  return crypto.subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x } as never, { name: "Ed25519" }, true, ["verify"]);
}

/** Generates a fresh Ed25519 signing key pair for district CLR 2.0 issuance (K1 custody). */
export async function generateClrSigningKey(kid: string): Promise<ClrSigningKey> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const publicJwk = publicClrJwk(await crypto.subtle.exportKey("jwk", pair.publicKey) as ClrJwk, kid);
  return { kid, privateKey: pair.privateKey, publicKey: pair.publicKey, publicJwk };
}

/**
 * Imports the district's active issuing key from its private Ed25519 JWK (`kty`, `crv`, `x`, `d`,
 * and `kid`), as the installer stores it in a Worker secret. The private key is not extractable,
 * and the JWK's `x` must be the public half of its `d`. Errors never quote the key.
 */
export async function importClrSigningKey(jwk: ClrJwk): Promise<ClrSigningKey> {
  const kid = jwk.kid ?? "";
  const publicJwk = publicClrJwk(jwk, kid);
  if (typeof jwk.d !== "string" || !Ed25519X.safeParse(jwk.d).success) throw new Error("expected a private Ed25519 JWK");
  let privateKey: CryptoKey;
  try {
    privateKey = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x, d: jwk.d } as never, { name: "Ed25519" }, false, ["sign"]);
  } catch {
    throw new Error("expected a private Ed25519 JWK");
  }
  const publicKey = await importPublicKey(publicJwk);
  const probe = encoder.encode("educateos.clr-key-check/v1");
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, probe);
  if (!await crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, probe)) {
    throw new Error("the Ed25519 JWK's x is not the public half of its d");
  }
  return { kid, privateKey, publicKey, publicJwk };
}

const RetiredKeyList = z.array(z.looseObject({ kid: ClrKeyId, revoked: z.boolean().optional() })).max(50);

/**
 * Parses the district's retired issuing keys: a JSON array of public Ed25519 JWKs, each with its
 * `kid` and, for a compromised key, `revoked: true`. A private `d` is refused, so a private key is
 * never configured where only public ones belong. Errors never quote the value.
 */
export function parseClrRetiredKeys(text: string | undefined): ClrPublicKey[] {
  if (text === undefined || text.trim() === "") return [];
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("the retired CLR keys are not JSON");
  }
  const parsed = RetiredKeyList.safeParse(json);
  if (!parsed.success) throw new Error("the retired CLR keys are not a list of keyed JWKs");
  return parsed.data.map((entry) => {
    if ("d" in entry) throw new Error("a retired CLR key holds a private key");
    const publicJwk = publicClrJwk(entry as ClrJwk, entry.kid);
    return { kid: entry.kid, publicJwk, ...(entry.revoked === true ? { revoked: true } : {}) };
  });
}

function signingInput(header: unknown, payload: unknown): string {
  return `${base64url(encoder.encode(JSON.stringify(header)))}.${base64url(encoder.encode(JSON.stringify(payload)))}`;
}

async function signCompactEdDsa(payload: unknown, key: ClrSigningKey, typ: string): Promise<string> {
  // Plain JSON: a JWT is verified over the bytes it carries, so it needs no canonical form, and a
  // CLR of many nested credentials outgrows the canonical encoder's budget.
  const input = signingInput({ alg: "EdDSA", kid: key.kid, typ }, payload);
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, encoder.encode(input));
  return `${input}.${base64url(new Uint8Array(sig))}`;
}

/** Verifies a compact EdDSA CLR VC-JWT against published public keys. */
export async function verifyClrVcJwt(
  jwt: string,
  keys: readonly ClrPublicKey[],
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
  let cryptoKey: CryptoKey;
  try {
    cryptoKey = await importPublicKey(publicClrJwk(key.publicJwk, key.kid));
  } catch {
    return { valid: false, reason: "unknown_key" };
  }
  const ok = await crypto.subtle.verify({ name: "Ed25519" }, cryptoKey, unbase64url(s), encoder.encode(`${h}.${p}`));
  if (!ok) return { valid: false, reason: "invalid_signature" };
  return { valid: true, header: { alg: header.alg, kid: header.kid, typ: header.typ }, payload };
}

const OB_CONTEXT = OB_V3_CONTEXT_URL;
const VC_CONTEXT = VC_V2_CONTEXT_URL;
/** The W3C Controlled Identifiers context the issuer profile names for its verification methods. Served, never resolved here. */
const CID_CONTEXT = "https://www.w3.org/ns/cid/v1";

/** The raw public key bytes of an Ed25519 JWK's `x`. */
function rawEd25519(jwk: ClrPublicJwk): Uint8Array<ArrayBuffer> {
  return unbase64url(jwk.x);
}

/**
 * District-owned 1EdTech CLR 2.0 / Open Badges 3.0 credential issuer (ADR-0009, ADR-0017).
 *
 * Signs each teacher-approved A1/A2 `AchievementCredential` and wraps them in a signed
 * `ClrCredential` with `partial: true`, an L3 salted hashed SIS/OneRoster identifier, and a W3C
 * Bitstring Status List entry. Also produces the district's public verification documents
 * (`/.well-known/did.json`, `/.well-known/jwks.json`, the issuer profile and the signed status
 * list credential) and Attest-compatible signed education assertion bundles.
 */
export class DistrictClrIssuer implements ClrIssuer {
  readonly #origin: string;
  readonly #options: DistrictClrIssuerOptions;
  readonly #now: () => number;
  readonly #published: readonly { kid: string; publicJwk: ClrPublicJwk; revoked: boolean }[];

  constructor(options: DistrictClrIssuerOptions) {
    const url = new URL(options.districtOrigin);
    if (url.protocol !== "https:" || url.origin !== options.districtOrigin) {
      throw new Error("districtOrigin must be a bare https:// origin");
    }
    const listUrl = new URL(options.statusList.listUrl);
    if (listUrl.origin !== url.origin) throw new Error("The status list must be published on the district's origin");
    this.#origin = url.origin;
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#published = [options.activeKey, ...(options.retiredKeys ?? [])].map((key) => ({
      kid: key.kid,
      publicJwk: publicClrJwk(key.publicJwk, key.kid),
      revoked: key.revoked === true,
    }));
    if (new Set(this.#published.map((k) => k.kid)).size !== this.#published.length) {
      throw new Error("CLR key IDs must be unique across the active and retired keys");
    }
  }

  /** The district's issuer profile URL (and `controller` for every published verification method). */
  get issuerId(): string {
    return `${this.#origin}/credentials/issuer`;
  }

  /** The URL of the district's status list credential. */
  get statusListUrl(): string {
    return this.#options.statusList.listUrl;
  }

  /** Every key verifiers should accept or recognize, active first, as `verifyClrVcJwt` takes them. */
  publicKeys(): ClrPublicKey[] {
    return this.#published.map(({ kid, publicJwk, revoked }) => ({ kid, publicJwk, ...(revoked ? { revoked: true } : {}) }));
  }

  /** Public JWK Set served at `/.well-known/jwks.json`; keeps retired public keys published. */
  jwksDocument(): { keys: (ClrPublicJwk & { revoked?: true })[] } {
    return { keys: this.#published.map(({ publicJwk, revoked }) => ({ ...publicJwk, ...(revoked ? { revoked: true as const } : {}) })) };
  }

  /** Public `did:web` document served at `/.well-known/did.json` with HTTPS verification methods. */
  didDocument(): Record<string, unknown> {
    const verificationMethod = this.#published.map((entry) => ({
      id: `${this.issuerId}#${entry.kid}`,
      type: "JsonWebKey2020",
      controller: this.issuerId,
      publicKeyJwk: entry.publicJwk,
      ...(entry.revoked ? { revoked: true } : {}),
    }));
    return {
      "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/suites/jws-2020/v1"],
      // did:web percent-encodes a port's colon (did:web method §3.2).
      id: `did:web:${encodeURIComponent(new URL(this.#origin).host)}`,
      controller: this.issuerId,
      verificationMethod,
      assertionMethod: verificationMethod.filter((m) => !("revoked" in m)).map((m) => m.id),
    };
  }

  /** The URL of the verification method of key `kid`: under the issuer profile, which lists it. */
  verificationMethodId(kid: string): string {
    return `${this.issuerId}#${kid}`;
  }

  /**
   * The issuer `Profile` served at {@link issuerId}. It is also the controller document of every
   * key's verification method (W3C Controlled Identifiers 1.0): each key as a `Multikey`, with only
   * the unrevoked ones under `assertionMethod`, so an `eddsa-rdfc-2022` proof's verification method
   * dereferences to a key the issuer controls.
   */
  issuerProfile(): Record<string, unknown> {
    const verificationMethod = this.#published.map((entry) => ({
      id: this.verificationMethodId(entry.kid),
      type: "Multikey",
      controller: this.issuerId,
      publicKeyMultibase: ed25519PublicKeyMultibase(rawEd25519(entry.publicJwk)),
    }));
    return {
      "@context": [VC_CONTEXT, OB_CONTEXT, CID_CONTEXT],
      ...this.#profile(),
      verificationMethod,
      // A revoked key stays listed, so it is recognized, but asserts nothing.
      assertionMethod: this.#published.filter((entry) => !entry.revoked).map((entry) => this.verificationMethodId(entry.kid)),
    };
  }

  #profile() {
    return { id: this.issuerId, type: ["Profile"], name: this.#options.districtName, url: this.#origin };
  }

  #activeKey(): ClrSigningKey {
    if (this.#options.activeKey.revoked === true) {
      throw new EducateOsError("unavailable", "The district's active credential key is revoked: rotate to a new key before issuing.");
    }
    return this.#options.activeKey;
  }

  /**
   * The district's signed `BitstringStatusListCredential` (a VC-JWT) with the entries in `revoked`
   * set, served at the status list URL every issued credential names.
   */
  async statusListCredential(revoked: Iterable<number>, size = BITSTRING_MIN_ENTRIES): Promise<string> {
    const key = this.#activeKey();
    const iat = Math.floor(this.#now() / 1000);
    const listUrl = this.#options.statusList.listUrl;
    const vc = {
      "@context": [VC_CONTEXT],
      id: listUrl,
      type: ["VerifiableCredential", "BitstringStatusListCredential"],
      issuer: this.issuerId,
      validFrom: new Date(this.#now()).toISOString(),
      credentialSubject: {
        id: `${listUrl}#list`,
        type: "BitstringStatusList",
        statusPurpose: "revocation",
        encodedList: await encodeBitstringStatusList(revoked, size),
      },
    };
    return signCompactEdDsa({ iss: this.issuerId, jti: listUrl, iat, nbf: iat, vc }, key, "vc+jwt");
  }

  async #approved(archive: ValidatedArchive, subject: SubjectRef): Promise<{ learner: ClrLearnerIdentitySource; assertions: ClrAssertionInput[] }> {
    if (archive.manifest.subject !== subject) {
      throw new EducateOsError("validation-failed", "CLR subject does not match the archive's learner.");
    }
    const resolved = await this.#options.resolveSubject(archive, subject);
    const learner = ClrLearnerIdentity.safeParse(resolved.learner);
    if (!learner.success) throw new EducateOsError("validation-failed", "The learner has no SIS or OneRoster identifier to assert.");
    const assertions: ClrAssertionInput[] = [];
    for (const offered of resolved.assertions) {
      const parsed = ClrAssertionInput.safeParse(offered);
      if (!parsed.success) throw new EducateOsError("validation-failed", "An achievement offered for the CLR is malformed.");
      // Unapproved (AI-suggested or unreleased) achievements are left out, never asserted.
      if (parsed.data.teacherApproved === true) assertions.push(parsed.data);
    }
    if (assertions.length === 0) {
      throw new EducateOsError("not-found", "Cannot issue an empty CLR: at least one teacher-approved achievement is required.");
    }
    if (assertions.length > CLR_MAX_ASSERTIONS) {
      throw new EducateOsError("validation-failed", `A CLR asserts at most ${CLR_MAX_ASSERTIONS} achievements.`);
    }
    return { learner: learner.data, assertions };
  }

  /**
   * Issues a signed CLR 2.0 credential for the approved achievements in `archive`: a compact
   * `application/vc+jwt` unless `options.mediaType` asks for `application/vc+ld+json`, whose
   * credentials (the CLR and each nested achievement) carry an embedded `eddsa-rdfc-2022` proof.
   */
  async issue(archive: ValidatedArchive, subject: SubjectRef, options: ClrIssueOptions = {}): Promise<SignedClrCredential> {
    const mediaType = options.mediaType ?? "application/vc+jwt";
    const key = this.#activeKey();
    const { learner, assertions } = await this.#approved(archive, subject);
    const issuedAt = new Date(this.#now()).toISOString();
    const iat = Math.floor(this.#now() / 1000);
    const pairwiseSubjectId = `urn:uuid:${crypto.randomUUID()}`;
    const salt = randomSaltHex();
    const identityObject = {
      type: "IdentityObject",
      hashed: true,
      salt,
      identityHash: `sha256$${await attestSha256Hex(`${learner.sourcedId}${salt}`)}`,
      identityType: learner.identityType,
    };
    const clrId = `${this.#origin}/credentials/clr/${crypto.randomUUID()}`;
    const statusListIndex = await this.#options.statusList.allocate(clrId);
    const credentialStatus = {
      id: `${this.#options.statusList.listUrl}#${statusListIndex}`,
      type: "BitstringStatusListEntry",
      statusPurpose: "revocation",
      statusListIndex: String(statusListIndex),
      statusListCredential: this.#options.statusList.listUrl,
    };
    const issuerProfile = this.#profile();

    // Nest each signed AchievementCredential (OB 3.0) inside ClrSubject.verifiableCredential. Each
    // carries the CLR's status entry, so revoking the CLR revokes what was extracted from it too.
    const nestedAchievements: (string | JsonLdDocument)[] = [];
    const signer = { privateKey: key.privateKey, verificationMethod: this.verificationMethodId(key.kid), created: issuedAt.replace(/\.\d{3}Z$/, "Z") };
    for (const assertion of assertions) {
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
          alignment: [{
            type: ["Alignment"],
            targetType: "CFItem",
            targetUrl: assertion.caseItemUri,
            targetName: assertion.name,
            ...(assertion.code === undefined ? {} : { targetCode: assertion.code }),
          }],
        };
      const achievementCredential = {
        "@context": [VC_CONTEXT, OB_CONTEXT],
        id: credentialId,
        type: ["VerifiableCredential", "AchievementCredential"],
        issuer: issuerProfile,
        validFrom: issuedAt,
        credentialStatus,
        credentialSubject: {
          id: pairwiseSubjectId,
          type: ["AchievementSubject"],
          identifier: [identityObject],
          achievement,
          result: [{ type: ["Result"], status: assertion.kind === "course-completion" ? "Completed" : "Attained" }],
        },
      };
      nestedAchievements.push(mediaType === "application/vc+ld+json"
        ? await addEddsaRdfc2022Proof(achievementCredential, signer, CLR_JSONLD_CONTEXTS)
        : await signCompactEdDsa(
          { iss: this.issuerId, sub: pairwiseSubjectId, jti: credentialId, iat, nbf: iat, vc: achievementCredential },
          key,
          "vc+jwt",
        ));
    }

    const clrCredential = {
      // The OB context too: the issuer profile and the subject's IdentityObject are Open Badges terms.
      "@context": [VC_CONTEXT, CLR_V2_CONTEXT_URL, OB_CONTEXT],
      id: clrId,
      type: ["VerifiableCredential", "ClrCredential"],
      issuer: issuerProfile,
      name: `${this.#options.districtName} Learner Record`,
      validFrom: issuedAt,
      partial: true,
      credentialStatus,
      credentialSubject: {
        id: pairwiseSubjectId,
        type: ["ClrSubject"],
        identifier: [identityObject],
        verifiableCredential: nestedAchievements,
      },
    };

    if (mediaType === "application/vc+ld+json") {
      const secured = await addEddsaRdfc2022Proof(clrCredential, signer, CLR_JSONLD_CONTEXTS);
      return { mediaType, bytes: encoder.encode(JSON.stringify(secured)) };
    }
    const jwt = await signCompactEdDsa(
      { iss: this.issuerId, sub: pairwiseSubjectId, jti: clrId, iat, nbf: iat, vc: clrCredential },
      key,
      "vc+jwt",
    );
    return { mediaType: "application/vc+jwt", bytes: encoder.encode(jwt) };
  }

  /**
   * Exports Attest-compatible signed field-addressable education assertions over the same
   * teacher-approved A1/A2 records, suitable for privacy-preserving selective disclosure (ADR-0017).
   */
  async exportAttestEducationAssertions(
    archive: ValidatedArchive,
    subject: SubjectRef,
  ): Promise<AttestEducationAssertionBundle> {
    const key = this.#activeKey();
    const { learner, assertions } = await this.#approved(archive, subject);
    const issuedAt = new Date(this.#now()).toISOString();
    const salt = randomSaltHex();
    const id = `urn:uuid:${crypto.randomUUID()}`;
    const statusListIndex = await this.#options.statusList.allocate(id);
    const body = {
      schema: "attest.education-assertions/v1" as const,
      id,
      issuer: this.issuerId,
      kid: key.kid,
      issuedAt,
      subjectHash: `sha256$${await attestSha256Hex(`${learner.sourcedId}${salt}`)}`,
      subjectSalt: salt,
      statusListUrl: this.#options.statusList.listUrl,
      statusListIndex,
      archiveExportId: archive.manifest.exportId,
      claims: assertions.map((a) =>
        a.kind === "course-completion"
          ? { id: a.id, kind: a.kind, name: a.courseTitle, status: "Completed" as const, timestamp: a.completedAt }
          : { id: a.id, kind: a.kind, name: a.name, status: "Attained" as const, timestamp: a.attainedAt, caseItemUri: a.caseItemUri },
      ),
    };
    const sig = await crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, encoder.encode(attestCanonicalJson(body)));
    return { ...body, signature: base64url(new Uint8Array(sig)) };
  }
}
