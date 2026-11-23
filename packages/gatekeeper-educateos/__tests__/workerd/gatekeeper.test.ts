// The Worker end to end in workerd: an account is bound to whoever the district's own sign-in says
// followed the connect link, and its facet acts as that principal whatever the agent sends.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { BIO, P } from "../district.ts";
import { approvedDigests, assessmentWrites, checkpointWrites, checkpointPolicy, completions, district, districtPages, ownerTickets } from "./worker.ts";

const hooks = () => env.TEST_HOOKS.getByName("hooks");

/** Starts a connect flow and follows its link, signed in to the district as `who`. */
async function connect(who: string | undefined) {
  const url = await hooks().startConnect();
  const response = await hooks().follow(url, "POST", who);
  return { accountObjectId: new URL(url).pathname.split("/").at(-2)!, url, response };
}

describe("the EducateOS gatekeeper Worker", () => {
  it("binds an account to the principal the district verifies, once", async () => {
    const before = completions.count;
    const url = await hooks().startConnect();
    expect(url).toMatch(/^https:\/\/district\.example\/gatekeeper\/educateos\/connect\/[0-9a-f]{64}\/[0-9a-f]{64}$/);

    // Opening the link changes nothing; it asks the person to confirm.
    expect((await hooks().follow(url, "GET")).body).toContain("Connect your school account");
    // Not signed in to the district: refused, and the link still works.
    expect((await hooks().follow(url, "POST")).status).toBe(401);
    // Signed in: the Workshop is handed the account, and the page delivers the handoff.
    expect((await hooks().follow(url, "POST", P.amara.principalId)).body).toContain("/connect/handoff#");
    expect(completions.count).toBe(before + 1);
    // The link is spent.
    expect((await hooks().follow(url, "POST", P.morgan.principalId)).body).toContain("This link has expired");
    expect(completions.count).toBe(before + 1);
  });

  it("provisions an account for the person an owner ticket names, once, with no connect link", async () => {
    ownerTickets.set("ticket-morgan", { principal: P.morgan, vendorId: "educateos" });
    const provisioned = await hooks().provision("ticket-morgan", "list_student_work", { offeringId: BIO, studentId: P.amara.principalId });
    expect(provisioned).toMatchObject({ call: { result: { status: "ok" }, observations: ["Read school records (list_student_work)"] } });
    expect(district.audit.findLast((e) => e.action === "list")).toMatchObject({ principalId: P.morgan.principalId, channel: "agent" });
    // The ticket is spent: a second account cannot be made from it.
    expect(await hooks().provision("ticket-morgan", "list_student_work", {})).toStrictEqual({
      refused: "The district did not recognize this school account's owner.",
    });
  });

  it("acts only as the ticket's person, whatever the agent sends", async () => {
    ownerTickets.set("ticket-amara", { principal: P.amara, vendorId: "educateos" });
    const provisioned = await hooks().provision("ticket-amara", "list_student_work", { offeringId: BIO, studentId: P.elena.principalId });
    expect(provisioned).toMatchObject({ call: { result: { status: "error", code: "not-found" } } });
  });

  it("creates nothing without a ticket the district redeems for this connector", async () => {
    ownerTickets.set("ticket-for-google", { principal: P.morgan, vendorId: "google" });
    for (const ticket of [undefined, "ticket-for-google", "forged"]) {
      expect(await hooks().provision(ticket, "list_student_work", {})).toHaveProperty("refused");
    }
  });

  it("refuses a principal from another district at connect", async () => {
    const { response } = await connect(P.ines.principalId);
    expect(response.status).toBe(401);
  });

  it("acts as the connected principal: arguments naming someone else change nothing", async () => {
    const { accountObjectId } = await connect(P.amara.principalId);
    const elena = await hooks().callTool(accountObjectId, "list_student_work", { offeringId: BIO, studentId: P.elena.principalId });
    expect(elena.result).toMatchObject({ status: "error", code: "not-found" });
    const claimed = await hooks().callTool(accountObjectId, "list_student_work", { offeringId: BIO, studentId: P.elena.principalId, principalId: P.elena.principalId });
    expect(claimed.result).toMatchObject({ status: "error", code: "validation-failed" });

    const own = await hooks().callTool(accountObjectId, "list_student_work", { offeringId: BIO, studentId: P.amara.principalId });
    expect(own).toMatchObject({ result: { status: "ok", value: ["art_amara-lab"] }, observations: ["Read school records (list_student_work)"], actions: [] });
    expect(district.audit.findLast((e) => e.action === "list")).toMatchObject({ principalId: P.amara.principalId, channel: "agent" });
  });

  it("queues an annotated read-only write as a change no rule can auto-approve, and applies it on a person's approval", async () => {
    const { accountObjectId } = await connect(P.amara.principalId);
    expect(await hooks().autoApprovableKinds(accountObjectId)).toEqual([]);

    const edit = await hooks().callTool(accountObjectId, "edit_artifact", { artifactId: "art_amara-lab", text: "from the Workshop" });
    expect(edit).toMatchObject({
      result: { status: "awaiting-decision" },
      observations: [],
      actions: [{ title: "Change school records (edit_artifact)", autoApprovable: false }],
    });
    expect(district.artifacts.get("art_amara-lab")!.text).not.toBe("from the Workshop");

    expect(await hooks().apply(accountObjectId, edit.actions[0]!.id)).toBeNull();
    expect(district.artifacts.get("art_amara-lab")!.text).toBe("from the Workshop");
    // The approval carried the digest of the change as queued, which the person reviewed.
    const applied = [...(await district.approvals.list())].findLast((a) => a.tool === "edit_artifact" && a.state === "applied");
    expect(approvedDigests.at(-1)).toBe(applied!.digest);
    expect(applied!.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("applies a teacher's agent grade only once the teacher approves it", async () => {
    const teacher = await connect(P.morgan.principalId);
    const grade = await hooks().callTool(teacher.accountObjectId, "record_grade", { offeringId: BIO, studentId: P.amara.principalId, score: 77 });
    expect(grade.result).toMatchObject({ status: "awaiting-decision" });
    const graded = district.ran.filter((r) => r.tool === "record_grade").length;
    expect(await hooks().apply(teacher.accountObjectId, grade.actions[0]!.id)).toBeNull();
    expect(district.ran.filter((r) => r.tool === "record_grade")).toHaveLength(graded + 1);
  });

  it("keeps a change the district refused for this attempt but still holds pending, so a later approval reaches the district", async () => {
    const teacher = await connect(P.morgan.principalId);
    const grade = await hooks().callTool(teacher.accountObjectId, "record_grade", { offeringId: BIO, studentId: P.amara.principalId, score: 64 });
    expect(grade.result).toMatchObject({ status: "awaiting-decision" });
    const graded = district.ran.filter((r) => r.tool === "record_grade").length;

    district.refuseNextGradeWith("Feedback from an agent, tool or evaluator must name what suggested it.");
    expect(await hooks().apply(teacher.accountObjectId, grade.actions[0]!.id))
      .toBe("Feedback from an agent, tool or evaluator must name what suggested it.");
    expect(district.ran.filter((r) => r.tool === "record_grade")).toHaveLength(graded);

    // The Workshop did not record a terminal failure: approving again applies it at the district.
    expect(await hooks().apply(teacher.accountObjectId, grade.actions[0]!.id)).toBeNull();
    expect(district.ran.filter((r) => r.tool === "record_grade")).toHaveLength(graded + 1);
  });

  it("stops acting for an account once it is revoked", async () => {
    const { accountObjectId } = await connect(P.amara.principalId);
    await hooks().revoke(accountObjectId);
    expect(await hooks().callToolFailure(accountObjectId, "list_student_work", { offeringId: BIO, studentId: P.amara.principalId }))
      .toContain("not connected");
  });

  it("serves the School app's requests to the district's API as the connected person, and nothing else", async () => {
    const { accountObjectId } = await connect(P.morgan.principalId);
    const page = await hooks().schoolAppRequest(accountObjectId, "GET", "/api/teacher/offerings/x/roster", null);
    expect(page.title).toBe("School");
    // The bundle itself is built separately and stubbed here (vitest.worker.config.ts).
    expect(page.html).not.toBe("");
    expect(page.reply?.status).toBe(200);
    expect(JSON.parse(page.reply!.body)).toStrictEqual({ servedAs: P.morgan, method: "GET", path: "/api/teacher/offerings/x/roster" });

    for (const path of ["/connect/x", "/api/../admin", "https://elsewhere.example/api/me", "/api/me#x"]) {
      expect((await hooks().schoolAppRequest(accountObjectId, "GET", path, null)).refused).toContain("only the district's API");
    }
    expect((await hooks().schoolAppRequest(accountObjectId, "GET", "/api/me", "{}")).refused).toContain("not one the district's API takes");
    expect((await hooks().schoolAppRequest(accountObjectId, "POST", "/api/me", null)).refused).toContain("not one the district's API takes");
  });

  // The Workshop reads the sidebar from its user object and drops a read not answered in 3s; chat
  // start can keep the district busy that long. When serveAs answered a Response, its body crossed
  // the binding as a stream, and a dropped read left it unread, holding the district's call open
  // until production cancelled it as hung (#485). Local workerd neither hangs nor cancels such a
  // call (later reads answered either way), so this asserts the cause instead: every stream the
  // district's object sends back is read or closed, however late its caller gave up. Against the
  // Response-returning serveAs about a fifth of them stay open and this fails.
  it("leaves no district page open when a sidebar read is abandoned, and later reads still answer", async () => {
    const { accountObjectId } = await connect(P.amara.principalId);
    const nav = `answered ${JSON.stringify([{ label: "Learning Home", path: "/learn" }])}`;
    const start = { ...districtPages };
    try {
      districtPages.latencyMs = 30;
      // Give up at each moment around the district's answer: before it, as it arrives, and between
      // the two pages the sidebar reads; from a stateless request that then ends, and from a
      // Durable Object whose abandoned read runs on.
      for (let withinMs = 20; withinMs <= 70; withinMs += 2) {
        await hooks().navWithin(accountObjectId, withinMs);
        await hooks().navRaced(accountObjectId, withinMs);
      }
      // Reads already handed to the district finish, or are cancelled, by now.
      await scheduler.wait(500);
      districtPages.latencyMs = 0;
      for (let i = 0; i < 3; i++) expect(await hooks().navRaced(accountObjectId, 2_000)).toBe(nav);
    } finally {
      districtPages.latencyMs = 0;
    }
    expect(districtPages.served - start.served).toBeGreaterThan(0);
    // No stream left open across the binding (and, since serveAs answers data, none sent at all).
    expect(districtPages.streamsFinished - start.streamsFinished).toBe(districtPages.streams - start.streams);
  }, 30_000);

  it("stops serving an open School app once its account is revoked", async () => {
    const { accountObjectId } = await connect(P.amara.principalId);
    await hooks().revoke(accountObjectId);
    expect((await hooks().schoolAppRequest(accountObjectId, "GET", "/api/me", null)).refused).toContain("not connected");
  });

  it("returns an assignment-scoped Gadget RPC capability and writes only after approval", async () => {
    const { accountObjectId } = await connect(P.amara.principalId);
    const before = assessmentWrites.length;
    const result = await hooks().submitAssessment(accountObjectId, "asg_lab");
    expect(result.observations).toBe(1);
    expect(JSON.parse(result.view).assignmentId).toBe("asg_lab");
    expect(assessmentWrites).toHaveLength(before);
    expect(await hooks().apply(accountObjectId, result.actionId)).toBeNull();
    expect(await hooks().apply(accountObjectId, result.actionId)).toBeNull();
    expect(assessmentWrites).toHaveLength(before + 1);
    expect(assessmentWrites.at(-1)).toMatchObject({ principal: P.amara, assignmentId: "asg_lab", request: { revisions: [{ artifactId: "art_lab", revisionId: "rev_one" }] } });
    expect(await hooks().submitAssessmentFailure(accountObjectId, "asg_other")).toContain("403");
  });

  it("rechecks account revocation before applying a queued assessment submission", async () => {
    const { accountObjectId } = await connect(P.amara.principalId);
    const result = await hooks().submitAssessment(accountObjectId, "asg_lab");
    const before = assessmentWrites.length;
    await hooks().revoke(accountObjectId);
    expect(await hooks().apply(accountObjectId, result.actionId)).toContain("not connected");
    expect(assessmentWrites).toHaveLength(before);
  });

  it("previews exact source, keeps source out of approval logs, and submits once across a Worker restart", async () => {
    const { accountObjectId } = await connect(P.amara.principalId);
    const before = checkpointWrites.length;
    const { preview, action, observations } = await hooks().submitCheckpoint(accountObjectId);
    expect(observations).toBe(1);
    expect(checkpointWrites).toHaveLength(before);
    const staged = JSON.parse(preview);
    expect(staged.checkpoint.files).toEqual([["main.ts", "export default { answer: 42 };"]]);
    expect(action.description).toMatchObject({ title: "Submit current Gadget", awaitDecision: true });
    expect(action.description.descriptionIsComplete).not.toBe(true);
    expect(action.description.autoApprovable).not.toBe(true);
    expect(JSON.stringify(action.description)).not.toContain("answer: 42");
    expect(JSON.stringify(action.description)).toContain(staged.checkpoint.sourceDigest);
    await hooks().restart(accountObjectId);
    expect(await hooks().apply(accountObjectId, action.id)).toBeNull();
    await hooks().restart(accountObjectId);
    expect(await hooks().apply(accountObjectId, action.id)).toBeNull();
    expect(checkpointWrites).toHaveLength(before + 1);
    const { assignmentId, ...request } = staged;
    expect(checkpointWrites.at(-1)).toEqual({ principal: P.amara, assignmentId, request });
  });

  it("does not send rejected source, and rechecks revoked accounts and district policy on approval", async () => {
    const { accountObjectId } = await connect(P.amara.principalId);
    const before = checkpointWrites.length;
    const rejected = await hooks().submitCheckpoint(accountObjectId);
    await hooks().reject(accountObjectId, rejected.action.id);
    await hooks().apply(accountObjectId, rejected.action.id);
    expect(checkpointWrites).toHaveLength(before);

    const denied = await hooks().submitCheckpoint(accountObjectId);
    checkpointPolicy.allowed = false;
    try {
      expect(await hooks().apply(accountObjectId, denied.action.id)).toContain("no longer permitted");
    } finally {
      checkpointPolicy.allowed = true;
    }
    const revoked = await hooks().submitCheckpoint(accountObjectId);
    await hooks().revoke(accountObjectId);
    expect(await hooks().apply(accountObjectId, revoked.action.id)).toContain("not connected");
    expect(checkpointWrites).toHaveLength(before);
  });

  it("admits no collaborator to a workspace that reads school records", async () => {
    const { accountObjectId } = await connect(P.amara.principalId);
    expect(await hooks().addObserver(accountObjectId)).toMatch(/cannot be shared/);
  });
});
