import { describe, expect, it } from "vitest";
import {
  BITSTRING_MIN_ENTRIES,
  ClrBitstringStatusList,
  DistrictClrIssuer,
  generateClrSigningKey,
  validateArchive,
  verifyClrVcJwt,
  type ClrAssertionInput,
} from "../src/index.ts";
import { amarasYear } from "./scenario.ts";
import { P, setup } from "./setup.ts";

const DISTRICT_ORIGIN = "https://northfield.educateos.io";

async function makeValidatedArchive() {
  const w = setup();
  await amarasYear(w);
  const exported = await w.exporter.exportStudentArchive(P.amara);
  const archive = await validateArchive(exported.bytes);
  return { archive, subject: archive.manifest.subject };
}

describe("DistrictClrIssuer (ADR-0009 CLR 2.0 / OB 3.0 + Attest assertions)", () => {
  it("issues signed CLR 2.0 credentials with A1/A2 assertions, L3 hashed IDs, bitstring status list, and key rotation", async () => {
    const { archive, subject } = await makeValidatedArchive();
    const key1 = await generateClrSigningKey("nf-ed25519-2026");
    const key2 = await generateClrSigningKey("nf-ed25519-2027");
    const statusList = new ClrBitstringStatusList(`${DISTRICT_ORIGIN}/credentials/status/2026`);

    const assertions: ClrAssertionInput[] = [
      {
        kind: "course-completion",
        id: "crs_bio_2026",
        courseTitle: "Biology I",
        termName: "Fall 2026",
        completedAt: "2026-12-18T17:00:00Z",
        teacherApproved: true,
      },
      {
        kind: "competency",
        id: "cmp_cell_respiration",
        name: "Cellular Respiration Modeling",
        description: "Models aerobic and anaerobic energy transfer in cells.",
        caseItemUri: "https://case.northfield.example/ims/case/v1p0/CFItems/ngss-hs-ls1-7",
        attainedAt: "2026-11-15T15:30:00Z",
        teacherApproved: true,
      },
    ];

    const issuer = new DistrictClrIssuer({
      districtOrigin: DISTRICT_ORIGIN,
      districtName: "Northfield Unified School District",
      activeKey: key1,
      statusList,
      resolveSubject: async () => ({
        learner: { identityType: "sisSourcedId", sourcedId: "SIS-STUDENT-99421" },
        assertions,
      }),
    });

    const signed = await issuer.issue(archive, subject);
    expect(signed.mediaType).toBe("application/vc+jwt");
    const jwt = new TextDecoder().decode(signed.bytes);

    // Verify outer CLR VC-JWT signature and structure.
    const verified = await verifyClrVcJwt(jwt, [key1]);
    expect(verified.valid).toBe(true);
    if (!verified.valid) throw new Error("expected valid CLR VC-JWT");
    expect(verified.header).toEqual({ alg: "EdDSA", kid: "nf-ed25519-2026", typ: "vc+jwt" });
    expect(verified.payload.iss).toBe(`${DISTRICT_ORIGIN}/credentials/issuer`);

    const vc = verified.payload.vc as Record<string, unknown>;
    const payloadJson = JSON.stringify(verified.payload);
    // ADR-0009: partial=true, zero district principal IDs or raw SIS IDs or email addresses.
    expect(vc.partial).toBe(true);
    expect(payloadJson).not.toContain("prn_nf-student-amara");
    expect(payloadJson).not.toContain("SIS-STUDENT-99421");
    expect(payloadJson).not.toMatch(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);

    const credentialSubject = vc.credentialSubject as {
      identifier: { hashed: boolean; identityHash: string; identityType: string; salt: string }[];
      verifiableCredential: string[];
    };
    expect(credentialSubject.identifier[0]?.hashed).toBe(true);
    expect(credentialSubject.identifier[0]?.identityType).toBe("sisSourcedId");
    expect(credentialSubject.identifier[0]?.identityHash).toMatch(/^sha256\$[a-f0-9]{64}$/);
    expect(credentialSubject.verifiableCredential).toHaveLength(2);

    // Every nested AchievementCredential is itself a valid signed OB 3.0 vc+jwt.
    for (const nested of credentialSubject.verifiableCredential) {
      const check = await verifyClrVcJwt(nested, [key1]);
      expect(check.valid).toBe(true);
    }

    // Status list enforces >= 131,072 entries and revokes index 0 cleanly.
    expect(statusList.isRevoked(0)).toBe(false);
    statusList.revoke(0);
    expect(statusList.isRevoked(0)).toBe(true);
    expect(() => new ClrBitstringStatusList(`${DISTRICT_ORIGIN}/credentials/status/small`, BITSTRING_MIN_ENTRIES - 1)).toThrow();

    // Key rotation: retired key remains in JWKS & did.json so old CLRs still verify, until explicitly revoked.
    const rotated = new DistrictClrIssuer({
      districtOrigin: DISTRICT_ORIGIN,
      districtName: "Northfield Unified School District",
      activeKey: key2,
      retiredKeys: [{ kid: key1.kid, publicJwk: key1.publicJwk }],
      statusList,
      resolveSubject: async () => ({
        learner: { identityType: "sisSourcedId", sourcedId: "SIS-STUDENT-99421" },
        assertions,
      }),
    });
    expect(rotated.jwksDocument().keys.map((k) => k.kid)).toEqual(["nf-ed25519-2027", "nf-ed25519-2026"]);
    expect(rotated.didDocument().id).toBe("did:web:northfield.educateos.io");
    expect(await verifyClrVcJwt(jwt, [key2, { kid: key1.kid, publicJwk: key1.publicJwk }])).toMatchObject({ valid: true });
    expect(await verifyClrVcJwt(jwt, [key2, { kid: key1.kid, publicJwk: key1.publicJwk, revoked: true }])).toEqual({
      valid: false,
      reason: "key_revoked",
    });

    // Attest selective-disclosure assertion export carries signed canonical A1/A2 claims bound to salted hash.
    const attestBundle = await issuer.exportAttestEducationAssertions(archive, subject);
    expect(attestBundle.schema).toBe("attest.education-assertions/v1");
    expect(attestBundle.issuer).toBe(`${DISTRICT_ORIGIN}/credentials/issuer`);
    expect(attestBundle.subjectHash).toMatch(/^sha256\$[a-f0-9]{64}$/);
    expect(attestBundle.claims).toHaveLength(2);
    expect(attestBundle.signature.length).toBeGreaterThan(40);
    expect(JSON.stringify(attestBundle)).not.toContain("SIS-STUDENT-99421");
    expect(JSON.stringify(attestBundle)).not.toContain("prn_nf-student-amara");
  });

  it("refuses unapproved AI assertions and empty assertion sets", async () => {
    const { archive, subject } = await makeValidatedArchive();
    const key = await generateClrSigningKey("nf-k1");
    const statusList = new ClrBitstringStatusList(`${DISTRICT_ORIGIN}/credentials/status/2026`);

    const unapprovedIssuer = new DistrictClrIssuer({
      districtOrigin: DISTRICT_ORIGIN,
      districtName: "Northfield",
      activeKey: key,
      statusList,
      resolveSubject: async () => ({
        learner: { identityType: "oneRosterSourcedId", sourcedId: "OR-1" },
        assertions: [
          {
            kind: "course-completion",
            id: "crs_1",
            courseTitle: "Biology I",
            termName: "Fall 2026",
            completedAt: "2026-12-18T17:00:00Z",
            teacherApproved: false as unknown as true,
          },
        ],
      }),
    });
    await expect(unapprovedIssuer.issue(archive, subject)).rejects.toThrow();

    const emptyIssuer = new DistrictClrIssuer({
      districtOrigin: DISTRICT_ORIGIN,
      districtName: "Northfield",
      activeKey: key,
      statusList,
      resolveSubject: async () => ({
        learner: { identityType: "oneRosterSourcedId", sourcedId: "OR-1" },
        assertions: [],
      }),
    });
    await expect(emptyIssuer.issue(archive, subject)).rejects.toThrow(/empty CLR/);
  });
});
