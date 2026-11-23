import { z } from "zod";
import { DelegationId, DistrictId, PrincipalId } from "./ids.ts";
import { Scope } from "./scope.ts";
import { TermState } from "./academic.ts";
import type { PrincipalKind, RoleAssignment } from "./identity.ts";

/**
 * The authorization vocabulary every EducateOS service and Gatekeeper speaks (ADR-0005). These are
 * closed enums on purpose: a request naming an action or resource kind outside them fails to
 * parse, and a request that cannot be parsed is denied. Adding a member is a contract change.
 */

/** What a principal is trying to do. */
export const Action = z.enum([
  "read",
  "list",
  "create",
  "update",
  "delete",
  "submit",
  "review",
  "grade",
  "publish",
  "approve",
  "assign",
  "export",
  "share",
  "configure",
  "invoke-tool",
]);
/** An action. */
export type Action = z.infer<typeof Action>;

/** What the action is aimed at. Personal and course spaces are distinct kinds, never one kind with a flag. */
export const ResourceKind = z.enum([
  "district",
  "school",
  "term",
  "course",
  "offering",
  "enrollment",
  /** A principal's directory record: who they are in the district and their lifecycle status. */
  "principal",
  "personal-workspace",
  "course-workspace",
  "personal-conversation",
  "shared-conversation",
  "artifact",
  "submission",
  "activity",
  "rubric",
  "assessment-run",
  "feedback",
  "official-grade",
  /** A notice course staff post to an offering, read by its students and their guardians. */
  "announcement",
  /**
   * An offering's authored course content: its ordered modules and their pages (SCHO-186). A
   * published module is `course` material; a draft is `teacher-only`.
   */
  "course-content",
  /**
   * An offering's gradebook (SCHO-187): its settings, the markers teachers set on cells, and the
   * totals computed from official grades. The class grid is `teacher-only`; one student's own row
   * is a `course` record that student owns.
   */
  "gradebook",
  /**
   * A discussion topic an offering's staff open for its class (SCHO-190): unowned `course`
   * material, or `teacher-only` while the module it sits in is unpublished.
   */
  "discussion-topic",
  /**
   * One post in a discussion topic, owned by its author (SCHO-190). Its classification follows its
   * moderation status: a visible post is `course`, a post waiting for a teacher's approval
   * `teacher-only`, and a hidden or removed post `restricted`.
   */
  "discussion-post",
  /**
   * A quiz an offering's staff build (SCHO-191): unowned. Its full definition, answer keys
   * included, is `teacher-only`; the student's view of a published, placed quiz, which never carries
   * a key, is `course`.
   */
  "quiz",
  /** One student's attempt at a quiz, owned by that student (SCHO-191): their answers and how they scored. `course`. */
  "quiz-attempt",
  /**
   * A teacher's record that one student attained one of the district's approved competencies in an
   * offering (ADR-0009 A2), naming its evidence by ID only. Owned by the student, `course`. A
   * suggestion (an agent's, a co-teacher's) is kept but counts for nothing until a teacher of the
   * offering approves it directly.
   */
  "competency-attainment",
  "learning-resource",
  /**
   * A standards framework release a district approves for use (SCHO-220): the learning goals its
   * activities may align to. District-level and `district-internal`.
   */
  "standards-release",
  /**
   * A curriculum pack a district installed from a signed marketplace listing (SCHO-209):
   * district-level and `district-internal`.
   */
  "marketplace-pack",
  /**
   * A course package version in the district's course library (SCHO-331): an OCS course an
   * administrator imported from a signed bundle, which teachers install into their classes.
   * District-level and `district-internal`.
   */
  "course-package",
  "capability-config",
  "ai-budget",
  "audit-event",
  /** A purpose-bound, time-limited grant of access to one student's record, such as for an appeal. */
  "access-grant",
  /** A pending request to link a sign-in identity, or adopt an existing Workshop user, into a principal. */
  "identity-link",
  /** A record that lets one guardian read one student's course records (ADR-0012). */
  "guardian-relationship",
  /**
   * One student's learning guidance in one offering (Guidance and Evidence): suggestions a
   * guardian sends, and the progress summary a guardian may read. Owned by the student, `course`.
   * It is deliberately NOT one of the guardian-readable kinds: a guardian reaches it only through a
   * separate, explicit `GuardianGuidanceGrant` that a district administrator turns on per relationship.
   */
  "learning-guidance",
  /**
   * A principal's grant letting one registered client act for them within a scope ceiling until
   * it expires (RFC 0002 §6): `restricted`, at the ceiling's scope, owned by its grantor.
   */
  "delegation",
  /**
   * An Attest agent mandate (`attest.agent-mandate/v1`, ADR-0017), named by its payload digest:
   * `restricted`, at the district scope, owned by its subject when the mandate itself is shown.
   * Only revocation is decided on it; the district never stores a mandate's contents.
   */
  "agent-mandate",
  /**
   * A family's home-learning record (ADR-0016): its adults, its children's profiles, their practice
   * queues and settings. `personal-private`, unowned, at the district scope, and reachable only
   * through a `family-adult` relationship to that family.
   */
  "family",
  /**
   * One child's home practice in a family (ADR-0016): the sessions they worked, the responses and
   * observations saved in them, and the progress derived from those. `personal-private`, at the
   * district scope, named by the child's learner ID and reachable only by the family's adults.
   */
  "home-practice",
]);
/** A resource kind. */
export type ResourceKind = z.infer<typeof ResourceKind>;

/**
 * How sensitive a resource's content is, independent of who owns it. Policy reads this alongside
 * ownership; for example a teacher may see a student's `course` artifacts in their offering but
 * never that student's `personal-private` ones (roadmap §8).
 */
export const Classification = z.enum([
  "public",
  "district-internal",
  "course",
  "teacher-only",
  "personal-private",
  "restricted",
]);
/** A classification. */
export type Classification = z.infer<typeof Classification>;

/**
 * The surface a request arrived through. Every surface is authorized identically (roadmap §6.3).
 * `lti-service` is a registered third-party LTI tool calling EducateOS's LTI Platform services
 * (NRPS, AGS, Deep Linking) with a service token (SCHO-179): never a person acting directly.
 */
export const RequestChannel = z.enum(["http", "mcp-tool", "agent", "system", "lti-service"]);
/** A request channel. */
export type RequestChannel = z.infer<typeof RequestChannel>;

/** The resource an authorization request is about. */
export const ResourceRef = z.strictObject({
  kind: ResourceKind,
  /** The resource's own ID, absent for `create` and `list`, which act on the scope. */
  id: z.string().min(1).optional(),
  scope: Scope,
  classification: Classification,
  /** The principal that owns the resource, when it has one (a student's workspace or artifact). */
  ownerPrincipalId: PrincipalId.optional(),
});
/** A resource reference. */
export type ResourceRef = z.infer<typeof ResourceRef>;

/**
 * A request for one decision. The subject is always a resolved, verified principal: nothing a
 * caller asserts about itself (a role claim, a model's tool argument, an MCP tool annotation)
 * appears here or influences the decision.
 */
export const AuthorizationRequest = z.strictObject({
  subject: z.strictObject({
    principalId: PrincipalId,
    districtId: DistrictId,
    /**
     * Set when a registered client acts for the principal under a delegation. The transport sets
     * it after verifying the client's token, never from anything the client sends. A delegated
     * subject may do only what both the principal and the delegation's ceiling allow.
     */
    delegationId: DelegationId.optional(),
  }),
  action: Action,
  resource: ResourceRef,
  context: z.strictObject({
    channel: RequestChannel,
    /** The state of the term the resource belongs to, when it belongs to one. */
    termState: TermState.optional(),
  }),
});
/** An authorization request. */
export type AuthorizationRequest = z.infer<typeof AuthorizationRequest>;

/** A principal whose identity the transport has already verified: the subject of every request. */
export type VerifiedPrincipal = AuthorizationRequest["subject"];

/**
 * Who is calling and through which surface. `principal` must come from verified authentication
 * (an HTTP handler's principal resolver, an MCP session), never from a request body or a tool
 * argument.
 */
export interface Caller {
  /** The verified principal. */
  principal: VerifiedPrincipal;
  /** The surface the request arrived through. Every surface is authorized identically. */
  channel: RequestChannel;
  /**
   * Groups every decision one invocation makes, nested service calls included, under one audit
   * correlation ID. Absent, each decision gets its own.
   */
  correlationId?: string;
  /**
   * The operation this invocation runs, set by the operation layer. A write is routed by its
   * domain's authority binding, whose `allowedOperations` it is checked against, only after the
   * caller is authorized for the target. Absent, only a binding that allows every operation
   * admits the write.
   */
  operation?: string;
}

/**
 * What an authorizer knows about a subject, read from the directory rather than from the request.
 * A principal that is not `active` is still known, but holds no roles.
 */
export interface PrincipalFacts {
  /** The principal's district. */
  districtId: DistrictId;
  /** Whether the principal is a student, staff member, guardian or service. */
  kind: PrincipalKind;
  /** The roles in force at the time of the lookup. A guardian holds none. */
  roles: RoleAssignment[];
}

/**
 * Why a request was not simply allowed. Reasons go to audit logs and to administrators
 * troubleshooting access; they are not shown to the requester, who sees `not-found` or
 * `forbidden` (see `errors.ts`).
 */
export const DecisionReason = z.enum([
  "no-matching-grant",
  "cross-district",
  "owner-only",
  "classification-restricted",
  "term-not-active",
  "policy-floor",
  "requires-teacher-review",
  "invalid-request",
]);
/** A decision reason. */
export type DecisionReason = z.infer<typeof DecisionReason>;

/**
 * The outcome of one authorization request. `require-approval` means a human with authority must
 * confirm before the action takes effect, as with an AI-suggested grade (roadmap §7).
 */
export const Decision = z.discriminatedUnion("effect", [
  z.strictObject({ effect: z.literal("allow") }),
  z.strictObject({ effect: z.literal("deny"), reason: DecisionReason }),
  z.strictObject({ effect: z.literal("require-approval"), reason: DecisionReason }),
]);
/** An authorization decision. */
export type Decision = z.infer<typeof Decision>;

/** How one authorization is recorded. */
export interface AuthorizeOptions {
  /** The audit correlation ID of the invocation the decision belongs to (see {@link Caller}). */
  correlationId?: string;
}

/** Decides authorization requests. Implementations must deny anything they were not written to allow. */
export interface Authorizer {
  /**
   * Decides one request. It receives unvalidated input and must deny anything that does not parse.
   * An implementation that audits records the decision under `options.correlationId` when given.
   */
  authorize(request: unknown, options?: AuthorizeOptions): Promise<Decision>;
}

/**
 * The checks every {@link Authorizer} applies before its own rules: the request parses, and the
 * subject and resource are in the same district. Returns the parsed request, or the denial.
 */
export function precheckAuthorization(
  request: unknown,
): { ok: true; request: AuthorizationRequest } | { ok: false; decision: Decision } {
  const parsed = AuthorizationRequest.safeParse(request);
  if (!parsed.success) return { ok: false, decision: { effect: "deny", reason: "invalid-request" } };
  if (parsed.data.subject.districtId !== parsed.data.resource.scope.districtId) {
    return { ok: false, decision: { effect: "deny", reason: "cross-district" } };
  }
  return { ok: true, request: parsed.data };
}
