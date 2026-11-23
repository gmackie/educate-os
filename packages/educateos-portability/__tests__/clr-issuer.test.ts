import { describe, expect, it } from "vitest";
import { EducateOsError } from "@educateos/contracts";
import { attestSha256Hex } from "@educateos/policy";
import {
  BITSTRING_MIN_ENTRIES,
  ClrBitstringStatusList,
  decodeBitstringStatusList,
  DistrictClrIssuer,
  encodeBitstringStatusList,
  generateClrSigningKey,
  importClrSigningKey,
  parseClrRetiredKeys,
  statusBitSet,
  validateArchive,
  verifyClrVcJwt,
  type ClrAssertionInput,
  type ClrJwk,
  type ClrSigningKey,
  type DistrictClrIssuerOptions,
} from "../src/index.ts";
import { amarasYear } from "./scenario.ts";
import { P, setup } from "./setup.ts";

const DISTRICT_ORIGIN = "https://northfield.educateos.io";
const SIS_ID = "SIS-STUDENT-99421";

async function makeValidatedArchive() {
  const w = setup();
  await amarasYear(w);
  const exported = await w.exporter.exportStudentArchive(P.amara);
  const archive = await validateArchive(exported.bytes);
  return { archive, subject: archive.manifest.subject };
}

const BIOLOGY: ClrAssertionInput = {
  kind: "course-completion",
  id: "crs_bio",
  courseTitle: "Biology I",
  termName: "Fall 2026",
  completedAt: "2026-12-18T17:00:00Z",
  teacherApproved: true,
};
const RESPIRATION: ClrAssertionInput = {
  kind: "competency",
  id: "cmp_cell_respiration",
  name: "Cellular Respiration Modeling",
  description: "Models aerobic and anaerobic energy transfer in cells.",
  caseItemUri: "https://case.northfield.example/ims/case/v1p0/CFItems/ngss-hs-ls1-7",
  attainedAt: "2026-11-15T15:30:00Z",
  teacherApproved: true,
};

function issuerWith(key: ClrSigningKey, statusList: ClrBitstringStatusList, assertions: readonly ClrAssertionInput[], extra: Partial<DistrictClrIssuerOptions> = {}) {
  return new DistrictClrIssuer({
    districtOrigin: DISTRICT_ORIGIN,
    districtName: "Northfield Unified School District",
    activeKey: key,
    statusList,
    resolveSubject: async () => ({ learner: { identityType: "sisSourcedId", sourcedId: SIS_ID }, assertions }),
    ...extra,
  });
}

async function rejectsWith(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(EducateOsError);
  expect((error as EducateOsError).code).toBe(code);
}

const newStatusList = () => new ClrBitstringStatusList(`${DISTRICT_ORIGIN}/credentials/status/1`);

describe("DistrictClrIssuer (ADR-0009 CLR 2.0 / OB 3.0 + Attest assertions)", () => {
  it("issues a signed CLR of A1/A2 assertions with an L3 hashed ID that verifies against the published JWKS", async () => {
    const { archive, subject } = await makeValidatedArchive();
    const key = await generateClrSigningKey("nf-ed25519-2026");
    const statusList = newStatusList();
    const issuer = issuerWith(key, statusList, [BIOLOGY, RESPIRATION]);

    const signed = await issuer.issue(archive, subject);
    expect(signed.mediaType).toBe("application/vc+jwt");
    const jwt = new TextDecoder().decode(signed.bytes);

    // Verified with nothing but the public JWK Set the district publishes.
    const published = issuer.jwksDocument().keys.map((jwk) => ({ kid: jwk.kid, publicJwk: jwk }));
    const verified = await verifyClrVcJwt(jwt, published);
    if (!verified.valid) throw new Error(`expected a valid CLR VC-JWT, got ${verified.reason}`);
    expect(verified.header).toEqual({ alg: "EdDSA", kid: "nf-ed25519-2026", typ: "vc+jwt" });
    expect(verified.payload.iss).toBe(`${DISTRICT_ORIGIN}/credentials/issuer`);

    const vc = verified.payload.vc as Record<string, unknown>;
    const payloadJson = JSON.stringify(verified.payload);
    // ADR-0009: partial=true, no district principal IDs, raw SIS IDs or email addresses.
    expect(vc.partial).toBe(true);
    expect(payloadJson).not.toContain("prn_");
    expect(payloadJson).not.toContain(SIS_ID);
    expect(payloadJson).not.toMatch(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);

    const credentialSubject = vc.credentialSubject as {
      identifier: { hashed: boolean; identityHash: string; identityType: string; salt: string }[];
      verifiableCredential: string[];
    };
    const identity = credentialSubject.identifier[0]!;
    expect(identity.hashed).toBe(true);
    expect(identity.identityType).toBe("sisSourcedId");
    // Anyone who already knows the SIS ID can check it; nobody else learns it.
    expect(identity.identityHash).toBe(`sha256$${await attestSha256Hex(`${SIS_ID}${identity.salt}`)}`);
    expect(credentialSubject.verifiableCredential).toHaveLength(2);

    // Every nested AchievementCredential is itself a valid signed OB 3.0 vc+jwt carrying the CLR's status entry.
    const status = vc.credentialStatus as { statusListIndex: string; statusListCredential: string; type: string };
    expect(status.type).toBe("BitstringStatusListEntry");
    expect(status.statusListCredential).toBe(`${DISTRICT_ORIGIN}/credentials/status/1`);
    expect(statusList.indexOf(vc.id as string)).toBe(Number(status.statusListIndex));
    for (const nested of credentialSubject.verifiableCredential) {
      const check = await verifyClrVcJwt(nested, published);
      if (!check.valid) throw new Error("expected a valid nested credential");
      expect((check.payload.vc as { credentialStatus: unknown }).credentialStatus).toEqual(status);
    }

    // Two CLRs for the same learner are unlinkable: fresh salt, pairwise subject ID.
    const second = await verifyClrVcJwt(new TextDecoder().decode((await issuer.issue(archive, subject)).bytes), published);
    if (!second.valid) throw new Error("expected a valid second CLR");
    const secondSubject = (second.payload.vc as typeof vc).credentialSubject as typeof credentialSubject;
    expect(secondSubject.identifier[0]!.identityHash).not.toBe(identity.identityHash);
    expect(second.payload.sub).not.toBe(verified.payload.sub);
  });

  it("revokes through a signed, GZIP-compressed status list credential", async () => {
    const { archive, subject } = await makeValidatedArchive();
    const key = await generateClrSigningKey("nf-k1");
    const statusList = newStatusList();
    const issuer = issuerWith(key, statusList, [BIOLOGY]);
    const verified = await verifyClrVcJwt(new TextDecoder().decode((await issuer.issue(archive, subject)).bytes), issuer.publicKeys());
    if (!verified.valid) throw new Error("expected a valid CLR");
    const index = Number((verified.payload.vc as { credentialStatus: { statusListIndex: string } }).credentialStatus.statusListIndex);

    const listBit = async () => {
      const published = await verifyClrVcJwt(await issuer.statusListCredential(statusList.revokedIndices()), issuer.publicKeys());
      if (!published.valid) throw new Error("expected a valid status list credential");
      const vc = published.payload.vc as { type: string[]; credentialSubject: { encodedList: string; statusPurpose: string } };
      expect(vc.type).toContain("BitstringStatusListCredential");
      expect(vc.credentialSubject.statusPurpose).toBe("revocation");
      expect(vc.credentialSubject.encodedList.startsWith("u")).toBe(true);
      const bits = await decodeBitstringStatusList(vc.credentialSubject.encodedList);
      expect(bits.byteLength).toBe(BITSTRING_MIN_ENTRIES / 8);
      return statusBitSet(bits, index);
    };
    expect(await listBit()).toBe(false);
    statusList.revoke(index);
    expect(statusList.isRevoked(index)).toBe(true);
    expect(await listBit()).toBe(true);
  });

  it("encodes the bitstring MSB-first, refuses small lists and allocates randomly without reuse", async () => {
    const bits = await decodeBitstringStatusList(await encodeBitstringStatusList([0, 9, BITSTRING_MIN_ENTRIES - 1]));
    expect(bits[0]).toBe(0b1000_0000);
    expect(bits[1]).toBe(0b0100_0000);
    expect(bits[bits.length - 1]).toBe(0b0000_0001);
    // An all-zero list of 16 KiB compresses to a few dozen bytes.
    expect((await encodeBitstringStatusList([])).length).toBeLessThan(200);
    expect(() => new ClrBitstringStatusList(`${DISTRICT_ORIGIN}/credentials/status/small`, BITSTRING_MIN_ENTRIES - 8)).toThrow();
    await expect(encodeBitstringStatusList([BITSTRING_MIN_ENTRIES])).rejects.toThrow(/out of range/);

    const list = newStatusList();
    const indices = await Promise.all(Array.from({ length: 50 }, (_, i) => list.allocate(`urn:uuid:${i}`)));
    expect(new Set(indices).size).toBe(50);
    // Not handed out in issue order: an index must not say when a credential was issued.
    expect(indices).not.toEqual(indices.toSorted((a, b) => a - b));
  });

  it("excludes unapproved (AI-suggested) assertions, and refuses when none is approved", async () => {
    const { archive, subject } = await makeValidatedArchive();
    const key = await generateClrSigningKey("nf-k1");
    const aiSuggested: ClrAssertionInput = { ...RESPIRATION, id: "cmp_ai_suggested", name: "AI-suggested mastery", teacherApproved: false };

    const mixed = issuerWith(key, newStatusList(), [BIOLOGY, aiSuggested]);
    const verified = await verifyClrVcJwt(new TextDecoder().decode((await mixed.issue(archive, subject)).bytes), mixed.publicKeys());
    if (!verified.valid) throw new Error("expected a valid CLR");
    const nested = ((verified.payload.vc as { credentialSubject: { verifiableCredential: string[] } }).credentialSubject.verifiableCredential);
    expect(nested).toHaveLength(1);
    expect(JSON.stringify(verified.payload)).not.toContain("AI-suggested");
    const bundle = await mixed.exportAttestEducationAssertions(archive, subject);
    expect(bundle.claims.map((c) => c.id)).toEqual(["crs_bio"]);

    await rejectsWith(issuerWith(key, newStatusList(), [aiSuggested]).issue(archive, subject), "not-found");
    await rejectsWith(issuerWith(key, newStatusList(), []).issue(archive, subject), "not-found");
    // A learner with no SIS/OneRoster identifier gets no credential (never a principal ID or email instead).
    await rejectsWith(issuerWith(key, newStatusList(), [BIOLOGY], {
      resolveSubject: async () => ({ learner: { identityType: "sisSourcedId", sourcedId: "" }, assertions: [BIOLOGY] }),
    }).issue(archive, subject), "validation-failed");
    // Nor a credential about anyone but the archive's own learner.
    await rejectsWith(issuerWith(key, newStatusList(), [BIOLOGY]).issue(archive, "learner-0000000000000000" as typeof subject), "validation-failed");
  });

  it("issues a CLR of many achievements (beyond the canonical JSON budget)", async () => {
    const { archive, subject } = await makeValidatedArchive();
    const key = await generateClrSigningKey("nf-k1");
    const many = Array.from({ length: 80 }, (_, i) => ({ ...BIOLOGY, id: `crs_${i}`, courseTitle: `Course ${i}` }));
    const issuer = issuerWith(key, newStatusList(), many);
    const verified = await verifyClrVcJwt(new TextDecoder().decode((await issuer.issue(archive, subject)).bytes), issuer.publicKeys());
    expect(verified.valid).toBe(true);
  });

  it("rotates keys: retired keys stay published, revoked ones stop verifying, and no private key is ever published", async () => {
    const { archive, subject } = await makeValidatedArchive();
    const key1 = await generateClrSigningKey("nf-ed25519-2026");
    const exported = await crypto.subtle.exportKey("jwk", key1.privateKey) as ClrJwk;
    // The secret as the installer stores it: a private JWK with its kid.
    const imported = await importClrSigningKey({ ...exported, kid: key1.kid });
    const issuer1 = issuerWith(imported, newStatusList(), [BIOLOGY]);
    const jwt = new TextDecoder().decode((await issuer1.issue(archive, subject)).bytes);

    const key2 = await generateClrSigningKey("nf-ed25519-2027");
    const retired = parseClrRetiredKeys(JSON.stringify([{ ...issuer1.jwksDocument().keys[0] }]));
    const rotated = issuerWith(key2, newStatusList(), [BIOLOGY], { retiredKeys: retired });
    expect(rotated.jwksDocument().keys.map((k) => k.kid)).toEqual(["nf-ed25519-2027", "nf-ed25519-2026"]);
    expect(await verifyClrVcJwt(jwt, rotated.publicKeys())).toMatchObject({ valid: true });
    const did = rotated.didDocument() as { id: string; verificationMethod: { controller: string }[]; assertionMethod: string[] };
    expect(did.id).toBe("did:web:northfield.educateos.io");
    expect(did.verificationMethod.every((m) => m.controller === rotated.issuerId)).toBe(true);
    expect(did.assertionMethod).toHaveLength(2);

    const compromised = issuerWith(key2, newStatusList(), [BIOLOGY], { retiredKeys: [{ ...retired[0]!, revoked: true }] });
    expect(await verifyClrVcJwt(jwt, compromised.publicKeys())).toEqual({ valid: false, reason: "key_revoked" });
    expect((compromised.didDocument() as { assertionMethod: string[] }).assertionMethod).toEqual([`${compromised.issuerId}#nf-ed25519-2027`]);

    // A JWK carrying its private half is published as its public half alone.
    const leaky = issuerWith({ ...imported, publicJwk: { ...exported, kid: imported.kid } }, newStatusList(), [BIOLOGY]);
    for (const document of [leaky.jwksDocument(), leaky.didDocument()]) expect(JSON.stringify(document)).not.toContain(exported.d!);
    expect(() => parseClrRetiredKeys(JSON.stringify([{ ...exported, kid: "old" }]))).toThrow(/private/);
    // An x that is not d's public half, and a kid repeated across keys, are configuration errors.
    const other = await crypto.subtle.exportKey("jwk", key2.publicKey) as ClrJwk;
    // (Some runtimes refuse the mismatched JWK on import, others only on the issuer's sign-and-verify probe.)
    await expect(importClrSigningKey({ ...exported, x: other.x!, kid: "mismatch" })).rejects.toThrow(/public half|private Ed25519 JWK/);
    expect(() => issuerWith(key2, newStatusList(), [BIOLOGY], { retiredKeys: [{ kid: key2.kid, publicJwk: key2.publicJwk }] })).toThrow(/unique/);
    // A revoked active key signs nothing.
    await rejectsWith(issuerWith({ ...key2, revoked: true }, newStatusList(), [BIOLOGY]).issue(archive, subject), "unavailable");
  });

  it("names a did:web with a port percent-encoded, and keeps the status list on the district's origin", async () => {
    const key = await generateClrSigningKey("k");
    const issuer = new DistrictClrIssuer({
      districtOrigin: "https://district.example:8443",
      districtName: "Example",
      activeKey: key,
      statusList: new ClrBitstringStatusList("https://district.example:8443/credentials/status/1"),
      resolveSubject: async () => ({ learner: { identityType: "oneRosterSourcedId", sourcedId: "x" }, assertions: [] }),
    });
    expect(issuer.didDocument().id).toBe("did:web:district.example%3A8443");
    expect(() => issuerWith(key, new ClrBitstringStatusList("https://elsewhere.example/status/1"), [])).toThrow(/origin/);
  });

  it("exports an Attest assertion bundle whose subject hash its holder can check", async () => {
    const { archive, subject } = await makeValidatedArchive();
    const key = await generateClrSigningKey("nf-k1");
    const issuer = issuerWith(key, newStatusList(), [BIOLOGY, RESPIRATION]);
    const bundle = await issuer.exportAttestEducationAssertions(archive, subject);
    expect(bundle.schema).toBe("attest.education-assertions/v1");
    expect(bundle.issuer).toBe(`${DISTRICT_ORIGIN}/credentials/issuer`);
    expect(bundle.subjectHash).toBe(`sha256$${await attestSha256Hex(`${SIS_ID}${bundle.subjectSalt}`)}`);
    expect(bundle.claims).toHaveLength(2);
    expect(bundle.signature.length).toBeGreaterThan(40);
    expect(JSON.stringify(bundle)).not.toContain(SIS_ID);
    expect(JSON.stringify(bundle)).not.toContain("prn_");
  });
});
