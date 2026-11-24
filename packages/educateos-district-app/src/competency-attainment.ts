// Competency attainment (ADR-0009 A2): a teacher's record that one student attained one of the
// district's approved competencies in one class, naming its evidence by ID only. It is the only
// source of the CLR's `Competency` achievements, and it counts only once a teacher approved it.
//
// Every write is decided by the policy engine as an action on a `course` `competency-attainment`
// the student owns, at the offering:
//
// - `competency.attainment.teacher-direct`: a teacher of the class, acting directly over HTTP,
//   records (`create`), approves (`approve`) and withdraws (`update`) one;
// - `competency.attainment.needs-teacher-review`: anyone else on the class's staff or over it, and
//   every agent or MCP tool, only proposes: the record is kept `suggested` and counts for nothing
//   until a teacher approves it;
// - nothing else matches, so a student can never assert their own, and nobody else's.
//
// Each decision is audited by the engine under the record's ID, and the record keeps who proposed,
// approved and withdrew it, and when.
import { z } from "zod";
import {
  EducateOsError,
  OfferingId,
  PrincipalId,
  RequestChannel,
  SubmissionId,
  UtcTimestamp,
  type Caller,
  type DistrictDirectorySnapshot,
  type ResourceRef,
  type Scope,
} from "@educateos/contracts";
import type { PolicyDecider } from "@educateos/policy";
import type { LearningGoalBody } from "./routes.ts";

/** Where a competency attainment is in its life. Only `approved` is ever asserted. */
export const CompetencyAttainmentStatus = z.enum(["suggested", "approved", "withdrawn"]);
/** A competency attainment status. */
export type CompetencyAttainmentStatus = z.infer<typeof CompetencyAttainmentStatus>;

/** Who did something to an attainment, through which channel, and when. */
const Stamp = z.strictObject({ by: PrincipalId, at: UtcTimestamp });

/** The most submissions one attainment names as its evidence. */
export const MAX_ATTAINMENT_EVIDENCE = 20;

/** A competency attainment record. */
export const CompetencyAttainment = z.strictObject({
  id: z.uuid(),
  /** Starts at 1 and increases with each change, so of two changes at once the second is refused. */
  revision: z.int().positive(),
  offeringId: OfferingId,
  studentPrincipalId: PrincipalId,
  /** The approved standards item, as it read when the attainment was recorded. */
  competency: z.strictObject({
    frameworkKey: z.string().min(1).max(100),
    competencyUri: z.string().min(1).max(200),
    code: z.string().min(1).max(200),
    statement: z.string().min(1).max(5000),
  }),
  /** The student's submissions to this class it rests on, by ID only: never their content. */
  evidenceSubmissionIds: z.array(SubmissionId).max(MAX_ATTAINMENT_EVIDENCE),
  status: CompetencyAttainmentStatus,
  /** Who recorded it, through which channel. A record proposed through an agent says so. */
  proposed: Stamp.extend({ channel: RequestChannel }),
  /** The teacher who approved it. Present exactly when it was ever `approved`. */
  approved: Stamp.optional(),
  /** Who withdrew it. Present exactly when it is `withdrawn`. */
  withdrawn: Stamp.optional(),
}).superRefine((record, ctx) => {
  if ((record.status === "withdrawn") !== (record.withdrawn !== undefined)) {
    ctx.addIssue({ code: "custom", path: ["withdrawn"], message: "withdrawn is recorded exactly when the status is withdrawn" });
  }
  if (record.status === "approved" && record.approved === undefined) {
    ctx.addIssue({ code: "custom", path: ["approved"], message: "an approved attainment records its approval" });
  }
  if (record.status === "suggested" && record.approved !== undefined) {
    ctx.addIssue({ code: "custom", path: ["approved"], message: "a suggested attainment has not been approved" });
  }
});
/** A competency attainment. */
export type CompetencyAttainment = z.infer<typeof CompetencyAttainment>;

/** What recording an attainment takes. */
export const NewCompetencyAttainment = z.strictObject({
  studentId: PrincipalId,
  frameworkKey: z.string().min(1).max(100),
  competencyUri: z.string().min(1).max(200),
  evidenceSubmissionIds: z.array(SubmissionId).max(MAX_ATTAINMENT_EVIDENCE).default([]),
});
/** A new competency attainment. */
export type NewCompetencyAttainment = z.input<typeof NewCompetencyAttainment>;

/** Where a district keeps its competency attainments. They are never deleted: withdrawing one marks it. */
export interface CompetencyAttainmentStore {
  /** The attainment with this ID, in any status. */
  get(id: string): Promise<CompetencyAttainment | undefined>;
  /** Every attainment in an offering, in any status, oldest first. */
  listForOffering(offeringId: OfferingId): Promise<CompetencyAttainment[]>;
  /** Every attainment of a student, in any status and any offering, oldest first. */
  listForStudent(studentPrincipalId: PrincipalId): Promise<CompetencyAttainment[]>;
  /**
   * Stores `next` provided the stored record's revision is `expectedRevision` (0: none is stored
   * under its ID). Otherwise it stores nothing and throws `EducateOsError("conflict")`.
   */
  commit(next: CompetencyAttainment, expectedRevision: number): Promise<void>;
}

/** The message a {@link CompetencyAttainmentStore} refuses a stale commit with. */
export const COMPETENCY_ATTAINMENT_CONFLICT = "This competency record changed since you loaded it; review it again.";

/** A {@link CompetencyAttainmentStore} in memory, for tests and local development. */
export class InMemoryCompetencyAttainmentStore implements CompetencyAttainmentStore {
  readonly #records = new Map<string, CompetencyAttainment>();

  async get(id: string): Promise<CompetencyAttainment | undefined> {
    return structuredClone(this.#records.get(id));
  }

  async listForOffering(offeringId: OfferingId): Promise<CompetencyAttainment[]> {
    return structuredClone([...this.#records.values()].filter((r) => r.offeringId === offeringId));
  }

  async listForStudent(studentPrincipalId: PrincipalId): Promise<CompetencyAttainment[]> {
    return structuredClone([...this.#records.values()].filter((r) => r.studentPrincipalId === studentPrincipalId));
  }

  async commit(next: CompetencyAttainment, expectedRevision: number): Promise<void> {
    const parsed = CompetencyAttainment.parse(next);
    if ((this.#records.get(parsed.id)?.revision ?? 0) !== expectedRevision || parsed.revision !== expectedRevision + 1) {
      throw new EducateOsError("conflict", COMPETENCY_ATTAINMENT_CONFLICT);
    }
    this.#records.set(parsed.id, parsed);
  }
}

/** What a {@link CompetencyAttainments} service is built from. */
export interface CompetencyAttainmentsOptions {
  store: CompetencyAttainmentStore;
  /** Decides and audits every call. */
  policy: PolicyDecider;
  snapshot: DistrictDirectorySnapshot;
  /**
   * Which class and student a submission belongs to, read through the LMS seam (ADR-0018) to check
   * evidence. Never written.
   */
  submissionOwner: (submissionId: string) => Promise<{ offeringId: string; studentPrincipalId: string } | undefined>;
  /** The learning goals the district has approved for an offering's course. */
  approvedGoals: (offeringId: OfferingId) => Promise<readonly LearningGoalBody[]>;
  now: () => Date;
}

type OfferingScope = Extract<Scope, { level: "offering" }>;

/** The outcome of a policy decision a write needs. */
type Gate = "allow" | "suggest";

/**
 * Records, approves and withdraws competency attainments, each decision the policy engine's (see
 * the module comment).
 */
export class CompetencyAttainments {
  readonly #options: CompetencyAttainmentsOptions;

  constructor(options: CompetencyAttainmentsOptions) {
    this.#options = options;
  }

  /** Every attainment in the offering, for whoever may read the class's records. */
  async list(caller: Caller, offeringId: OfferingId): Promise<CompetencyAttainment[]> {
    await this.#require(caller, "list", this.#resource(offeringId));
    return (await this.#options.store.listForOffering(offeringId)).toSorted((a, b) => a.proposed.at.localeCompare(b.proposed.at));
  }

  /**
   * Records that a student attained one of the class's approved competencies. A teacher acting
   * directly records it `approved`; anyone the policy lets only propose records it `suggested`.
   *
   * @throws EducateOsError `forbidden` when policy allows neither; `validation-failed` for a
   *   student who is not actively enrolled in the class, a competency the district has not approved
   *   for it, or evidence that is not the student's submission to the class; `conflict` if an open
   *   (suggested or approved) record of the same competency for the student already exists.
   */
  async record(caller: Caller, offeringId: OfferingId, rawInput: unknown): Promise<CompetencyAttainment> {
    const parsed = NewCompetencyAttainment.safeParse(rawInput);
    if (!parsed.success) throw new EducateOsError("validation-failed", z.prettifyError(parsed.error).slice(0, 1000));
    const input = parsed.data;
    const id = crypto.randomUUID();
    const gate = await this.#gate(caller, "create", this.#resource(offeringId, input.studentId, id));
    const { snapshot } = this.#options;
    const enrolled = snapshot.principals.some((p) => p.id === input.studentId && p.kind === "student" && p.status === "active")
      && snapshot.enrollments.some((e) => e.principalId === input.studentId && e.offeringId === offeringId && e.role === "student" && e.status === "active");
    if (!enrolled) throw new EducateOsError("validation-failed", "Competency attainment is recorded for a student actively enrolled in the class.");
    const goal = (await this.#options.approvedGoals(offeringId))
      .find((g) => g.frameworkKey === input.frameworkKey && g.competencyUri === input.competencyUri);
    if (goal === undefined) throw new EducateOsError("validation-failed", "That competency is not one the district approved for this class.");
    const evidence = [...new Set(input.evidenceSubmissionIds)];
    if (evidence.length > 0) {
      const owners = await Promise.all(evidence.map((sid) => this.#options.submissionOwner(sid)));
      const ok = owners.every((o) => o !== undefined && o.studentPrincipalId === input.studentId && o.offeringId === offeringId);
      if (!ok) throw new EducateOsError("validation-failed", "Evidence must be the student's own submissions to this class.");
    }
    const open = (await this.#options.store.listForStudent(input.studentId))
      .some((r) => r.offeringId === offeringId && r.competency.competencyUri === goal.competencyUri && r.status !== "withdrawn");
    if (open) throw new EducateOsError("conflict", "This student already has a record of this competency in this class.");
    const at = this.#options.now().toISOString();
    const by = caller.principal.principalId;
    const record = CompetencyAttainment.parse({
      id,
      revision: 1,
      offeringId,
      studentPrincipalId: input.studentId,
      competency: { frameworkKey: goal.frameworkKey, competencyUri: goal.competencyUri, code: goal.code, statement: goal.statement },
      evidenceSubmissionIds: evidence,
      status: gate === "allow" ? "approved" : "suggested",
      proposed: { by, at, channel: caller.channel },
      ...(gate === "allow" ? { approved: { by, at } } : {}),
    });
    await this.#options.store.commit(record, 0);
    return record;
  }

  /**
   * Approves a suggested attainment, which makes it count. Idempotent for one already approved.
   * Only a teacher of the class, acting directly.
   */
  async approve(caller: Caller, offeringId: OfferingId, id: string): Promise<CompetencyAttainment> {
    const current = await this.#get(offeringId, id);
    await this.#require(caller, "approve", this.#resource(offeringId, current.studentPrincipalId, id));
    if (current.status === "approved") return current;
    if (current.status === "withdrawn") throw new EducateOsError("conflict", "A withdrawn competency record cannot be approved; record it again.");
    const next = { ...current, revision: current.revision + 1, status: "approved" as const, approved: { by: caller.principal.principalId, at: this.#options.now().toISOString() } };
    await this.#options.store.commit(next, current.revision);
    return next;
  }

  /**
   * Withdraws a suggested or approved attainment: it is kept, and never asserted again. A CLR
   * already issued with it stays valid until a district administrator revokes it. Idempotent.
   */
  async withdraw(caller: Caller, offeringId: OfferingId, id: string): Promise<CompetencyAttainment> {
    const current = await this.#get(offeringId, id);
    await this.#require(caller, "update", this.#resource(offeringId, current.studentPrincipalId, id));
    if (current.status === "withdrawn") return current;
    const next = { ...current, revision: current.revision + 1, status: "withdrawn" as const, withdrawn: { by: caller.principal.principalId, at: this.#options.now().toISOString() } };
    await this.#options.store.commit(next, current.revision);
    return next;
  }

  async #get(offeringId: OfferingId, id: string): Promise<CompetencyAttainment> {
    const record = await this.#options.store.get(id);
    if (record === undefined || record.offeringId !== offeringId) throw new EducateOsError("not-found", "We couldn't find that competency record.");
    return record;
  }

  #scope(offeringId: OfferingId): OfferingScope {
    const offering = this.#options.snapshot.offerings.find((o) => o.id === offeringId);
    if (offering === undefined) throw new EducateOsError("not-found", `offering ${offeringId} was not found.`);
    return { level: "offering", districtId: offering.districtId, schoolId: offering.schoolId, offeringId };
  }

  #resource(offeringId: OfferingId, studentId?: PrincipalId, id?: string): ResourceRef {
    return {
      kind: "competency-attainment",
      scope: this.#scope(offeringId),
      classification: "course",
      ...(id === undefined ? {} : { id }),
      ...(studentId === undefined ? {} : { ownerPrincipalId: studentId }),
    };
  }

  async #decide(caller: Caller, action: "list" | "create" | "approve" | "update", resource: ResourceRef) {
    const scope = resource.scope as OfferingScope;
    const termId = this.#options.snapshot.offerings.find((o) => o.id === scope.offeringId)?.termId;
    const term = this.#options.snapshot.terms.find((t) => t.id === termId);
    const { decision } = await this.#options.policy.decide({
      subject: caller.principal,
      action,
      resource,
      context: { channel: caller.channel, ...(term === undefined ? {} : { termState: term.state }) },
    }, caller.correlationId === undefined ? undefined : { correlationId: caller.correlationId });
    return decision;
  }

  async #require(caller: Caller, action: "list" | "approve" | "update", resource: ResourceRef): Promise<void> {
    if ((await this.#decide(caller, action, resource)).effect !== "allow") {
      throw new EducateOsError("forbidden", "Only a teacher of this class can do this with its competency records.");
    }
  }

  /** `allow` for a direct teacher, `suggest` for a write that waits for a teacher's approval. */
  async #gate(caller: Caller, action: "create", resource: ResourceRef): Promise<Gate> {
    const decision = await this.#decide(caller, action, resource);
    if (decision.effect === "allow") return "allow";
    if (decision.effect === "require-approval") return "suggest";
    throw new EducateOsError("forbidden", "Only a class's staff can record a competency for a student.");
  }
}
