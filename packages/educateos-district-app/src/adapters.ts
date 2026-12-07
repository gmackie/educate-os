// The glue between domain services: each function here composes two or more packages at a seam
// one of them left open, and authorizes nothing itself beyond what the services it calls decide.
import {
  EducateOsError,
  type ActivityDefinitionId,
  type IntegrationSyncRun,
  type RemovalHold,
  type RosterIdentityMapping,
  type RosterSyncSchedule,
  type SyncMode,
  type ArtifactId,
  type AuthorityMap,
  type Caller,
  type DistrictDirectorySnapshot,
  type DistrictId,
  type SubmissionId,
  type VerifiedPrincipal,
  type WorkspaceId,
} from "@educateos/contracts";
import { assertSyncWritable, DIRECTORY_ENTITY_KINDS, type AcademicStore } from "@educateos/academics";
import type { PromotionLink, WorkspaceDirectory, WorkspaceStore } from "@educateos/workspaces";
import type { LearningArtifacts, RevisionContent, RevisionContentInput } from "@educateos/learning-artifacts";
import type { AssessmentService, AssignmentBinding, AssignmentId, CriterionScore, StarterMaterial } from "@educateos/lms-records";
import type { AssessmentCi, RunView } from "@educateos/assessment-ci";
import type { ActivityInstallation, CurriculumService, OfferingScope } from "@educateos/curriculum";
import { drainCourseFundingCancellations, type CourseFundingCancellations, type TermClosedEvent } from "@educateos/ai-governance";
import { oneroster } from "@educateos/integrations";
import type { AssignmentSettingsInput, RevisionContentBody, StarterMaterialBody } from "./routes.ts";
import type { RosterSourceStore, RosterSyncStore } from "./stores.ts";
import type { z } from "zod";

/**
 * W01 → W02: keeping work from a closed class. W02 confirms the artifact is really the caller's and
 * in that workspace, W01 records the link only if it is, and W02 then copies the work into the
 * personal workspace. A `WorkspaceDirectory` built with `promoter: artifacts` does all three itself;
 * this does the same for one built without it. Both steps after the check are idempotent, so
 * keeping the same work again completes a copy that failed.
 */
export async function keepArtifact(
  artifacts: LearningArtifacts,
  workspaces: WorkspaceDirectory,
  caller: Caller,
  fromWorkspaceId: WorkspaceId,
  artifactId: ArtifactId,
): Promise<PromotionLink> {
  await artifacts.confirmPromotable(caller, fromWorkspaceId, artifactId);
  const link = await workspaces.promoteArtifact(caller, fromWorkspaceId, artifactId);
  await artifacts.copyPromoted(caller, link);
  return link;
}

/**
 * W01 → G01: the term-closed events the AI ledger reads. W01 records a `TermClosure` when a term's
 * workspaces close (and emits per-offering `course-ai-funding.cancelled` events); G01 stops course
 * funding on a `term.closed` event. Each closure becomes one event, read from the workspace store
 * on every decision, so funding ends the moment the closure is committed.
 */
export async function termClosedEvents(workspaces: WorkspaceStore, districtId: DistrictId): Promise<TermClosedEvent[]> {
  const { state } = await workspaces.load();
  return state.closures.map((closure) => ({ type: "term.closed", districtId, termId: closure.termId, closedAt: closure.closedAt }));
}

/**
 * C05 → E01: installing an activity into a class and assigning it. C05 pins the version and
 * publishes the Codex; E01 binds the installation to the offering as an assignment, which is what
 * makes it visible to students and submittable. The assignment takes the activity's title, due
 * date and permitted artifact types unless the teacher sets them; without a due date of either
 * kind, work is due at the end of the term.
 *
 * The two writes are not atomic: if the assignment is refused, the installation stays and the
 * error is returned. Installing again creates a new installation.
 */
export async function installAndAssign(input: {
  curriculum: CurriculumService;
  assessment: AssessmentService;
  caller: Caller;
  snapshot: DistrictDirectorySnapshot;
  definitionId: ActivityDefinitionId;
  version: number | undefined;
  offering: OfferingScope;
  settings: z.output<typeof AssignmentSettingsInput>;
}): Promise<{ installation: ActivityInstallation; assignment: AssignmentBinding }> {
  const { curriculum, assessment, caller, offering, settings } = input;
  const subject = caller.principal;
  const installation = await curriculum.install(subject, {
    definitionId: input.definitionId,
    offering,
    ...(input.version === undefined ? {} : { version: input.version }),
  });
  const definition = await curriculum.getDefinition(subject, installation.definitionId, installation.definitionVersion);
  const term = input.snapshot.terms.find((t) => t.id === installation.termId);
  const dueAt = installation.dueAt ?? settings.dueAt ?? (term === undefined ? undefined : `${term.endsOn}T23:59:59Z`);
  if (dueAt === undefined) throw new EducateOsError("validation-failed", "Choose a due date for this assignment.");
  const assignment = await assessment.createAssignment(caller, {
    offeringId: offering.offeringId,
    activityId: installation.id,
    title: settings.title ?? definition.content.title,
    dueAt: new Date(dueAt).toISOString(),
    latePolicy: settings.latePolicy,
    attemptsAllowed: settings.attemptsAllowed,
    permittedArtifactTypes: definition.content.permittedArtifactTypes,
    feedbackVisibility: settings.feedbackVisibility,
    ...(settings.rubric === undefined ? {} : { rubric: settings.rubric }),
  });
  return { installation, assignment };
}

/**
 * W01 → W02 → E01: publishing new starter material to an assignment. E01 publishes only one of the
 * teacher's own revisions, so the content is first saved as an artifact in the teacher's personal
 * workspace (W01 opens it on first use, W02 saves it) and its first revision is then published.
 * The assignment is read first, so a teacher who cannot see it saves nothing. E01 refuses anyone
 * who may see the assignment but not publish to it, such as an administrator; the saved artifact
 * then stays in their own personal workspace. The response leaves out where the content is stored.
 */
export async function publishStarterMaterial(input: {
  artifacts: LearningArtifacts;
  workspaces: WorkspaceDirectory;
  assessment: AssessmentService;
  caller: Caller;
  assignmentId: AssignmentId;
  title: string;
  content: RevisionContentInput;
}): Promise<StarterMaterialBody> {
  const { artifacts, assessment, caller, title, content } = input;
  await assessment.getAssignment(caller, input.assignmentId);
  const personal = await input.workspaces.ensurePersonalWorkspace(caller);
  const media = content.kind === "bytes" ? content.mediaType.split("/")[0] : undefined;
  const type = content.kind === "external" ? "external-ref" : media === "image" ? "image" : media === "audio" ? "audio" : "document";
  const { artifact, head } = await artifacts.createArtifact(caller, { workspaceId: personal.id, type, title, content, aiAssistance: { level: "none" } });
  const { content: _stored, ...material }: StarterMaterial = await assessment.publishStarterMaterial(caller, input.assignmentId, {
    artifactId: artifact.id,
    revisionId: head.id,
    title,
  });
  return material;
}

/**
 * A03 → A01 → W01: applying a OneRoster import. The importer returns the next directory and source
 * map only if the feed has no errors and the result passes `checkDirectoryIntegrity`; it is then
 * committed against the version it was planned from, so a concurrent change fails with `conflict`
 * rather than being overwritten. The roster must own every record type it writes (the authority
 * map says `external:oneroster`). Afterwards W01 revokes the course grants of everyone the roster
 * dropped; their workspaces and work are kept.
 */
export async function applyRosterImport(input: {
  directory: AcademicStore;
  sources: RosterSourceStore;
  authority: AuthorityMap;
  workspaces: WorkspaceDirectory;
  caller: Caller;
  files: oneroster.OneRosterCsvFiles;
  config: oneroster.OneRosterImportConfig;
  now: Date;
}): Promise<{ applied: boolean; preview: oneroster.OneRosterPreview; grantsRevoked: number }> {
  for (const kind of DIRECTORY_ENTITY_KINDS) assertSyncWritable(input.authority, kind, "oneroster");
  const { version, snapshot } = await input.directory.load();
  const current = { snapshot, sources: await input.sources.load() };
  const result = await oneroster.applyOneRosterImport({ current, files: input.files, config: input.config, now: input.now });
  if (!result.applied) return { applied: false, preview: result.preview, grantsRevoked: 0 };
  await input.directory.commit(result.next.snapshot, version);
  await input.sources.save(result.next.sources);
  const { revoked } = await input.workspaces.reconcileCourseGrants(input.caller);
  return { applied: true, preview: result.preview, grantsRevoked: revoked };
}

/** How a district's roster sync is configured: the head configuration revision's `rostering`. */
export interface RosterSyncSettings {
  /** How the roster's users map to the IdP. */
  identityMapping: RosterIdentityMapping;
  /** When the roster syncs. Without it nothing runs on a schedule; an administrator can still run one. */
  schedule?: RosterSyncSchedule;
  /** The large-removal hold's threshold. The sync's default when absent. */
  removalHold?: RemovalHold;
}

/** What one roster sync did: nothing (and why), or a run. */
export type RosterSyncOutcome =
  | { ran: false; reason: "not-due" }
  | { ran: true; run: IntegrationSyncRun; preview?: oneroster.OneRosterPreview; grantsRevoked: number };

/**
 * A03 → A01 → W01 over a roster source (SCHO-203): one scheduled or administrator-run sync, through
 * the same `runRosterSync` as every source. It reads the live directory and source map as the
 * roster state, so nothing is copied; `sync` keeps only what a delta needs (the mirror and the
 * cursors), an approved removal, and the run history.
 *
 * The source must own every record type it writes (`external:<source.system>` in the authority
 * map). With no `mode`, it runs whichever sync the schedule says is due, if any. A run that applies
 * commits the directory against the version it read: if another apply landed meanwhile, nothing is
 * kept and the run is recorded as failed (`internal-error`), to be run again. Afterwards W01 revokes
 * the course grants of everyone the roster dropped, as `caller`.
 *
 * An approved removal is consumed by the next run that applies, and dropped by one held again (it
 * would remove something other than what was approved), so a stale approval never carries over.
 * A run that throws is recorded as failed (`internal-error`) before the error propagates.
 *
 * Run one at a time per district: the sync record has no version check, so overlapping runs could
 * save over each other's mirror and cursors. `createDistrictApp` serialises its callers.
 */
export async function runRosterSyncOver(input: {
  directory: AcademicStore;
  sources: RosterSourceStore;
  sync: RosterSyncStore;
  authority: AuthorityMap;
  workspaces: WorkspaceDirectory;
  caller: Caller;
  source: oneroster.RosterSource;
  settings: RosterSyncSettings;
  mode?: SyncMode;
  runId: string;
  now: () => Date;
}): Promise<RosterSyncOutcome> {
  const system = input.source.system ?? "oneroster";
  for (const kind of DIRECTORY_ENTITY_KINDS) assertSyncWritable(input.authority, kind, system);
  const runs = await input.sync.runs();
  const mode = input.mode ?? (input.settings.schedule === undefined
    ? undefined
    : oneroster.dueRosterSync(input.settings.schedule, runs, input.source.modes, input.now()));
  if (mode === undefined) return { ran: false, reason: "not-due" };

  const record = await input.sync.load();
  const { version, snapshot } = await input.directory.load();
  const state: oneroster.RosterSyncState = {
    roster: { snapshot, sources: await input.sources.load() },
    ...(record.mirror === undefined ? {} : { mirror: record.mirror }),
    ...(record.cursors === undefined ? {} : { cursors: record.cursors }),
    ...(record.sourceCursor === undefined ? {} : { sourceCursor: record.sourceCursor }),
  };
  const startedAt = input.now().toISOString();
  let result: Awaited<ReturnType<typeof oneroster.runRosterSync>>;
  try {
    result = await oneroster.runRosterSync({
      state,
      source: input.source,
      mode,
      config: input.settings.identityMapping,
      runId: input.runId,
      clock: input.now,
      ...(input.settings.removalHold === undefined ? {} : { removalHold: input.settings.removalHold }),
      ...(record.approvedRemoval === undefined ? {} : { approvedRemoval: record.approvedRemoval }),
    });
  } catch (error) {
    // Whatever went wrong, the run history says a run failed, so the sync's health shows it.
    await input.sync.recordRun({ id: input.runId, mode, startedAt, finishedAt: input.now().toISOString(), counts: ZERO_COUNTS, outcome: "failed", errorCode: "internal-error" });
    throw error;
  }
  if (result.run.outcome === "failed") {
    await input.sync.recordRun(result.run);
    // A run held again proves the approval stale; any other failure leaves it for the next run.
    // Read the record again and clear only that approval, so nothing saved meanwhile is undone.
    if (record.approvedRemoval !== undefined && result.run.errorCode === "removal-held") {
      const { approvedRemoval, ...latest } = await input.sync.load();
      if (approvedRemoval === record.approvedRemoval) await input.sync.save(latest);
    }
    return { ran: true, run: result.run, ...(result.preview === undefined ? {} : { preview: result.preview }), grantsRevoked: 0 };
  }
  try {
    await input.directory.commit(result.state.roster.snapshot, version);
  } catch (error) {
    if (!(error instanceof EducateOsError && error.code === "conflict")) throw error;
    const run: IntegrationSyncRun = { ...result.run, counts: ZERO_COUNTS, outcome: "failed", errorCode: "internal-error", finishedAt: input.now().toISOString() };
    await input.sync.recordRun(run);
    return { ran: true, run, grantsRevoked: 0 };
  }
  await input.sources.save(result.state.roster.sources);
  const next = result.state;
  await input.sync.save({
    ...(next.mirror === undefined ? {} : { mirror: next.mirror }),
    ...(next.cursors === undefined ? {} : { cursors: next.cursors }),
    ...(next.sourceCursor === undefined ? {} : { sourceCursor: next.sourceCursor }),
  });
  await input.sync.recordRun(result.run);
  const { revoked } = await input.workspaces.reconcileCourseGrants(input.caller);
  return { ran: true, run: result.run, ...(result.preview === undefined ? {} : { preview: result.preview }), grantsRevoked: revoked };
}

const NO_CHANGE = { added: 0, updated: 0, deactivated: 0 };
const ZERO_COUNTS: IntegrationSyncRun["counts"] = {
  schools: NO_CHANGE,
  terms: NO_CHANGE,
  courses: NO_CHANGE,
  offerings: NO_CHANGE,
  principals: NO_CHANGE,
  enrollments: NO_CHANGE,
  roleAssignments: { added: 0, removed: 0 },
};

/** Where G01 keeps the course-funding cancellations it has drained. */
export interface FundingCancellationStore {
  /** The record as last saved, or `NO_FUNDING_CANCELLATIONS` before the first drain. */
  load(): Promise<CourseFundingCancellations>;
  /** Replaces the record. */
  save(next: CourseFundingCancellations): Promise<void>;
}

/**
 * A01 / A03 / A04 → W01 → G01: what follows every roster apply, whichever path applied it (a CSV
 * import, or a REST complete or delta sync through `runStoredRosterSync`'s `afterApply`). W01
 * revokes the course grants of everyone the roster dropped, acting as the district's roster
 * service principal on the `system` channel, so a scheduled sync with nobody signed in does
 * exactly what an administrator's import does; the principal needs authority over the district's
 * enrollments, as a district-admin grant gives it. G01 then drains the `course-ai-funding.cancelled`
 * events that emitted.
 *
 * Both steps are idempotent, so if either fails it is safely run again after the next apply. Call
 * it once the directory the apply produced is committed.
 */
export async function reconcileAfterRosterApply(input: {
  workspaces: WorkspaceDirectory;
  workspaceStore: WorkspaceStore;
  directory: AcademicStore;
  rosterService: VerifiedPrincipal;
  fundingCancellations: FundingCancellationStore;
}): Promise<{ grantsRevoked: number; cancellationsDrained: number }> {
  const { revoked } = await input.workspaces.reconcileCourseGrants({ principal: input.rosterService, channel: "system" });
  const [{ state }, { snapshot }, record] = await Promise.all([
    input.workspaceStore.load(),
    input.directory.load(),
    input.fundingCancellations.load(),
  ]);
  const { next, drained } = drainCourseFundingCancellations(record, state.events, snapshot);
  await input.fundingCancellations.save(next);
  return { grantsRevoked: revoked, cancellationsDrained: drained };
}

/**
 * E01 → E02: running Assessment CI on a submission and posting its suggestions. `AssessmentCi`
 * reads the submission as the caller (so only its student or the offering's teachers can run it)
 * and leaves posting a completed run's suggestions as a second step; a teacher's run does both, so
 * the teacher sees the evaluators' suggested scores beside the work. Suggestions are labelled with
 * the evaluator release, never shown to the student, and never official.
 */
export async function runCiAndSuggest(
  ci: AssessmentCi,
  caller: Caller,
  submissionId: SubmissionId,
  idempotencyKey: string,
): Promise<{ run: Extract<RunView, { view: "teacher" }>; suggestions: CriterionScore[] }> {
  const run = await ci.run(caller, { submissionId, idempotencyKey });
  // Only a teacher's own run is posted: the student's view of a run never carries suggestions.
  if (run.view !== "teacher") throw new EducateOsError("forbidden", "Only the offering's teachers run checks from here.");
  const suggestions = run.state === "completed" ? await ci.suggestScores(caller, submissionId, run.runId) : [];
  return { run, suggestions };
}

/** Revision content as the API returns it: bytes as base64, since JSON cannot carry them. */
export function contentBody(content: RevisionContent): RevisionContentBody {
  if (content.kind !== "bytes") return content;
  let binary = "";
  for (let i = 0; i < content.bytes.length; i += 0x8000) binary += String.fromCharCode(...content.bytes.subarray(i, i + 0x8000));
  return { kind: "bytes", base64: btoa(binary) };
}
