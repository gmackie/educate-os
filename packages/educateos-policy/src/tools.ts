import { z } from "zod";
import {
  EducateOsError,
  type Action,
  type ApprovalPolicy,
  type AuthorizationRequest,
  type RequestChannel,
  type ResourceRef,
  type EducateOsErrorBody,
  type OperationEffect,
  type TermState,
  type VerifiedPrincipal,
} from "@educateos/contracts";
import {
  DeclineReason,
  ToolApprovalId,
  toolActionDigest,
  toolCallKey,
  toolOperationCommitment,
  type PendingToolAction,
  type PinnedToolTarget,
  type ToolApprovalNeed,
  type ToolApprovalState,
  type ToolApprovalStore,
} from "./approvals.ts";
import {
  AttestMandateError,
  verifyTransactionApproval,
  type MandateOperationContext,
  type MandateVerificationPorts,
} from "./attest-mandates.ts";
import type { PolicyAuditSink } from "./audit.ts";
import type { PolicyDecider } from "./engine.ts";
import type { AttestProofChallenge, ExternalPolicyOverlay } from "./gatekeeper-pdp.ts";
import type { AttestMandateGate, VerifiedClientGrant } from "./mandate-gate.ts";

/**
 * The channels a school tool is invoked through. `lti-service` is a third-party LTI tool's service
 * call (SCHO-179), such as an AGS score, made as the tool itself (never as a person).
 */
export type ToolChannel = "mcp-tool" | "agent" | "lti-service";

/** The applied action a transactional tool writes along with its domain records. */
type AppliedToolAction = PendingToolAction & {
  state: "applied";
  decidedBy: VerifiedPrincipal["principalId"];
  decidedAt: string;
};

/** The trusted context of one tool invocation. */
export interface SchoolToolContext {
  /** The verified principal the call acts for. A principal named in the input is only a selector. */
  principal: VerifiedPrincipal;
  /** How the call arrived. */
  channel: ToolChannel;
  /** The correlation ID every decision and error of this invocation carries. */
  correlationId: string;
  /**
   * The person who approved this queued call, when it runs on an approver's decision; absent on a
   * direct call and on a requester's own confirmation. They decided in person, over `http`, and the
   * runner checked they may `approve` the target. The call still runs as {@link principal}; only a
   * handler whose operation must be the approver's own act (such as publishing a grade they
   * approved) reads this.
   */
  approvedBy?: VerifiedPrincipal;
  /** The decision to commit when the runner uses {@link ToolApprovalOptions.commitInHandler}. */
  appliedApproval?: AppliedToolAction;
}

/** The resource a call acts on, built from stored records, with its term's state if it has one. */
export interface ToolTarget {
  /** The resource. */
  resource: ResourceRef;
  /** The state of the term it belongs to. */
  termState?: TermState;
  /**
   * The version of the resource, such as a revision number, when the tool can tell. A queued call
   * pins it, and runs only against the same version.
   */
  version?: string;
}

/** The definition {@link defineSchoolTool} accepts. */
export interface SchoolToolDefinition<S extends z.ZodObject, R> {
  /** A snake_case name, unique within a runner. */
  name: string;
  /** What the tool does, for tool listings. */
  description: string;
  /** The arguments. Must be a strict object: unknown fields are rejected, never ignored. */
  inputSchema: S;
  /** The action every call is authorized as. */
  action: Action;
  /**
   * What the tool does to records, from its operation descriptor. A `read` effect makes the tool
   * {@link readOnly}; give one or the other, not both.
   */
  effect?: OperationEffect;
  /**
   * True for a tool that only reads, whatever action it is authorized as. A read-only tool is never
   * queued for the requester to confirm (`confirmWrites`): it changes nothing to confirm. It is
   * still decided by the engine like any other, and an approval the engine requires still applies.
   */
  readOnly?: boolean;
  /**
   * Who must agree before an allowed call runs, from its operation descriptor. `approver` queues
   * every call for someone the policy lets `approve` the target, even one the engine allows
   * outright. Other values change nothing here: `confirm-agent` is what `confirmWrites` does.
   */
  approval?: ApprovalPolicy;
  /**
   * Checks what must still hold when a queued call runs besides authorization, such as that its
   * domain's source of record still accepts the write. Throws an `EducateOsError` to refuse, and
   * the action is declined. It runs before the handler when an approver approves the call, and
   * after the handler fails when the requester confirms it.
   *
   * It is never run when a call is made, nor before a requester's own confirmation: its refusal may
   * name what only an authorized caller should learn, such as the source of record. The handler
   * must refuse such a call itself once it has authorized the caller for the record, as
   * `AcademicDirectory` does.
   */
  recheck?(input: z.output<S>, context: SchoolToolContext): Promise<void>;
  /**
   * Resolves the target from validated input and the trusted context, by looking up stored
   * records. Returns `undefined` when there is no such resource, which the caller sees exactly as
   * a denied read.
   */
  resource(input: z.output<S>, context: SchoolToolContext): Promise<ToolTarget | undefined>;
  /** Does the work. Runs only after the engine allows the call. */
  handler(input: z.output<S>, context: SchoolToolContext): Promise<R>;
  /**
   * MCP tool annotations such as `readOnlyHint`, passed through to listings for clients. The
   * runner never reads them: `action` alone is what gets authorized.
   */
  annotations?: Readonly<Record<string, unknown>>;
}

/** A defined school tool, as a runner holds it. */
export interface SchoolTool {
  /** The tool name. */
  readonly name: string;
  /** What the tool does. */
  readonly description: string;
  /** The strict argument schema. */
  readonly inputSchema: z.ZodObject;
  /** The action every call is authorized as. */
  readonly action: Action;
  /** What the tool does to records, when its definition states it. */
  readonly effect?: OperationEffect;
  /** Only reads: never queued for confirmation (see {@link SchoolToolDefinition.readOnly}). */
  readonly readOnly: boolean;
  /** Who must agree before an allowed call runs (see {@link SchoolToolDefinition.approval}). */
  readonly approval?: ApprovalPolicy;
  /** Checks what must still hold when the call runs (see {@link SchoolToolDefinition.recheck}). */
  recheck?(input: unknown, context: SchoolToolContext): Promise<void>;
  /** Resolves the target. */
  resource(input: unknown, context: SchoolToolContext): Promise<ToolTarget | undefined>;
  /** Does the work. */
  handler(input: unknown, context: SchoolToolContext): Promise<unknown>;
  /** Listing-only annotations. */
  readonly annotations?: Readonly<Record<string, unknown>>;
}

const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * Defines a tool every call of which is validated and re-authorized by a {@link SchoolToolRunner}.
 * Throws if the name is malformed, the input schema would accept unknown fields, or `readOnly` and
 * `effect` are both given.
 */
export function defineSchoolTool<S extends z.ZodObject, R>(definition: SchoolToolDefinition<S, R>): SchoolTool {
  if (!TOOL_NAME.test(definition.name)) throw new Error(`invalid tool name ${definition.name}`);
  if (definition.inputSchema.def.catchall?._zod.def.type !== "never") {
    throw new Error(`tool ${definition.name} must use z.strictObject for its input`);
  }
  if (definition.effect !== undefined && definition.readOnly !== undefined) {
    throw new Error(`tool ${definition.name} must give readOnly or effect, not both`);
  }
  const { name, description, inputSchema, action, effect, approval, annotations } = definition;
  const { recheck } = definition;
  return {
    name,
    description,
    inputSchema,
    action,
    ...(effect === undefined ? {} : { effect }),
    ...(approval === undefined ? {} : { approval }),
    ...(recheck === undefined ? {} : { recheck: (input: unknown, context: SchoolToolContext) => recheck(input as z.output<S>, context) }),
    readOnly: effect === undefined ? definition.readOnly === true : effect === "read",
    ...(annotations === undefined ? {} : { annotations }),
    // The runner passes only what `inputSchema` produced.
    resource: (input, context) => definition.resource(input as z.output<S>, context),
    handler: (input, context) => definition.handler(input as z.output<S>, context),
  };
}

/** A tool's listing entry. */
export interface SchoolToolListing {
  /** The tool name. */
  name: string;
  /** What it does. */
  description: string;
  /** The arguments as a JSON Schema document. */
  inputSchema: Record<string, unknown>;
  /** Listing-only annotations. */
  annotations?: Readonly<Record<string, unknown>>;
}

/**
 * The outcome of one invocation. `approval-required` means the call did nothing yet: a person must
 * decide it first. With an approval queue configured it names the queued action, why it waits, and
 * the target, version and digest it is pinned to: show those to whoever decides it, and pass the
 * digest back to {@link SchoolToolRunner.approve} so only the reviewed call runs. Neither it nor
 * an error says why the engine refused; that is in the audit entry the correlation ID names.
 */
export type SchoolToolOutcome =
  | { status: "ok"; value: unknown; correlationId: string }
  | {
    status: "approval-required";
    correlationId: string;
    approvalId?: ToolApprovalId;
    needs?: ToolApprovalNeed;
    target?: PinnedToolTarget;
    digest?: string;
    operationCommitment?: string;
  }
  | {
    status: "challenge";
    correlationId: string;
    reason: "mfa_required" | "attest_presentation_required";
    decisionId?: string;
    attest?: { readonly requests: readonly AttestProofChallenge[] };
  }
  | { status: "error"; error: EducateOsErrorBody };

/** How a {@link SchoolToolRunner} queues calls that wait for a person (SCHO-55). */
export interface ToolApprovalOptions {
  /** Where queued actions are kept. */
  store: ToolApprovalStore;
  /**
   * The handler commits the verified decision and its domain writes in the same transaction.
   * It must compare-and-set the action from pending to applied and throw if it changed.
   */
  commitInHandler?: boolean;
  /** How long a queued action stays approvable. Defaults to {@link DEFAULT_APPROVAL_TTL_MS}. */
  ttlMs?: number;
  /** The clock. Defaults to the system clock. */
  now?: () => Date;
}

/** How long a queued action stays approvable by default: one week. */
export const DEFAULT_APPROVAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A person deciding a queued action. `principal` must come from verified authentication. Only the
 * `http` channel decides: no tool or agent channel can approve or decline anything.
 */
export interface DecisionSession {
  /** The verified principal deciding. */
  principal: VerifiedPrincipal;
  /** How the decision arrived. */
  channel: RequestChannel;
}

/**
 * The outcome of an approval or decline. `already-applied` answers an approval of an action that
 * has already run, so a retried approval never runs it twice. An `error` with `stillPending` set
 * means the approved change failed while running and the action waits again for a decision, so a
 * later approval may apply it; without it, the error says nothing about whether the action is
 * still waiting.
 */
export type ToolDecisionOutcome =
  | { status: "applied"; approvalId: ToolApprovalId; value: unknown; correlationId: string }
  | { status: "already-applied"; approvalId: ToolApprovalId; correlationId: string }
  | { status: "declined"; approvalId: ToolApprovalId; correlationId: string }
  | { status: "error"; error: EducateOsErrorBody; stillPending?: true };

/**
 * A queued action as its requester may see it from a tool channel: what it is and where it stands,
 * never who decided it. `declineReason` is written to be shown to the requester.
 */
export interface ToolRequestStatus {
  /** The queued action. */
  approvalId: ToolApprovalId;
  /** The tool it calls. */
  tool: string;
  /** Where it is in its life; a pending action past its expiry reads `expired`. */
  state: ToolApprovalState;
  /** Why it waits. */
  needs: ToolApprovalNeed;
  /** When it stops being approvable. */
  expiresAt: string;
  /** Why it was declined, when it was. */
  declineReason?: string;
}

/** Actions a refusal of which answers `not-found`: the caller may not know the resource exists. */
const READ_LIKE: ReadonlySet<Action> = new Set<Action>(["read", "list", "export"]);

/**
 * Runs school tools for verified sessions (roadmap §8, ADR-0005). For every call it:
 *
 * 1. rejects a tool name it does not hold;
 * 2. parses the arguments with the tool's strict schema, rejecting unknown fields;
 * 3. resolves the target from stored records and asks the engine, with the session's principal as
 *    the subject — nothing in the arguments or the tool's annotations reaches the request;
 * 4. with a mandate gate, or a chain sent, checks the call against the caller's Attest agent
 *    mandate chain, which can only refuse; then the external overlay and the approval queue;
 * 5. runs the handler only on `allow`.
 *
 * A refused read, or a refused write to something the caller cannot read, answers `not-found`,
 * the same as a resource that does not exist. A refused write to something the caller can read
 * answers `forbidden`.
 */
export class SchoolToolRunner {
  readonly #tools: ReadonlyMap<string, SchoolTool>;
  readonly #engine: PolicyDecider;
  readonly #approvals: Required<ToolApprovalOptions> | undefined;
  readonly #overlay: ExternalPolicyOverlay | undefined;
  readonly #mandates: AttestMandateGate | undefined;
  readonly #audit: PolicyAuditSink | undefined;

  constructor(options: {
    tools: readonly SchoolTool[];
    engine: PolicyDecider;
    approvals?: ToolApprovalOptions;
    /** Optional strictly-narrowing external PDP overlay (e.g. Gatekeeper, ADR-0017). */
    overlay?: ExternalPolicyOverlay;
    /**
     * Optional Attest agent mandate enforcement (ADR-0017). Without it, a call that carries a
     * mandate chain is refused: a chain the runner cannot verify is never ignored.
     */
    mandates?: AttestMandateGate;
    /** Where mandate refusals are recorded. The engine audits its own decisions. */
    audit?: PolicyAuditSink;
  }) {
    const tools = new Map<string, SchoolTool>();
    for (const tool of options.tools) {
      if (tools.has(tool.name)) throw new Error(`duplicate tool name ${tool.name}`);
      tools.set(tool.name, tool);
    }
    this.#tools = tools;
    this.#engine = options.engine;
    this.#approvals = options.approvals === undefined
      ? undefined
      : { ttlMs: DEFAULT_APPROVAL_TTL_MS, now: () => new Date(), commitInHandler: false, ...options.approvals };
    this.#overlay = options.overlay;
    this.#mandates = options.mandates;
    this.#audit = options.audit;
  }

  /** The tools, for an MCP `tools/list` response. */
  list(): SchoolToolListing[] {
    return [...this.#tools.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: z.toJSONSchema(tool.inputSchema) as Record<string, unknown>,
      ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
    }));
  }

  /**
   * Invokes one tool. `session` must come from verified authentication; `name` and `args` are
   * untrusted model or client output.
   *
   * With an approval queue, a `require-approval` decision queues the call for someone the policy
   * lets approve it. `confirmWrites` also queues every allowed call whose action is not a read, for
   * the requester to confirm as a person: that is how an agent's writes wait for a human. When
   * `allowDrafts` is also true, tools whose `effect` is `"draft"` (and whose `approval` is not
   * `"approver"`) run immediately after policy approval, while consequential writes still queue.
   */
  async invoke(
    session: { principal: VerifiedPrincipal; channel: ToolChannel },
    name: unknown,
    args: unknown,
    options: {
      confirmWrites?: boolean;
      allowDrafts?: boolean;
      /** Optional signed `attest.verification-result/v1` presentations forwarded to an external Gatekeeper overlay. */
      attestPresentations?: readonly { readonly requestId: string; readonly result: string }[];
      /** Optional caller bearer token forwarded to an external Gatekeeper overlay. */
      bearerToken?: string;
      /**
       * The client's raw Attest mandate chain (`_meta["attest.mandates"]`), untrusted. Absent, the
       * call carries none; anything present is verified and enforced, and a malformed value refuses.
       */
      attestMandates?: unknown;
      /** What the transport verified about the call's OAuth token, for binding a mandate chain. */
      clientGrant?: VerifiedClientGrant;
    } = {},
  ): Promise<SchoolToolOutcome> {
    if (options.confirmWrites === true && this.#approvals === undefined) {
      throw new Error("confirmWrites needs an approval queue");
    }
    const correlationId = crypto.randomUUID();
    const tool = typeof name === "string" ? this.#tools.get(name) : undefined;
    if (tool === undefined) {
      return failure("not-found", "There is no such tool.", correlationId);
    }
    const parsed = tool.inputSchema.safeParse(args ?? {});
    if (!parsed.success) {
      return failure("validation-failed", describeIssues(parsed.error), correlationId);
    }
    const context: SchoolToolContext = { principal: session.principal, channel: session.channel, correlationId };
    try {
      const target = await tool.resource(parsed.data, context);
      if (target === undefined) return failure("not-found", "The requested resource was not found.", correlationId);

      const { decision } = await this.#engine.decide(requestFor(context, tool.action, target), { correlationId });
      if (decision.effect === "deny") return await this.#refusal(context, tool.action, target);

      // Attest agent mandates (ADR-0017): only after the floor, and only ever narrowing. A call the
      // floor would queue must be within the mandate too before it is queued.
      if (this.#mandates !== undefined || options.attestMandates !== undefined) {
        const verdict = this.#mandates === undefined
          ? { ok: false as const, code: "mandate_verification_unconfigured" }
          : await this.#mandates.check({
            principal: context.principal,
            tool: tool.name,
            effect: tool.effect ?? (tool.readOnly || READ_LIKE.has(tool.action) ? "read" : "write"),
            action: tool.action,
            resource: target.resource,
            mandates: options.attestMandates,
            ...(options.clientGrant === undefined ? {} : { grant: options.clientGrant }),
          });
        if (!verdict.ok) return await this.#mandateRefusal(context, tool.action, target, verdict.code);
      }

      if (decision.effect === "require-approval") {
        if (this.#approvals === undefined) return { status: "approval-required", correlationId };
        return await this.#enqueue(context, tool, parsed.data, "approval", target);
      }

      // Strictly-narrowing external PDP overlay (Gatekeeper, ADR-0017): runs only after the local
      // FERPA/academic floor allows, and can only deny, challenge, require approval, or fail closed.
      if (this.#overlay !== undefined) {
        const verdict = await this.#overlay.evaluate({
          districtId: context.principal.districtId,
          principalId: context.principal.principalId,
          ...(context.principal.delegationId === undefined ? {} : { delegationId: context.principal.delegationId }),
          channel: context.channel,
          tool: tool.name,
          action: tool.action,
          resource: target.resource,
          correlationId,
          ...(options.attestPresentations === undefined ? {} : { attestPresentations: options.attestPresentations }),
          ...(options.bearerToken === undefined ? {} : { bearerToken: options.bearerToken }),
        });
        if (verdict.outcome === "deny") return await this.#refusal(context, tool.action, target);
        if (verdict.outcome === "indeterminate") {
          return failure("unavailable", "External policy decision is temporarily unavailable.", correlationId);
        }
        if (verdict.outcome === "require-approval") {
          if (this.#approvals === undefined) return { status: "approval-required", correlationId };
          return await this.#enqueue(context, tool, parsed.data, "approval", target);
        }
        if (verdict.outcome === "challenge") {
          if (verdict.reason === "approval_required") {
            if (this.#approvals === undefined) return { status: "approval-required", correlationId };
            return await this.#enqueue(context, tool, parsed.data, "approval", target);
          }
          return {
            status: "challenge",
            correlationId,
            reason: verdict.reason,
            ...(verdict.decisionId === undefined ? {} : { decisionId: verdict.decisionId }),
            ...(verdict.attest === undefined ? {} : { attest: verdict.attest }),
          };
        }
      }

      // An operation whose every call needs an approver waits for one, however the engine decided.
      if (tool.approval === "approver") {
        if (this.#approvals === undefined) return { status: "approval-required", correlationId };
        return await this.#enqueue(context, tool, parsed.data, "approval", target);
      }
      const skipConfirmation = READ_LIKE.has(tool.action)
        || tool.readOnly
        || (options.allowDrafts === true && tool.effect === "draft");
      if (options.confirmWrites === true && !skipConfirmation) {
        return await this.#enqueue(context, tool, parsed.data, "confirmation", target);
      }
      return { status: "ok", value: await tool.handler(parsed.data, context), correlationId };
    } catch (error) {
      if (error instanceof EducateOsError) return { status: "error", error: { ...error.toBody(), correlationId } };
      // The caller gets nothing internal, so this line is the only record of what went wrong.
      console.error("school tool failed", { tool: tool.name, correlationId, error });
      return failure("unavailable", "The tool could not complete the request.", correlationId);
    }
  }

  /**
   * Approves a queued action and runs it, at most once, for the subject that queued it. Before it
   * runs, the requester's own call is decided again against current facts, so a change the
   * requester may no longer make is declined rather than applied. A `confirmation` is decided by
   * the requester; an `approval` by someone the engine lets `approve` the resource.
   *
   * The action runs only against the target it was queued for: one that now resolves to another
   * record or version is declined. Passing the `digest` the decider reviewed runs it only if it is
   * still that action. For an approver, the tool's `recheck` (such as its source of record) must
   * still pass before it runs; a requester confirming their own call learns only what the handler
   * tells them, and the recheck then decides whether a failed call is declined.
   */
  async approve(
    session: DecisionSession,
    approvalId: unknown,
    options: {
      digest?: string;
      /** Optional cryptographic `attest.agent-approval/v1` JWS bound to `action.operationCommitment` (ADR-0017). */
      attestApproval?: {
        token: string;
        context: MandateOperationContext;
        mandateDigest: string;
        revision?: number;
        ports: MandateVerificationPorts;
      };
    } = {},
  ): Promise<ToolDecisionOutcome> {
    const correlationId = crypto.randomUUID();
    const found = await this.#openForDecision(session, approvalId, correlationId);
    if ("outcome" in found) return found.outcome;
    const { action, tool, input, target } = found;
    if (!(await this.#mayDecide(session, action, target, correlationId))) {
      return this.#deciderRefusal(session, action, correlationId);
    }
    if (options.digest !== undefined && options.digest !== action.digest) {
      return failure("conflict", "This is not the request you reviewed. Review it again.", correlationId);
    }
    if (options.attestApproval !== undefined) {
      const expectedCommitment = action.operationCommitment
        ?? await toolOperationCommitment({
          tool: action.tool,
          action: tool.action,
          subject: action.subject,
          channel: action.channel,
          target: pin(target),
          input: action.input,
        });
      try {
        await verifyTransactionApproval(
          options.attestApproval.token,
          {
            context: options.attestApproval.context,
            mandateDigest: options.attestApproval.mandateDigest,
            operationId: action.id,
            revision: options.attestApproval.revision ?? 1,
            operationDigest: expectedCommitment,
          },
          options.attestApproval.ports,
        );
      } catch (error) {
        const detail = error instanceof AttestMandateError ? error.code : "invalid_approval";
        return failure("forbidden", `Signed Attest approval was refused (${detail}).`, correlationId);
      }
    }
    // A confirmation is decided by the requester themselves, in person (#mayDecide requires the
    // HTTP channel), so the change is made under their own standing authority: a client's
    // delegation bounds what it may ask for, and some actions (publishing) are never delegable, so
    // applying under the delegation would refuse the very change the person just confirmed. It
    // keeps the channel it was requested over. An approval by someone else applies as requested.
    const context: SchoolToolContext = {
      principal: action.needs === "confirmation" ? session.principal : action.subject,
      channel: action.channel,
      correlationId: action.correlationId,
      ...(action.needs === "approval" ? { approvedBy: session.principal } : {}),
    };
    // Only an approver, who has authority over the target, is told why the change cannot be made here.
    if (action.needs === "approval") {
      const refusal = await this.#recheckRefusal(tool, input, context);
      if (refusal !== undefined) {
        await this.#declineAutomatically(action, "The change can no longer be made here.");
        return { status: "error", error: { ...refusal.toBody(), correlationId } };
      }
    }

    const approvals = this.#queue();
    const applyingState = approvals.commitInHandler ? "pending" : "claimed";
    if (applyingState === "claimed" && !(await approvals.store.transition(action.id, "pending", { ...action, state: "claimed" }))) {
      return await this.#settled(action.id, correlationId);
    }
    const applied = (): AppliedToolAction => ({
      ...action, state: "applied", decidedBy: session.principal.principalId, decidedAt: approvals.now().toISOString(),
    });
    let value: unknown;
    try {
      value = await tool.handler(input, approvals.commitInHandler ? { ...context, appliedApproval: applied() } : context);
    } catch (error) {
      // As in gatekeeper-kit, a handler that throws is retryable: the action waits again, unless
      // the recheck says it can no longer be made here at all.
      const settled = (await this.#recheckRefusal(tool, input, context)) === undefined
        ? action
        : { ...action, state: "declined" as const, decidedAt: approvals.now().toISOString(), declineReason: "The change can no longer be made here." };
      if (!(await approvals.store.transition(action.id, applyingState, settled)) && approvals.commitInHandler) {
        return await this.#settled(action.id, correlationId);
      }
      const stillPending = settled === action ? { stillPending: true as const } : {};
      if (error instanceof EducateOsError) return { status: "error", error: { ...error.toBody(), correlationId }, ...stillPending };
      console.error("approved school tool failed", { tool: tool.name, correlationId, error });
      return { ...failure("unavailable", "The change could not be applied. It is still waiting for a decision.", correlationId), ...stillPending };
    }
    if (applyingState === "claimed") await approvals.store.transition(action.id, "claimed", applied());
    return { status: "applied", approvalId: action.id, value, correlationId };
  }

  /**
   * Declines a queued action with a reason. The requester may withdraw their own; otherwise only
   * someone who could approve it may decline it.
   */
  async decline(session: DecisionSession, approvalId: unknown, reason: unknown): Promise<ToolDecisionOutcome> {
    const correlationId = crypto.randomUUID();
    const parsedReason = DeclineReason.safeParse(reason);
    if (!parsedReason.success) return failure("validation-failed", "A decline needs a reason of 1 to 500 characters.", correlationId);
    const found = await this.#openForDecision(session, approvalId, correlationId);
    if ("outcome" in found) return found.outcome;
    const { action, target } = found;
    if (!isRequester(session, action) && !(await this.#mayDecide(session, action, target, correlationId))) {
      return this.#deciderRefusal(session, action, correlationId);
    }
    if (session.channel !== "http") return failure("forbidden", "Only a person can decline this.", correlationId);
    const approvals = this.#queue();
    const declined: PendingToolAction = {
      ...action,
      state: "declined",
      decidedBy: session.principal.principalId,
      decidedAt: approvals.now().toISOString(),
      declineReason: parsedReason.data,
    };
    if (!(await approvals.store.transition(action.id, "pending", declined))) {
      return await this.#settled(action.id, correlationId);
    }
    return { status: "declined", approvalId: action.id, correlationId };
  }

  /**
   * Where a queued action stands, for the caller that queued it and no one else: the same principal,
   * acting under the same delegation. Anyone else, or an ID that was never issued, gets `undefined`.
   * It reads only; deciding stays with {@link approve} and {@link decline} over http. A pending
   * action past its expiry reads as `expired`.
   */
  async requestStatus(principal: VerifiedPrincipal, approvalId: unknown): Promise<ToolRequestStatus | undefined> {
    const id = ToolApprovalId.safeParse(approvalId);
    if (!id.success) return undefined;
    const action = await this.#queue().store.get(id.data);
    if (
      action === undefined ||
      action.subject.districtId !== principal.districtId ||
      action.subject.principalId !== principal.principalId ||
      action.subject.delegationId !== principal.delegationId
    ) {
      return undefined;
    }
    const state = action.state === "pending" && this.#isExpired(action) ? "expired" : action.state;
    return {
      approvalId: action.id,
      tool: action.tool,
      state,
      needs: action.needs,
      expiresAt: action.expiresAt,
      ...(action.declineReason === undefined ? {} : { declineReason: action.declineReason }),
    };
  }

  /**
   * The open actions `session` requested or may approve, oldest first. Each is re-authorized, so a
   * teacher dropped from a class stops seeing its queue on the next call.
   */
  async pendingFor(session: DecisionSession): Promise<PendingToolAction[]> {
    const approvals = this.#queue();
    const correlationId = crypto.randomUUID();
    const visible: PendingToolAction[] = [];
    for (const action of await approvals.store.list()) {
      if (action.state !== "pending" || this.#isExpired(action)) continue;
      if (isRequester(session, action)) {
        visible.push(action);
        continue;
      }
      const resolved = await this.#resolveQueued(action);
      if (resolved !== undefined && (await this.#mayDecide(session, action, resolved.target, correlationId))) visible.push(action);
    }
    return visible;
  }

  /** Marks every pending action past its expiry as expired. Returns how many it expired. */
  async expireDue(): Promise<number> {
    const approvals = this.#queue();
    let expired = 0;
    for (const action of await approvals.store.list()) {
      if (action.state === "pending" && this.#isExpired(action) && (await this.#expire(action))) expired += 1;
    }
    return expired;
  }

  #queue(): Required<ToolApprovalOptions> {
    if (this.#approvals === undefined) throw new Error("this runner has no approval queue");
    return this.#approvals;
  }

  async #enqueue(context: SchoolToolContext, tool: SchoolTool, input: unknown, needs: ToolApprovalNeed, target: ToolTarget): Promise<SchoolToolOutcome> {
    const approvals = this.#queue();
    const now = approvals.now();
    const call = { subject: context.principal, channel: context.channel, tool: tool.name, input: input as PendingToolAction["input"] };
    const idempotencyKey = await toolCallKey(call);
    const pinned = pin(target);
    const operationCommitment = await toolOperationCommitment({
      tool: tool.name,
      action: tool.action,
      subject: context.principal,
      channel: context.channel,
      target: pinned,
      input: call.input,
    });
    const candidate: PendingToolAction = {
      ...call,
      id: ToolApprovalId.parse(`apr_${crypto.randomUUID()}`),
      correlationId: context.correlationId,
      needs,
      idempotencyKey,
      target: pinned,
      digest: await toolActionDigest({ idempotencyKey, target: pinned }),
      operationCommitment,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + approvals.ttlMs).toISOString(),
      state: "pending",
    };
    let stored = await approvals.store.insertUnlessOpen(candidate);
    // An identical call still open but past its expiry is expired, so this one queues afresh.
    if (stored.id !== candidate.id && stored.state === "pending" && this.#isExpired(stored)) {
      await this.#expire(stored);
      stored = await approvals.store.insertUnlessOpen(candidate);
    }
    return {
      status: "approval-required",
      correlationId: context.correlationId,
      approvalId: stored.id,
      needs: stored.needs,
      ...(stored.target === undefined ? {} : { target: stored.target }),
      ...(stored.digest === undefined ? {} : { digest: stored.digest }),
      ...(stored.operationCommitment === undefined ? {} : { operationCommitment: stored.operationCommitment }),
    };
  }

  /**
   * Finds a pending action and everything needed to decide it, or the outcome to answer instead.
   * Someone who neither requested nor decided an action learns nothing about it: `not-found`, as
   * for an ID that was never issued.
   */
  async #openForDecision(session: DecisionSession, approvalId: unknown, correlationId: string): Promise<
    | { outcome: ToolDecisionOutcome }
    | { action: PendingToolAction; tool: SchoolTool; input: unknown; target: ToolTarget }
  > {
    const approvals = this.#queue();
    const notFound = { outcome: failure("not-found", "There is no such request.", correlationId) as ToolDecisionOutcome };
    const id = ToolApprovalId.safeParse(approvalId);
    if (!id.success) return notFound;
    const action = await approvals.store.get(id.data);
    if (action === undefined) return notFound;
    if (action.state !== "pending") {
      return isRequester(session, action) || action.decidedBy === session.principal.principalId
        ? { outcome: await this.#settled(action.id, correlationId) }
        : notFound;
    }
    if (this.#isExpired(action)) {
      await this.#expire(action);
      return isRequester(session, action) ? { outcome: failure("conflict", "This request has expired.", correlationId) } : notFound;
    }

    const resolved = await this.#resolveQueued(action);
    if (resolved === undefined) {
      // The tool, its schema or the resource has gone since the call was queued: it cannot run.
      await this.#declineAutomatically(action, "The request can no longer be carried out.");
      return isRequester(session, action) ? { outcome: failure("conflict", "The request can no longer be carried out.", correlationId) } : notFound;
    }
    // It runs only against the record, and the version of it, that it was queued for and reviewed against.
    if (!(await pinHolds(action, resolved.target))) {
      await this.#declineAutomatically(action, "What the request would change has changed since it was made.");
      return isRequester(session, action)
        ? { outcome: failure("conflict", "What the request would change has changed since it was made.", correlationId) }
        : notFound;
    }
    // The requester's call, decided again now: a change they may no longer make is not applied.
    const requester: SchoolToolContext = { principal: action.subject, channel: action.channel, correlationId };
    const { decision } = await this.#engine.decide(requestFor(requester, resolved.tool.action, resolved.target), { correlationId });
    if (decision.effect === "deny") {
      await this.#declineAutomatically(action, "The change is no longer permitted.");
      return isRequester(session, action) ? { outcome: failure("forbidden", "The change is no longer permitted.", correlationId) } : notFound;
    }
    // A confirmation whose call the engine now holds for approval needs an approver after all.
    const current = decision.effect === "require-approval" ? { ...action, needs: "approval" as const } : action;
    return { action: current, ...resolved };
  }

  async #resolveQueued(action: PendingToolAction): Promise<{ tool: SchoolTool; input: unknown; target: ToolTarget } | undefined> {
    const tool = this.#tools.get(action.tool);
    if (tool === undefined) return undefined;
    const parsed = tool.inputSchema.safeParse(action.input);
    if (!parsed.success) return undefined;
    const context: SchoolToolContext = { principal: action.subject, channel: action.channel, correlationId: action.correlationId };
    const target = await tool.resource(parsed.data, context);
    return target === undefined ? undefined : { tool, input: parsed.data, target };
  }

  async #mayDecide(session: DecisionSession, action: PendingToolAction, target: ToolTarget, correlationId: string): Promise<boolean> {
    if (session.channel !== "http") return false;
    if (action.needs === "confirmation") return isRequester(session, action);
    const request: AuthorizationRequest = {
      subject: session.principal,
      action: "approve",
      resource: target.resource,
      context: { channel: session.channel, ...(target.termState === undefined ? {} : { termState: target.termState }) },
    };
    return (await this.#engine.decide(request, { correlationId })).decision.effect === "allow";
  }

  #deciderRefusal(session: DecisionSession, action: PendingToolAction, correlationId: string): ToolDecisionOutcome {
    if (!isRequester(session, action)) return failure("not-found", "There is no such request.", correlationId);
    if (session.channel !== "http") return failure("forbidden", "Only a person can decide this request.", correlationId);
    return failure("forbidden", "Someone with authority over this resource must approve it.", correlationId);
  }

  /** Answers for an action that is no longer pending. */
  async #settled(id: ToolApprovalId, correlationId: string): Promise<ToolDecisionOutcome> {
    const action = await this.#queue().store.get(id);
    if (action === undefined) return failure("not-found", "There is no such request.", correlationId);
    switch (action.state) {
      case "applied":
        return { status: "already-applied", approvalId: id, correlationId };
      case "declined":
        return failure("conflict", "This request was declined.", correlationId);
      case "expired":
        return failure("conflict", "This request has expired.", correlationId);
      case "claimed":
        return failure("conflict", "This request is being applied.", correlationId);
      case "pending":
        return failure("conflict", "This request changed while it was being decided. Try again.", correlationId);
    }
  }

  #isExpired(action: PendingToolAction): boolean {
    return this.#queue().now().getTime() >= Date.parse(action.expiresAt);
  }

  async #expire(action: PendingToolAction): Promise<boolean> {
    const expired: PendingToolAction = { ...action, state: "expired", decidedAt: this.#queue().now().toISOString() };
    return await this.#queue().store.transition(action.id, "pending", expired);
  }

  /** The tool's recheck's refusal, if it refuses. */
  async #recheckRefusal(tool: SchoolTool, input: unknown, context: SchoolToolContext): Promise<EducateOsError | undefined> {
    try {
      await tool.recheck?.(input, context);
      return undefined;
    } catch (error) {
      if (error instanceof EducateOsError) return error;
      throw error;
    }
  }

  async #declineAutomatically(action: PendingToolAction, reason: string): Promise<void> {
    const declined: PendingToolAction = { ...action, state: "declined", decidedAt: this.#queue().now().toISOString(), declineReason: reason };
    await this.#queue().store.transition(action.id, "pending", declined);
  }

  async #refusal(context: SchoolToolContext, action: Action, target: ToolTarget): Promise<SchoolToolOutcome> {
    if (READ_LIKE.has(action) || !(await this.#mayRead(context, target))) {
      return failure("not-found", "The requested resource was not found.", context.correlationId);
    }
    return failure("forbidden", `You may not ${action} this ${target.resource.kind}.`, context.correlationId);
  }

  /** Records a mandate refusal under a concrete rule ID, then answers `forbidden` naming the code. */
  async #mandateRefusal(context: SchoolToolContext, action: Action, target: ToolTarget, code: string): Promise<SchoolToolOutcome> {
    await this.#audit?.record({
      correlationId: context.correlationId,
      decidedAt: new Date().toISOString(),
      principalId: context.principal.principalId,
      districtId: context.principal.districtId,
      action,
      resourceKind: target.resource.kind,
      ...(target.resource.id === undefined ? {} : { resourceId: target.resource.id }),
      channel: context.channel,
      effect: "deny",
      reason: "no-matching-grant",
      ruleId: `attest-mandate.${code.replaceAll("_", "-")}`,
      ...(context.principal.delegationId === undefined ? {} : { delegationId: context.principal.delegationId }),
    });
    return failure("forbidden", `The Attest agent mandate does not permit this call (${code}).`, context.correlationId);
  }

  async #mayRead(context: SchoolToolContext, target: ToolTarget): Promise<boolean> {
    const { decision } = await this.#engine.decide(requestFor(context, "read", target), { correlationId: context.correlationId });
    return decision.effect === "allow";
  }
}

/** The target a queued call pins: its resource and version, as JSON would store them. */
function pin(target: ToolTarget): PinnedToolTarget {
  return JSON.parse(JSON.stringify({ resource: target.resource, ...(target.version === undefined ? {} : { version: target.version }) })) as PinnedToolTarget;
}

/**
 * Whether a queued action still names what it was queued for: its stored call still has its key,
 * and that key with the target as it resolves now gives the stored digest. An action queued
 * before pinning has neither target nor digest, and holds.
 */
async function pinHolds(action: PendingToolAction, target: ToolTarget): Promise<boolean> {
  if (action.target === undefined && action.digest === undefined) return true;
  if (action.target === undefined || action.digest === undefined) return false;
  const key = await toolCallKey(action);
  return key === action.idempotencyKey && (await toolActionDigest({ idempotencyKey: key, target: pin(target) })) === action.digest;
}

function requestFor(context: SchoolToolContext, action: Action, target: ToolTarget): AuthorizationRequest {
  return {
    subject: context.principal,
    action,
    resource: target.resource,
    context: {
      channel: context.channel,
      ...(target.termState === undefined ? {} : { termState: target.termState }),
    },
  };
}

function isRequester(session: DecisionSession, action: PendingToolAction): boolean {
  return session.principal.principalId === action.subject.principalId && session.principal.districtId === action.subject.districtId;
}

function failure(code: EducateOsErrorBody["code"], message: string, correlationId: string): { status: "error"; error: EducateOsErrorBody } {
  return { status: "error", error: { code, message, correlationId } };
}

/** Names each invalid field and why, without echoing any submitted value. */
function describeIssues(error: z.ZodError): string {
  const issues = error.issues.map((issue) =>
    issue.code === "unrecognized_keys"
      ? `unknown field(s) ${issue.keys.join(", ")}`
      : `${issue.path.join(".") || "(arguments)"}: ${issue.code}`
  );
  return `The tool arguments are invalid: ${issues.join("; ")}`.slice(0, 1000);
}
