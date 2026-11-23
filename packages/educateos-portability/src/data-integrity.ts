// W3C VC Data Integrity `eddsa-rdfc-2022` embedded proofs (VC Data Integrity EdDSA Cryptosuites
// v1.0, §3.3), the proof ADR-0009 recommends (P1) for a district's CLR 2.0 credentials.
//
// RDF Dataset Canonicalization (RDFC-1.0) and JSON-LD expansion are Digital Bazaar's `jsonld` (and
// its `rdf-canonize`), never hand-rolled. Documents are canonicalized in JSON-LD safe mode, so a
// term no context defines fails the proof instead of silently going unsigned, and every context is
// resolved from memory (`jsonld-contexts.ts`): a URL not bundled is refused, nothing is fetched.
// Hashing and signing are Web Crypto's SHA-256 and Ed25519, with the district's issuing key.
// oxlint-disable-next-line typescript/triple-slash-reference -- every package compiling these sources needs the bundle's typing, and a declaration file cannot be imported for its ambient module
/// <reference path="./jsonld.d.ts" />
// The package's own prebuilt bundle, not its Node entry: that one loads an HTTP document loader
// (`@digitalbazaar/http-client`, then `undici` and its WebAssembly) that a Worker cannot start and
// these proofs never use. The bundle is the browser build of the same version, with the browser
// platform (no loader is ever called: ours is the only one) and `rdf-canonize` hashing with Web Crypto.
//
// It is loaded on the first canonicalization, not imported: the bundle carries core-js polyfills
// that install themselves on the global built-ins wherever one is missing (`Uint8Array.prototype
// .toBase64` on Node 24, for one), and an import would install them in every program that imports
// this package. jose takes a present `toBase64` as native and calls it on arrays from other realms,
// which have none, so the demo's Clever sign-in broke in jsdom when only `clr-issuer.ts` needed this.
let jsonldBundle: Promise<typeof import("jsonld/dist/jsonld.esm.min.js").default> | undefined;
function loadJsonld() {
  jsonldBundle ??= import("jsonld/dist/jsonld.esm.min.js").then((module) => module.default);
  return jsonldBundle;
}

/** A JSON-LD context document, as a loader resolves it. */
export type JsonLdContexts = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** The proof options of an `eddsa-rdfc-2022` proof, as the credential carries them. */
export interface DataIntegrityProof {
  type: "DataIntegrityProof";
  cryptosuite: "eddsa-rdfc-2022";
  created: string;
  verificationMethod: string;
  proofPurpose: "assertionMethod";
  proofValue: string;
}

/** A JSON-LD document's top level. */
export type JsonLdDocument = Record<string, unknown> & { "@context": unknown };

/** A document loader over `contexts` alone. Any other URL is refused, so nothing is ever fetched. */
export function staticDocumentLoader(contexts: JsonLdContexts) {
  return async (url: string) => {
    const document = contexts[url];
    if (document === undefined) throw new Error(`JSON-LD context ${url} is not bundled; contexts are never fetched`);
    return { contextUrl: null, documentUrl: url, document: structuredClone(document) };
  };
}

/** The RDFC-1.0 canonical N-Quads of `document`, its contexts resolved from `contexts` in safe mode. */
export async function canonizeRdfc(document: Record<string, unknown>, contexts: JsonLdContexts): Promise<string> {
  const jsonld = await loadJsonld();
  return jsonld.canonize(document, {
    algorithm: "RDFC-1.0",
    format: "application/n-quads",
    documentLoader: staticDocumentLoader(contexts),
    safe: true,
  });
}

const encoder = new TextEncoder();
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Base58 (Bitcoin alphabet) of `bytes`, leading zero bytes as `1`s. */
export function base58btc(bytes: Uint8Array): string {
  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i += 1) {
      carry += digits[i]! << 8;
      digits[i] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "";
  for (const byte of bytes) {
    if (byte !== 0) break;
    out += "1";
  }
  for (let i = digits.length - 1; i >= 0; i -= 1) out += BASE58_ALPHABET[digits[i]!];
  return out;
}

/** Decodes Base58 (Bitcoin alphabet). Throws on any other character. */
export function unbase58btc(text: string): Uint8Array<ArrayBuffer> {
  const bytes: number[] = [];
  for (const char of text) {
    let carry = BASE58_ALPHABET.indexOf(char);
    if (carry < 0) throw new Error("not base58btc");
    for (let i = 0; i < bytes.length; i += 1) {
      carry += bytes[i]! * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (const char of text) {
    if (char !== "1") break;
    bytes.push(0);
  }
  return new Uint8Array(bytes.toReversed());
}

/** The multicodec prefix of an Ed25519 public key (`ed25519-pub`, 0xed as a varint). */
const ED25519_PUB_PREFIX = [0xed, 0x01];

/** The `publicKeyMultibase` of a raw 32-byte Ed25519 public key, as a `Multikey` carries it. */
export function ed25519PublicKeyMultibase(raw: Uint8Array): string {
  if (raw.length !== 32) throw new Error("expected a 32-byte Ed25519 public key");
  return `z${base58btc(new Uint8Array([...ED25519_PUB_PREFIX, ...raw]))}`;
}

/** The raw 32-byte Ed25519 public key in a `publicKeyMultibase`. Throws for anything else. */
export function ed25519PublicKeyFromMultibase(multibase: string): Uint8Array<ArrayBuffer> {
  if (!multibase.startsWith("z")) throw new Error("expected a base58btc multibase key");
  const bytes = unbase58btc(multibase.slice(1));
  if (bytes.length !== 34 || bytes[0] !== ED25519_PUB_PREFIX[0] || bytes[1] !== ED25519_PUB_PREFIX[1]) throw new Error("expected an Ed25519 Multikey");
  return bytes.slice(2);
}

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

/**
 * The bytes an `eddsa-rdfc-2022` proof signs (§3.3.4–3.3.6): SHA-256 of the canonical proof
 * configuration, then SHA-256 of the canonical document, both canonicalized with RDFC-1.0.
 */
async function hashData(unsecured: JsonLdDocument, options: Omit<DataIntegrityProof, "proofValue">, contexts: JsonLdContexts): Promise<Uint8Array<ArrayBuffer>> {
  const proofConfig = { "@context": unsecured["@context"], ...options };
  const [canonicalConfig, canonicalDocument] = await Promise.all([canonizeRdfc(proofConfig, contexts), canonizeRdfc(unsecured, contexts)]);
  const [configHash, documentHash] = await Promise.all([sha256(canonicalConfig), sha256(canonicalDocument)]);
  const combined = new Uint8Array(configHash.length + documentHash.length);
  combined.set(configHash, 0);
  combined.set(documentHash, configHash.length);
  return combined;
}

/** What adding a proof takes. */
export interface DataIntegritySigner {
  /** The Ed25519 private key that signs. */
  privateKey: CryptoKey;
  /** The URL of the verification method that holds its public key. */
  verificationMethod: string;
  /** The proof's `created`, an XML Schema date-time. */
  created: string;
}

/**
 * `document` with an `eddsa-rdfc-2022` `DataIntegrityProof` added (§3.3.1 Add Proof), for the
 * `assertionMethod` purpose. The document must have no proof yet, and every context it names must
 * be in `contexts`.
 */
export async function addEddsaRdfc2022Proof<T extends JsonLdDocument>(document: T, signer: DataIntegritySigner, contexts: JsonLdContexts): Promise<T & { proof: DataIntegrityProof }> {
  if ("proof" in document) throw new Error("the document already has a proof");
  const options = {
    type: "DataIntegrityProof" as const,
    cryptosuite: "eddsa-rdfc-2022" as const,
    created: signer.created,
    verificationMethod: signer.verificationMethod,
    proofPurpose: "assertionMethod" as const,
  };
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, signer.privateKey, await hashData(document, options, contexts));
  return { ...document, proof: { ...options, proofValue: `z${base58btc(new Uint8Array(signature))}` } };
}

/**
 * Verifies a document's single `eddsa-rdfc-2022` proof (§3.3.2 Verify Proof) against the raw
 * Ed25519 public key `resolveKey` gives for its verification method, or `undefined` for one it
 * does not know.
 */
export async function verifyEddsaRdfc2022Proof(
  secured: JsonLdDocument,
  resolveKey: (verificationMethod: string) => Promise<Uint8Array<ArrayBuffer> | undefined>,
  contexts: JsonLdContexts,
): Promise<{ valid: true; verificationMethod: string } | { valid: false; reason: string }> {
  const { proof, ...unsecured } = secured as JsonLdDocument & { proof?: unknown };
  if (typeof proof !== "object" || proof === null || Array.isArray(proof)) return { valid: false, reason: "no_proof" };
  const { proofValue, ...options } = proof as Partial<DataIntegrityProof>;
  if (options.type !== "DataIntegrityProof" || options.cryptosuite !== "eddsa-rdfc-2022" || options.proofPurpose !== "assertionMethod"
    || typeof options.verificationMethod !== "string" || typeof options.created !== "string" || typeof proofValue !== "string" || !proofValue.startsWith("z")) {
    return { valid: false, reason: "unsupported_proof" };
  }
  const raw = await resolveKey(options.verificationMethod);
  if (raw === undefined) return { valid: false, reason: "unknown_key" };
  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = unbase58btc(proofValue.slice(1));
  } catch {
    return { valid: false, reason: "malformed_proof" };
  }
  let data: Uint8Array<ArrayBuffer>;
  try {
    data = await hashData(unsecured as JsonLdDocument, options as Omit<DataIntegrityProof, "proofValue">, contexts);
  } catch {
    return { valid: false, reason: "not_canonicalizable" };
  }
  const key = await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
  if (!await crypto.subtle.verify({ name: "Ed25519" }, key, signature, data)) return { valid: false, reason: "invalid_signature" };
  return { valid: true, verificationMethod: options.verificationMethod };
}
