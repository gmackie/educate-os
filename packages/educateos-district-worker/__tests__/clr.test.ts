// Comprehensive Learner Records in workerd (ADR-0009): a student takes a CLR with their archive,
// signed with the district's CLR_SIGNING_KEY and verifiable against the key set the district
// publishes on its own origin, and an administrator revokes it on the district's status list.

import { env, SELF } from "cloudflare:test";
import { importJWK, SignJWT, type JWK } from "jose";
import { describe, expect, it } from "vitest";
import { NORTHFIELD } from "@educateos/fixtures";
import { attestSha256Hex } from "@educateos/policy";
import {
  CLR_JSONLD_CONTEXTS,
  decodeBitstringStatusList,
  ed25519PublicKeyFromMultibase,
  statusBitSet,
  verifyClrVcJwt,
  verifyEddsaRdfc2022Proof,
  type ClrPublicKey,
  type JsonLdDocument,
} from "@educateos/portability";
import { ROUTES, routePath, type RouteName } from "@educateos/district-app/routes";
import { ACCESS_AUDIENCE, ACCESS_ISSUER, CLR_KID, CLR_ORIGIN } from "./fixtures.ts";

const NF = {
  admin: "prn_nf-district-admin",
  morganLee: "prn_nf-morgan-lee",
  rivera: "prn_nf-teacher-rivera",
  amara: "prn_nf-student-amara",
  elena: "prn_nf-student-elena",
  /** A class in the completed Spring 2026 term that Amara took. */
  bioSpring: "off_nf-bio-spring-p4",
} as const;
const AMARA_SOURCED_ID = "or-student-amara-7731";

const district = () => env.DISTRICT.getByName(NORTHFIELD.district.id);

async function signIn(principalId: string): Promise<string> {
  const principal = NORTHFIELD.principals.find((p) => p.id === principalId)!;
  const key = await importJWK(JSON.parse(env.TEST_ACCESS_PRIVATE_JWK) as JWK, "RS256");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ iss: ACCESS_ISSUER, aud: ACCESS_AUDIENCE, sub: principal.externalIdentities[0]!.subject, iat: now, exp: now + 300 })
    .setProtectedHeader({ alg: "RS256", kid: "test-access-key" })
    .sign(key);
}

async function call(principalId: string, name: RouteName, body?: unknown, via: (request: Request) => Promise<Response> = (r) => SELF.fetch(r)) {
  const spec = ROUTES[name];
  const response = await via(new Request(new URL(routePath(spec.path), "https://district.example"), {
    method: spec.method,
    headers: { "content-type": "application/json", "cf-access-jwt-assertion": await signIn(principalId) },
    ...(spec.method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
  }));
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

async function publicGet(path: string): Promise<Response> {
  return SELF.fetch(new Request(`${CLR_ORIGIN}${path}`));
}

/** The keys the district publishes, as a verifier reads them from its JWK Set. */
async function publishedKeys(): Promise<ClrPublicKey[]> {
  const response = await publicGet("/credentials/jwks.json");
  expect(response.status).toBe(200);
  const { keys } = await response.json() as { keys: (JWK & { kid: string; revoked?: boolean })[] };
  return keys.map((jwk) => ({ kid: jwk.kid, publicJwk: jwk, ...(jwk.revoked === true ? { revoked: true } : {}) }));
}

async function statusBit(index: number): Promise<boolean> {
  const response = await publicGet("/credentials/status/1");
  expect(response.headers.get("content-type")).toBe("application/vc+jwt");
  const verified = await verifyClrVcJwt(await response.text(), await publishedKeys());
  if (!verified.valid) throw new Error(`status list credential: ${verified.reason}`);
  const vc = verified.payload.vc as { credentialSubject: { encodedList: string } };
  return statusBitSet(await decodeBitstringStatusList(vc.credentialSubject.encodedList), index);
}

describe("Comprehensive Learner Records (ADR-0009)", () => {
  it("issues a student their own CLR of teacher-approved achievements, verifiable against the published keys, and revokes it", async () => {
    // Before any teacher-approved achievement there is nothing to assert: a completed class with
    // no approved grade is offered unapproved and left out.
    await district().seedClrRecords(NF.amara, AMARA_SOURCED_ID, NF.bioSpring, NF.morganLee, false);
    expect(await call(NF.amara, "student.exportClr")).toMatchObject({ status: 404, body: { code: "not-found" } });

    await district().seedClrRecords(NF.amara, AMARA_SOURCED_ID, NF.bioSpring, NF.morganLee);
    const issued = await call(NF.amara, "student.exportClr");
    expect(issued.status).toBe(201);
    const body = ROUTES["student.exportClr"].response.parse(issued.body);
    expect(body.mediaType).toBe("application/vc+jwt");

    // The verifier needs nothing but the district's published JWK Set: the active key, and the
    // retired one kept so what it signed still verifies.
    const keys = await publishedKeys();
    expect(keys.map((k) => k.kid)).toEqual([CLR_KID, "test-clr-2025"]);
    expect(JSON.stringify(keys)).not.toContain("\"d\"");
    const verified = await verifyClrVcJwt(body.credential, keys);
    if (!verified.valid) throw new Error(`CLR: ${verified.reason}`);
    expect(verified.payload.iss).toBe(`${CLR_ORIGIN}/credentials/issuer`);
    const vc = verified.payload.vc as {
      id: string;
      partial: boolean;
      credentialStatus: { statusListIndex: string; statusListCredential: string };
      credentialSubject: { identifier: { identityType: string; identityHash: string; salt: string }[]; verifiableCredential: string[] };
    };
    expect(vc.partial).toBe(true);
    expect(vc.credentialStatus.statusListCredential).toBe(`${CLR_ORIGIN}/credentials/status/1`);
    const [identity] = vc.credentialSubject.identifier;
    expect(identity!.identityType).toBe("oneRosterSourcedId");
    expect(identity!.identityHash).toBe(`sha256$${await attestSha256Hex(`${AMARA_SOURCED_ID}${identity!.salt}`)}`);
    // One completed class with an approved grade, asserted as completion; never the grade, the
    // principal ID, the raw roster ID or an email address.
    expect(vc.credentialSubject.verifiableCredential).toHaveLength(1);
    const achievement = await verifyClrVcJwt(vc.credentialSubject.verifiableCredential[0]!, keys);
    if (!achievement.valid) throw new Error("nested achievement");
    expect(JSON.stringify(achievement.payload)).toContain("Biology I");
    for (const payload of [JSON.stringify(verified.payload), JSON.stringify(achievement.payload)]) {
      for (const forbidden of [NF.amara, AMARA_SOURCED_ID, "points", "maxPoints"]) expect(payload).not.toContain(forbidden);
      expect(payload).not.toMatch(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
    }

    // The issuer's did:web document and profile on the district's origin name the same keys.
    const did = await (await publicGet("/.well-known/did.json")).json() as { id: string; verificationMethod: { id: string; controller: string }[] };
    expect(did.id).toBe("did:web:district.example");
    expect(did.verificationMethod.map((m) => m.id)).toEqual([`${CLR_ORIGIN}/credentials/issuer#${CLR_KID}`, `${CLR_ORIGIN}/credentials/issuer#test-clr-2025`]);
    expect(await (await publicGet("/credentials/issuer")).json()).toMatchObject({ id: `${CLR_ORIGIN}/credentials/issuer`, type: ["Profile"] });

    // Revocation: only a district administrator, and the status list bit flips.
    const index = Number(vc.credentialStatus.statusListIndex);
    expect(await statusBit(index)).toBe(false);
    expect(await call(NF.rivera, "admin.revokeClr", { credentialId: vc.id })).toMatchObject({ status: 403 });
    expect(await call(NF.amara, "admin.revokeClr", { credentialId: vc.id })).toMatchObject({ status: 403 });
    expect(await call(NF.admin, "admin.revokeClr", { credentialId: `${CLR_ORIGIN}/credentials/clr/unknown` })).toMatchObject({ status: 404 });
    expect(await call(NF.admin, "admin.revokeClr", { credentialId: vc.id })).toMatchObject({ status: 200, body: { credentialId: vc.id, alreadyRevoked: false } });
    expect(await statusBit(index)).toBe(true);
    expect(await call(NF.admin, "admin.revokeClr", { credentialId: vc.id })).toMatchObject({ status: 200, body: { alreadyRevoked: true } });

    // Audited: the decision, and the revocation by the credential's ID alone.
    const log = await call(NF.admin, "admin.decisionLog");
    const entries = (log.body.entries as { ruleId: string; resourceId?: string; effect: string }[]);
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ ruleId: "admin.district.credentials", effect: "allow" }),
      expect.objectContaining({ ruleId: "admin.clr.revoked", resourceId: vc.id }),
    ]));
  });

  it("signs an embedded eddsa-rdfc-2022 proof in workerd when asked, verifiable against the published issuer profile", async () => {
    await district().seedClrRecords(NF.amara, AMARA_SOURCED_ID, NF.bioSpring, NF.morganLee);
    const issued = await call(NF.amara, "student.exportClr", { mediaType: "application/vc+ld+json" });
    expect(issued.status).toBe(201);
    const body = ROUTES["student.exportClr"].response.parse(issued.body);
    expect(body.mediaType).toBe("application/vc+ld+json");
    const clr = JSON.parse(body.credential) as JsonLdDocument & { proof: { cryptosuite: string; verificationMethod: string }; credentialSubject: { verifiableCredential: JsonLdDocument[] } };
    expect(clr.proof).toMatchObject({ cryptosuite: "eddsa-rdfc-2022", verificationMethod: `${CLR_ORIGIN}/credentials/issuer#${CLR_KID}` });

    // A verifier dereferences the verification method through the issuer profile the district serves.
    const profile = await (await publicGet("/credentials/issuer")).json() as {
      verificationMethod: { id: string; type: string; controller: string; publicKeyMultibase: string }[];
      assertionMethod: string[];
    };
    expect(profile.verificationMethod.map((m) => [m.id, m.type, m.controller])).toEqual([
      [`${CLR_ORIGIN}/credentials/issuer#${CLR_KID}`, "Multikey", `${CLR_ORIGIN}/credentials/issuer`],
      [`${CLR_ORIGIN}/credentials/issuer#test-clr-2025`, "Multikey", `${CLR_ORIGIN}/credentials/issuer`],
    ]);
    const resolveKey = async (id: string) => {
      const method = profile.verificationMethod.find((m) => m.id === id && profile.assertionMethod.includes(id));
      return method === undefined ? undefined : ed25519PublicKeyFromMultibase(method.publicKeyMultibase);
    };
    expect(await verifyEddsaRdfc2022Proof(clr, resolveKey, CLR_JSONLD_CONTEXTS)).toMatchObject({ valid: true });
    expect(clr.credentialSubject.verifiableCredential).toHaveLength(1);
    expect(await verifyEddsaRdfc2022Proof(clr.credentialSubject.verifiableCredential[0]!, resolveKey, CLR_JSONLD_CONTEXTS)).toMatchObject({ valid: true });
    expect(body.credential).not.toContain(AMARA_SOURCED_ID);
  });

  it("gives another student nothing of anyone else's, and refuses staff", async () => {
    await district().seedClrRecords(NF.amara, AMARA_SOURCED_ID, NF.bioSpring, NF.morganLee);
    await district().seedClrRecords(NF.elena, "or-student-elena-1", NF.bioSpring, NF.morganLee, false);
    // Elena took no completed class: the route can only ever export the caller's own record, so
    // she gets no credential at all, never Amara's.
    expect(await call(NF.elena, "student.exportClr")).toMatchObject({ status: 404, body: { code: "not-found" } });
    // The student surface answers students only, as the archive export does.
    expect(await call(NF.rivera, "student.exportClr")).toMatchObject({ status: 403 });
    expect(await call(NF.admin, "student.exportClr")).toMatchObject({ status: 403 });
  });

  it("refuses with unavailable when the district has no issuing key, and serves no documents", async () => {
    const stub = env.WITHOUT_CLR_KEY.getByName(NORTHFIELD.district.id);
    const via = (request: Request) => stub.fetch(request);
    expect(await call(NF.amara, "student.exportClr", {}, via)).toMatchObject({ status: 503, body: { code: "unavailable" } });
    expect(await call(NF.admin, "admin.revokeClr", { credentialId: "x" }, via)).toMatchObject({ status: 503, body: { code: "unavailable" } });
    for (const path of ["/.well-known/did.json", "/credentials/jwks.json", "/credentials/status/1", "/credentials/issuer"]) {
      const response = await stub.fetch(new Request(`${CLR_ORIGIN}${path}`));
      await response.arrayBuffer();
      expect(response.status).toBe(404);
    }
  });
});
