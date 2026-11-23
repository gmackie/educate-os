// `eddsa-rdfc-2022` Data Integrity proofs (ADR-0009 P1): the W3C test vector reproduced byte for
// byte, the district's CLR proofs checked by Digital Bazaar's independent verifier as well as our
// own, and the bundled contexts held to the documents they were taken from.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DataIntegrityProof } from "@digitalbazaar/data-integrity";
import { cryptosuite as eddsaRdfc2022 } from "@digitalbazaar/eddsa-rdfc-2022-cryptosuite";
import jsigs from "jsonld-signatures";
import { describe, expect, it } from "vitest";
import {
  addEddsaRdfc2022Proof,
  base58btc,
  canonizeRdfc,
  CLR_JSONLD_CONTEXT_DIGESTS,
  CLR_JSONLD_CONTEXTS,
  ClrBitstringStatusList,
  DistrictClrIssuer,
  ed25519PublicKeyFromMultibase,
  generateClrSigningKey,
  unbase58btc,
  verifyEddsaRdfc2022Proof,
  type JsonLdDocument,
  type ValidatedArchive,
} from "../src/index.ts";

// W3C VC Data Integrity EdDSA Cryptosuites v1.0, test vectors for `eddsa-rdfc-2022`
// (https://github.com/w3c/vc-di-eddsa/tree/main/TestVectors, retrieved 2026-11-22).
const VECTOR = {
  publicKeyMultibase: "z6MkrJVnaZkeFzdQyMZu1cgjg7k1pZZ6pvBQ7XJPt4swbTQ2",
  privateKeyMultibase: "z3u2en7t5LR2WtQH5PfFqMqwVHBeXouLzo6haApm8XHqvjxq",
  unsigned: {
    "@context": ["https://www.w3.org/ns/credentials/v2", "https://www.w3.org/ns/credentials/examples/v2"],
    id: "urn:uuid:58172aac-d8ba-11ed-83dd-0b3aef56cc33",
    type: ["VerifiableCredential", "AlumniCredential"],
    name: "Alumni Credential",
    description: "A minimum viable example of an Alumni Credential.",
    issuer: "https://vc.example/issuers/5678",
    validFrom: "2023-01-01T00:00:00Z",
    credentialSubject: { id: "did:example:abcdefgh", alumniOf: "The School of Examples" },
  },
  created: "2023-02-24T23:36:38Z",
  verificationMethod: "did:key:z6MkrJVnaZkeFzdQyMZu1cgjg7k1pZZ6pvBQ7XJPt4swbTQ2#z6MkrJVnaZkeFzdQyMZu1cgjg7k1pZZ6pvBQ7XJPt4swbTQ2",
  canonicalDocument: [
    `<did:example:abcdefgh> <https://www.w3.org/ns/credentials/examples#alumniOf> "The School of Examples" .`,
    `<urn:uuid:58172aac-d8ba-11ed-83dd-0b3aef56cc33> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://www.w3.org/2018/credentials#VerifiableCredential> .`,
    `<urn:uuid:58172aac-d8ba-11ed-83dd-0b3aef56cc33> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://www.w3.org/ns/credentials/examples#AlumniCredential> .`,
    `<urn:uuid:58172aac-d8ba-11ed-83dd-0b3aef56cc33> <https://schema.org/description> "A minimum viable example of an Alumni Credential." .`,
    `<urn:uuid:58172aac-d8ba-11ed-83dd-0b3aef56cc33> <https://schema.org/name> "Alumni Credential" .`,
    `<urn:uuid:58172aac-d8ba-11ed-83dd-0b3aef56cc33> <https://www.w3.org/2018/credentials#credentialSubject> <did:example:abcdefgh> .`,
    `<urn:uuid:58172aac-d8ba-11ed-83dd-0b3aef56cc33> <https://www.w3.org/2018/credentials#issuer> <https://vc.example/issuers/5678> .`,
    `<urn:uuid:58172aac-d8ba-11ed-83dd-0b3aef56cc33> <https://www.w3.org/2018/credentials#validFrom> "2023-01-01T00:00:00Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .`,
    "",
  ].join("\n"),
  proofValue: "z2YwC8z3ap7yx1nZYCg4L3j3ApHsF8kgPdSb5xoS1VR7vPG3F561B52hYnQF9iseabecm3ijx4K1FBTQsCZahKZme",
} as const;
/** The vector's second context, the W3C examples vocabulary, bundled for the vector only. */
const VECTOR_CONTEXTS = { ...CLR_JSONLD_CONTEXTS, "https://www.w3.org/ns/credentials/examples/v2": { "@context": { "@vocab": "https://www.w3.org/ns/credentials/examples#" } } };

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** The vector's key pair as Web Crypto keys: the private multikey is `0x8026` and the 32-byte seed. */
async function vectorKeys() {
  const seed = unbase58btc(VECTOR.privateKeyMultibase.slice(1));
  expect(Array.from(seed.subarray(0, 2))).toEqual([0x80, 0x26]);
  const x = b64url(ed25519PublicKeyFromMultibase(VECTOR.publicKeyMultibase));
  const privateKey = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x, d: b64url(seed.slice(2)) }, { name: "Ed25519" }, false, ["sign"]);
  return { privateKey };
}

// What an outside verifier holds itself: the W3C Controlled Identifiers and Multikey contexts
// (https://www.w3.org/ns/cid/v1, https://w3id.org/security/multikey/v1, retrieved 2026-11-22),
// which the district's issuer profile and key documents name. The district never resolves them.
const VERIFIER_CONTEXTS: Record<string, unknown> = {
  "https://www.w3.org/ns/cid/v1": JSON.parse(readFileSync(new URL("fixtures/cid-v1.jsonld", import.meta.url), "utf8")),
  "https://w3id.org/security/multikey/v1": JSON.parse(readFileSync(new URL("fixtures/multikey-v1.jsonld", import.meta.url), "utf8")),
};

/**
 * A JSON-LD document loader as an outside verifier would build it: the contexts, and the
 * district's published issuer profile, whose fragments are its verification methods.
 */
function verifierLoader(issuer: DistrictClrIssuer) {
  const profile = issuer.issuerProfile() as { id: string; verificationMethod: { id: string }[] };
  const contexts: Record<string, unknown> = { ...CLR_JSONLD_CONTEXTS, ...VERIFIER_CONTEXTS };
  return async (url: string) => {
    if (url in contexts) return { contextUrl: null, documentUrl: url, document: structuredClone(contexts[url]) };
    if (url === profile.id) return { contextUrl: null, documentUrl: url, document: structuredClone(profile) };
    const method = profile.verificationMethod.find((m) => m.id === url);
    if (method !== undefined) return { contextUrl: null, documentUrl: url, document: { "@context": "https://w3id.org/security/multikey/v1", ...method } };
    throw new Error(`verifier loader: ${url} is not known`);
  };
}

async function clrIssuer() {
  const key = await generateClrSigningKey("clr-2026");
  return new DistrictClrIssuer({
    districtOrigin: "https://district.example",
    districtName: "Northfield",
    activeKey: key,
    statusList: new ClrBitstringStatusList("https://district.example/credentials/status/1"),
    now: () => Date.parse("2026-06-15T12:00:00.000Z"),
    resolveSubject: async () => ({
      learner: { identityType: "oneRosterSourcedId", sourcedId: "or-amara" },
      assertions: [
        { kind: "course-completion", id: "crs_bio", courseTitle: "Biology I", termName: "Spring 2026", completedAt: "2026-06-10T15:00:00.000Z", teacherApproved: true },
        {
          kind: "competency", id: "urn:educateos:catalog:ccss-ela:W.9-10.1", name: "W.9-10.1", code: "W.9-10.1",
          description: "Write arguments to support claims.", caseItemUri: "urn:educateos:catalog:ccss-ela:W.9-10.1",
          attainedAt: "2026-06-01T00:00:00.000Z", teacherApproved: true,
        },
      ],
    }),
  });
}

const ARCHIVE = { manifest: { subject: "learner-0123456789abcdef", exportId: "0".repeat(32) } } as unknown as ValidatedArchive;

describe("eddsa-rdfc-2022 (W3C test vector)", () => {
  it("canonicalizes the vector's credential and reproduces its proof value exactly", async () => {
    expect(await canonizeRdfc(VECTOR.unsigned, VECTOR_CONTEXTS)).toBe(VECTOR.canonicalDocument);
    const signed = await addEddsaRdfc2022Proof(structuredClone(VECTOR.unsigned), { ...(await vectorKeys()), created: VECTOR.created, verificationMethod: VECTOR.verificationMethod }, VECTOR_CONTEXTS);
    expect(signed.proof.proofValue).toBe(VECTOR.proofValue);
    const resolveKey = async (id: string) => (id === VECTOR.verificationMethod ? ed25519PublicKeyFromMultibase(VECTOR.publicKeyMultibase) : undefined);
    expect(await verifyEddsaRdfc2022Proof(signed, resolveKey, VECTOR_CONTEXTS)).toEqual({ valid: true, verificationMethod: VECTOR.verificationMethod });
  });

  it("round-trips base58btc, leading zeros included", () => {
    for (const bytes of [new Uint8Array([]), new Uint8Array([0, 0, 1, 2, 255]), crypto.getRandomValues(new Uint8Array(64))]) {
      expect([...unbase58btc(base58btc(bytes))]).toEqual([...bytes]);
    }
  });
});

describe("bundled JSON-LD contexts", () => {
  it("are byte for byte the documents retrieved from their URLs", () => {
    for (const [url, document] of Object.entries(CLR_JSONLD_CONTEXTS)) {
      expect(createHash("sha256").update(JSON.stringify(document)).digest("hex"), url).toBe(CLR_JSONLD_CONTEXT_DIGESTS[url]);
    }
  });

  it("are the only contexts resolved: anything else is refused, never fetched", async () => {
    await expect(canonizeRdfc({ "@context": "https://evil.example/context.json", name: "x" }, CLR_JSONLD_CONTEXTS))
      .rejects.toMatchObject({ details: { cause: { message: expect.stringMatching(/not bundled; contexts are never fetched/) } } });
  });

  it("refuse a term no context defines (safe mode), so nothing goes unsigned", async () => {
    await expect(canonizeRdfc({ "@context": ["https://www.w3.org/ns/credentials/v2"], type: ["VerifiableCredential"], notATerm: "dropped" }, CLR_JSONLD_CONTEXTS)).rejects.toThrow();
  });
});

describe("district CLR with embedded proofs (ADR-0009 P1)", () => {
  it("is verified by Digital Bazaar's verifier, the CLR and each nested achievement, and refused when tampered", async () => {
    const issuer = await clrIssuer();
    const signed = await issuer.issue(ARCHIVE, "learner-0123456789abcdef" as never, { mediaType: "application/vc+ld+json" });
    expect(signed.mediaType).toBe("application/vc+ld+json");
    const clr = JSON.parse(new TextDecoder().decode(signed.bytes)) as JsonLdDocument & {
      type: string[];
      partial: boolean;
      proof: { verificationMethod: string };
      credentialSubject: { verifiableCredential: (JsonLdDocument & { credentialSubject: { achievement: { achievementType: string; alignment?: { targetCode: string }[] } } })[] };
    };
    expect(clr.type).toEqual(["VerifiableCredential", "ClrCredential"]);
    expect(clr.partial).toBe(true);
    expect(clr.proof.verificationMethod).toBe("https://district.example/credentials/issuer#clr-2026");

    const suite = new DataIntegrityProof({ cryptosuite: eddsaRdfc2022 });
    const purpose = new jsigs.purposes.AssertionProofPurpose();
    const documentLoader = verifierLoader(issuer);
    const verify = (document: unknown) => jsigs.verify(document, { suite, purpose, documentLoader });

    const outer = await verify(clr);
    expect(outer.verified, JSON.stringify(outer.error ?? outer.results?.[0]?.error)).toBe(true);
    expect(clr.credentialSubject.verifiableCredential.map((c) => c.credentialSubject.achievement.achievementType).toSorted()).toEqual(["Competency", "Course"]);
    for (const nested of clr.credentialSubject.verifiableCredential) {
      const result = await verify(nested);
      expect(result.verified, JSON.stringify(result.error)).toBe(true);
    }
    const competency = clr.credentialSubject.verifiableCredential.find((c) => c.credentialSubject.achievement.achievementType === "Competency")!;
    expect(competency.credentialSubject.achievement.alignment?.[0]?.targetCode).toBe("W.9-10.1");

    const tampered = structuredClone(clr);
    tampered.credentialSubject.verifiableCredential.pop();
    expect((await verify(tampered)).verified).toBe(false);
    // A key the issuer no longer asserts with is refused.
    const revoked = new DistrictClrIssuer({
      districtOrigin: "https://district.example", districtName: "Northfield", activeKey: await generateClrSigningKey("clr-2027"),
      retiredKeys: [{ ...issuer.publicKeys()[0]!, revoked: true }],
      statusList: new ClrBitstringStatusList("https://district.example/credentials/status/1"), resolveSubject: async () => { throw new Error("unused"); },
    });
    expect((await jsigs.verify(clr, { suite, purpose, documentLoader: verifierLoader(revoked) })).verified).toBe(false);
  });

  it("keeps the JWT the default", async () => {
    const signed = await (await clrIssuer()).issue(ARCHIVE, "learner-0123456789abcdef" as never);
    expect(signed.mediaType).toBe("application/vc+jwt");
    expect(new TextDecoder().decode(signed.bytes).split(".")).toHaveLength(3);
  });
});
