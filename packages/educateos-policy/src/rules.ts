import { z } from "zod";
import {
  Action,
  Classification,
  Decision,
  GUARDIAN_READABLE_KINDS,
  PolicySettings,
  PrincipalKind,
  RequestChannel,
  ResourceKind,
  SchoolRole,
  TermState,
} from "@educateos/contracts";
import { Relationship } from "./information.ts";

/**
 * How the resource's owner relates to the subject: the subject owns it, someone else does, or it
 * has no owner (a class's shared workspace, a rubric).
 */
export const Ownership = z.enum(["own", "others", "unowned"]);
/** An ownership relation. */
export type Ownership = z.infer<typeof Ownership>;

/** Values of a policy-floor setting that a rule applies under. */
const policyValues = <K extends keyof typeof PolicySettings.shape>(key: K) =>
  z.array(PolicySettings.shape[key]).min(1).optional();

/**
 * When a rule applies. Every listed field must match; an omitted field matches anything. Lists
 * match when the request's value is any of their members.
 *
 * Everything here is evaluated against trusted facts only: the parsed request (built by the
 * service from stored records), the subject's directory roles, and the effective policy floor.
 */
export const RuleCondition = z.strictObject({
  /** The kinds of principal the subject may be, read from the directory (a guardian, a student). */
  principalKinds: z.array(PrincipalKind).min(1).optional(),
  /** The requested actions. */
  actions: z.array(Action).min(1).optional(),
  /** The resource kinds. */
  kinds: z.array(ResourceKind).min(1).optional(),
  /** The resource classifications. */
  classifications: z.array(Classification).min(1).optional(),
  /** The channels the request may arrive through. */
  channels: z.array(RequestChannel).min(1).optional(),
  /**
   * The states of the term the resource belongs to. A request with no term state never matches a
   * rule that lists some.
   */
  termStates: z.array(TermState).min(1).optional(),
  /** The subject must hold one of these roles at a scope that contains the resource's scope. */
  roles: z.array(SchoolRole).min(1).optional(),
  /** How the resource's owner relates to the subject. */
  ownership: z.array(Ownership).min(1).optional(),
  /**
   * The subject must hold one of these relationships to this specific resource, established by a
   * stored record (see `RelationshipSource`). Only an active principal holds any.
   */
  relationships: z.array(Relationship).min(1).optional(),
  /** The effective policy floor at the resource's scope must have one of these values per setting. */
  policy: z.strictObject({
    aiSpending: policyValues("aiSpending"),
    promptsInGatewayLogs: policyValues("promptsInGatewayLogs"),
    studentPersonalConversations: policyValues("studentPersonalConversations"),
    teacherObservation: policyValues("teacherObservation"),
    automatedSelProfiling: policyValues("automatedSelProfiling"),
  }).optional(),
});
/** A rule condition. */
export type RuleCondition = z.infer<typeof RuleCondition>;

/**
 * One named rule. Its `id` is recorded with every decision it makes, so an audit entry always
 * names the exact rule responsible.
 */
export const PolicyRule = z.strictObject({
  /** A stable dotted name, such as `course.instructor.read`. */
  id: z.string().regex(/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/),
  /** What the rule allows or forbids, and why, for administrators reading an audit trail. */
  description: z.string().min(1).max(500),
  /** When the rule applies. */
  when: RuleCondition,
  /** The decision it makes when it applies. */
  effect: Decision,
});
/** A policy rule. */
export type PolicyRule = z.infer<typeof PolicyRule>;

/**
 * An ordered rule table. The first rule whose condition matches decides, so guards that deny come
 * before the grants they protect. Rule IDs are unique.
 */
export const PolicyRuleTable = z.array(PolicyRule).min(1).superRefine((rules, ctx) => {
  const seen = new Set<string>();
  for (const [index, rule] of rules.entries()) {
    if (seen.has(rule.id)) ctx.addIssue({ code: "custom", path: [index, "id"], message: `duplicate rule id ${rule.id}` });
    seen.add(rule.id);
  }
});

/** The rule ID recorded when nothing in the table matched. */
export const DEFAULT_DENY_RULE_ID = "default.deny";

const READS = ["read", "list"] as const satisfies Action[];

/** Actions that change something. Everything except reading, listing, exporting and invoking a tool. */
export const WRITE_ACTIONS = [
  "create",
  "update",
  "delete",
  "submit",
  "review",
  "grade",
  "publish",
  "approve",
  "assign",
  "share",
  "configure",
] as const satisfies Action[];

/** Resource kinds that belong to a course offering, and so to its term. */
export const COURSE_RESOURCE_KINDS = [
  "offering",
  "enrollment",
  "course-workspace",
  "shared-conversation",
  "artifact",
  "submission",
  "activity",
  "rubric",
  "assessment-run",
  "feedback",
  "official-grade",
  "announcement",
  "course-content",
  "gradebook",
  "discussion-topic",
  "discussion-post",
  "quiz",
  "quiz-attempt",
  "competency-attainment",
] as const satisfies ResourceKind[];

const OFFICIAL_GRADE_WRITES = ["create", "update", "grade"] as const satisfies Action[];
/** The term states an LTI tool's writes are taken in: not a completed term. */
const LTI_TOOL_WRITE_TERMS = ["planned", "active", "grading"] as const satisfies TermState[];
const ADMINS = ["district-admin", "school-admin"] as const satisfies z.infer<typeof SchoolRole>[];
/** The kinds an appeal grant may name: one student's submitted work and the feedback on it. */
export const APPEAL_RESOURCE_KINDS = ["submission", "artifact", "feedback"] as const satisfies ResourceKind[];
const INSTRUCTORS = ["teacher", "co-teacher"] as const satisfies z.infer<typeof SchoolRole>[];
/** Content everyone with standing in a course may see. Never `teacher-only`, `personal-private` or `restricted`. */
const COURSE_VISIBLE = ["public", "district-internal", "course"] as const satisfies Classification[];
/** What instructional staff and administrators may see in a course: course content plus teacher-only materials. */
const STAFF_VISIBLE = [...COURSE_VISIBLE, "teacher-only"] as const satisfies Classification[];

/**
 * The EducateOS v1 rule table (roadmap §8, ADR-0005). Decisions it encodes that A01 left open:
 *
 * - **Terms and catalog courses** are district reference data: any principal of the district may
 *   read them. They hold no student data.
 * - **Offerings** are readable by the principals actively enrolled in them (students and staff) and
 *   by administrators over them. Students cannot read rosters; they read their own enrollments.
 * - **Roster-sourced offering roles need an active enrollment.** That check lives in the policy
 *   information point (`subjectFactsFrom`), so a dropped teacher or student stops matching every
 *   rule below that names a role at the offering.
 * - **A dropped student keeps their own work.** The owner rules do not require an enrollment, so
 *   after a drop a student still reads and exports their artifacts, submissions, feedback and
 *   grades in that offering, but can no longer change them or see the class's live material.
 * - **Completed terms are read-only** for every course resource, including official grades and
 *   enrollments, for everyone. A `grading` term still accepts grades.
 * - **Co-teachers** have a teacher's read and course-management access, but their official-grade
 *   writes, like any grade write through an agent or MCP tool, wait for a teacher's approval.
 * - **Class baselines** are unowned `course` artifacts at the offering: its instructors create and
 *   publish them, and its actively enrolled students read them. A student's own work is never
 *   unowned, so these rules never reach it.
 * - **Administrators** see the directory, governance records and course structure (activities,
 *   rubrics, the shared course workspace, official grades). They do not see student-authored work
 *   or any conversation, with one audited exception: an appeal grant (SCHO-56) lets a named
 *   administrator read one named piece of a student's `course` work until it expires.
 * - **`personal-private` content is its owner's**, with two exceptions placed above the guard that
 *   protects it. A district admin may list personal workspace *records* for retention, never read
 *   one. And a principal the owner shared an artifact with reads it, but only while the policy
 *   floor lets students share personal material (`studentPersonalConversations:
 *   shared-by-student`); under a `private` floor the owner cannot share it at all (SCHO-103).
 * - **Activities** come in two classifications. A `teacher-only` activity is a curriculum
 *   definition (answer keys and teacher notes included): only a teacher of the offering authors,
 *   publishes and installs it, installing only into a planned or active term, and a student is
 *   refused it outright. A `course` activity is the student-visible assignment, which all course
 *   staff manage (SCHO-87, from C05's local rules).
 * - **Learning resources in the Content Studio** are `teacher-only` items at their target scope. A
 *   teacher imports and approves for the classes they teach; a curriculum admin works at any scope
 *   their grant covers, reviews items a teacher may not approve alone, and alone widens rights
 *   (SCHO-87, from C03's local rules).
 * - **Third-party LTI tools** (SCHO-179) act only on the `lti-service` channel, as themselves,
 *   never as the person who deployed them. Each grant needs an active deployment to the offering
 *   that allows the service the call needs: a tool lists the offering's enrollments (NRPS); manages
 *   its gradebook columns (AGS line items) and reads their approved results; and sends scores,
 *   which only ever wait for a teacher's approval (AGS scores). Writes stop when the term is
 *   completed. Nothing else in the table reaches that channel.
 * - **Guardians** read, and only read, their child's offerings, course assignments, released
 *   feedback, official grades and announcements, through a confirmed guardian relationship that is
 *   in force (ADR-0012). Their two rules come first, so no other rule (a district-wide reference
 *   read, a tool, a share) can ever match a guardian; anything else a guardian asks is denied.
 * - **Announcements** are unowned `course` notices at an offering: its instructors post them, and
 *   its actively enrolled students, their guardians and administrators over it read them.
 * - **Course content** (SCHO-186) is an offering's modules and pages: unowned, authored by all of
 *   its staff. A draft module is `teacher-only`, so only staff and administrators over the offering
 *   see it; publishing makes it `course` material its actively enrolled students read. Guardians
 *   are not given it: what they read stays the ADR-0012 list.
 * - **Gradebooks** (SCHO-187) are computed from official grades. An offering's class grid is
 *   `teacher-only`: its staff read and export it and administrators over it read it, but only a
 *   teacher acting directly sets its groups, weights, scale and markers, because those change every
 *   computed total (never an official grade). A student's own row is a `course` record they own and
 *   read, even after a drop; no student reads the grid. Guardians are not given it.
 * - **Discussions** (SCHO-190) are an offering's topics and the posts in them. Its staff open,
 *   lock, pin and remove topics and moderate every post; its actively enrolled students read the
 *   topics and the visible posts, and write, edit, delete and report posts. A post's classification
 *   is its moderation status: visible posts are `course`, posts waiting for approval `teacher-only`
 *   (read by their author and staff), and hidden or removed posts `restricted` (staff only).
 *   Administrators over the offering read topics and visible posts for oversight. Guardians are
 *   not given discussions: what they read stays the ADR-0012 list. There is no private messaging.
 * - **Quizzes** (SCHO-191) are an offering's quizzes and its students' attempts at them. A quiz's
 *   full definition, answer keys included, is `teacher-only`: its staff build, publish and grade it,
 *   and administrators over the offering read it for oversight. A published quiz in a published
 *   module is `course` material its actively enrolled students read, as a view that never carries a
 *   key. An attempt is a `course` record its student owns: they start, save and submit it while
 *   enrolled, and read it even after a drop; the offering's staff read and grade every attempt.
 *   Administrators do not read attempts (student work), and guardians are not given quizzes: a
 *   released score reaches them as the official grade they already read. A student's extended
 *   time on a quiz (SCHO-383) is a `restricted` record at the quiz: its staff and district
 *   administrators read and set it as people over http; the quiz service shows a student only
 *   their own time.
 */
export const DEFAULT_POLICY_RULES: readonly PolicyRule[] = PolicyRuleTable.parse([
  // Home learning (ADR-0016). A family's adults are guardians in the directory, but their authority
  // over the family's own record comes from membership of that family, never from a school
  // relationship; these kinds hold no school record, so the guardian catch-all below still keeps
  // every school rule from reaching them.
  {
    id: "family.adult.create",
    description: "A guardian starts a family for home learning. The home-learning service allows one family per adult.",
    when: { principalKinds: ["guardian"], kinds: ["family"], classifications: ["personal-private"], actions: ["create"] },
    effect: { effect: "allow" },
  },
  {
    id: "family.adult.manage",
    description: "An adult of a family reads and changes that family's record, its children's profiles and their home practice, and exports or deletes them; each decision is audited with the family.",
    when: {
      principalKinds: ["guardian"],
      kinds: ["family", "home-practice"],
      classifications: ["personal-private"],
      relationships: ["family-adult"],
      actions: [...READS, "create", "update", "delete", "submit", "export"],
    },
    effect: { effect: "allow" },
  },

  // Guardians (ADR-0012). Their authority is a relationship record to one child, never a role, and
  // read-only; the catch-all below keeps every other rule in the table from reaching them.
  {
    id: "guardian.child.read",
    description: "A guardian reads their child's offerings, assignments, released feedback, official grades and announcements through a confirmed, in-force guardian relationship; each read is audited with it.",
    when: {
      principalKinds: ["guardian"],
      kinds: [...GUARDIAN_READABLE_KINDS],
      ownership: ["others", "unowned"],
      relationships: ["guardian-of"],
      classifications: [...COURSE_VISIBLE],
      actions: [...READS],
    },
    effect: { effect: "allow" },
  },
  // The one narrow exception to "guardians only read" (Guidance and Evidence). It names only the
  // `learning-guidance` kind, which is not a guardian-readable kind, and it matches only a
  // `guardian-of` fact from the separate guidance source: an administrator's explicit, per-relationship
  // grant. It never matches a grade, submission, conversation or any other kind, and never a
  // relationship that lacks the grant, which is every relationship until an administrator opts one in.
  {
    id: "guardian.child.learning-guidance",
    description: "A guardian suggests a low-stakes topic for their child, or reads the child's permitted progress summary, only through a guardian relationship in force AND an administrator's explicit learning-guidance grant for that relationship; each decision is audited with the relationship. A suggestion is never an assignment.",
    when: {
      principalKinds: ["guardian"],
      kinds: ["learning-guidance"],
      ownership: ["others"],
      relationships: ["guardian-of"],
      classifications: ["course"],
      actions: ["create", "read", "list"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "guard.guardian.child-records-only",
    description: "A guardian may do nothing else: no writes, no personal spaces or conversations, no submissions, no other children, no tools or directory.",
    when: { principalKinds: ["guardian"] },
    effect: { effect: "deny", reason: "no-matching-grant" },
  },

  // Third-party LTI tools (SCHO-179). A tool is never a person: on the `lti-service` channel its
  // subject is the tool itself, and its only authority is an active deployment to the offering
  // that allows the service the resource needs. The guard keeps every other rule off the channel.
  {
    id: "lti.tool.roster",
    description: "A registered LTI tool lists an offering's enrollments (NRPS) through an active deployment to that offering that allows the roster service; each read is audited with the deployment.",
    when: {
      principalKinds: ["service"],
      channels: ["lti-service"],
      kinds: ["enrollment"],
      classifications: ["course"],
      relationships: ["lti-deployment"],
      actions: ["list"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "lti.tool.line-items",
    description: "A registered LTI tool lists and reads an offering's gradebook columns (AGS line items) through an active deployment to that offering that allows the line items service; each read is audited with the deployment.",
    when: {
      principalKinds: ["service"],
      channels: ["lti-service"],
      kinds: ["gradebook"],
      ownership: ["unowned"],
      classifications: ["teacher-only"],
      relationships: ["lti-deployment"],
      actions: [...READS],
    },
    effect: { effect: "allow" },
  },
  {
    id: "lti.tool.line-items.write",
    description: "A registered LTI tool adds, changes and removes an offering's gradebook columns (AGS line items) through an active deployment to that offering that allows the line items service, while the term is not completed; each call is audited with the deployment.",
    when: {
      principalKinds: ["service"],
      channels: ["lti-service"],
      kinds: ["gradebook"],
      ownership: ["unowned"],
      classifications: ["teacher-only"],
      relationships: ["lti-deployment"],
      termStates: [...LTI_TOOL_WRITE_TERMS],
      actions: ["create", "update", "delete"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "lti.tool.results",
    description: "A registered LTI tool lists a line item's official results (AGS results, approved scores only) through an active deployment to that offering that allows the line items service; each read is audited with the deployment.",
    when: {
      principalKinds: ["service"],
      channels: ["lti-service"],
      kinds: ["official-grade"],
      ownership: ["unowned"],
      classifications: ["course"],
      relationships: ["lti-deployment"],
      actions: ["list"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "lti.tool.score",
    description: "A registered LTI tool's score for a learner, through an active deployment to the offering that allows the scores service, waits for a teacher's approval while the term is not completed; it never becomes official by itself.",
    when: {
      principalKinds: ["service"],
      channels: ["lti-service"],
      kinds: ["official-grade"],
      ownership: ["others"],
      classifications: ["course"],
      relationships: ["lti-deployment"],
      termStates: [...LTI_TOOL_WRITE_TERMS],
      actions: ["grade"],
    },
    effect: { effect: "require-approval", reason: "requires-teacher-review" },
  },
  {
    id: "guard.lti-service.tool-rules-only",
    description: "A call on the LTI service channel may do only what the LTI tool rules above allow.",
    when: { channels: ["lti-service"] },
    effect: { effect: "deny", reason: "no-matching-grant" },
  },

  // Exceptions to the personal guards, each narrower than the guard it precedes: a metadata-only
  // listing for retention, and a read the owner consented to by sharing (SCHO-56, SCHO-103).
  {
    id: "admin.retention.personal-workspace-records",
    description: "A district admin lists the district's personal workspace records (owner, dates, legal hold) for retention; this never reads one or its content.",
    when: {
      kinds: ["personal-workspace"],
      ownership: ["unowned"],
      classifications: ["personal-private"],
      roles: ["district-admin"],
      actions: ["list"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "share.grantee.read",
    description: "A principal an artifact's owner shared it with reads it, while the policy floor lets students share personal material.",
    when: {
      kinds: ["artifact"],
      classifications: ["personal-private"],
      ownership: ["others"],
      relationships: ["share-grantee"],
      actions: ["read"],
      policy: { studentPersonalConversations: ["shared-by-student"] },
    },
    effect: { effect: "allow" },
  },

  // Guards. These deny before any grant below can match.
  {
    id: "guard.personal.owner-only",
    description: "Personal workspaces and conversations belong to their owner alone: not teachers, not administrators.",
    when: { kinds: ["personal-workspace", "personal-conversation"], ownership: ["others", "unowned"] },
    effect: { effect: "deny", reason: "owner-only" },
  },
  {
    id: "guard.personal-private.owner-only",
    description: "Content classified personal-private is visible only to its owner, whatever kind of resource holds it.",
    when: { classifications: ["personal-private"], ownership: ["others", "unowned"] },
    effect: { effect: "deny", reason: "classification-restricted" },
  },
  {
    id: "guard.personal-private.no-sharing",
    description: "When the policy floor keeps student conversations private, personal-private content cannot be shared, even by its owner.",
    when: { classifications: ["personal-private"], actions: ["share"], policy: { studentPersonalConversations: ["private"] } },
    effect: { effect: "deny", reason: "policy-floor" },
  },
  {
    id: "guard.term-completed.read-only",
    description: "Course resources in a completed term are kept but read-only, including grades and enrollments.",
    when: { kinds: [...COURSE_RESOURCE_KINDS], actions: [...WRITE_ACTIONS], termStates: ["completed"] },
    effect: { effect: "deny", reason: "term-not-active" },
  },
  {
    id: "guard.shared-conversation.observation-floor",
    description: "When the policy floor limits teachers to assigned work, nobody but the student sees a shared conversation.",
    when: { kinds: ["shared-conversation"], ownership: ["others", "unowned"], policy: { teacherObservation: ["assigned-work-only"] } },
    effect: { effect: "deny", reason: "policy-floor" },
  },
  {
    id: "guard.shared-conversation.private-floor",
    description: "When the policy floor keeps student conversations private, a shared conversation is visible only to its owner.",
    when: { kinds: ["shared-conversation"], ownership: ["others", "unowned"], policy: { studentPersonalConversations: ["private"] } },
    effect: { effect: "deny", reason: "policy-floor" },
  },
  {
    id: "guard.personal-conversation.no-sharing",
    description: "When the policy floor keeps student conversations private, a personal conversation cannot be shared.",
    when: { kinds: ["personal-conversation"], actions: ["share"], policy: { studentPersonalConversations: ["private"] } },
    effect: { effect: "deny", reason: "policy-floor" },
  },

  // Personal space: the owner, and only the owner.
  {
    id: "personal.owner",
    description: "A principal manages their own personal workspaces and conversations.",
    when: {
      kinds: ["personal-workspace", "personal-conversation"],
      ownership: ["own"],
      actions: ["read", "list", "create", "update", "delete", "share", "export", "invoke-tool"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "personal.owner-artifacts",
    description: "A principal manages their own personal-private artifacts.",
    when: {
      kinds: ["artifact"],
      classifications: ["personal-private"],
      ownership: ["own"],
      actions: ["read", "list", "create", "update", "delete", "share", "export"],
    },
    effect: { effect: "allow" },
  },

  // Official grades. Ordered before the general course rules so nothing else can write one.
  {
    id: "grade.official.teacher-direct",
    description: "A teacher of the offering writes or approves an official grade directly, through the EducateOS UI or API.",
    when: {
      kinds: ["official-grade"],
      actions: [...OFFICIAL_GRADE_WRITES, "approve"],
      roles: ["teacher"],
      channels: ["http"],
      classifications: ["course"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "grade.official.needs-teacher-review",
    description: "Any other official-grade write by course staff or an administrator, including every write through an agent or tool, waits for a teacher's approval.",
    when: { kinds: ["official-grade"], actions: [...OFFICIAL_GRADE_WRITES], roles: [...INSTRUCTORS, ...ADMINS], classifications: ["course"] },
    effect: { effect: "require-approval", reason: "requires-teacher-review" },
  },

  // Competency attainment (ADR-0009 A2). Ordered with official grades, before the general course
  // rules, for the same reason: only a teacher acting directly makes one count.
  {
    id: "competency.attainment.teacher-direct",
    description: "A teacher of the offering records, approves or withdraws a student's attainment of a district-approved competency directly, through the EducateOS UI or API.",
    when: {
      kinds: ["competency-attainment"],
      ownership: ["others"],
      actions: ["create", "update", "approve"],
      roles: ["teacher"],
      channels: ["http"],
      classifications: ["course"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "competency.attainment.needs-teacher-review",
    description: "Any other competency attainment a co-teacher or administrator records, including every one through an agent or tool, is a suggestion that counts for nothing until a teacher approves it.",
    when: { kinds: ["competency-attainment"], ownership: ["others"], actions: ["create"], roles: [...INSTRUCTORS, ...ADMINS], classifications: ["course"] },
    effect: { effect: "require-approval", reason: "requires-teacher-review" },
  },

  // Shared conversations.
  {
    id: "shared-conversation.owner",
    description: "A student reads, updates, unshares or deletes a conversation they shared.",
    when: { kinds: ["shared-conversation"], ownership: ["own"], actions: ["read", "list", "update", "delete", "share", "export"] },
    effect: { effect: "allow" },
  },
  {
    id: "shared-conversation.instructor-read",
    description: "Course staff read a conversation a student explicitly shared with the offering, when the policy floor permits it.",
    when: {
      kinds: ["shared-conversation"],
      roles: [...INSTRUCTORS],
      classifications: ["course"],
      actions: [...READS],
      policy: {
        teacherObservation: ["assigned-work-and-shared-conversations"],
        studentPersonalConversations: ["shared-by-student"],
      },
    },
    effect: { effect: "allow" },
  },

  // A principal's own course records, which survive a drop.
  {
    id: "course.owner.read-own",
    description: "A principal reads and exports their own course work, feedback, grades and enrollments, even after leaving the offering.",
    when: {
      kinds: ["enrollment", "course-workspace", "artifact", "submission", "feedback", "official-grade", "gradebook", "competency-attainment"],
      ownership: ["own"],
      classifications: ["course"],
      actions: ["read", "list", "export"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "course.student.own-work",
    description: "An actively enrolled student creates, edits and submits their own course work.",
    when: {
      kinds: ["course-workspace", "artifact", "submission"],
      ownership: ["own"],
      roles: ["student"],
      classifications: ["course"],
      actions: ["create", "update", "submit"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "course.student.read",
    description: "An actively enrolled student reads the offering and its class material, never other students' work or teacher-only material.",
    when: {
      kinds: ["offering", "course-workspace", "activity", "rubric", "learning-resource", "announcement", "course-content"],
      ownership: ["unowned", "own"],
      roles: ["student"],
      classifications: [...COURSE_VISIBLE],
      actions: [...READS],
    },
    effect: { effect: "allow" },
  },

  // Class baselines: starter material a teacher publishes to the whole offering (SCHO-81).
  {
    id: "course.instructor.baseline",
    description: "Course staff create and publish unowned course baselines, such as assignment starter material, for their offering.",
    when: {
      kinds: ["artifact"],
      ownership: ["unowned"],
      roles: [...INSTRUCTORS],
      classifications: ["course"],
      actions: ["create", "publish"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "course.student.baseline-read",
    description: "An actively enrolled student reads the unowned course baselines published to their offering, never another student's work.",
    when: { kinds: ["artifact"], ownership: ["unowned"], roles: ["student"], classifications: ["course"], actions: [...READS] },
    effect: { effect: "allow" },
  },

  // Instructional staff.
  {
    id: "course.instructor.read",
    description: "Course staff read their offering's roster, material and assigned student work; never personal-private content.",
    when: {
      kinds: [
        "offering",
        "enrollment",
        "course-workspace",
        "artifact",
        "submission",
        "activity",
        "rubric",
        "assessment-run",
        "feedback",
        "official-grade",
        "competency-attainment",
        "learning-resource",
        "announcement",
        "course-content",
        "gradebook",
      ],
      roles: [...INSTRUCTORS],
      classifications: [...STAFF_VISIBLE],
      actions: [...READS, "export"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "course.instructor.content",
    description: "Course staff author their offering's modules and pages: create, edit, publish, unpublish and remove them.",
    when: {
      kinds: ["course-content"],
      ownership: ["unowned"],
      roles: [...INSTRUCTORS],
      classifications: ["course", "teacher-only"],
      actions: ["create", "update", "publish", "delete"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "course.instructor.manage",
    description: "Course staff create and publish their offering's rubrics, class workspace, feedback and announcements.",
    when: {
      kinds: ["rubric", "course-workspace", "feedback", "assessment-run", "announcement"],
      ownership: ["unowned", "own"],
      roles: [...INSTRUCTORS],
      classifications: ["course", "teacher-only"],
      actions: ["create", "update", "publish", "assign"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "course.instructor.assignments",
    description: "Course staff create, update, publish and assign their offering's student-visible (course) activities.",
    when: {
      kinds: ["activity"],
      ownership: ["unowned", "own"],
      roles: [...INSTRUCTORS],
      classifications: ["course"],
      actions: ["create", "update", "publish", "assign"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "course.teacher.gradebook",
    description: "A teacher of the offering, acting directly, sets its gradebook's groups, weights, grade scale and missing, excused and late markers; these change computed totals, never an official grade.",
    when: {
      kinds: ["gradebook"],
      ownership: ["unowned"],
      roles: ["teacher"],
      channels: ["http"],
      classifications: ["teacher-only"],
      actions: ["update"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "course.instructor.review",
    description: "Course staff review students' submitted work in their offering.",
    when: { kinds: ["artifact", "submission"], roles: [...INSTRUCTORS], classifications: ["course"], actions: ["review"] },
    effect: { effect: "allow" },
  },

  // Administration.
  // What an IT reviewer reads (SCHO-376): the decision trail, as the safety decision log and the
  // admin audit log, and how the district signs people in. A district administrator, as a person
  // over http, and nobody else: each allow is followed by a refusal for everyone it did not match,
  // so the broader administrator rules below never reach these.
  {
    id: "admin.district.audit-log",
    description: "A district admin, as a person rather than an agent, searches the district's content-free decision trail: the safety decision log and the admin audit log (SCHO-376).",
    when: { kinds: ["audit-event"], roles: ["district-admin"], classifications: ["restricted"], actions: ["list"], channels: ["http"] },
    effect: { effect: "allow" },
  },
  {
    id: "admin.district.audit-log.others",
    description: "Nobody else searches the district's decision trail: not a school admin, not an agent, not another district.",
    when: { kinds: ["audit-event"], classifications: ["restricted"], actions: ["list"] },
    effect: { effect: "deny", reason: "no-matching-grant" },
  },
  {
    id: "admin.district.sign-in",
    description: "A district admin, as a person rather than an agent, reads how the district signs people in: its sign-in provider, trusted issuers and how many people each one signs in. Never a secret (SCHO-376).",
    when: { kinds: ["district"], roles: ["district-admin"], classifications: ["restricted"], actions: ["read"], channels: ["http"] },
    effect: { effect: "allow" },
  },
  {
    id: "admin.district.sign-in.others",
    description: "Nobody else reads the district's sign-in settings: not a school admin, not an agent, not another district.",
    when: { kinds: ["district"], classifications: ["restricted"], actions: ["read"] },
    effect: { effect: "deny", reason: "no-matching-grant" },
  },
  {
    id: "admin.district.directory",
    description: "A district admin manages the district's schools, terms, catalog courses, offerings and enrollments, and moves principals between lifecycle statuses.",
    when: {
      kinds: ["district", "school", "term", "course", "offering", "enrollment", "principal"],
      roles: ["district-admin"],
      actions: ["read", "list", "create", "update"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "admin.district.administrators",
    description: "A district admin makes staff district administrators and takes administration away (SCHO-212). The directory refuses removing the last administrator or oneself.",
    when: { kinds: ["principal"], roles: ["district-admin"], actions: ["assign"] },
    effect: { effect: "allow" },
  },
  {
    id: "admin.student-learning.lifecycle",
    description: "A district administrator explicitly inventories and disposes of a student's optional planner and guidance records. Retention and legal holds are checked by the lifecycle store; this authority creates no deletion obligation.",
    when: { kinds: ["learning-guidance"], roles: ["district-admin"], classifications: ["restricted"], actions: ["read", "configure", "delete"], channels: ["http"] },
    effect: { effect: "allow" },
  },
  {
    id: "admin.district.export",
    description: "A district admin, as a person rather than an agent, exports the district's records and its students' course work and submissions in one archive, to keep them or leave EducateOS with them (SCHO-364). Personal workspaces stay their owners' and are not in it.",
    when: { kinds: ["district"], roles: ["district-admin"], classifications: ["restricted"], actions: ["export"], channels: ["http"] },
    effect: { effect: "allow" },
  },
  {
    id: "admin.district.credentials",
    description: "A district admin, as a person rather than an agent, revokes a Comprehensive Learner Record the district issued by setting its bit on the district's published status list (ADR-0009).",
    when: { kinds: ["district"], roles: ["district-admin"], classifications: ["restricted"], actions: ["configure"], channels: ["http"] },
    effect: { effect: "allow" },
  },
  {
    id: "admin.school.directory",
    description: "A school admin manages their school's record, offerings and enrollments.",
    when: { kinds: ["school", "offering", "enrollment"], roles: ["school-admin"], actions: ["read", "list", "create", "update"] },
    effect: { effect: "allow" },
  },
  {
    id: "admin.course-oversight",
    description: "Administrators read course structure and official grades in their scope, but not student-authored work or conversations.",
    when: {
      kinds: ["activity", "rubric", "course-workspace", "assessment-run", "official-grade", "announcement", "course-content", "gradebook"],
      ownership: ["unowned", "others"],
      roles: [...ADMINS],
      classifications: [...STAFF_VISIBLE],
      actions: [...READS],
    },
    effect: { effect: "allow" },
  },
  {
    id: "appeal.reviewer.read",
    description: "An administrator named by an unexpired appeal grant reads the one piece of a student's course work it names; every read is audited with the grant.",
    when: {
      kinds: [...APPEAL_RESOURCE_KINDS],
      ownership: ["others"],
      relationships: ["appeal-reviewer"],
      roles: [...ADMINS],
      classifications: ["course"],
      actions: ["read"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "admin.appeal-grants.manage",
    description: "A district admin issues, lists and revokes purpose-bound appeal grants in the district.",
    when: { kinds: ["access-grant"], roles: ["district-admin"], classifications: ["restricted"], actions: ["create", "list", "read", "update"] },
    effect: { effect: "allow" },
  },
  {
    id: "delegation.grantor.manage",
    description: "A staff member, as a person over http, delegates to a registered client within a class or school they hold a staff role in, and reads and revokes their own delegations.",
    when: {
      kinds: ["delegation"],
      ownership: ["own"],
      roles: ["district-admin", "school-admin", "curriculum-admin", "teacher", "co-teacher"],
      classifications: ["restricted"],
      channels: ["http"],
      actions: ["create", "read", "update"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "admin.delegations.manage",
    description: "A district admin, as a person over http, reads and revokes any delegation in the district.",
    when: { kinds: ["delegation"], roles: ["district-admin"], classifications: ["restricted"], channels: ["http"], actions: ["read", "update"] },
    effect: { effect: "allow" },
  },
  {
    id: "agent-mandate.subject.revoke",
    description: "A staff member, as a person over http, revokes an Attest agent mandate whose subject they are, shown by the mandate itself: a mandate only ever narrows what they delegated, so ending it is theirs to decide.",
    when: {
      kinds: ["agent-mandate"],
      principalKinds: ["staff"],
      ownership: ["own"],
      classifications: ["restricted"],
      channels: ["http"],
      actions: ["update"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "admin.agent-mandates.manage",
    description: "A district admin, as a person over http, revokes any Attest agent mandate in the district, by its digest alone, and lists the revocations.",
    when: { kinds: ["agent-mandate"], roles: ["district-admin"], classifications: ["restricted"], channels: ["http"], actions: ["list", "update"] },
    effect: { effect: "allow" },
  },
  {
    id: "admin.governance",
    description: "Administrators read and configure capability settings and AI budgets in their scope.",
    when: { kinds: ["capability-config", "ai-budget"], roles: [...ADMINS], actions: [...READS, "configure"] },
    effect: { effect: "allow" },
  },
  {
    id: "admin.district.identity-links",
    description: "Only a district admin lists and decides pending identity links and Workshop user adoptions: they decide who a sign-in is.",
    when: { kinds: ["identity-link"], roles: ["district-admin"], actions: ["read", "list", "approve"] },
    effect: { effect: "allow" },
  },
  {
    id: "admin.district.guardian-relationships",
    description: "Only a district admin records, confirms, suspends and revokes guardian relationships: they decide who may read a child's records.",
    when: { kinds: ["guardian-relationship"], roles: ["district-admin"], classifications: ["restricted"], actions: ["create", "list", "read", "update", "approve"] },
    effect: { effect: "allow" },
  },
  {
    id: "admin.audit-read",
    description: "Administrators read the content-free policy audit trail in their scope.",
    when: { kinds: ["audit-event"], roles: [...ADMINS], actions: [...READS, "export"] },
    effect: { effect: "allow" },
  },

  // Curriculum.
  {
    id: "curriculum.standards.manage",
    description: "A district admin or district curriculum admin lists the district's standards releases and, as a person rather than an agent, approves or withdraws the ones its activities may align to.",
    when: { kinds: ["standards-release"], roles: ["district-admin", "curriculum-admin"], classifications: ["district-internal"], actions: [...READS, "approve"], channels: ["http"] },
    effect: { effect: "allow" },
  },
  {
    id: "curriculum.marketplace.install",
    description: "A district admin or district curriculum admin lists the curriculum packs the district installed from the marketplace and, as a person rather than an agent, installs one.",
    when: { kinds: ["marketplace-pack"], roles: ["district-admin", "curriculum-admin"], classifications: ["district-internal"], actions: [...READS, "create"], channels: ["http"] },
    effect: { effect: "allow" },
  },
  {
    id: "curriculum.course-library.import",
    description: "A district admin or district curriculum admin lists the courses in the district's course library and, as a person rather than an agent, imports a signed course bundle into it.",
    when: { kinds: ["course-package"], roles: ["district-admin", "curriculum-admin"], classifications: ["district-internal"], actions: [...READS, "create"], channels: ["http"] },
    effect: { effect: "allow" },
  },
  {
    id: "curriculum.admin.manage",
    description: "A curriculum admin authors, reviews, approves and publishes learning resources in their scope.",
    when: {
      kinds: ["learning-resource"],
      roles: ["curriculum-admin"],
      classifications: [...STAFF_VISIBLE],
      actions: ["read", "list", "create", "update", "review", "approve", "publish"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "content-studio.teacher.offering",
    description: "A teacher imports, reviews, approves, publishes and uses learning resources for the classes they teach.",
    when: {
      kinds: ["learning-resource"],
      roles: ["teacher"],
      classifications: ["teacher-only"],
      actions: ["create", "list", "read", "update", "approve", "publish", "assign"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "content-studio.curriculum-admin.manage",
    description: "A curriculum admin also uses resources in classes and widens an item's rights.",
    when: { kinds: ["learning-resource"], roles: ["curriculum-admin"], classifications: ["teacher-only"], actions: ["assign", "configure"] },
    effect: { effect: "allow" },
  },
  {
    id: "curriculum.activity.teacher-author",
    description: "A teacher of the offering authors, revises and publishes its activity definitions, answer keys included.",
    when: {
      kinds: ["activity"],
      ownership: ["unowned", "own"],
      roles: ["teacher"],
      classifications: ["teacher-only"],
      actions: ["create", "update", "publish"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "curriculum.activity.teacher-install",
    description: "A teacher of the offering installs an activity definition into it while its term is planned or active.",
    when: {
      kinds: ["activity"],
      ownership: ["unowned", "own"],
      roles: ["teacher"],
      classifications: ["teacher-only"],
      actions: ["assign"],
      termStates: ["planned", "active"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "curriculum.activity.install-needs-open-term",
    description: "An install into a term that is grading, completed or unknown is refused, even for the offering's teacher.",
    when: { kinds: ["activity"], roles: ["teacher"], classifications: ["teacher-only"], actions: ["assign"] },
    effect: { effect: "deny", reason: "term-not-active" },
  },
  {
    id: "curriculum.activity.definition-staff-only",
    description: "A student never reads an activity definition: it holds answer keys and teacher notes. Students read the installed course activity.",
    when: { kinds: ["activity"], roles: ["student"], classifications: ["teacher-only"], actions: [...READS] },
    effect: { effect: "deny", reason: "classification-restricted" },
  },
  {
    id: "curriculum.published.read",
    description: "Any principal of the district reads learning resources published to the district.",
    when: { kinds: ["learning-resource"], classifications: ["public", "district-internal"], actions: [...READS] },
    effect: { effect: "allow" },
  },

  // Tools.
  {
    id: "tool.invoke.district-member",
    description: "Any principal of the district may invoke the district's tools; each tool's operation is then authorized on its own record.",
    when: { kinds: ["district"], classifications: ["district-internal"], actions: ["invoke-tool"] },
    effect: { effect: "allow" },
  },

  // Reference data.
  {
    id: "directory.reference.read",
    description: "Any principal of the district reads its academic terms and catalog courses.",
    when: { kinds: ["term", "course"], classifications: ["public", "district-internal"], actions: [...READS] },
    effect: { effect: "allow" },
  },

  // Discussions (SCHO-190). Every rule names a discussion kind, so none reaches anything else, and
  // the guards above (guardians, completed terms) still come first.
  {
    id: "discussion.student.read",
    description: "An actively enrolled student reads their offering's open discussion topics and the visible posts in them.",
    when: {
      kinds: ["discussion-topic", "discussion-post"],
      ownership: ["unowned", "own", "others"],
      roles: ["student"],
      classifications: ["course"],
      actions: [...READS],
    },
    effect: { effect: "allow" },
  },
  {
    id: "discussion.student.own-pending",
    description: "A student reads their own post while it waits for a teacher's approval; never a hidden or removed one.",
    when: { kinds: ["discussion-post"], ownership: ["own"], roles: ["student"], classifications: ["teacher-only"], actions: [...READS] },
    effect: { effect: "allow" },
  },
  {
    id: "discussion.student.own-posts",
    description: "An actively enrolled student writes, edits and deletes their own posts, visible or waiting for approval; never anyone else's.",
    when: {
      kinds: ["discussion-post"],
      ownership: ["own"],
      roles: ["student"],
      classifications: ["course", "teacher-only"],
      actions: ["create", "update", "delete"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "discussion.student.report",
    description: "An actively enrolled student reports another person's visible post to the class's teachers (submits a report).",
    when: { kinds: ["discussion-post"], ownership: ["others"], roles: ["student"], classifications: ["course"], actions: ["submit"] },
    effect: { effect: "allow" },
  },
  {
    id: "discussion.instructor.read",
    description: "Course staff read every topic and post in their offering's discussions: waiting, hidden and removed posts included.",
    when: {
      kinds: ["discussion-topic", "discussion-post"],
      roles: [...INSTRUCTORS],
      classifications: ["course", "teacher-only", "restricted"],
      actions: [...READS, "export"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "discussion.instructor.topics",
    description: "Course staff open, edit, lock, pin and delete their offering's discussion topics, and set whether students' posts wait for approval.",
    when: {
      kinds: ["discussion-topic"],
      ownership: ["unowned"],
      roles: [...INSTRUCTORS],
      classifications: ["course", "teacher-only"],
      actions: ["create", "update", "delete", "publish", "configure"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "discussion.instructor.own-posts",
    description: "Course staff write, edit and delete their own posts in their offering's discussions.",
    when: { kinds: ["discussion-post"], ownership: ["own"], roles: [...INSTRUCTORS], classifications: ["course"], actions: ["create", "update", "delete"] },
    effect: { effect: "allow" },
  },
  {
    id: "discussion.instructor.moderate",
    description: "Course staff moderate posts in their offering's discussions: approve, hide, unhide and remove them, and clear their flags.",
    when: {
      kinds: ["discussion-post"],
      ownership: ["own", "others"],
      roles: [...INSTRUCTORS],
      classifications: ["course", "teacher-only", "restricted"],
      actions: ["review"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "admin.discussion-oversight",
    description: "Administrators over an offering read its discussion topics and visible posts; never posts waiting for approval, hidden or removed.",
    when: {
      kinds: ["discussion-topic", "discussion-post"],
      ownership: ["unowned", "others"],
      roles: [...ADMINS],
      classifications: ["course"],
      actions: [...READS],
    },
    effect: { effect: "allow" },
  },

  // Quizzes (SCHO-191). Every rule names a quiz kind, so none reaches anything else, and the guards
  // above (guardians, completed terms) still come first. Time windows and attempt limits are the
  // quiz service's, decided on the server's clock.
  {
    id: "quiz.student.read",
    description: "An actively enrolled student reads their offering's published quizzes, as a view without answer keys.",
    when: { kinds: ["quiz"], ownership: ["unowned"], roles: ["student"], classifications: ["course"], actions: [...READS] },
    effect: { effect: "allow" },
  },
  {
    id: "quiz.student.own-attempts",
    description: "An actively enrolled student starts, saves and submits their own attempts at their offering's quizzes; never anyone else's.",
    when: { kinds: ["quiz-attempt"], ownership: ["own"], roles: ["student"], classifications: ["course"], actions: ["create", "update", "submit"] },
    effect: { effect: "allow" },
  },
  {
    id: "quiz.owner.read-own-attempts",
    description: "A student reads their own quiz attempts and results, even after leaving the offering.",
    when: { kinds: ["quiz-attempt"], ownership: ["own"], classifications: ["course"], actions: [...READS, "export"] },
    effect: { effect: "allow" },
  },
  {
    id: "quiz.instructor.read",
    description: "Course staff read their offering's quizzes, answer keys included, and every student's attempts at them.",
    when: { kinds: ["quiz", "quiz-attempt"], roles: [...INSTRUCTORS], classifications: ["course", "teacher-only"], actions: [...READS, "export"] },
    effect: { effect: "allow" },
  },
  {
    id: "quiz.instructor.manage",
    description: "Course staff build, edit, publish and delete their offering's quizzes, and release their scores (each official grade is then decided as one).",
    when: {
      kinds: ["quiz"],
      ownership: ["unowned"],
      roles: [...INSTRUCTORS],
      classifications: ["course", "teacher-only"],
      actions: ["create", "update", "delete", "publish", "grade"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "quiz.instructor.grade-attempts",
    description: "Course staff grade students' attempts in their offering: essay answers, and any item they rescore.",
    when: { kinds: ["quiz-attempt"], ownership: ["others"], roles: [...INSTRUCTORS], classifications: ["course"], actions: ["review"] },
    effect: { effect: "allow" },
  },
  {
    id: "quiz.accommodations.manage",
    description: "Course staff and district administrators, as people over http, read and set students' extended time on the offering's quizzes (IEP and Section 504 accommodations). It is restricted: school administrators, guardians and students are never shown anyone's.",
    when: {
      kinds: ["quiz"],
      ownership: ["unowned"],
      roles: [...INSTRUCTORS, "district-admin"],
      classifications: ["restricted"],
      channels: ["http"],
      actions: [...READS, "update"],
    },
    effect: { effect: "allow" },
  },
  {
    id: "admin.quiz-oversight",
    description: "Administrators over an offering read its quizzes for oversight; never students' attempts.",
    when: { kinds: ["quiz"], ownership: ["unowned"], roles: [...ADMINS], classifications: ["course", "teacher-only"], actions: [...READS] },
    effect: { effect: "allow" },
  },
]);
