import { env, evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { NORTHFIELD } from "@educateos/fixtures";
import type { WorkshopCapabilityDescriptor } from "@gadgets/workshop-shared/capability-policy";
import { authorizeWorkshopCapability, WorkshopPolicySettings } from "../src/workshop-policy.ts";
import { TEST_CONFIG } from "./fixtures.ts";

const student = "principal:prn_nf-student-amara";
const teacher = "principal:prn_nf-teacher-rivera";
const admin = "principal:prn_nf-district-admin";
const personal = { action: "workspace.create", workspaceId: "new-workspace" } as const;
const classroom = { ...personal, sourceBlueprintId: "english-authoring" };
const model = { action: "model.configure", provider: "cloudflare", modelId: "synthetic-model" } as const;
const connector = { action: "gatekeeper.connect", vendorId: "educateos", accountId: 7, resourceUrlPatterns: ["school://approved"] } as const;
const resource = { action: "resource.acquire", vendorId: "educateos", accountId: 7, resource: "SchoolTools" } as const;
const call = (request: WorkshopCapabilityDescriptor) => env.WORKSHOP_POLICY.authorizeCapability(request);
const outcome = async (request: WorkshopCapabilityDescriptor) => (await call(request)).outcome;

describe("district policy over direct Worker RPC", () => {
  it("permits personal creation and exact approved personal blueprints", async () => {
    expect(await outcome({ ...personal, userId: student })).toBe("allow");
    expect(await outcome({ ...personal, userId: student, sourceBlueprintId: "personal-notebook" })).toBe("allow");
    expect(await outcome({ ...personal, userId: student, sourceBlueprintId: "unapproved" })).toBe("deny");
  });

  it("permits teachers to author only their assigned class", async () => {
    expect(await outcome({ ...classroom, userId: teacher })).toBe("allow");
    expect(await outcome({ ...classroom, userId: student })).toBe("deny");
    expect(await outcome({ ...classroom, userId: "principal:prn_nf-morgan-lee" })).toBe("deny");
  });

  it.each([student, teacher, "principal:prn_nf-principal-high"])("denies configuration to %s even over direct RPC", async (userId) => {
    for (const request of [model, connector, resource]) expect(await outcome({ ...request, userId })).toBe("deny");
  });

  it("allows district administration only within exact deployment grants", async () => {
    for (const request of [model, connector, resource]) expect(await outcome({ ...request, userId: admin })).toBe("allow");
    for (const request of [
      { ...model, provider: "openai" }, { ...model, modelId: "other-model" },
      { ...connector, resourceUrlPatterns: undefined },
      { ...connector, resourceUrlPatterns: [] },
      { ...connector, accountId: 8 }, { ...connector, accountId: undefined },
      { ...connector, resourceUrlPatterns: ["https://external.example/*"] },
      { ...connector, vendorId: "mcp" }, { ...resource, resource: "https://external.example/mcp" },
      { ...resource, resource: "SchoolTools/../mcp" }, { ...resource, vendorId: "educateos:mcp" },
    ]) expect(await outcome({ ...request, userId: admin })).toBe("deny");
  });

  it("lets a teacher connect and use only the granted teacher-confined connector types (SCHO-393)", async () => {
    const classroomCourse = "https://classroom.googleapis.com/courses/:courseId";
    const connect = { action: "gatekeeper.connect", vendorId: "google", resourceUrlPatterns: [classroomCourse] } as const;
    const acquire = { action: "resource.acquire", vendorId: "google", accountId: 3, resource: "https://classroom.googleapis.com/courses/896140534378" } as const;
    expect(await outcome({ ...connect, userId: teacher })).toBe("allow");
    expect(await outcome({ ...connect, userId: teacher, accountId: 3 })).toBe("allow");
    expect(await outcome({ ...acquire, userId: teacher })).toBe("allow");
    expect(await outcome({ ...acquire, userId: teacher, resource: classroomCourse })).toBe("allow");
    for (const request of [
      { ...connect, resourceUrlPatterns: [classroomCourse, "https://drive.google.com/drive/my-drive"] },
      { ...connect, resourceUrlPatterns: undefined }, { ...connect, resourceUrlPatterns: [] },
      { ...connect, resourceUrlPatterns: undefined, accountId: 3 },
      { ...connect, vendorId: "clever" }, { ...connect, vendorId: "educateos" },
      { ...acquire, resource: "https://drive.google.com/drive/folders/abc" },
      { ...acquire, resource: "https://classroom.googleapis.com/student-courses/896140534378" },
      { ...acquire, resource: "https://evil.example/courses/1" }, { ...acquire, vendorId: "clever" },
    ]) expect(await outcome({ ...request, userId: teacher })).toBe("deny");
    // Neither a student nor a school administrator who teaches nothing holds the grant.
    for (const userId of [student, "principal:prn_nf-principal-high"]) {
      expect(await outcome({ ...connect, userId })).toBe("deny");
      expect(await outcome({ ...acquire, userId })).toBe("deny");
    }
  });

  it.each(["prn_nf-district-admin", "email:admin@example.com", "principal:missing", "principal:principal:prn_nf-district-admin", "principal:prn_rb-district-admin"])("denies unverified or unknown user %s", async (userId) => {
    expect(await outcome({ ...personal, userId })).toBe("deny");
  });

  it("rejects role injection, unknown actions, and malformed direct calls", async () => {
    for (const request of [
      { ...model, userId: student, role: "district-admin" },
      { ...personal, userId: student, districtId: NORTHFIELD.district.id },
      { ...personal, userId: student, action: "workspace.publish" },
      { ...personal, userId: student, workspaceId: "" },
    ]) {
      // Generated RPC validation may reject before the domain parser returns its denial.
      let allowed = false;
      try { allowed = (await call(request as never)).outcome === "allow"; } catch { /* fail closed */ }
      expect(allowed).toBe(false);
    }
  });

  it("does not expose authority through public fetch", async () => {
    const response = await SELF.fetch("https://district.example/authorizeCapability", { method: "POST", body: JSON.stringify({ ...model, userId: admin }) });
    expect(response.status).toBe(404);
  });

  it("rechecks role, enrollment and status revocation, including after restart", async () => {
    const object = env.DISTRICT.getByName(NORTHFIELD.district.id);
    expect(await outcome({ ...model, userId: admin })).toBe("allow");
    expect(await outcome({ ...classroom, userId: teacher })).toBe("allow");
    await runInDurableObject(object, async (instance) => {
      const { stores } = await instance.districtApp();
      const { version, snapshot } = await stores.directory.load();
      await stores.directory.commit({ ...snapshot,
        roleAssignments: snapshot.roleAssignments.filter((r) => r.principalId !== "prn_nf-district-admin"),
        enrollments: snapshot.enrollments.map((e) => e.principalId === "prn_nf-teacher-rivera" ? { ...e, status: "inactive" as const } : e),
        principals: snapshot.principals.map((p) => p.id === "prn_nf-student-amara" ? { ...p, status: "inactive" as const } : p),
      }, version);
    });
    for (const request of [{ ...model, userId: admin }, { ...classroom, userId: teacher }, { ...personal, userId: student }]) {
      expect(await outcome(request)).toBe("deny");
    }
    await evictDurableObject(object);
    expect(await outcome({ ...model, userId: admin })).toBe("deny");
  });
});

// Unit-level domain checks share workerd so the real ABAC engine and stores are exercised too.
describe("district policy domain adapter", () => {
  it("denies absent policy and unknown blueprint without consulting the engine", async () => {
    await runInDurableObject(env.DISTRICT.getByName("policy-domain"), async (instance) => {
      const app = await instance.districtApp();
      expect((await authorizeWorkshopCapability(app, undefined, { ...model, userId: admin })).outcome).toBe("deny");
      expect((await authorizeWorkshopCapability(app, TEST_CONFIG.workshopPolicy, { ...personal, userId: student, sourceBlueprintId: "teacher:admin" })).outcome).toBe("deny");
    });
  });

  it("denies disabled personal creation, ambiguous templates, closed terms and missing offerings", async () => {
    await runInDurableObject(env.DISTRICT.getByName("policy-scopes"), async (instance) => {
      const app = await instance.districtApp();
      const settings = TEST_CONFIG.workshopPolicy!;
      const check = async (policy: typeof settings, request: WorkshopCapabilityDescriptor) =>
        (await authorizeWorkshopCapability(app, policy, request)).outcome;
      expect(await check({ ...settings, personalCreation: false }, { ...personal, userId: student })).toBe("deny");
      expect(await check({ ...settings, classBlueprints: [...settings.classBlueprints, ...settings.classBlueprints] }, { ...classroom, userId: teacher })).toBe("deny");
      expect(await check({ ...settings, personalBlueprints: ["english-authoring"] }, { ...classroom, userId: teacher })).toBe("deny");
      expect(await check({ ...settings, classBlueprints: [{ blueprintId: "english-authoring", offeringId: "off_missing" as never }] }, { ...classroom, userId: teacher })).toBe("deny");
      const { snapshot, version } = await app.stores.directory.load();
      await app.stores.directory.commit({ ...snapshot, terms: snapshot.terms.map((t) => ({ ...t, state: "completed" as const })) }, version);
      expect(await check(settings, { ...classroom, userId: teacher })).toBe("deny");
    });
  });

  it("denies expired roles and graduated or foreign principals from live state", async () => {
    await runInDurableObject(env.DISTRICT.getByName("policy-lifecycle"), async (instance) => {
      const app = await instance.districtApp();
      const { snapshot, version } = await app.stores.directory.load();
      await app.stores.directory.commit({ ...snapshot,
        roleAssignments: snapshot.roleAssignments.map((r) => r.principalId === "prn_nf-district-admin" ? { ...r, validUntil: "2020-01-01T00:00:00.000Z" } : r),
        principals: snapshot.principals.map((p) => p.id === "prn_nf-student-amara" ? { ...p, status: "graduated" as const } : p),
      }, version);
      expect((await authorizeWorkshopCapability(app, TEST_CONFIG.workshopPolicy, { ...model, userId: admin })).outcome).toBe("deny");
      expect((await authorizeWorkshopCapability(app, TEST_CONFIG.workshopPolicy, { ...personal, userId: student })).outcome).toBe("deny");
      // Even a known principal cannot authorize through an adapter for a different district.
      expect((await authorizeWorkshopCapability({ ...app, districtId: "dst_other" as never }, TEST_CONFIG.workshopPolicy, { ...personal, userId: teacher })).outcome).toBe("deny");
    });
  });

  it("validates policy strictly", () => {
    expect(WorkshopPolicySettings.safeParse({ ...TEST_CONFIG.workshopPolicy, requestedRole: "admin" }).success).toBe(false);
    expect(WorkshopPolicySettings.safeParse({}).success).toBe(false);
  });

  it("admits any account and resource of a vendor-wide connector, to district administration only", async () => {
    await runInDurableObject(env.DISTRICT.getByName("policy-vendor-connectors"), async (instance) => {
      const app = await instance.districtApp();
      const settings = { ...TEST_CONFIG.workshopPolicy!, connectors: [{ vendorId: "google", access: "all" as const }] };
      const check = async (request: WorkshopCapabilityDescriptor) => (await authorizeWorkshopCapability(app, settings, request)).outcome;
      for (const request of [
        { action: "gatekeeper.connect", vendorId: "google" },
        { action: "gatekeeper.connect", vendorId: "google", resourceUrlPatterns: ["https://docs.google.com/*", "https://classroom.google.com/*"] },
        { action: "gatekeeper.connect", vendorId: "google", accountId: 3, resourceUrlPatterns: [] },
        { action: "resource.acquire", vendorId: "google", accountId: 12, resource: "https://docs.google.com/document/d/abc" },
        { action: "resource.acquire", vendorId: "google", resource: "https://classroom.google.com/*" },
      ] as const) {
        expect(await check({ ...request, userId: admin })).toBe("allow");
        for (const userId of [student, teacher, "principal:prn_nf-principal-high"]) expect(await check({ ...request, userId })).toBe("deny");
      }
      // Another connector is not covered, and the vendor ID is matched exactly.
      for (const vendorId of ["clever", "google:mcp", "Google"]) {
        expect(await check({ action: "gatekeeper.connect", vendorId, userId: admin })).toBe("deny");
      }
    });
  });

  it("lets every active person connect their own account of a personal connector, and nothing more", async () => {
    await runInDurableObject(env.DISTRICT.getByName("policy-personal-connectors"), async (instance) => {
      const app = await instance.districtApp();
      const settings = { ...TEST_CONFIG.workshopPolicy!, personalConnectors: ["educateos"] };
      const check = async (request: WorkshopCapabilityDescriptor) => (await authorizeWorkshopCapability(app, settings, request)).outcome;
      const own = { action: "gatekeeper.connect", vendorId: "educateos" } as const;
      for (const userId of [student, teacher, admin, "principal:prn_nf-principal-high"]) {
        expect(await check({ ...own, userId })).toBe("allow");
        expect(await check({ ...own, resourceUrlPatterns: [], userId })).toBe("allow");
      }
      // Patterns, another connector, or a resource are not personal; a student or teacher is refused them.
      for (const request of [
        { ...own, resourceUrlPatterns: ["school://approved"] }, { ...own, vendorId: "google" }, { ...own, vendorId: "EducateOS" },
        { action: "resource.acquire", vendorId: "educateos", resource: "SchoolTools" },
      ] as const) {
        for (const userId of [student, teacher]) expect(await check({ ...request, userId })).toBe("deny");
      }
      // Without the grant, connecting it stays a district administration power.
      expect((await authorizeWorkshopCapability(app, TEST_CONFIG.workshopPolicy, { ...own, userId: teacher })).outcome).toBe("deny");
      // A person who is no longer active gets nothing.
      const { snapshot, version } = await app.stores.directory.load();
      await app.stores.directory.commit({ ...snapshot,
        principals: snapshot.principals.map((p) => p.id === "prn_nf-student-amara" ? { ...p, status: "graduated" as const } : p),
      }, version);
      expect(await check({ ...own, userId: student })).toBe("deny");
    });
  });

  // #491: the PlayTrek connector reaches only its configured endpoint, on the teacher's own PlayTrek
  // account, so its one resource type can be a teacher grant.
  it("lets a teacher connect and use the pinned PlayTrek connector, and nothing beside it", async () => {
    await runInDurableObject(env.DISTRICT.getByName("policy-playtrek-teachers"), async (instance) => {
      const app = await instance.districtApp();
      const endpoint = "https://playtrek.ai/mcp";
      const settings = { ...TEST_CONFIG.workshopPolicy!, teacherConnectors: [{ vendorId: "playtrek", resourceUrlPatterns: [endpoint] }] };
      expect(WorkshopPolicySettings.safeParse(settings).success).toBe(true);
      const check = async (request: WorkshopCapabilityDescriptor) => (await authorizeWorkshopCapability(app, settings, request)).outcome;
      const connect = { action: "gatekeeper.connect", vendorId: "playtrek", resourceUrlPatterns: [endpoint] } as const;
      const acquire = { action: "resource.acquire", vendorId: "playtrek", accountId: 4, resource: endpoint } as const;
      for (const request of [connect, { ...connect, accountId: 4 }, acquire, { ...acquire, resource: `${endpoint}#tool=get_class_mastery_grid` }]) {
        expect(await check({ ...request, userId: teacher })).toBe("allow");
      }
      for (const request of [
        { ...connect, resourceUrlPatterns: ["https://*"] }, { ...connect, resourceUrlPatterns: undefined },
        { ...connect, vendorId: "mcp" }, { ...connect, vendorId: "mcp", resourceUrlPatterns: ["https://*"] },
        { ...acquire, resource: "https://evil.example/mcp" }, { ...acquire, resource: "https://playtrek.ai/mcp-v2" },
        { ...acquire, vendorId: "mcp" },
      ] as const) expect(await check({ ...request, userId: teacher })).toBe("deny");
      for (const userId of [student, "principal:prn_nf-principal-high"]) {
        expect(await check({ ...connect, userId })).toBe("deny");
        expect(await check({ ...acquire, userId })).toBe("deny");
      }
    });
  });

  it("keeps an exact grant exact when a vendor-wide grant covers another connector", async () => {
    await runInDurableObject(env.DISTRICT.getByName("policy-mixed-connectors"), async (instance) => {
      const app = await instance.districtApp();
      const settings = { ...TEST_CONFIG.workshopPolicy!, connectors: [...TEST_CONFIG.workshopPolicy!.connectors, { vendorId: "google", access: "all" as const }] };
      const check = async (request: WorkshopCapabilityDescriptor) => (await authorizeWorkshopCapability(app, settings, request)).outcome;
      expect(await check({ ...connector, userId: admin })).toBe("allow");
      expect(await check({ ...connector, accountId: 8, userId: admin })).toBe("deny");
      expect(await check({ ...resource, resource: "https://external.example/mcp", userId: admin })).toBe("deny");
    });
  });

  it("validates connector grants strictly", () => {
    const base = TEST_CONFIG.workshopPolicy!;
    expect(WorkshopPolicySettings.safeParse({ ...base, personalConnectors: ["educateos"] }).success).toBe(true);
    expect(WorkshopPolicySettings.safeParse({ ...base, personalConnectors: [""] }).success).toBe(false);
    expect(WorkshopPolicySettings.safeParse({ ...base, personalConnectors: "educateos" }).success).toBe(false);
    expect(WorkshopPolicySettings.safeParse({ ...base, connectors: [{ vendorId: "google", access: "all" }] }).success).toBe(true);
    for (const grant of [
      { vendorId: "google", access: "some" }, { vendorId: "", access: "all" }, { access: "all" },
      { vendorId: "google", access: "all", accountId: 1 }, { vendorId: "google", access: "all", resources: [] },
      { vendorId: "google" },
    ]) expect(WorkshopPolicySettings.safeParse({ ...base, connectors: [grant] }).success).toBe(false);
  });
});

// SCHO-309: execution and other in-workspace actions are granted by active principal kind only.
describe("district workspace action grants", () => {
  const execute = { action: "gadget.execute", workspaceId: "workspace" } as const;
  const agent = { action: "agent.execute", workspaceId: "workspace" } as const;
  const staffGrant = { kind: "staff" as const, actions: ["gadget.execute" as const, "agent.execute" as const, "workspace.create.query" as const] };

  it("admits only granted kinds and actions, and denies them all without a grant", async () => {
    await runInDurableObject(env.DISTRICT.getByName("policy-workspace-actions"), async (instance) => {
      const app = await instance.districtApp();
      const settings = { ...TEST_CONFIG.workshopPolicy!, workspaceActions: [staffGrant] };
      const check = async (policy: WorkshopPolicySettings, request: WorkshopCapabilityDescriptor) =>
        (await authorizeWorkshopCapability(app, policy, request)).outcome;
      for (const userId of [teacher, admin]) {
        expect(await check(settings, { ...execute, userId })).toBe("allow");
        expect(await check(settings, { ...agent, userId })).toBe("allow");
        expect(await check(settings, { action: "workspace.create.query", userId })).toBe("allow");
        expect(await check(settings, { action: "workspace.share", workspaceId: "workspace", userId })).toBe("deny");
      }
      expect(await check(settings, { ...execute, userId: student })).toBe("deny");
      expect(await check(TEST_CONFIG.workshopPolicy!, { ...execute, userId: teacher })).toBe("deny");
      expect(await check({ ...settings, workspaceActions: [] }, { ...agent, userId: teacher })).toBe("deny");
      expect(await check({ ...settings, workspaceActions: [{ kind: "student", actions: ["agent.execute"] }] }, { ...agent, userId: student })).toBe("allow");
      // The grant names no workspace, and the request cannot carry a role or kind.
      expect(await check(settings, { ...execute, userId: student, kind: "staff" } as never)).toBe("deny");
      expect(await check(settings, { ...execute, userId: teacher, workspaceId: "" })).toBe("deny");
    });
  });

  it("denies a deactivated principal's execution from live state", async () => {
    await runInDurableObject(env.DISTRICT.getByName("policy-workspace-lifecycle"), async (instance) => {
      const app = await instance.districtApp();
      const settings = { ...TEST_CONFIG.workshopPolicy!, workspaceActions: [staffGrant] };
      expect((await authorizeWorkshopCapability(app, settings, { ...execute, userId: teacher })).outcome).toBe("allow");
      const { snapshot, version } = await app.stores.directory.load();
      await app.stores.directory.commit({ ...snapshot,
        principals: snapshot.principals.map((p) => p.id === "prn_nf-teacher-rivera" ? { ...p, status: "inactive" as const } : p),
      }, version);
      expect((await authorizeWorkshopCapability(app, settings, { ...execute, userId: teacher })).outcome).toBe("deny");
    });
  });

  it("admits the demo student's explicit execution grants without publication or configuration powers", async () => {
    await runInDurableObject(env.DISTRICT.getByName("policy-student-demo"), async (instance) => {
      const app = await instance.districtApp();
      const settings: WorkshopPolicySettings = { ...TEST_CONFIG.workshopPolicy!, workspaceActions: [staffGrant, {
        kind: "student",
        actions: ["workspace.create.query", "workshop.authoring.query", "gadget.create", "gadget.execute", "agent.execute"],
      }] };
      const check = async (request: WorkshopCapabilityDescriptor) =>
        (await authorizeWorkshopCapability(app, settings, request)).outcome;
      for (const request of [
        { action: "workspace.create.query" },
        { action: "workshop.authoring.query", operation: "create" },
        { action: "gadget.create", workspaceId: "workspace" }, execute, agent,
      ] as const) expect(await check({ ...request, userId: student })).toBe("allow");
      for (const request of [
        { action: "workspace.share", workspaceId: "workspace" },
        { action: "blueprint.publish", workspaceId: "workspace" },
        { action: "blueprint.import" }, model, connector, resource,
      ] as const) expect(await check({ ...request, userId: student })).toBe("deny");
      for (const userId of ["principal:missing", "principal:prn_rb-district-admin"]) {
        expect(await check({ ...execute, userId })).toBe("deny");
      }
      expect((await authorizeWorkshopCapability(app, { ...settings, workspaceActions: [staffGrant] }, { ...agent, userId: student })).outcome).toBe("deny");
      const { snapshot, version } = await app.stores.directory.load();
      await app.stores.directory.commit({ ...snapshot,
        principals: snapshot.principals.map((p) => p.id === "prn_nf-student-amara" ? { ...p, status: "inactive" as const } : p),
      }, version);
      for (const request of [execute, agent]) expect(await check({ ...request, userId: student })).toBe("deny");
    });
  });

  it("validates grants strictly", () => {
    const base = TEST_CONFIG.workshopPolicy!;
    expect(WorkshopPolicySettings.safeParse({ ...base, workspaceActions: [staffGrant] }).success).toBe(true);
    expect(WorkshopPolicySettings.safeParse({ ...base, workspaceActions: [{ kind: "guardian", actions: ["agent.execute"] }] }).success).toBe(false);
    expect(WorkshopPolicySettings.safeParse({ ...base, workspaceActions: [{ kind: "staff", actions: ["model.configure"] }] }).success).toBe(false);
    expect(WorkshopPolicySettings.safeParse({ ...base, workspaceActions: [{ ...staffGrant, workspaceId: "w" }] }).success).toBe(false);
  });
});
