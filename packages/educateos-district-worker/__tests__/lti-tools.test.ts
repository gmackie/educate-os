// The LMS tools (lti-tools.ts) in workerd, through the EducateOS connector's own service binding
// (`env.TOOLS`, the agent channel) over the district's real SQLite Durable Object and a synthetic LMS
// that serves NRPS and AGS. The LMS is registered, its course linked to English 9, Amara's account
// linked, and a launch reports the course's roster and gradebook, all through the administrators'
// `/api/lti` surface as an administrator would. Then: a teacher lists the connection, the roster is
// read live as `LtiAdvantageService.readRoster` authorizes it, and an approved grade goes back to the
// LMS only once the teacher who approved it approves the request.

import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT, type JWK } from "jose";
import { describe, expect, it } from "vitest";
import type { DistrictId, PrincipalId } from "@educateos/contracts";
import { durableDistrictStores } from "@educateos/district-app/durable-stores";
import { NORTHFIELD } from "@educateos/fixtures";
import { LTI_CLAIM, LTI_SCOPES, LTI_VERSION } from "@educateos/lti";
import { productOf } from "@educateos/external-mcp/lms-tools";
import { startDistrict } from "../src/district.ts";
import {
  ACCESS_AUDIENCE,
  ACCESS_AUDIENCES,
  ACCESS_ISSUER,
  LMS_CONTEXT_ID,
  LMS_ISSUER,
  LMS_LINE_ITEMS_URL,
  LMS_MEMBERSHIPS_URL,
  LTI_TOOL_ORIGIN,
  TEST_CONFIG,
} from "./fixtures.ts";

const ADMIN = "prn_nf-district-admin";
const RIVERA = "prn_nf-teacher-rivera";
const CHEN = "prn_nf-teacher-chen";
const MORGAN = "prn_nf-morgan-lee";
const AMARA = "prn_nf-student-amara";
const ELENA = "prn_nf-student-elena";
const ENG9 = "off_nf-eng9-fall-p3";
const CLIENT = "lms-client-1";
const ASSIGNMENT = "asg_lti-essay";
const COLUMN = `${LMS_LINE_ITEMS_URL}/7`;
const LTI_TOOLS = ["list_lms_connections", "get_lms_roster", "return_grade_to_lms"];

const district = () => env.DISTRICT.getByName(NORTHFIELD.district.id);
const as = (principalId: string) => ({ principalId: principalId as PrincipalId, districtId: NORTHFIELD.district.id as DistrictId });

async function fetchWorker(input: string | URL, init?: RequestInit): Promise<Response> {
  const response = await SELF.fetch(input, { redirect: "manual", ...init });
  const body = await response.arrayBuffer();
  return new Response(response.status === 204 ? null : body, { status: response.status, headers: response.headers });
}

async function signIn(principalId: string): Promise<string> {
  const subject = NORTHFIELD.principals.find((p) => p.id === principalId)!.externalIdentities[0]!.subject;
  const key = await importJWK(JSON.parse(env.TEST_ACCESS_PRIVATE_JWK) as JWK, "RS256");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ iss: ACCESS_ISSUER, aud: ACCESS_AUDIENCE, sub: subject, iat: now, exp: now + 300 })
    .setProtectedHeader({ alg: "RS256", kid: "test-access-key" })
    .sign(key);
}

async function api(principalId: string, method: "GET" | "POST", path: string, body: unknown = {}): Promise<{ status: number; body: any }> {
  const response = await fetchWorker(`${LTI_TOOL_ORIGIN}${path}`, {
    method,
    headers: { "cf-access-jwt-assertion": await signIn(principalId), "content-type": "application/json" },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}

/** Amara's launch from the synthetic LMS's English 9 course, reporting its roster and gradebook. */
async function launchAsAmara(): Promise<void> {
  const query = new URLSearchParams({ iss: LMS_ISSUER, login_hint: "hint", target_link_uri: `${LTI_TOOL_ORIGIN}/lti/launch`, client_id: CLIENT });
  const login = await fetchWorker(`${LTI_TOOL_ORIGIN}/lti/login?${query}`);
  expect(login.status).toBe(302);
  const location = new URL(login.headers.get("location")!);
  const jwk = JSON.parse(env.TEST_PLATFORM_PRIVATE_JWK) as JWK;
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({
    iss: LMS_ISSUER,
    aud: CLIENT,
    sub: "lms-user-amara",
    iat: now,
    exp: now + 300,
    nonce: location.searchParams.get("nonce")!,
    [LTI_CLAIM.messageType]: "LtiResourceLinkRequest",
    [LTI_CLAIM.version]: LTI_VERSION,
    [LTI_CLAIM.deploymentId]: "lms-deploy-1",
    [LTI_CLAIM.targetLinkUri]: `${LTI_TOOL_ORIGIN}/lti/launch`,
    [LTI_CLAIM.context]: { id: LMS_CONTEXT_ID, label: "ENG9", title: "English 9" },
    [LTI_CLAIM.resourceLink]: { id: "rl-course-nav" },
    [LTI_CLAIM.nrpsService]: { context_memberships_url: LMS_MEMBERSHIPS_URL, service_versions: ["2.0"] },
    [LTI_CLAIM.agsEndpoint]: { scope: [LTI_SCOPES.lineItem, LTI_SCOPES.score], lineitems: LMS_LINE_ITEMS_URL },
  }).setProtectedHeader({ alg: "RS256", kid: jwk.kid ?? "test-platform-key", typ: "JWT" }).sign(await importJWK(jwk, "RS256"));
  const launched = await fetchWorker(`${LTI_TOOL_ORIGIN}/lti/launch`, {
    method: "POST",
    headers: { cookie: login.headers.get("set-cookie")!.split(";")[0]!, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ id_token: token, state: location.searchParams.get("state")! }),
  });
  expect(launched.status).toBe(200);
}

/** English 9's essay, with official grades for Amara (approved by Rivera) and Elena (by Chen). */
async function seedApprovedGrades(): Promise<void> {
  await runInDurableObject(district(), async (_instance, state) => {
    const { assessment } = durableDistrictStores(state.storage, TEST_CONFIG.directory);
    const { version, state: records } = await assessment.load();
    const grade = (studentId: string, approvedBy: string, points: number) => ({
      format: "educateos.official-grade.v1" as const,
      districtId: NORTHFIELD.district.id,
      offeringId: ENG9,
      assignmentId: ASSIGNMENT,
      studentPrincipalId: studentId,
      submissionId: `sub_lti-${studentId.slice(-5)}`,
      submissionDigest: `sha256:${"b".repeat(64)}`,
      version: 1,
      score: { points, maxPoints: 10 },
      approval: { approvedBy, approvedAt: "2026-11-01T15:00:00Z", channel: "http" as const },
    });
    await assessment.commit({
      ...records,
      assignments: [...records.assignments, {
        id: ASSIGNMENT,
        districtId: NORTHFIELD.district.id,
        offeringId: ENG9,
        activityId: "act_lti-essay",
        title: "Persuasive essay",
        dueAt: "2026-10-25T23:59:00Z",
        latePolicy: { kind: "refuse" },
        attemptsAllowed: 1,
        permittedArtifactTypes: ["document"],
        feedbackVisibility: "when-shared",
        createdBy: RIVERA,
        createdAt: "2026-10-01T09:00:00Z",
        updatedAt: "2026-10-01T09:00:00Z",
      }],
      gradeVersions: [...records.gradeVersions, grade(AMARA, RIVERA, 8), grade(ELENA, CHEN, 9)],
    } as never, version);
  });
}

/** Registers the synthetic LMS, links English 9 and Amara, launches, and routes its grades there. */
async function connectLms(): Promise<void> {
  const invitation = await api(ADMIN, "POST", "/api/lti/invitations");
  const register = new URL(invitation.body.url);
  register.searchParams.set("openid_configuration", `${LMS_ISSUER}/.well-known/openid-configuration`);
  register.searchParams.set("registration_token", "lms-registration-token");
  expect((await fetchWorker(register)).status).toBe(200);
  const { body: { pending: [pending] } } = await api(ADMIN, "GET", "/api/lti/registrations");
  expect((await api(ADMIN, "POST", "/api/lti/trusted-issuers", { issuer: LMS_ISSUER })).status).toBe(200);
  expect((await api(ADMIN, "POST", `/api/lti/pending/${pending.id}/approve`, { provider: "canvas", offerings: [{ contextId: LMS_CONTEXT_ID, offeringId: ENG9 }] })).status).toBe(200);
  const link = await api(ADMIN, "POST", "/api/lti/identity-links", { issuer: LMS_ISSUER, subject: "lms-user-amara", principalId: AMARA });
  expect((await api(ADMIN, "POST", `/api/admin/identity-requests/${link.body.requestId}/approve`)).body.status).toBe("approved");
  await launchAsAmara();
  await seedApprovedGrades();
  const context = { offeringId: ENG9, issuer: LMS_ISSUER, clientId: CLIENT, contextId: LMS_CONTEXT_ID };
  expect((await api(ADMIN, "POST", "/api/lti/grade-routes", context)).status).toBe(200);
  expect((await api(ADMIN, "POST", "/api/lti/grade-columns", { offeringId: ENG9, column: COLUMN, assignmentId: ASSIGNMENT })).status).toBe(200);
}

describe("the district's LMS tools", () => {
  it("are in the connector's and the MCP endpoint's catalog, the grade return waiting for an approver", async () => {
    const listed = (await env.TOOLS.listTools()).map((t) => t.name);
    expect(listed).toEqual(expect.arrayContaining(LTI_TOOLS));
    // ADR-0018: every tool the Worker serves sits on one side of the product boundary, and the
    // Canvas & LTI tools are EducateOS's bridge to an outside LMS.
    for (const name of listed) expect(() => productOf(name)).not.toThrow();
    expect(LTI_TOOLS.map(productOf)).toEqual(LTI_TOOLS.map(() => "lms-bridge"));
    // The catalog the Management UI shows is the MCP endpoint's: the same tools, classified.
    const overview = await api(ADMIN, "GET", "/api/admin/mcp");
    const entries = (overview.body.tools as { name: string; domain: string; action: string; effect: string; requiresApproval: boolean }[])
      .filter((t) => LTI_TOOLS.includes(t.name));
    expect(entries).toEqual([
      expect.objectContaining({ name: "list_lms_connections", domain: "Canvas & LTI", action: "invoke-tool", effect: "read", requiresApproval: false }),
      expect.objectContaining({ name: "get_lms_roster", domain: "Canvas & LTI", action: "update", effect: "read", requiresApproval: false }),
      expect.objectContaining({ name: "return_grade_to_lms", domain: "Canvas & LTI", action: "update", effect: "write", requiresApproval: true }),
    ]);
  });

  it("lists connections, reads the roster and returns an approved grade, each only for whom the LTI service allows", async () => {
    await connectLms();
    const call = (principalId: string, name: string, args: unknown) => env.TOOLS.callTool(as(principalId), name, args);

    // The teacher and an administrator see English 9's connection; a student and another class's teacher see nothing.
    const connection = {
      offeringId: ENG9,
      course: expect.any(String),
      section: "Period 3",
      platform: { issuer: LMS_ISSUER, clientId: CLIENT, provider: "canvas" },
      contextId: LMS_CONTEXT_ID,
      services: { roster: true, gradebook: true, scores: true, observedAt: expect.any(String) },
      gradesReturnedHere: true,
    };
    expect(await call(RIVERA, "list_lms_connections", {})).toMatchObject({ status: "ok", value: [connection] });
    expect(await call(ADMIN, "list_lms_connections", { offeringId: ENG9 })).toMatchObject({ status: "ok", value: [connection] });
    expect(await call(AMARA, "list_lms_connections", {})).toMatchObject({ status: "ok", value: [] });
    expect(await call(MORGAN, "list_lms_connections", {})).toMatchObject({ status: "ok", value: [] });

    // The roster is offering configuration (`update` on the offering), as readRoster decides it: an
    // administrator reads it live, matched to identity links; the class's own teacher, a student
    // and another class's teacher are refused before the platform is called.
    const context = { offeringId: ENG9, issuer: LMS_ISSUER, clientId: CLIENT, contextId: LMS_CONTEXT_ID };
    const roster = await call(ADMIN, "get_lms_roster", context);
    expect(roster).toMatchObject({ status: "ok", value: { offeringId: ENG9, contextId: LMS_CONTEXT_ID } });
    expect((roster as { value: { members: unknown[] } }).value.members).toEqual([
      { subject: "lms-user-amara", status: "active", principalId: AMARA, untrustedPlatformRoles: ["http://purl.imsglobal.org/vocab/lis/v2/membership#Learner"] },
      { subject: "lms-user-stranger", status: "active", principalId: null, untrustedPlatformRoles: ["http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor"] },
    ]);
    expect(await call(RIVERA, "get_lms_roster", context)).toMatchObject({ status: "error", error: { code: "forbidden" } });
    expect(await call(AMARA, "get_lms_roster", context)).toMatchObject({ status: "error" });
    expect(await call(MORGAN, "get_lms_roster", context)).toMatchObject({ status: "error", error: { code: "not-found" } });

    // Returning a grade always waits for an approver, and a student or another class's teacher cannot ask.
    const grade = { offeringId: ENG9, studentId: AMARA, column: COLUMN, gradeVersion: 1 };
    expect(await call(AMARA, "return_grade_to_lms", grade)).toMatchObject({ status: "error" });
    expect(await call(MORGAN, "return_grade_to_lms", grade)).toMatchObject({ status: "error", error: { code: "not-found" } });
    const queued = await call(RIVERA, "return_grade_to_lms", grade);
    expect(queued).toMatchObject({ status: "approval-required", needs: "approval" });
    const approvalId = (queued as { approvalId: string }).approvalId;
    expect(await district().lmsScores()).toEqual([]);

    // Nobody but a teacher of the class can approve it: not the co-teacher, not an administrator.
    expect(await env.TOOLS.approveChange(as(CHEN), approvalId)).toMatchObject({ status: "error", error: { code: "not-found" } });
    expect(await env.TOOLS.approveChange(as(ADMIN), approvalId)).toMatchObject({ status: "error", error: { code: "not-found" } });
    expect(await district().lmsScores()).toEqual([]);

    // Rivera, who approved the grade, approves the request: the approved score goes to the LMS, once.
    expect(await env.TOOLS.approveChange(as(RIVERA), approvalId)).toMatchObject({ status: "applied", value: { status: "posted", route: "lti-ags" } });
    expect(await district().lmsScores()).toEqual([{
      url: `${COLUMN}/scores`,
      body: expect.objectContaining({ userId: "lms-user-amara", scoreGiven: 8, scoreMaximum: 10, gradingProgress: "FullyGraded" }),
    }]);
    expect(await env.TOOLS.approveChange(as(RIVERA), approvalId)).toMatchObject({ status: "already-applied" });

    // Elena's grade was approved by Chen. Rivera may approve the request, but is not the grade's
    // approver, so nothing is sent and the request waits for a decision again.
    const elena = await call(RIVERA, "return_grade_to_lms", { ...grade, studentId: ELENA });
    const elenaId = (elena as { approvalId: string }).approvalId;
    expect(await env.TOOLS.approveChange(as(RIVERA), elenaId)).toMatchObject({ status: "error", error: { code: "forbidden" } });
    expect(await district().lmsScores()).toHaveLength(1);

    // ADR-0018: an administrator can keep English 9's grades in EducateOS again.
    // The class's teacher may not change where its grades go; an administrator may.
    expect((await api(RIVERA, "POST", `/api/lti/offerings/${ENG9}/grades-kept-local`)).status).toBe(403);
    const kept = await api(ADMIN, "POST", `/api/lti/offerings/${ENG9}/grades-kept-local`);
    expect(kept).toMatchObject({ status: 200, body: { offeringId: ENG9, authority: "local" } });
    expect(await call(ADMIN, "list_lms_connections", { offeringId: ENG9 })).toMatchObject({ status: "ok", value: [expect.objectContaining({ gradesReturnedHere: false })] });
  });

  it("are not offered by a district without the LTI Tool", async () => {
    await runInDurableObject(env.DISTRICT.getByName("lti-tools-off"), async (_instance, state) => {
      const off = await startDistrict(state.storage, {
        config: JSON.stringify(TEST_CONFIG),
        accessIssuer: ACCESS_ISSUER,
        accessAudiences: ACCESS_AUDIENCES,
      }, { importFetch: async () => new Response(null, { status: 404 }) });
      const names = (await off.tools.listTools()).map((t) => t.name);
      expect(names).toContain("get_gradebook");
      expect(names.filter((name) => LTI_TOOLS.includes(name))).toEqual([]);
    });
  });
});
