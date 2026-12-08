import { describe, expect, it } from "vitest";
import { NORTHFIELD } from "@educateos/fixtures";
import { AcademicDirectory } from "@educateos/academics";
import { authorityFor, createDistrictApp, inMemoryDistrictStores, type DistrictApp } from "@educateos/district-app";
import { DelegableKind, Delegations, SchoolToolRunner, type DelegationCeiling } from "@educateos/policy";
import { describeMcpCatalog, lmsSchoolToolDescriptors, productOf, TOOL_PRODUCTS, type ToolProduct } from "../src/lms-tools.ts";

const MORGAN = NORTHFIELD.principals.find((p) => p.id === "prn_nf-morgan-lee")!;
const BIO = NORTHFIELD.offerings.find((o) => o.id === "off_nf-bio-fall-p2")!;
const ORIGIN = "https://school.northfield.example";
/**
 * The district app's clock: inside Northfield's fall term (which ends 2027-01-22) with room for a
 * 7-day due date, since installing an activity refuses a due date after the term ends.
 */
const IN_TERM = new Date("2026-11-18T15:00:00.000Z");

function caller(principalId: string) {
  const principal = NORTHFIELD.principals.find((p) => p.id === principalId)!;
  return { principal: { districtId: principal.districtId, principalId: principal.id }, channel: "http" as const, correlationId: "lms-fixture" };
}

async function installLab(app: DistrictApp, title: string, rubric?: { rubricId: string; version: number }) {
  const teacher = caller(MORGAN.id);
  const activity = await app.callForTool("teacher.createActivity", { params: { offeringId: BIO.id }, body: { activity: {
    template: "writing-task", subject: "science", gradeBand: "9", title, overview: "Record lab findings.",
    prompt: "Explain an observation.", genre: "informative", aiHelp: "none", due: { kind: "after-install", days: 7 }, minimumCitations: 0,
  } } }, teacher);
  const params = { definitionId: activity.id };
  await app.callForTool("teacher.publishActivity", { params }, teacher);
  const { assignment } = await app.callForTool("teacher.installActivity", {
    params, body: { offeringId: BIO.id, assignment: { rubric } },
  }, teacher);
  return assignment;
}

async function setupLmsTools(actions: DelegationCeiling["actions"] = ["read", "list", "create", "update", "review", "invoke-tool"]) {
  const stores = inMemoryDistrictStores(NORTHFIELD);
  const app = await createDistrictApp({
    stores,
    authority: "local",
    verifyRequest: async () => undefined,
    importFetch: async () => { throw new Error("not used"); },
    now: () => IN_TERM,
  });
  const directory = new AcademicDirectory({ store: stores.directory, authority: authorityFor("local"), authorizer: app.engine });
  const descriptors = lmsSchoolToolDescriptors(app, stores.directory, directory);
  const runner = new SchoolToolRunner({
    engine: app.engine,
    tools: descriptors.map((d) => d.tool),
    approvals: { store: stores.toolApprovals },
  });
  app.configureMcp({
    status: { enabled: true, endpoint: `${ORIGIN}/mcp`, authMode: "builtin", issuer: ORIGIN, allowDrafts: true, allowedOrigins: [], toolCount: descriptors.length },
    tools: () => describeMcpCatalog(descriptors, true),
    runner: () => runner,
  });

  const delegation = await new Delegations({ store: stores.delegations, policy: app.engine, now: () => IN_TERM }).issue(
    { principal: { districtId: MORGAN.districtId, principalId: MORGAN.id }, channel: "http" },
    {
      client: { issuer: ORIGIN, clientId: "mcpc_test" },
      ceiling: {
        scope: { level: "offering", districtId: BIO.districtId, schoolId: BIO.schoolId, offeringId: BIO.id },
        actions,
        kinds: [...DelegableKind.options],
        classifications: ["public", "district-internal", "course", "teacher-only"],
      },
      durationHours: 24,
    },
  );
  const mcpSession = {
    principal: { districtId: MORGAN.districtId, principalId: MORGAN.id, delegationId: delegation.id },
    channel: "mcp-tool" as const,
  };
  return { app, stores, descriptors, runner, mcpSession };
}

describe("full LMS-lite MCP tool catalog", () => {
  it("exposes all core LMS-lite domains while excluding human-only operations", async () => {
    const { descriptors } = await setupLmsTools();
    const names = descriptors.map((d) => d.tool.name);
    expect(names.length).toBeGreaterThanOrEqual(50);
    expect(names).toEqual(expect.arrayContaining([
      "get_my_profile",
      "list_offerings",
      "get_roster",
      "list_modules",
      "create_module",
      "add_course_page",
      "create_activity",
      "list_assignments",
      "list_submissions",
      "get_submitted_work",
      "add_feedback_comment",
      "propose_grade",
      "get_gradebook",
      "get_classroom_grades",
      "get_roster_sync_status",
      "run_roster_sync",
      "list_quizzes",
      "create_quiz",
      "list_discussions",
      "create_discussion_topic",
      "list_announcements",
      "create_announcement",
      "list_resource_releases",
      "list_class_workspaces",
      "get_class_planner",
      "get_class_guidance",
    ]));
    // Reading what a student submitted is a read: it answers at once and never waits for approval.
    const submitted = describeMcpCatalog(descriptors, false).find((entry) => entry.name === "get_submitted_work");
    expect(submitted).toMatchObject({ effect: "read", action: "read", requiresApproval: false });
    // Human-only operations must never appear in MCP listings.
    for (const forbidden of [
      "approve_grade",
      "release_quiz_scores",
      "grant_district_admin",
      "create_principal",
      "export_district",
      "issue_delegation",
      "approve_identity_request",
    ]) {
      expect(names).not.toContain(forbidden);
    }
  });

  it("tells grading clients what a missing submission establishes", async () => {
    const { runner } = await setupLmsTools();
    const listing = runner.list().find((tool) => tool.name === "list_submissions");
    expect(listing?.description).toMatch(/no submission on record/i);
    expect(listing?.description).toMatch(/draft progress is unknown/i);
    expect(listing?.description).toMatch(/not yet due/i);
    expect(listing?.description).toMatch(/exclude it from missing-work lists/i);
    expect(listing?.description).toMatch(/past due only after the deadline/i);
  });

  it("asks clients to keep each submitted artifact in its own result for screening", async () => {
    const { runner } = await setupLmsTools();
    const submitted = runner.list().find((tool) => tool.name === "get_submitted_work");
    expect(submitted?.description).toMatch(/each item in a separate tool result/i);
  });

  it("guides named reviews to the requested assignments and the assigned scoring scale", async () => {
    const { runner } = await setupLmsTools();
    const tools = new Map(runner.list().map((tool) => [tool.name, tool]));
    const gradebook = tools.get("get_gradebook")!;
    expect(gradebook.inputSchema).toMatchObject({ properties: { assignmentIds: { type: "array", minItems: 1 } }, required: ["offeringId"] });
    expect(gradebook.description).toMatch(/null.*no official grade/i);
    expect(gradebook.description).toContain("get_assignment_rubric");
    for (const name of ["list_pending_grades", "list_submissions"]) {
      expect(tools.get(name)?.description).toMatch(/once per requested assignment/i);
    }
    expect(tools.get("update_assignment")?.description).not.toMatch(/points|instructions/i);
  });

  it("returns only the requested assignments' official scores and markers", async () => {
    const { app, runner, mcpSession } = await setupLmsTools(["read", "invoke-tool"]);
    const teacher = caller(MORGAN.id);
    const student = caller("prn_nf-student-amara");
    const studentPrincipalId = student.principal.principalId;
    const params = { offeringId: BIO.id };
    const rubric = await app.callForTool("teacher.signRubric", { params, body: { rubric: {
      rubricId: "rbr_snapshot", version: 1, title: "Snapshot rubric", criteria: [{
        id: "evidence", title: "Evidence", levels: [{ id: "clear", label: "Explains the evidence", points: 12 }], checks: [],
      }],
    } } }, teacher);
    const snapshot = await installLab(app, "A. Snapshot", { rubricId: rubric.rubricId, version: rubric.version });
    const model = await installLab(app, "B. Model");
    const other = await installLab(app, "C. Unrelated");
    const workspace = await app.callForTool("student.openCourseWorkspace", { params }, student);
    const { artifact, head } = await app.callForTool("student.createArtifact", { body: {
      workspaceId: workspace.id, type: "document", title: "Model observations",
      content: { kind: "text", mediaType: "text/plain", text: "The cells divided." },
    } }, student);
    const { submissionId } = await app.callForTool("student.submit", {
      params: { assignmentId: model.id }, body: { revisions: [{ artifactId: artifact.id, revisionId: head.id }] },
    }, student);
    const score = { points: 4, maxPoints: 5 };
    await app.callForTool("teacher.recordGrade", { params: { submissionId }, body: { score } }, teacher);
    await app.callForTool("teacher.setGradeMarker", { params, body: { assignmentId: snapshot.id, studentPrincipalId, marker: "excused" } }, teacher);
    const full = await app.callForTool("teacher.updateGradebookSettings", { params, body: { revision: 0, settings: {
      weighting: "group-weights", calculation: "points", missing: "zero", scale: [{ letter: "P", minPercent: 0 }],
      groups: [{ id: "grp_lab", name: "Labs", weight: 100, dropLowest: 1, assignmentIds: [snapshot.id, model.id, other.id] }],
    } } }, teacher);
    const read = (args: object) => runner.invoke(mcpSession, "get_gradebook", args);
    const scoped = await read({ ...params, assignmentIds: [model.id, snapshot.id] });
    expect(scoped).toStrictEqual({
      status: "ok", correlationId: expect.any(String), value: {
        offeringId: BIO.id,
        columns: [
          { assignmentId: snapshot.id, title: snapshot.title, dueAt: snapshot.dueAt, pointsPossible: null },
          { assignmentId: model.id, title: model.title, dueAt: model.dueAt, pointsPossible: 5 },
        ],
        rows: full.rows.map(({ studentPrincipalId: id, displayName }) => ({
          studentPrincipalId: id, displayName,
          cells: id === studentPrincipalId
            ? [{ assignmentId: snapshot.id, marker: "excused" }, { assignmentId: model.id, score, version: 1 }]
            : [{ assignmentId: snapshot.id }, { assignmentId: model.id }],
        })),
      },
    });
    expect(await read(params)).toStrictEqual({ status: "ok", correlationId: expect.any(String), value: full });
  });

  it("refuses invalid assignment selections and preserves the teacher's offering scope", async () => {
    const { app, runner, mcpSession } = await setupLmsTools(["read", "invoke-tool"]);
    const { id } = await installLab(app, "Observations");
    const read = (assignmentIds: string[], session: Parameters<typeof runner.invoke>[0] = mcpSession, offeringId: string = BIO.id) =>
      runner.invoke(session, "get_gradebook", { offeringId, assignmentIds });
    expect(await read([id, "asg_unknown"])).toMatchObject({ status: "error", error: { code: "not-found" } });
    for (const selection of [[], ["malformed"]]) {
      expect(await read(selection)).toMatchObject({ status: "error", error: { code: "validation-failed" } });
    }
    const rivera = { principal: caller("prn_nf-teacher-rivera").principal, channel: "agent" as const };
    const student = { principal: caller("prn_nf-student-amara").principal, channel: "agent" as const };
    expect(await read([id], rivera, "off_nf-eng9-fall-p3")).toMatchObject({ status: "error", error: { code: "not-found" } });
    expect(await read([id], rivera)).toMatchObject({ status: "error", error: { code: "not-found" } });
    expect(await read([id], student)).toMatchObject({ status: "error", error: { code: "not-found" } });
  });

  it("reads the assignment's pinned rubric under the teacher's class access", async () => {
    const { app, runner, descriptors, mcpSession } = await setupLmsTools(["read", "invoke-tool"]);
    const teacher = caller(MORGAN.id);
    const params = { offeringId: BIO.id };
    const levels = [{ id: "clear", label: "Explains the evidence", points: 4 }];
    const criterion = { id: "evidence", title: "Evidence", description: "Explain one observation.", levels };
    const draft = { rubricId: "rbr_observations", title: "Lab observations", criteria: [{
      ...criterion, checks: [{ id: "length", evaluatorId: "writing.structure", visibility: "teacher-only", config: { minWords: 10 } }],
    }] };
    const pinnedVersion = Number.MAX_SAFE_INTEGER - 1;
    const release = await app.callForTool("teacher.signRubric", { params, body: { rubric: { ...draft, version: pinnedVersion } } }, teacher);
    await app.callForTool("teacher.signRubric", { params, body: { rubric: { ...draft, version: pinnedVersion + 1, title: "New rubric" } } }, teacher);
    const { id: assignmentId } = await installLab(app, "Observations", { rubricId: release.rubricId, version: pinnedVersion });
    const call = (session: Parameters<typeof runner.invoke>[0], id = assignmentId) =>
      runner.invoke(session, "get_assignment_rubric", { assignmentId: id }, { confirmWrites: true });

    const tool = descriptors.find((entry) => entry.tool.name === "get_assignment_rubric")!.tool;
    const target = await tool.resource({ assignmentId }, { ...mcpSession, correlationId: "rubric-policy-target" });
    expect.soft(target?.resource).toMatchObject({ id: assignmentId, kind: "rubric", classification: "teacher-only", scope: { offeringId: BIO.id } });
    expect(await call(mcpSession)).toStrictEqual({
      status: "ok", correlationId: expect.any(String),
      value: { rubricId: release.rubricId, version: pinnedVersion, title: draft.title, criteria: [criterion] },
    });
    expect(describeMcpCatalog(descriptors, false).find((entry) => entry.name === "get_assignment_rubric"))
      .toMatchObject({ effect: "read", action: "read", requiresApproval: false });
    for (const principalId of ["prn_nf-student-amara", "prn_nf-teacher-rivera"] as const) {
      expect(await call({ channel: "agent", principal: { districtId: BIO.districtId, principalId: NORTHFIELD.principals.find((p) => p.id === principalId)!.id } }))
        .toMatchObject({ status: "error", error: { code: "not-found" } });
    }
    expect(await call(mcpSession, (await installLab(app, "Observations")).id)).toMatchObject({ status: "ok", value: null });
    const unavailable = await installLab(app, "Observations", { rubricId: release.rubricId, version: 2 });
    expect(await call(mcpSession, unavailable.id)).toMatchObject({ status: "error", error: { code: "not-found" } });
  });

  it("executes reads and low-risk drafts immediately under allowDrafts, queues consequential writes, and applies them only via HTTP approval", async () => {
    const { app, runner, mcpSession } = await setupLmsTools();

    // 1. Draft module runs immediately when allowDrafts: true
    const createdMod = await runner.invoke(
      mcpSession,
      "create_module",
      { offeringId: BIO.id, title: "Unit 1: Cellular Respiration" },
      { confirmWrites: true, allowDrafts: true },
    );
    expect(createdMod.status).toBe("ok");
    const moduleId = (createdMod as { status: "ok"; value: { id: string } }).value.id;

    // 2. A page can be seen by students as soon as its module is published, so adding one queues
    // even under allowDrafts; a person approves it through the Management UI.
    const addedPage = await runner.invoke(
      mcpSession,
      "add_course_page",
      { offeringId: BIO.id, moduleId, title: "ATP Overview", body: "# ATP\nCells convert glucose to ATP." },
      { confirmWrites: true, allowDrafts: true },
    );
    expect(addedPage.status).toBe("approval-required");
    const pageApproval = addedPage as { status: "approval-required"; approvalId: string; digest: string };
    const pageApplied = await app.callForTool(
      "teacher.approveToolAction",
      { params: { approvalId: pageApproval.approvalId }, body: { digest: pageApproval.digest } },
      { principal: { districtId: MORGAN.districtId, principalId: MORGAN.id }, channel: "http", correlationId: "cor-page", origin: ORIGIN },
    );
    expect(pageApplied.status).toBe("applied");

    // 3. Listing modules returns the newly created module and page
    const listed = await runner.invoke(mcpSession, "list_modules", { offeringId: BIO.id }, { confirmWrites: true, allowDrafts: true });
    expect(listed.status).toBe("ok");
    expect(JSON.stringify((listed as { status: "ok"; value: unknown }).value)).toContain(moduleId);
    expect(JSON.stringify((listed as { status: "ok"; value: unknown }).value)).toContain("ATP Overview");

    // 4. Consequential write (posting a student-visible announcement) ALWAYS queues for human approval even with allowDrafts: true
    const queued = await runner.invoke(
      mcpSession,
      "create_announcement",
      { offeringId: BIO.id, title: "Lab tomorrow", body: "Bring goggles." },
      { confirmWrites: true, allowDrafts: true },
    );
    expect(queued.status).toBe("approval-required");
    const approvalId = (queued as { status: "approval-required"; approvalId: string; digest: string }).approvalId;
    const digest = (queued as { status: "approval-required"; approvalId: string; digest: string }).digest;

    // 5. MCP channel CANNOT approve its own queued write
    const mcpApprove = await runner.approve({ principal: mcpSession.principal, channel: "mcp-tool" }, approvalId, { digest });
    expect(mcpApprove.status).toBe("error");

    // 6. Approving through the Management UI HTTP route applies the announcement
    const httpApprove = await app.callForTool(
      "teacher.approveToolAction",
      { params: { approvalId }, body: { digest } },
      { principal: { districtId: MORGAN.districtId, principalId: MORGAN.id }, channel: "http", correlationId: "cor-approve", origin: ORIGIN },
    );
    expect(httpApprove.status).toBe("applied");

    // 7. Verify the announcement now exists when listed over MCP
    const announcements = await runner.invoke(mcpSession, "list_announcements", { offeringId: BIO.id }, { confirmWrites: true, allowDrafts: true });
    expect(announcements.status).toBe("ok");
    expect((announcements as { status: "ok"; value: { announcement: { title: string } }[] }).value.some((a) => a.announcement.title === "Lab tomorrow")).toBe(true);

    // 8. Publishing is never delegable, yet a teacher can still confirm a publish the client queued:
    // the confirmed change runs as the teacher, under their own authority (found in production).
    const quiz = await runner.invoke(mcpSession, "create_quiz", {
      offeringId: BIO.id,
      title: "ATP check-in",
      items: [{ type: "true-false", prompt: "The electron transport chain makes most of the cell's ATP.", points: 1, correct: true }],
    }, { confirmWrites: true, allowDrafts: true });
    expect(quiz.status).toBe("ok");
    const quizId = (quiz as { status: "ok"; value: { id: string } }).value.id;
    const publish = await runner.invoke(mcpSession, "publish_quiz", { offeringId: BIO.id, quizId, published: true }, { confirmWrites: true, allowDrafts: true });
    expect(publish.status).toBe("approval-required");
    const publishApproval = publish as { status: "approval-required"; approvalId: string; digest: string };
    const published = await app.callForTool(
      "teacher.approveToolAction",
      { params: { approvalId: publishApproval.approvalId }, body: { digest: publishApproval.digest } },
      { principal: { districtId: MORGAN.districtId, principalId: MORGAN.id }, channel: "http", correlationId: "cor-publish", origin: ORIGIN },
    );
    expect(published).toMatchObject({ status: "applied", value: { id: quizId } });

    // 9. When allowDrafts: false (strict mode), even draft modules queue for confirmation
    const strictDraft = await runner.invoke(
      mcpSession,
      "create_module",
      { offeringId: BIO.id, title: "Unit 2: Strict Queue" },
      { confirmWrites: true, allowDrafts: false },
    );
    expect(strictDraft.status).toBe("approval-required");
  });
});

describe("ADR-0018 product groups", () => {
  it("places every tool on one side of the product boundary", async () => {
    const { descriptors } = await setupLmsTools();
    const names = descriptors.map((d) => d.tool.name);
    const byProduct: Record<ToolProduct, string[]> = { educateos: [], lms: [], "lms-bridge": [] };
    for (const name of names) byProduct[productOf(name)].push(name);
    expect(Object.fromEntries(Object.entries(byProduct).map(([k, v]) => [k, v.length]))).toEqual({
      educateos: 58,
      lms: 28,
      "lms-bridge": 1,
    });
    // Feedback, grade proposals and moderation stay in EducateOS even though they sit beside LMS records.
    expect(byProduct.educateos).toEqual(expect.arrayContaining(["propose_grade", "release_feedback", "moderate_discussion_post"]));
    expect(byProduct.lms).toEqual(expect.arrayContaining(["get_gradebook", "create_quiz", "create_discussion_post", "create_module"]));
  });

  it("keeps the table free of names no catalog builds", async () => {
    const { descriptors } = await setupLmsTools();
    const names = new Set(descriptors.map((d) => d.tool.name));
    // The three Canvas & LTI tools are built by the district Worker, not this catalog.
    expect(Object.keys(TOOL_PRODUCTS).filter((name) => !names.has(name)).toSorted())
      .toEqual(["get_lms_roster", "list_lms_connections", "return_grade_to_lms"]);
  });

  it("refuses a tool nobody has classified", () => {
    expect(() => productOf("made_up_tool")).toThrow(/ADR-0018/);
  });
});
