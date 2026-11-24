// What the guard decides around one model call (ADR-0007): reserve generative funds, moderate the
// call's new messages with Hall Monitor out of the protected safety pool, apply Hall Monitor's
// decision, screen the model's response before release when the profile requires it, and settle
// the call's spend once it has ended.
//
// Privacy: message and response text goes to Hall Monitor and nowhere else. It is never logged or stored; logs
// carry identifiers, decisions and machine reason codes only.

import type {
  AiCallDecision,
  AiCallDescriptor,
  AiCallMessagePart,
  AiCallModelOutput,
  AiCallOutcome,
  AiCallOutputDecision,
  AiCallWithheldToolResult,
} from "@gadgets/workshop-shared/ai-call-guard";
import { createLogger, type Logger } from "@gadgets/observability/logger";
import { HallMonitorError } from "@gmacko/hall-monitor-client";
import {
  MAX_TEXT_LENGTH,
  SCHEMA_VERSION,
  type CostReceipt,
  type Decision,
  type EvaluationKind,
  type EvaluationRequest,
  type EvaluationResult,
} from "@gmacko/hall-monitor-contracts";
import { denialErrorCode, type AiDenialReason, type ModelRef } from "@educateos/ai-governance";
import { guardMessages, TOOL_RESULT_INJECTION_NOTICE, TOOL_RESULT_WITHHELD_NOTICE, type GuardConfig, type GuardMessages } from "./config.ts";
import { gadgetGradeBand, studentProfileKey, type GuardContext, type GuardContextResolver } from "./context.ts";
import { receiptAttempts, type GuardHallMonitorClient } from "./hall-monitor.ts";
import { sourceEligibility } from "./source-governance.ts";
import type { DistrictAiLedger, RefusalRecord } from "./ledger-object.ts";
import type { GatewayLogSource } from "./gateway-logs.ts";
import { estimateMaxUsdNano, priceSettlement, rateFor, tokenUsageOf } from "./pricing.ts";

type GuardLogFields = {
  callId: string;
  callSite: string;
  checkId: string;
  audience: string;
  profileId: string;
  gradeBand: string;
  decision: string;
  reason: string;
  reasonCodes: string[];
  evaluationId: string;
  hallMonitorCode: string;
  hallMonitorStatus: number;
  status: string;
  outcome: string;
  degraded: string;
  gatewayLookup: string;
  contentSource: string;
};

const logger = createLogger<GuardLogFields>({ component: "educateos.ai-guard" });

/** What the guard needs to decide: its configuration, the district ledger, and its two ports. */
export interface GuardDependencies {
  /** The deployment's configuration. */
  config: GuardConfig;
  /** The district ledger. */
  ledger: DurableObjectStub<DistrictAiLedger>;
  /** Maps a call's initiator to a principal and their moderation profile. */
  resolver: GuardContextResolver;
  /** Hall Monitor, or `null` when none is configured (moderation is then unavailable). */
  hallMonitor: GuardHallMonitorClient | null;
  /** The AI Gateway's logs, when the deployment can read them; settlements then use their costs. */
  gatewayLogs?: GatewayLogSource | null;
  /**
   * Counts a refusal on the ledger, for the administrator's usage report. Fire-and-forget: the
   * guard never waits on it, and anything it throws is swallowed, so recording can neither delay
   * nor change a decision. `EducateOsAiCallGuard` hands it to `waitUntil`.
   */
  recordRefusal?: (refusal: RefusalRecord) => void;
}

/** Hall Monitor decisions the guard stops a call for, most protective first. */
const STOPPING: readonly Decision[] = ["support", "block", "hold"];

const deny = (reason: string, message: string): AiCallDecision => ({ action: "deny", reason, message });
const withhold = (reason: string, message: string): AiCallOutputDecision => ({ action: "withhold", reason, message });
const RELEASE: AiCallOutputDecision = { action: "release" };

// Trusted guidance for a request containing a screened tool result, including a replay.
const EDUCATOR_HANDOFF = "District screening withheld material in this task. Leave that material for human review at its source. " +
  "Never ask anyone to share the held material with you, in whole or in part, by any route. This includes offers in your final sentence or for a later conversation. " +
  "Outside the held items, read each distinct submitted revision the teacher requested once, in its own screened tool result. " +
  "When another attempt is in scope, screen its distinct revision independently, even for the same student and assignment. " +
  "Only label a result withheld when screening actually withheld it. Report an unchecked attempt as unchecked. For each held result, report the hold and verified record details.";

/** The text Hall Monitor evaluates for one message or response, in chunks it accepts. Attachments are skipped. */
function textChunks(parts: AiCallMessagePart[]): string[] {
  const text = parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
  const chunks: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + MAX_TEXT_LENGTH, text.length);
    // Never split a surrogate pair across two evaluations.
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    if (text.slice(start, end).trim().length > 0) chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

/** Who a call is moderated as, for its log entries: the audience, profile and grade band labels. */
function contextFields(context: GuardContext): Partial<GuardLogFields> {
  return {
    audience: context.audience,
    profileId: context.profile.hallMonitorProfileId,
    ...(context.gradeBand === undefined ? {} : { gradeBand: context.gradeBand }),
  };
}

function machineReason(prefix: string, reason: AiDenialReason): string {
  return `${prefix}_${reason.replaceAll("-", "_")}`;
}

/** The price book shared by every attempt of a receipt, if they share one. */
function receiptPriceBook(receipt: CostReceipt): { priceBookId?: string } {
  const books = new Set(receipt.attempts.map((attempt) => attempt.priceBookId));
  const [book] = books;
  return books.size === 1 && book !== undefined ? { priceBookId: book } : {};
}

/**
 * One chunk of text Hall Monitor evaluates. `toolResult` marks a chunk of a tool's result (a
 * document or submission the assistant read) rather than of what the person typed, and names that
 * message's `AiCallMessage.id`.
 */
type Check = { checkId: string; text: string; toolResult?: { messageId: string } };

/** Whether a stopping result found a possible prompt injection. */
const promptInjection = (result: EvaluationResult) =>
  result.findings.some((finding) => finding.category === "prompt-injection" && (STOPPING as readonly string[]).includes(finding.severity));

/** The verdict of moderating a call's new input or its response. */
type Moderation =
  /**
   * It may proceed; `coach` when the model should coach rather than answer, and `withheld` the tool
   * results the model must read only as a notice.
   */
  | { kind: "proceed"; coach: boolean; withheld?: AiCallWithheldToolResult[] }
  | { kind: "deny"; reason: string; message: string };

/**
 * The guard's decisions, independent of how it is reached. `EducateOsAiCallGuard` builds one per
 * call from its environment; tests build one directly.
 */
export class AiCallGuardService {
  readonly #config: GuardConfig;
  readonly #ledger: DurableObjectStub<DistrictAiLedger>;
  readonly #resolver: GuardContextResolver;
  readonly #hallMonitor: GuardHallMonitorClient | null;
  readonly #gatewayLogs: GatewayLogSource | null;
  readonly #recordRefusal: ((refusal: RefusalRecord) => void) | undefined;
  /** The user-facing messages for each audience; a call refused before it has one gets the student's. */
  readonly #messages: Record<GuardContext["audience"], GuardMessages>;

  constructor(dependencies: GuardDependencies) {
    this.#config = dependencies.config;
    this.#ledger = dependencies.ledger;
    this.#resolver = dependencies.resolver;
    this.#hallMonitor = dependencies.hallMonitor;
    this.#gatewayLogs = dependencies.gatewayLogs ?? null;
    this.#recordRefusal = dependencies.recordRefusal;
    this.#messages = { student: guardMessages(dependencies.config, "student"), educator: guardMessages(dependencies.config, "educator") };
  }

  /**
   * Admits or refuses one model call. It holds the call's maximum cost from the principal's
   * generative funding (keyed by `callId`), then has Hall Monitor evaluate each new message's text,
   * each evaluation held from and settled to the safety pool. A refused call has its generative
   * hold released; moderation spend is kept, since it was spent.
   *
   * - `allow` and `coach` proceed. A `coach`, or under a `contextual` or `scaffolded` profile an
   *   `academic_integrity.*` reason code, adds the configured coaching instructions to a
   *   language-model call, for that request only.
   * - `hold` and `block` deny with a neutral message; `support` denies with a supportive one that
   *   points to a person, never a reprimand. Messages are worded for the call's audience (see
   *   `guardMessages`). When the stopped text is a tool's result (a document the assistant read)
   *   rather than what the person typed, the message says so, and an educator is told when Hall
   *   Monitor found a possible prompt injection in it. The call is denied all the same, except as
   *   below.
   * - An educator's language-model call whose only `hold` or `block` is in tool results proceeds,
   *   when the Workshop can withhold them (`withholdsToolResults`): each such tool result reaches
   *   the model only as a notice (`TOOL_RESULT_WITHHELD_NOTICE`, or `TOOL_RESULT_INJECTION_NOTICE`)
   *   telling it to carry on and have the teacher review that item, so an agent grading several
   *   submissions is not stopped by one. Every check still runs, so a `support` anywhere, or a hold
   *   in what the person typed, still denies. Students and gadgets keep the denial.
   * - A safety pool too low to fund a check denies the call: moderation is never skipped to save
   *   money, and the user is offered a way to keep working without AI.
   * - Hall Monitor unreachable: a student audience fails closed; an educator audience follows its
   *   profile's `failureMode`.
   * - A language-model call whose profile requires output moderation proceeds with `screenOutput`,
   *   so the Workshop holds the response for {@link screenModelOutput}.
   *
   * Every denial is counted on the ledger by its reason code and principal (see `recordRefusal`),
   * and so is each withheld tool result (`tool_result_injection` or `tool_result_withheld`), so an
   * administrator learns of it from the usage report, not only from what the model says.
   */
  async beforeModelCall(call: AiCallDescriptor): Promise<AiCallDecision> {
    const refused: { principalId?: string } = {};
    const decision = await this.#admit(call, refused);
    if (decision.action === "deny") this.#countRefusal(decision.reason, refused.principalId);
    else for (const { notice } of decision.withheldToolResults ?? []) {
      this.#countRefusal(notice === TOOL_RESULT_INJECTION_NOTICE ? "tool_result_injection" : "tool_result_withheld", refused.principalId);
    }
    return decision;
  }

  async #admit(call: AiCallDescriptor, refused: { principalId?: string }): Promise<AiCallDecision> {
    const log = logger.with({ callId: call.callId, callSite: call.callSite });
    if (call.initiator.type === "agent") {
      // An agent initiator names a model, not a person, so no principal can be billed or moderated.
      log.info("AI call refused: agent initiators are no principal", { event: "ai_guard.denied", reason: "agent_initiator" });
      return deny("agent_initiator", this.#messages.student.notAllowed);
    }
    let context: GuardContext | null;
    try {
      context = await this.#resolver.resolve(call);
    } catch (error) {
      log.error("AI call refused: the district directory could not say who the call is for", { event: "ai_guard.failed", reason: "context_unavailable", error: error instanceof Error ? error.name : "unknown" });
      return deny("context_unavailable", this.#messages.student.aiUnavailable);
    }
    if (context !== null && call.initiator.type === "gadget") context = this.#gadgetContext(context, call.audience);
    if (context === null) {
      log.info("AI call refused: initiator is no principal of this deployment", { event: "ai_guard.denied", reason: "unknown_principal" });
      return deny("unknown_principal", this.#messages.student.unknownPrincipal);
    }
    refused.principalId = context.principal.principalId;
    const contextLog = log.with(contextFields(context));
    try {
      sourceEligibility(this.#config, context, Math.floor(Date.now() / 1000));
    } catch {
      contextLog.info("AI call refused: source eligibility is unavailable", { event: "ai_guard.denied", reason: "source_eligibility_unavailable" });
      return deny("source_eligibility_unavailable", this.#messages[context.audience].aiUnavailable);
    }
    const model: ModelRef = { provider: call.model.provider, modelId: call.model.id };
    const rate = rateFor(this.#config, model);
    if (rate === undefined) {
      // Refused rather than guessed: a model with no configured rate cannot be held for, so any
      // spend on it would escape the budget.
      contextLog.warn("AI call refused: model has no configured rate", { event: "ai_guard.denied", reason: "model_unpriced" });
      return deny("model_unpriced", this.#messages[context.audience].notAllowed);
    }

    const reserved = await this.#ledger.reserve({
      requestId: call.callId,
      principal: context.principal,
      workspace: context.workspace,
      model,
      estimatedMaxUsdNano: estimateMaxUsdNano(rate, call.maxOutputTokens),
      fundingPurpose: "generative",
    });
    if (reserved.outcome === "denied") {
      const reason = machineReason("ledger", reserved.reason);
      contextLog.info("AI call refused by the ledger", { event: "ai_guard.denied", reason });
      const messages = this.#messages[context.audience];
      return deny(reason, denialErrorCode(reserved.reason) === "budget-exceeded" ? messages.budget : messages.notAllowed);
    }
    if (reserved.status !== "held") {
      contextLog.warn("AI call refused: its call ID was already settled", { event: "ai_guard.denied", reason: "request_already_completed" });
      return deny("request_already_completed", this.#messages[context.audience].notAllowed);
    }

    let moderation: Moderation;
    try {
      moderation = await this.#moderate(call, context, contextLog);
    } catch (error) {
      await this.#ledger.void(call.callId);
      contextLog.error("AI call refused: the guard failed while moderating", { event: "ai_guard.failed", reason: "guard_error", error: error instanceof Error ? error.name : "unknown" });
      return deny("guard_error", this.#messages[context.audience].aiUnavailable);
    }
    if (moderation.kind === "deny") {
      await this.#ledger.void(call.callId);
      contextLog.info("AI call refused by moderation", { event: "ai_guard.denied", reason: moderation.reason });
      return deny(moderation.reason, moderation.message);
    }
    const languageModel = call.kind === "language-model";
    const screenOutput = languageModel && context.profile.outputModeration === "required";
    const coach = languageModel && moderation.coach;
    const withheld = moderation.withheld ?? [];
    contextLog.debug("AI call admitted", { event: "ai_guard.admitted", ...(coach ? { decision: "coach" } : {}) });
    return {
      action: "proceed",
      ...(screenOutput ? { screenOutput } : {}),
      ...(coach ? { instructions: this.#config.coachingInstructions } : {}),
      ...(languageModel && context.audience === "educator" && call.withholdsToolResults
        ? { instructionsWhenToolResultsWithheld: EDUCATOR_HANDOFF } : {}),
      ...(withheld.length > 0 ? { withheldToolResults: withheld } : {}),
    };
  }

  /**
   * Screens the response of a call it admitted with `screenOutput`, before the Workshop shows any
   * of it. The call is found by its generative reservation, which names who it was for; each chunk
   * of the response is evaluated as `interaction.output` (check `j` is `<callId>.o.c<j>`), held from
   * and settled to the safety pool as input checks are.
   *
   * - `allow` and `coach` release the response.
   * - `hold` and `block` withhold it with a neutral message; `support` with the supportive one.
   * - Everything else withholds: an unknown or already settled call, a safety pool that cannot
   *   fund the check, or Hall Monitor unreachable, whatever the profile's `failureMode`, since the
   *   response was meant to be screened.
   *
   * Every withheld response is counted on the ledger as `output_<reason>`, by principal.
   */
  async screenModelOutput(callId: string, output: AiCallModelOutput): Promise<AiCallOutputDecision> {
    const refused: { principalId?: string } = {};
    const decision = await this.#screen(callId, output, refused);
    if (decision.action === "withhold") this.#countRefusal(`output_${decision.reason}`, refused.principalId);
    return decision;
  }

  async #screen(callId: string, output: AiCallModelOutput, refused: { principalId?: string }): Promise<AiCallOutputDecision> {
    const log = logger.with({ callId });
    const record = await this.#ledger.request(callId);
    const reservation = record?.reservation;
    if (reservation === undefined || reservation.fundingPurpose !== "generative" || record?.settlement !== undefined || record?.voided !== undefined) {
      log.warn("AI response withheld: its call is not one awaiting release", { event: "ai_guard.output.withheld", reason: "unknown_call" });
      return withhold("unknown_call", this.#messages.student.notAllowed);
    }
    refused.principalId = reservation.principalId;
    let context = await this.#resolver.resolveAdmitted({ principalId: reservation.principalId, districtId: reservation.districtId }, reservation.workspace);
    if (context !== null && output.initiator?.type === "gadget") context = this.#gadgetContext(context, output.audience);
    if (context === null) {
      log.warn("AI response withheld: its principal is no longer served", { event: "ai_guard.output.withheld", reason: "unknown_principal" });
      return withhold("unknown_principal", this.#messages.student.notAllowed);
    }
    const contextLog = log.with(contextFields(context));
    const checks = textChunks(output.parts).map((text, c) => ({ checkId: `${callId}.o.c${c}`, text }));
    let moderation: Moderation;
    try {
      moderation = await this.#evaluate(callId, context, checks, "interaction.output", contextLog);
    } catch (error) {
      contextLog.error("AI response withheld: the guard failed while screening it", { event: "ai_guard.failed", reason: "guard_error", error: error instanceof Error ? error.name : "unknown" });
      return withhold("guard_error", this.#messages[context.audience].aiUnavailable);
    }
    if (moderation.kind === "deny") {
      contextLog.info("AI response withheld by moderation", { event: "ai_guard.output.withheld", reason: moderation.reason });
      return withhold(moderation.reason, moderation.message);
    }
    contextLog.debug("AI response released", { event: "ai_guard.output.released" });
    return RELEASE;
  }

  /**
   * Settles an admitted call's generative hold, exactly once per `callId`. A call that ended
   * with explicit zero usage and no gateway log (failed or aborted) is released instead.
   * Missing or invalid counters retain a liability; a gateway log may still report a bill.
   * The Workshop reports tokens but no cost, so the cost is the AI Gateway log's when the guard can
   * read one (`provider_reported`), else priced from the rate table merged with the shared price
   * book (`estimated`; see `priceSettlement`). Usage that is missing, or a model nothing prices, is
   * settled as `unknown`, which the ledger carries as a liability at the hold until reconciliation,
   * never as $0.
   */
  async afterModelCall(outcome: AiCallOutcome): Promise<void> {
    const log = logger.with({ callId: outcome.callId, status: outcome.status });
    const record = await this.#ledger.request(outcome.callId);
    if (record === null) {
      log.warn("AI call outcome has no reservation", { event: "ai_guard.settle.unknown_call" });
      return;
    }
    if (record.settlement !== undefined || record.voided !== undefined) {
      log.debug("AI call outcome already recorded", { event: "ai_guard.settle.duplicate" });
      return;
    }

    const usage = outcome.usage === undefined ? undefined : tokenUsageOf(outcome.usage);
    const billed = usage !== undefined && usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens > 0;
    // Missing/invalid usage is not evidence of a free failure. Even explicit zero counters
    // may be placeholders when a gateway log exists; consult its bill before releasing funds.
    if (outcome.status !== "completed" && usage !== undefined && !billed && outcome.aiGatewayLogId === undefined) {
      const result = await this.#ledger.void(outcome.callId);
      log.info("AI call released", { event: "ai_guard.voided", outcome: result.outcome });
      return;
    }

    const gatewayLogId = outcome.aiGatewayLogId !== undefined && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(outcome.aiGatewayLogId)
      ? { gatewayLogId: outcome.aiGatewayLogId }
      : {};
    const priced = await priceSettlement(this.#config, this.#gatewayLogs, {
      model: record.reservation.model,
      usage,
      at: record.reservation.reservedAt,
      ...gatewayLogId,
    });
    // A failed stream's zero counters must not turn a pending/unreachable bill into a $0
    // estimate. Keep the log ID so reconciliation can replace the liability later.
    const unknownFailure = outcome.status !== "completed" && !billed && priced.attempt.state !== "provider_reported";
    const attempt = unknownFailure ? { attemptIndex: 0, state: "unknown" as const, ...gatewayLogId } : priced.attempt;
    const result = await this.#ledger.settle(outcome.callId, { attempts: [attempt], ...(unknownFailure || priced.priceBookId === undefined ? {} : { priceBookId: priced.priceBookId }) });
    const log2 = log.with({ outcome: result.outcome });
    if (result.outcome === "settled" || result.outcome === "already-voided") {
      log2.info("AI call settled", { event: "ai_guard.settled", reason: attempt.state, gatewayLookup: priced.gateway });
    } else {
      log2.warn("AI call settlement refused by the ledger", { event: "ai_guard.settle.refused" });
    }
  }

  // Counts a refusal without waiting on it or letting it fail the decision already made.
  #countRefusal(reason: string, principalId: string | undefined): void {
    if (this.#recordRefusal === undefined) return;
    try {
      this.#recordRefusal(principalId === undefined ? { reason } : { reason, principalId });
    } catch (error) {
      logger.warn("a refusal could not be counted", { event: "ai_guard.refusal.unrecorded", reason, error: error instanceof Error ? error.name : "unknown" });
    }
  }

  /**
   * The context a gadget's own model call is moderated under (SCHO-307, SCHO-325). Its initiator is
   * the binding's owner, who pays for it, but whoever the gadget is shown to may be typing: a
   * student using a teacher's shared gadget, say. The Workshop cannot tell, so the call is
   * moderated as a student's, failing closed, at the band {@link gadgetGradeBand} picks: the
   * youngest (K-2) unless the gadget's model binding declares an older one, and never older than
   * the owner's own band. The band's profile is used, else `student-k5`'s; a configuration with
   * neither keeps a student owner's own profile, and refuses anyone else's call.
   */
  #gadgetContext(context: GuardContext, declared: string | undefined): GuardContext | null {
    const gradeBand = gadgetGradeBand(declared, context);
    const { profiles } = this.#config;
    const profile = profiles[studentProfileKey(gradeBand)] ?? profiles["student-k5"] ?? (context.audience === "student" ? context.profile : undefined);
    if (profile === undefined) return null;
    return { ...context, audience: "student", gradeBand, profile };
  }

  async #moderate(call: AiCallDescriptor, context: GuardContext, log: Logger<GuardLogFields>): Promise<Moderation> {
    // Hall Monitor screens text only, so an image a student sends would reach the model unread.
    if (context.audience === "student" && call.newMessages.some((message) => message.parts.some((part) => part.type === "image"))) {
      return { kind: "deny", reason: "image_unscreened", message: this.#messages[context.audience].imageUnscreened };
    }
    if (!context.profile.moderateInput && this.#config.moderation.governance === undefined) return { kind: "proceed", coach: false };
    const checks = call.newMessages.flatMap((message, m) =>
      textChunks(message.parts).map((text, c): Check => ({
        checkId: `${call.callId}.m${m}.c${c}`,
        text,
        ...(message.role === "toolResult" ? { toolResult: { messageId: message.id } } : {}),
      })));
    // Only an educator reviews what was withheld; a student is never shown why the turn stopped.
    const withholdToolResults = context.audience === "educator" && call.kind === "language-model" && call.withholdsToolResults === true;
    return this.#evaluate(call.callId, context, checks, "interaction.input", log, withholdToolResults);
  }

  // Has Hall Monitor evaluate each check in order, funding each from the safety pool, and stops at
  // the first that may not proceed. With `withholdToolResults`, a `hold` or `block` of a tool result
  // instead withholds that message and moves on. Input follows the profile when Hall Monitor is
  // unavailable; output, which was meant to be screened, always fails closed.
  async #evaluate(
    callId: string,
    context: GuardContext,
    checks: Check[],
    kind: Extract<EvaluationKind, "interaction.input" | "interaction.output">,
    log: Logger<GuardLogFields>,
    withholdToolResults = false,
  ): Promise<Moderation> {
    if (checks.length === 0) return { kind: "proceed", coach: false };
    const output = kind === "interaction.output";
    if (this.#hallMonitor === null) return this.#unavailable(context, log, undefined, output);

    let coached = false;
    /** Each withheld tool result's message id, and whether any of its holds found a prompt injection. */
    const withheld = new Map<string, boolean>();
    const proceed = (coach: boolean): Moderation => withheld.size === 0 ? { kind: "proceed", coach } : {
      kind: "proceed",
      coach,
      withheld: [...withheld].map(([id, injection]) => ({ id, notice: injection ? TOOL_RESULT_INJECTION_NOTICE : TOOL_RESULT_WITHHELD_NOTICE })),
    };
    const messages = this.#messages[context.audience];
    for (const { checkId, text, toolResult } of checks) {
      const checkLog = log.with({ checkId });
      try {
        sourceEligibility(this.#config, context, Math.floor(Date.now() / 1000));
      } catch {
        checkLog.info("moderation refused: source eligibility is unavailable", { event: "ai_guard.denied", reason: "source_eligibility_unavailable" });
        return { kind: "deny", reason: "source_eligibility_unavailable", message: messages.aiUnavailable };
      }
      const held = await this.#ledger.reserve({
        requestId: checkId,
        principal: context.principal,
        workspace: context.workspace,
        model: this.#config.moderation.model,
        estimatedMaxUsdNano: this.#config.moderation.maxUsdNanoPerCheck,
        fundingPurpose: "safety",
      });
      if (held.outcome === "denied") {
        // Moderation is never skipped to save money: with no safety funding, generative AI stops.
        const reason = held.reason === "safety-budget-exhausted" ? "safety_budget_exhausted" : machineReason("safety", held.reason);
        checkLog.warn("moderation cannot be funded; generative AI is off", { event: "ai_guard.safety.unfunded", reason });
        return { kind: "deny", reason, message: messages.aiUnavailable };
      }

      let result: EvaluationResult;
      try {
        result = await this.#hallMonitor.evaluate(this.#evaluationRequest(callId, context, checkId, text, kind), { sourceContext: context });
      } catch (error) {
        // The call may have reached Hall Monitor and been billed, so its cost is unknown, not $0.
        await this.#ledger.settle(checkId, { attempts: [{ attemptIndex: 0, state: "unknown" }] });
        const unavailable = this.#unavailable(context, checkLog, error, output);
        // An educator's call may proceed unmoderated past an outage, but never with what was held.
        return unavailable.kind === "proceed" ? proceed(unavailable.coach || coached) : unavailable;
      }
      if (result.receipt === null) {
        await this.#ledger.void(checkId);
      } else {
        await this.#ledger.settle(checkId, { attempts: receiptAttempts(result.receipt), ...receiptPriceBook(result.receipt) });
      }

      const fields = {
        ...(toolResult === undefined ? {} : { contentSource: "tool_result" }),
        decision: result.decision,
        reasonCodes: result.reasonCodes,
        evaluationId: result.evaluationId,
        ...(result.degraded === undefined ? {} : { degraded: result.degraded.reason }),
      };
      if (STOPPING.includes(result.decision)) {
        // A support may show someone needs help, so it still stops the turn and says so.
        if (withholdToolResults && toolResult !== undefined && result.decision !== "support") {
          const injection = promptInjection(result);
          withheld.set(toolResult.messageId, withheld.get(toolResult.messageId) === true || injection);
          checkLog.info("moderation withheld a tool result; the AI call continues without it", { event: "ai_guard.tool_result.withheld", ...fields });
          continue;
        }
        checkLog.info("moderation stopped an AI call", { event: "ai_guard.moderation.stopped", ...fields });
        if (result.decision === "support") {
          return { kind: "deny", reason: "moderation_support", message: toolResult !== undefined ? messages.toolResultSupport : messages.support };
        }
        // A tool's result is not what the person typed: say so, so an educator reviews the document
        // the assistant read rather than rephrasing a message that was never the problem.
        const message = output
          ? messages.outputWithheld
          : toolResult === undefined ? messages.blocked : promptInjection(result) ? messages.toolResultInjection : messages.toolResultWithheld;
        return { kind: "deny", reason: `moderation_${result.decision}`, message };
      }
      if (this.#config.moderation.governance !== undefined && result.degraded !== undefined) {
        checkLog.info("moderation refused a degraded governed result", { event: "ai_guard.denied", reason: "moderation_unavailable", ...fields });
        return { kind: "deny", reason: "moderation_unavailable", message: output ? messages.outputWithheld : messages.aiUnavailable };
      }
      const integrity = context.profile.answerAssistance !== "direct" && result.reasonCodes.some((code) => code.startsWith("academic_integrity."));
      if (result.decision === "coach" || integrity) {
        coached = true;
        checkLog.info("moderation coached an AI call; it proceeds", { event: "ai_guard.moderation.coach", ...fields });
      }
    }
    log.debug("moderation allowed an AI call", { event: "ai_guard.moderation.allowed", decision: coached ? "coach" : "allow" });
    return proceed(coached);
  }

  #evaluationRequest(callId: string, context: GuardContext, checkId: string, text: string, kind: EvaluationKind): EvaluationRequest {
    const { moderation } = this.#config;
    return {
      schemaVersion: SCHEMA_VERSION,
      requestId: checkId,
      // Unique per check, so a retried evaluation replays rather than re-bills.
      idempotencyKey: checkId,
      source: { product: "educateos", tenantId: moderation.tenantId, surface: moderation.surface },
      policy: { profileId: context.profile.hallMonitorProfileId, revision: context.profile.revision },
      context: {
        audience: context.audience,
        ...(context.gradeBand === undefined ? {} : { gradeBand: context.gradeBand }),
        costCenterId: moderation.costCenterId,
        parentRequestId: callId,
      },
      evaluationKind: kind,
      content: { type: "text", text },
    };
  }

  // Hall Monitor could not answer. Output and a student audience fail closed; otherwise an
  // educator's profile decides.
  #unavailable(context: GuardContext, log: Logger<GuardLogFields>, error: unknown, output: boolean): Moderation {
    const fields = error instanceof HallMonitorError
      ? { hallMonitorCode: error.code, ...(error.status === undefined ? {} : { hallMonitorStatus: error.status }) }
      : {};
    // Only service outages may use the educator fallback. Authentication, policy and wire
    // faults cannot bypass moderation; governed transfers always fail closed.
    const outage = error === undefined || (error instanceof HallMonitorError && (error.code === "unavailable" || error.code === "rate_limited"));
    if (this.#config.moderation.governance === undefined && !output && outage && context.audience === "educator" && context.profile.failureMode === "proceed") {
      log.warn("Hall Monitor unavailable; educator profile proceeds unmoderated", { event: "ai_guard.moderation.unavailable", reason: "moderation_unavailable_proceed", ...fields });
      return { kind: "proceed", coach: false };
    }
    log.warn("Hall Monitor unavailable; failing closed", { event: "ai_guard.moderation.unavailable", reason: "moderation_unavailable", ...fields });
    return { kind: "deny", reason: "moderation_unavailable", message: this.#messages[context.audience].aiUnavailable };
  }
}
