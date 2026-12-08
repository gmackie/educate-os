import { z } from "zod";
import {
  assessmentRecordQueries,
  AssessmentState,
  GradebookSettings,
  GradebookUpdate,
  GradeMarkerRecord,
  type AssessmentRecordQueries,
  type AssignmentBinding,
} from "@educateos/lms-records";
import { CourseOutline } from "@educateos/curriculum";
import { DiscussionBoard } from "@educateos/discussions";
import { QuizBook } from "@educateos/quizzes";
import { Announcement } from "./communication/model.ts";
import type { DistrictAppStores } from "./stores.ts";
import { EducateOsError, type DistrictId, type GradeAuthority, type GradeRouteReader, type GradeRouteSummary, type OfferingId, type PrincipalId } from "@educateos/contracts";

/**
 * The LMS seam (ADR-0018). Code outside LMS-lite's own services reaches the LMS's course records
 * through this port, never through LMS-lite's stores, so that the built-in LMS-lite can later be
 * replaced by a remote CourseKeep without changing its callers.
 */
export interface LmsProvider {
  /** Which implementation serves the records: the built-in LMS-lite, or CourseKeep over its binding. */
  readonly kind: LmsKind;
  /**
   * The LMS's course records, read for no person: only for background jobs and for code that has
   * no caller, such as the operator's district import. Code serving a person uses {@link recordsFor}.
   */
  readonly records: LmsRecords;
  /**
   * The LMS's course records, read on behalf of `actingFor` (ADR-0018 amendment 3): the person the
   * call serves, such as the administrator exporting or the student taking their archive. CourseKeep
   * checks that person against its own records; LMS-lite reads the same records either way.
   */
  recordsFor(actingFor: PrincipalId): LmsRecords;
  /** Writes an export's course records back, for the whole-district import only. */
  readonly restore: LmsRestore;
  /** Where one offering's course records live and where its teacher-approved grades go. */
  bindingFor(offeringId: OfferingId): Promise<LmsBinding>;
}

/**
 * The inverse of {@link LmsRecords.exportAssessment} and {@link LmsRecords.exportOffering}, for the
 * whole-district import only (district-import.ts). Each record is written only into an LMS that
 * holds none of it: a record already held exactly as given is left alone, so an import can run
 * again, and anything else is refused with `conflict` before it is touched.
 */
export interface LmsRestore {
  /** Stores the whole assessment record, as `exportAssessment` gave it. */
  importAssessment(state: AssessmentState): Promise<void>;
  /** Stores one offering's records, as `exportOffering` gave them. Each file is checked by its schema first. */
  importOffering(offeringId: OfferingId, files: LmsOfferingExport): Promise<void>;
}

/** Which LMS serves a district's course records: the built-in LMS-lite, or CourseKeep (ADR-0018). */
export type LmsKind = "lms-lite" | "coursekeep";

/** Where one offering's course records live and where its teacher-approved grades go (ADR-0018). */
export interface LmsBinding {
  /** The offering. */
  readonly offeringId: OfferingId;
  /** Which LMS holds the course records. */
  readonly records: LmsKind;
  /** Where official grades are kept or sent, from the offering's grade route. */
  readonly officialGrades: OfficialGradesBinding;
}

/**
 * Where an offering's official grades are kept or sent:
 * - `unset`: nobody has set a grade route, so nothing is sent anywhere. Never read as `kept`.
 * - `kept`: an administrator chose to keep them in EducateOS.
 * - `returned`: teacher-approved grades are returned to the named LMS through `via`.
 */
export type OfficialGradesBinding =
  | { readonly state: "unset" }
  | { readonly state: "kept"; readonly authority: "local" }
  | {
    readonly state: "returned";
    readonly authority: Exclude<GradeAuthority, "local">;
    readonly via: Extract<GradeRouteSummary, { via: string }>["via"];
    /** The Google Classroom course, when grades are returned to Classroom. */
    readonly courseId?: string;
  };

/** The binding a grade route gives, or `unset` without one. */
export function officialGradesBinding(route: GradeRouteSummary | undefined): OfficialGradesBinding {
  if (route === undefined) return { state: "unset" };
  if (route.authority === "local") return { state: "kept", authority: "local" };
  return {
    state: "returned",
    authority: route.authority,
    via: route.via,
    ...(route.courseId === undefined ? {} : { courseId: route.courseId }),
  };
}

/**
 * Reads of the LMS's course records. These are lookups, not authorization: they resolve which
 * offering a record belongs to so the caller can authorize against it, and return records only to
 * code that has already authorized the read. Requests from people go through the district routes
 * and their services as before.
 */
export interface LmsRecords extends AssessmentRecordQueries {
  /** The offering an assignment belongs to, or `undefined` for an assignment the LMS does not hold. */
  assignmentOffering(assignmentId: string): Promise<OfferingId | undefined>;
  /** The offering and student a submission belongs to, or `undefined` for one the LMS does not hold. */
  submissionOwner(submissionId: string): Promise<{ offeringId: OfferingId; studentPrincipalId: PrincipalId } | undefined>;
  /** The assignments bound in one of the district's offerings, in the order the LMS holds them. */
  assignmentsIn(districtId: DistrictId, offeringId: string): Promise<readonly AssignmentBinding[]>;
  /** An offering's modules and pages, or `undefined` if it has none. */
  courseOutline(offeringId: OfferingId): Promise<CourseOutline | undefined>;
  /** The discussion boards of these offerings that exist, for the screening log's safety review. */
  discussionBoards(offeringIds: readonly OfferingId[]): Promise<DiscussionBoard[]>;
  /**
   * The whole assessment record, for the whole-district export only. Every other caller uses a
   * narrow query, so the record can move to CourseKeep without anyone else reading all of it.
   */
  exportAssessment(): Promise<AssessmentState>;
  /** One offering's LMS records as the district export writes them, leaving out what is empty. */
  exportOffering(offeringId: OfferingId): Promise<LmsOfferingExport>;
}

/** One offering's LMS records in the district export, each written as `offerings/<id>/<name>.json`. */
export type LmsOfferingExport = Partial<Record<"course-content" | "discussions" | "quizzes" | "gradebook" | "announcements", unknown>>;

/** The stores the built-in LMS-lite keeps its course records in. */
export type LmsLiteStores = Pick<DistrictAppStores, "assessment" | "courseContent" | "discussions" | "quizzes" | "gradebooks"> & {
  readonly communication: Pick<DistrictAppStores["communication"], "announcements">;
};

/**
 * The {@link LmsProvider} over the built-in LMS-lite's stores. Without `gradeRoutes` (a deployment
 * with no grade routes), every offering's official grades are `unset`.
 */
export function lmsLiteProvider(stores: LmsLiteStores, gradeRoutes?: GradeRouteReader): LmsProvider {
  const store = stores.assessment;
  const provider: Omit<LmsProvider, "recordsFor"> = {
    kind: "lms-lite",
    async bindingFor(offeringId) {
      return { offeringId, records: "lms-lite", officialGrades: officialGradesBinding(await gradeRoutes?.routeFor(offeringId)) };
    },
    records: {
      ...assessmentRecordQueries(store),
      async assignmentOffering(assignmentId) {
        const { state } = await store.load();
        return state.assignments.find((a) => a.id === assignmentId)?.offeringId;
      },
      async submissionOwner(submissionId) {
        const { state } = await store.load();
        const submission = state.submissions.find((s) => s.id === submissionId);
        if (submission === undefined) return undefined;
        const assignment = state.assignments.find((a) => a.id === submission.assignmentId);
        if (assignment === undefined) return undefined;
        return { offeringId: assignment.offeringId, studentPrincipalId: submission.studentPrincipalId };
      },
      async assignmentsIn(districtId, offeringId) {
        const { state } = await store.load();
        return state.assignments.filter((a) => a.districtId === districtId && a.offeringId === offeringId);
      },
      courseOutline: (offeringId) => stores.courseContent.load(offeringId),
      async discussionBoards(offeringIds) {
        return (await Promise.all(offeringIds.map((id) => stores.discussions.load(id)))).filter((b) => b !== undefined);
      },
      async exportAssessment() {
        return (await store.load()).state;
      },
      async exportOffering(offeringId) {
        const gradebook = await stores.gradebooks.load(offeringId);
        const announcements = await stores.communication.announcements.list(offeringId);
        const files: LmsOfferingExport = {
          "course-content": await stores.courseContent.load(offeringId),
          discussions: await stores.discussions.load(offeringId),
          quizzes: await stores.quizzes.load(offeringId),
          gradebook: gradebook.revision === 0 && gradebook.markers.length === 0 ? undefined : gradebook,
          announcements: announcements.length === 0 ? undefined : announcements,
        };
        return Object.fromEntries(Object.entries(files).filter(([, value]) => value !== undefined));
      },
    },
    restore: lmsLiteRestore(stores),
  };
  // In-process, the person changes nothing: the routes and services authorized them already.
  return { ...provider, recordsFor: () => provider.records };
}

/** An offering's gradebook as `exportOffering` writes it. */
const ExportedGradebook = z.strictObject({
  revision: z.int().nonnegative(),
  settings: GradebookSettings.optional(),
  updated: GradebookUpdate.optional(),
  markers: z.array(GradeMarkerRecord),
});

/**
 * The schema of each of LMS-lite's offering files, as `exportOffering` writes them. The district
 * import checks an archive's files against them before it writes anything.
 */
export const LMS_LITE_OFFERING_FILES = {
  "course-content": CourseOutline,
  discussions: DiscussionBoard,
  quizzes: QuizBook,
  gradebook: ExportedGradebook,
  announcements: z.array(Announcement),
} as const satisfies Record<keyof LmsOfferingExport, z.ZodType>;

/** `value`, refused with `validation-failed` naming `what` unless `schema` accepts it. Written as given, never as parsed. */
function checked<S extends z.ZodType>(schema: S, value: unknown, what: string): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new EducateOsError("validation-failed", `${what} is malformed: ${z.prettifyError(result.error).slice(0, 1000)}`);
  return value as z.infer<S>;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Writes `wanted` through `write` if `held` is nothing, leaves it if it is `wanted` already, and
 * refuses anything else: the restore never writes over a record it did not write.
 */
async function restoreOnce<T>(what: string, held: T | undefined, wanted: T, write: () => Promise<void>): Promise<void> {
  if (held !== undefined && same(held, wanted)) return;
  if (held !== undefined) throw new EducateOsError("conflict", `${what} already holds other records; import only into an empty district.`);
  await write();
}

/** {@link LmsRestore} over LMS-lite's stores, through each store's own write. */
function lmsLiteRestore(stores: LmsLiteStores): LmsRestore {
  return {
    async importAssessment(raw) {
      const state = checked(AssessmentState, raw, "assessment.json");
      const { version, state: held } = await stores.assessment.load();
      const empty = Object.values(held).every((records) => records.length === 0);
      await restoreOnce("The assessment record", empty ? undefined : held, state, () => stores.assessment.commit(state, version));
    },

    async importOffering(offeringId, files) {
      const at = (name: keyof LmsOfferingExport) => `offerings/${offeringId}/${name}.json`;
      const owned = <T extends { offeringId: string }>(value: T, name: keyof LmsOfferingExport): T => {
        if (value.offeringId !== offeringId) throw new EducateOsError("validation-failed", `${at(name)} belongs to another offering.`);
        return value;
      };

      if (files["course-content"] !== undefined) {
        const outline = owned(checked(CourseOutline, files["course-content"], at("course-content")), "course-content");
        await restoreOnce(at("course-content"), await stores.courseContent.load(offeringId), outline, () => stores.courseContent.commit(outline, 0));
      }
      if (files.discussions !== undefined) {
        const board = owned(checked(DiscussionBoard, files.discussions, at("discussions")), "discussions");
        await restoreOnce(at("discussions"), await stores.discussions.load(offeringId), board, () => stores.discussions.commit(offeringId, {
          revision: board.revision,
          settings: board.settings,
          topics: board.topics,
          deletedTopicIds: [],
          posts: board.posts,
          moderation: board.moderation,
        }, 0));
      }
      if (files.quizzes !== undefined) {
        const book = owned(checked(QuizBook, files.quizzes, at("quizzes")), "quizzes");
        await restoreOnce(at("quizzes"), await stores.quizzes.load(offeringId), book, () => stores.quizzes.commit(offeringId, {
          revision: book.revision,
          quizzes: book.quizzes,
          deletedQuizIds: [],
          attempts: book.attempts,
          releases: book.releases,
          accommodations: book.accommodations,
        }, 0));
      }
      if (files.gradebook !== undefined) {
        const gradebook = checked(ExportedGradebook, files.gradebook, at("gradebook"));
        if ((gradebook.revision > 0) !== (gradebook.settings !== undefined && gradebook.updated !== undefined)) {
          throw new EducateOsError("validation-failed", `${at("gradebook")} has settings without a revision, or a revision without settings.`);
        }
        const held = await stores.gradebooks.load(offeringId);
        await restoreOnce(at("gradebook"), held.revision === 0 && held.markers.length === 0 ? undefined : held, gradebook, async () => {
          // The store counts settings saves and takes no revision, so the save is made as many times
          // as the exported revision counts: the settings come back under the same revision.
          for (let revision = 0; revision < gradebook.revision; revision++) {
            await stores.gradebooks.saveSettings(offeringId, gradebook.settings!, gradebook.updated!, revision);
          }
          for (const marker of gradebook.markers) await stores.gradebooks.setMarker(offeringId, marker.assignmentId, marker.studentPrincipalId, marker);
        });
      }
      if (files.announcements !== undefined) {
        const announcements = checked(z.array(Announcement), files.announcements, at("announcements"));
        for (const announcement of announcements) owned(announcement, "announcements");
        const held = await stores.communication.announcements.list(offeringId);
        await restoreOnce(at("announcements"), held.length === 0 ? undefined : held, announcements, async () => {
          for (const announcement of announcements) await stores.communication.announcements.put(announcement);
        });
      }
    },
  };
}
