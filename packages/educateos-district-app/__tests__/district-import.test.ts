// #547: the whole-district import. Each of the six demo districts is seeded with a class's worth of
// LMS records through the district API, exported, imported into fresh stores and exported again:
// the second export is the first, byte for byte, but for who exported it and when. The import runs
// again as a no-op, refuses a wrong district, a non-empty target, wrong counts and content that
// does not match its digest, and names what it cannot restore.
import { describe, expect, it } from "vitest";
import { DEMO_DISTRICTS } from "@educateos/fixtures";
import { readZip, writeZip, type ZipArchive } from "@educateos/zip";
import { PrincipalId, type DistrictDirectorySnapshot, type DistrictId, type OfferingId } from "@educateos/contracts";
import type { QuizItemDraft } from "@educateos/quizzes";
import {
  buildDistrictExport,
  DISTRICT_IMPORT_NOT_RESTORED,
  DistrictImportRefusedError,
  importDistrictExport,
  inMemoryDistrictStores,
  lmsLiteProvider,
  type DistrictAppStores,
} from "../src/index.ts";
import { bootDistrict, competencyOf, ESSAY_RUBRIC, essayActivity, PAGES, type TestDistrict } from "./support.ts";

const LIMITS = { maxEntries: 10_000, maxEntryBytes: 64 * 1024 * 1024, maxTotalBytes: 256 * 1024 * 1024, maxCompressionRatio: 1_000 };
const FIRST_AT = new Date("2026-11-20T09:00:00.000Z");
/**
 * When the class is seeded: inside every active demo term, with its 14-day due date too. Installing
 * an activity checks its due date against the end of the term, which the wall clock passes (Cedar
 * Valley's fall term ends 2026-12-18).
 */
const SEEDED_AT = new Date("2026-11-18T09:00:00.000Z");
const seededClock = { now: () => SEEDED_AT };
const SECOND_AT = new Date("2026-11-21T10:30:00.000Z");
const OPERATOR = PrincipalId.parse("prn_cutover-operator");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const ITEMS: QuizItemDraft[] = [
  { type: "multiple-choice", prompt: "Which device compares with *like* or *as*?", points: 2, choices: [{ id: "a", text: "Metaphor" }, { id: "b", text: "Simile" }], correctChoiceId: "b" },
  { type: "short-answer", prompt: "Name the repetition of initial consonants.", points: 1, acceptedAnswers: ["alliteration"] },
];

/** A class with a teacher and two students, all active. */
function classOf(directory: DistrictDirectorySnapshot) {
  const active = directory.enrollments.filter((e) => e.status === "active");
  for (const offering of directory.offerings) {
    const teacher = active.find((e) => e.offeringId === offering.id && e.role === "teacher");
    const students = active.filter((e) => e.offeringId === offering.id && e.role === "student");
    if (teacher !== undefined && students.length >= 2) return { offeringId: offering.id, teacher: teacher.principalId, students: [students[0]!.principalId, students[1]!.principalId] };
  }
  throw new Error(`${directory.district.id} has no class with a teacher and two students`);
}

/**
 * A class's worth of LMS records, made as a teacher and students make them: a resource, a rubric,
 * an essay assignment with starter material, two submissions (one with an image), feedback and a
 * grade, gradebook settings and a marker, a module with a page and the activity, a discussion, a
 * quiz with an attempt, an announcement and a weekly note.
 */
async function seedClass(district: TestDistrict) {
  const { offeringId, teacher: teacherId, students } = classOf(district.directory);
  const teacher = district.tokenFor(teacherId);
  const [first, second] = students.map((s) => district.tokenFor(s)) as [string, string];

  const item = await district.ok(teacher, "teacher.importResource", { params: { offeringId }, body: { url: PAGES.essay } }) as { id: string };
  const release = await district.ok(teacher, "teacher.approveResource", { params: { itemId: item.id }, body: { alignments: [] } }) as { descriptor: { id: string; release: { version: string } } };
  const resource = { resourceId: release.descriptor.id, version: release.descriptor.release.version };
  const rubric = await district.ok(teacher, "teacher.signRubric", { params: { offeringId }, body: { rubric: ESSAY_RUBRIC } });
  const draft = await district.ok(teacher, "teacher.createActivity", { params: { offeringId }, body: { activity: { ...essayActivity(resource, await competencyOf("ccss-ela")), additionalArtifactTypes: ["image"] } } });
  await district.ok(teacher, "teacher.publishActivity", { params: { definitionId: draft.id } });
  const { assignment } = await district.ok(teacher, "teacher.installActivity", {
    params: { definitionId: draft.id },
    body: { offeringId, assignment: { rubric: { rubricId: rubric.rubricId, version: rubric.version } } },
  });
  await district.ok(teacher, "teacher.publishStarterMaterial", {
    params: { assignmentId: assignment.id },
    body: { title: "Essay outline", content: { kind: "text", mediaType: "text/markdown", text: "# Claim\n# Evidence" } },
  });
  await district.ok(teacher, "teacher.publishStarterMaterial", {
    params: { assignmentId: assignment.id },
    body: { title: "Model diagram", content: { kind: "bytes", mediaType: "image/png", base64: base64(PNG) } },
  });

  const receipts = [];
  for (const [i, student] of [first, second].entries()) {
    const workspace = await district.ok(student, "student.openCourseWorkspace", { params: { offeringId } });
    const essay = await district.ok(student, "student.createArtifact", {
      body: { workspaceId: workspace.id, type: "document", title: "Later start essay", content: { kind: "text", mediaType: "text/markdown", text: `Draft ${i}. [1]` } },
    });
    const saved = await district.ok(student, "student.saveRevision", {
      params: { artifactId: essay.artifact.id },
      body: { content: { kind: "text", mediaType: "text/markdown", text: `School should start later, says student ${i} [1]. Studies agree [2].` } },
    });
    const photo = await district.ok(student, "student.createArtifact", {
      body: { workspaceId: workspace.id, type: "image", title: "Lab photo", content: { kind: "bytes", mediaType: "image/png", base64: base64(new Uint8Array([...PNG, i])) } },
    });
    receipts.push(await district.ok(student, "student.submit", {
      params: { assignmentId: assignment.id },
      body: { revisions: [{ artifactId: saved.artifact.id, revisionId: saved.head.id }, { artifactId: photo.artifact.id, revisionId: photo.head.id }] },
    }));
  }
  await district.ok(teacher, "teacher.addComment", { params: { submissionId: receipts[0]!.submissionId }, body: { body: "Strong claim." } });
  await district.ok(teacher, "teacher.releaseFeedback", { params: { submissionId: receipts[0]!.submissionId }, body: { state: "shared-with-student" } });
  await district.ok(teacher, "teacher.recordGrade", { params: { submissionId: receipts[0]!.submissionId }, body: { score: { points: 7, maxPoints: 8 } } });

  const settings = {
    weighting: "group-weights" as const,
    calculation: "percent" as const,
    missing: "zero" as const,
    groups: [{ id: "grp_essays", name: "Essays", weight: 100, dropLowest: 0, assignmentIds: [assignment.id] }],
    scale: [{ letter: "Pass", minPercent: 80 }, { letter: "Retry", minPercent: 0 }],
  };
  await district.ok(teacher, "teacher.updateGradebookSettings", { params: { offeringId }, body: { revision: 0, settings } });
  await district.ok(teacher, "teacher.updateGradebookSettings", { params: { offeringId }, body: { revision: 1, settings: { ...settings, missing: "exclude" as const } } });
  await district.ok(teacher, "teacher.setGradeMarker", { params: { offeringId }, body: { assignmentId: assignment.id, studentPrincipalId: students[1], marker: "late" } });

  const unit = await district.ok(teacher, "teacher.createModule", { params: { offeringId }, body: { title: "Argument" } });
  await district.ok(teacher, "teacher.addPage", { params: { offeringId, moduleId: unit.id }, body: { title: "Claims", body: "## Claims\n\nA claim is **arguable**." } });
  await district.ok(teacher, "teacher.placeActivity", { params: { offeringId, moduleId: unit.id }, body: { activityId: assignment.activityId } });
  await district.ok(teacher, "teacher.updateModule", { params: { offeringId, moduleId: unit.id }, body: { published: true } });

  const topic = await district.ok(teacher, "teacher.createTopic", { params: { offeringId }, body: { title: "Should homework be banned?", prompt: "Take a side." } });
  const root = await district.ok(first, "student.createPost", { params: { offeringId, topicId: topic.id }, body: { body: "Yes: sleep matters." } });
  await district.ok(second, "student.createPost", { params: { offeringId, topicId: topic.id }, body: { body: "Practice matters too.", parentId: root.id } });

  const quizDraft = await district.ok(teacher, "teacher.createQuiz", {
    params: { offeringId },
    body: { title: "Poetry terms", assignmentId: assignment.id, items: ITEMS, settings: { attemptsAllowed: 2, shuffleQuestions: false, shuffleChoices: false, showAnswers: "after-release", scorePolicy: "best" } },
  });
  const quiz = await district.ok(teacher, "teacher.publishQuiz", { params: { offeringId, quizId: quizDraft.id }, body: { published: true } });
  const attempt = await district.ok(first, "student.startQuizAttempt", { params: { offeringId, quizId: quiz.id } });
  await district.ok(first, "student.submitQuizAttempt", {
    params: { offeringId, attemptId: attempt.attemptId },
    body: { answers: [{ itemId: quiz.items[0]!.id, response: { type: "multiple-choice", choiceId: "b" } }, { itemId: quiz.items[1]!.id, response: { type: "short-answer", text: "alliteration" } }] as never },
  });

  await district.ok(teacher, "teacher.createAnnouncement", { params: { offeringId }, body: { title: "Essay due Friday", body: "Bring two sources." } });
  await district.ok(teacher, "teacher.setWeeklyNote", { params: { offeringId }, body: { text: "This week: argument essays." } });
  return { offeringId, assignmentId: assignment.id };
}

/** The district's directory with nothing in it but the district: what a new installation is seeded with. */
const bare = (directory: DistrictDirectorySnapshot): DistrictDirectorySnapshot => ({
  district: directory.district,
  schools: [],
  terms: [],
  courses: [],
  offerings: [],
  principals: [],
  enrollments: [],
  roleAssignments: [],
});

async function exportOf(stores: DistrictAppStores, exportedBy: PrincipalId, at: Date): Promise<Uint8Array> {
  const { snapshot } = await stores.directory.load();
  const exported = await buildDistrictExport(stores, lmsLiteProvider(stores).records, undefined, snapshot, exportedBy, at);
  return new Uint8Array(await new Response(exported.body).arrayBuffer());
}

const text = (zip: ZipArchive, path: string) => new TextDecoder().decode(zip.files.get(path)!);
const adminOf = (directory: DistrictDirectorySnapshot) => directory.roleAssignments.find((r) => r.role === "district-admin")!.principalId;

/** A copy of `zip` with `edit` applied to its files. */
async function rewritten(zip: ZipArchive, edit: (files: Map<string, Uint8Array>) => void): Promise<Uint8Array> {
  const files = new Map(zip.files);
  edit(files);
  return writeZip([...files].map(([path, bytes]) => ({ path, bytes })));
}

async function seededExport(directory: DistrictDirectorySnapshot) {
  const district = await bootDistrict(directory, seededClock);
  const seeded = await seedClass(district);
  const admin = adminOf(directory);
  return { district, seeded, admin, bytes: await exportOf(district.stores, admin, FIRST_AT) };
}

describe("the district import round trip (#547)", () => {
  for (const demo of DEMO_DISTRICTS) {
    it(`restores ${demo.slug} so that it exports again byte for byte`, async () => {
      const { admin, bytes } = await seededExport(demo.directory);
      const first = await readZip(bytes, LIMITS);

      const target = inMemoryDistrictStores(bare(demo.directory));
      const result = await importDistrictExport(target, lmsLiteProvider(target), bytes, { districtId: demo.directory.district.id });
      expect(result.notRestored).toStrictEqual([]);
      // What the target already "held" is only what the archive holds nothing of, empty in both.
      expect(result.alreadyHeld.every((path) => result.manifest.files.includes(path) && !result.restored.includes(path))).toBe(true);
      expect(result.restored).toEqual(expect.arrayContaining(["directory.json", "assessment.json", "artifacts.json", "workspaces.json", "activities.json", "rubrics.json", "content-studio.json"]));
      expect(result.restored.filter((p) => p.startsWith("offerings/")).map((p) => p.split("/")[2]).toSorted())
        .toStrictEqual(["announcements.json", "course-content.json", "discussions.json", "gradebook.json", "quizzes.json", "weekly-notes.json"]);
      expect(result.contentFiles).toBe(result.manifest.counts.contentFiles);
      expect(result.manifest.counts.contentFiles).toBeGreaterThanOrEqual(5);

      // Exported again, by someone else and later: only those two fields differ.
      const second = await readZip(await exportOf(target, OPERATOR, SECOND_AT), LIMITS);
      expect([...second.files.keys()]).toStrictEqual([...first.files.keys()]);
      for (const [path, written] of first.files) {
        if (path !== "manifest.json") expect(second.files.get(path), path).toStrictEqual(written);
      }
      const { exportedAt: firstAt, exportedBy: firstBy, ...firstManifest } = JSON.parse(text(first, "manifest.json")) as Record<string, unknown>;
      const { exportedAt: secondAt, exportedBy: secondBy, ...secondManifest } = JSON.parse(text(second, "manifest.json")) as Record<string, unknown>;
      expect(secondManifest).toStrictEqual(firstManifest);
      expect([firstAt, firstBy]).toStrictEqual([FIRST_AT.toISOString(), admin]);
      expect([secondAt, secondBy]).toStrictEqual([SECOND_AT.toISOString(), OPERATOR]);
      // Exported by the same person at the same moment, the whole ZIP is the same bytes.
      expect(await exportOf(target, admin, FIRST_AT)).toStrictEqual(bytes);

      // Run again, it writes nothing and changes nothing.
      const again = await importDistrictExport(target, lmsLiteProvider(target), bytes, { districtId: demo.directory.district.id });
      expect(again.restored).toStrictEqual([]);
      expect(again.alreadyHeld).toStrictEqual([...result.restored, ...result.alreadyHeld].toSorted());
      expect(await exportOf(target, admin, FIRST_AT)).toStrictEqual(bytes);
    }, 180_000);
  }
});

/** The refusal `promise` rejects with. */
async function refusal(promise: Promise<unknown>): Promise<DistrictImportRefusedError> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(DistrictImportRefusedError);
  return error as DistrictImportRefusedError;
}

describe("what the district import refuses (#547)", () => {
  const northfield = DEMO_DISTRICTS.find((d) => d.slug === "northfield")!.directory;
  const districtId = northfield.district.id;

  it("refuses another district's archive, wrong counts, unnamed files and content that fails its digest, writing nothing", async () => {
    const { bytes } = await seededExport(northfield);
    const zip = await readZip(bytes, LIMITS);
    const target = inMemoryDistrictStores(bare(northfield));
    const lms = lmsLiteProvider(target);

    const elsewhere = await refusal(importDistrictExport(target, lms, bytes, { districtId: "dst_riverbend" as DistrictId }));
    expect(elsewhere.code).toBe("validation-failed");
    expect(elsewhere.problems).toStrictEqual([`the archive is district ${districtId}'s, not dst_riverbend's`]);

    const manifest = JSON.parse(text(zip, "manifest.json")) as { counts: Record<string, number> };
    const miscounted = await rewritten(zip, (files) => {
      files.set("manifest.json", new TextEncoder().encode(JSON.stringify({ ...manifest, counts: { ...manifest.counts, submissions: manifest.counts.submissions + 1 } })));
    });
    const counts = await refusal(importDistrictExport(target, lms, miscounted, { districtId }));
    expect(counts.problems).toStrictEqual([`the manifest counts ${manifest.counts.submissions + 1} submissions, the records hold ${manifest.counts.submissions}`]);

    const contentPath = [...zip.files.keys()].find((p) => p.startsWith("content/"))!;
    const tampered = await rewritten(zip, (files) => files.set(contentPath, new TextEncoder().encode("not what was exported")));
    expect((await refusal(importDistrictExport(target, lms, tampered, { districtId }))).problems).toStrictEqual([`${contentPath} does not match its SHA-256 digest`]);

    const extra = await rewritten(zip, (files) => files.set("notes.txt", new TextEncoder().encode("hello")));
    expect((await refusal(importDistrictExport(target, lms, extra, { districtId }))).problems).toStrictEqual(["notes.txt is in the archive but not named in the manifest"]);

    // Nothing was written by any of them.
    expect((await target.directory.load()).version).toBe(0);
    expect((await target.assessment.load()).state.assignments).toStrictEqual([]);
  }, 180_000);

  it("refuses a target that holds other records, before writing anything", async () => {
    const { bytes, seeded } = await seededExport(northfield);
    // A target that has been used: the class has an announcement the archive does not.
    const target = inMemoryDistrictStores(bare(northfield));
    await target.communication.announcements.put({
      id: "ann_00000000000000000000000000000001" as never,
      districtId,
      offeringId: seeded.offeringId as OfferingId,
      title: "Posted on the new installation",
      body: "Hello.",
      publishAt: "2026-11-01T00:00:00.000Z",
      created: { by: adminOf(northfield), at: "2026-11-01T00:00:00.000Z" },
    });
    const refused = await refusal(importDistrictExport(target, lmsLiteProvider(target), bytes, { districtId }));
    expect(refused.code).toBe("conflict");
    expect(refused.problems).toStrictEqual([`the target already holds offerings/${seeded.offeringId}/announcements.json`]);
    expect((await target.directory.load()).version).toBe(0);
    expect((await target.assessment.load()).state.assignments).toStrictEqual([]);

    // And a target set up for another district.
    const other = DEMO_DISTRICTS.find((d) => d.slug === "riverbend")!.directory;
    const wrong = inMemoryDistrictStores(bare(other));
    expect((await refusal(importDistrictExport(wrong, lmsLiteProvider(wrong), bytes, { districtId }))).problems)
      .toStrictEqual([`the target holds district ${other.district.id}, not ${districtId}`]);
  }, 180_000);

  it("names what it cannot restore: here, guardian relationships", async () => {
    const district = await bootDistrict(northfield, seededClock);
    await seedClass(district);
    const admin = adminOf(northfield);
    const student = northfield.principals.find((p) => p.kind === "student")!.id;
    await district.ok(district.tokenFor(admin), "admin.inviteGuardian", { params: { studentId: student }, body: { guardianDisplayName: "Gina Okafor" } });
    const bytes = await exportOf(district.stores, admin, FIRST_AT);

    const target = inMemoryDistrictStores(bare(northfield));
    const result = await importDistrictExport(target, lmsLiteProvider(target), bytes, { districtId });
    expect(result.notRestored).toStrictEqual([DISTRICT_IMPORT_NOT_RESTORED.find((n) => n.path === "guardians.json")]);
    expect(result.restored).not.toContain("guardians.json");
    // Everything else comes back as it was.
    const [first, second] = [await readZip(bytes, LIMITS), await readZip(await exportOf(target, admin, FIRST_AT), LIMITS)];
    const differing = [...first.files.keys()].filter((path) => path !== "manifest.json" && !Buffer.from(first.files.get(path)!).equals(Buffer.from(second.files.get(path) ?? [])));
    expect(differing).toStrictEqual(["guardians.json"]);
  }, 180_000);
});
