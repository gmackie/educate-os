// The kernel side of the optional AI call guard (`AI_CALL_GUARD`, see
// @gadgets/workshop-shared/ai-call-guard): every model call goes through admit() before it is
// sent and settle() after it ends. getModel() and getDecisionModel() apply the two wrappers below
// to everything they return, so this file is the one place to audit. With no guard bound, both
// wrappers return what they were given.

import type {
  AssistantMessage, AssistantMessageEvent, ClassifierContext, ClassifierResult, Context,
  Message, Usage,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type {
  AiCallDecision, AiCallDescriptor, AiCallGuard, AiCallMessage, AiCallMessagePart, AiCallOutcome,
  AiCallOutputDecision, AiCallSite, AiCallTextPart,
} from "@gadgets/workshop-shared/ai-call-guard";
import { MAX_AI_CALL_INSTRUCTIONS_LENGTH } from "@gadgets/workshop-shared/ai-call-guard";
import { createLogger } from "@gadgets/observability/logger";
import { AI_CALL_DENIED, AiCallDeniedError, zeroUsage } from "./ai-invoke.js";
import type { ModelHandle } from "./ai-models.js";

type GuardLogFields = { callId?: string; callSite?: string; reason?: string };
const logger = createLogger<GuardLogFields>({ component: "workshop.ai-call-guard" });

/** The guard methods the kernel calls. A guard written before output screening lacks the last. */
export type AiCallGuardClient = Pick<AiCallGuard, "beforeModelCall" | "afterModelCall">
    & Partial<Pick<AiCallGuard, "screenModelOutput">>;

/** What every call through one handle has in common: everything but the call and its messages. */
export type AiCallScope = Omit<AiCallDescriptor,
    "callId" | "logicalRequestId" | "kind" | "maxOutputTokens" | "newMessages">;

// The ids of the messages each scope (a call site in one chat, or in one workspace outside a chat)
// has already passed to the guard in a call it let proceed, oldest first, each with the notice the
// model reads in its place when the guard withheld it (a tool result), else undefined. Held for the
// isolate's lifetime and bounded, so it only ever forgets: a forgotten message is passed again,
// which the guard's at-least-once contract allows, while an unseen one is never skipped. A notice
// is forgotten only with its message, so a withheld message is never sent unread by the guard. Keyed
// by content rather than position, because replay and compaction rebuild each turn's transcript.
const MAX_SCOPES = 256;
const MAX_MESSAGES_PER_SCOPE = 4096;
type PassedMessages = Map<string, string | undefined>;
const passedByScope = new Map<string, PassedMessages>();

// The steps of a chat's agent turns replay one transcript whatever started each turn, so they share
// one record: a turn with a new label passes only what is new, not the whole history again.
const AGENT_TURN_SITES = new Set<AiCallSite>([
  "chat.message", "chat.external", "chat.steer", "agent.callback", "agent.spawn", "chat.agent",
  "chat.compaction",
]);

function passedMessages(scope: AiCallScope): PassedMessages {
  if (scope.gadgetId === undefined) return new Map();
  let site = AGENT_TURN_SITES.has(scope.callSite) ? "agent-turn" : scope.callSite;
  // A message a guard let through for one audience has not been shown to it for another.
  let key = `${site}:${scope.gadgetId}:${scope.chatId ?? ""}:${scope.audience ?? ""}`;
  let passed = passedByScope.get(key) ?? new Map();
  // Most recently used last, so the oldest scope is the first evicted.
  passedByScope.delete(key);
  passedByScope.set(key, passed);
  if (passedByScope.size > MAX_SCOPES) {
    passedByScope.delete(passedByScope.keys().next().value!);
  }
  return passed;
}

function remember(passed: PassedMessages, ids: string[], notices: Map<string, string>) {
  for (let id of ids) {
    passed.set(id, notices.get(id));
    if (passed.size > MAX_MESSAGES_PER_SCOPE) passed.delete(passed.keys().next().value!);
  }
}

async function sha256(text: string): Promise<string> {
  let digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return new Uint8Array(digest).toHex();
}

async function describeMessage(
    role: AiCallMessage["role"], content: Message["content"],
    toolName?: string): Promise<AiCallMessage> {
  let parts: AiCallMessagePart[] = [];
  let blocks = typeof content === "string" ? [{ type: "text" as const, text: content }] : content;
  for (let part of blocks) {
    if (part.type === "text") {
      parts.push({ type: "text", text: part.text });
    } else if (part.type === "image") {
      parts.push({ type: "image", mimeType: part.mimeType, digest: await sha256(part.data) });
    }
  }
  return {
    id: await sha256(JSON.stringify([role, toolName ?? null, parts])),
    role, ...(toolName !== undefined ? { toolName } : {}), parts,
  };
}

// A transcript is append-only within a turn, so each step passes the previous steps' message
// objects again; this saves rehashing them.
const describedMessages = new WeakMap<Message, AiCallMessage>();

// The messages of `context` a model did not write: its caller-supplied system prompt (a gadget's,
// through its LLM binding), user messages and tool results. The Workshop's own system messages and
// the model's responses are left out.
async function describeContext(context: Context): Promise<AiCallMessage[]> {
  let described: AiCallMessage[] = [];
  if (context.systemPrompt) {
    described.push(await describeMessage("system", context.systemPrompt));
  }
  for (let message of context.messages) {
    if (message.role !== "user" && message.role !== "toolResult") continue;
    let known = describedMessages.get(message);
    if (!known) {
      known = message.role === "user"
          ? await describeMessage("user", message.content)
          : await describeMessage("toolResult", message.content, message.toolName);
      describedMessages.set(message, known);
    }
    described.push(known);
  }
  return described;
}

/** Stands in for a guard the deployment requires but has not bound: every call fails to be checked. */
const MISSING_REQUIRED_GUARD: AiCallGuardClient = {
  beforeModelCall: async () => {
    throw new Error("REQUIRE_AI_CALL_GUARD is set but AI_CALL_GUARD is not bound");
  },
  afterModelCall: async () => {},
};

/**
 * The guard every model call goes through: `AI_CALL_GUARD`, or, when the deployment requires one
 * (`REQUIRE_AI_CALL_GUARD` set to anything but `false`) and none is bound, one that denies every
 * call, so an unbound guard can never mean unguarded AI for students (SCHO-307).
 */
export function aiCallGuardFor(env: { AI_CALL_GUARD?: AiCallGuardClient; REQUIRE_AI_CALL_GUARD?: string })
    : AiCallGuardClient | undefined {
  if (env.AI_CALL_GUARD) return env.AI_CALL_GUARD;
  let required = env.REQUIRE_AI_CALL_GUARD;
  return required === undefined || required === "" || required === "false" ? undefined : MISSING_REQUIRED_GUARD;
}

/** How long a guard may take to decide before the call is denied or its response withheld. */
const GUARD_DECISION_TIMEOUT_MS = 15_000;
// A cold isolate sends the full conversation again. Input screening may check many messages in
// sequence; the output check sees only one response. Keep both bounded, without skipping checks.
const GUARD_INPUT_TIMEOUT_MS = 60_000;

// Settles with the guard's decision, or rejects once the call is aborted or the guard takes longer
// than its deadline, so a hung guard can neither stall a turn nor outlive its Stop.
function decisionWithin<T>(
    decision: Promise<T>, signal: AbortSignal | undefined,
    timeoutMs = GUARD_DECISION_TIMEOUT_MS): Promise<T> {
  let deadline = AbortSignal.timeout(timeoutMs);
  let stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  return new Promise((resolve, reject) => {
    if (stop.aborted) return reject(stop.reason);
    stop.addEventListener("abort", () => reject(stop.reason), { once: true });
    decision.then(resolve, reject);
  });
}

function isGuardText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_AI_CALL_INSTRUCTIONS_LENGTH;
}

// The notices of `decision`'s withheld tool results by message id, or undefined when one names no
// tool result among `newMessages` or has an invalid notice.
function withheldNotices(
    decision: Extract<AiCallDecision, { action: "proceed" }>,
    newMessages: AiCallMessage[]): Map<string, string> | undefined {
  let notices = new Map<string, string>();
  for (let { id, notice } of decision.withheldToolResults ?? []) {
    if (!newMessages.some(message => message.id === id && message.role === "toolResult")
        || !isGuardText(notice)) return undefined;
    notices.set(id, notice);
  }
  return notices;
}

/**
 * Asks the guard whether the call `call` describes may run, passing the messages of `messages` not
 * yet passed for its scope. Returns the call's id, whether its output must be screened, its
 * instructions and the notice standing in for each tool result its scope withholds from the model,
 * or the denial. A guard that fails, times out, is still deciding when the call is aborted, or
 * sends instructions or withheld tool results the Workshop cannot honour denies.
 */
async function admit(
    guard: AiCallGuardClient, scope: AiCallScope,
    call: Pick<AiCallDescriptor, "kind" | "maxOutputTokens">,
    messages: AiCallMessage[],
    signal?: AbortSignal,
): Promise<{ callId: string; screenOutput: boolean; instructions?: string;
             withheld: Map<string, string> } | AiCallDeniedError> {
  let passed = passedMessages(scope);
  let newMessages = messages.filter(message => !passed.has(message.id));
  let callId = crypto.randomUUID();
  let logicalRequestId = await sha256(JSON.stringify(
      [scope.callSite, scope.gadgetId ?? null, scope.chatId ?? null, messages.map(m => m.id)]));
  let decision: AiCallDecision;
  try {
    decision = await decisionWithin(guard.beforeModelCall(
        { ...scope, ...call, callId, logicalRequestId, newMessages, withholdsToolResults: true }),
        signal, GUARD_INPUT_TIMEOUT_MS);
  } catch (error) {
    logger.error("AI call guard failed; denying the call", {
      event: "ai_call_guard.before.failed", callId, callSite: scope.callSite, error,
    });
    return new AiCallDeniedError(
        "This request could not be checked, so it was not sent. Try again later.",
        "guard_unavailable");
  }
  let notices = decision.action === "proceed" ? withheldNotices(decision, newMessages) : undefined;
  if (decision.action !== "proceed" || notices === undefined
      || [decision.instructions, decision.instructionsWhenToolResultsWithheld]
          .some(text => text !== undefined && !isGuardText(text))) {
    let reason = decision.action === "deny" ? decision.reason : "invalid_decision";
    logger.info("AI call guard denied a model call", {
      event: "ai_call_guard.denied", callId, callSite: scope.callSite, reason,
    });
    return new AiCallDeniedError(
        decision.action === "deny" ? decision.message : "This request was not allowed.", reason);
  }
  // Each message of this request is new, with its notice from this decision, or one the guard let
  // through for this scope before, with any notice it had then. Read before remember() can evict.
  let withheld = new Map<string, string>();
  for (let message of messages) {
    let notice = notices.get(message.id) ?? passed.get(message.id);
    if (notice !== undefined) withheld.set(message.id, notice);
  }
  remember(passed, newMessages.map(message => message.id), notices);
  const instructions = [decision.instructions, withheld.size > 0 ? decision.instructionsWhenToolResultsWithheld : undefined]
      .filter(Boolean).join("\n\n");
  return { callId, screenOutput: decision.screenOutput === true, withheld,
           ...(instructions ? { instructions } : {}) };
}

// `context` with each tool result whose id `withheld` names reduced to its notice, for one request.
// The transcript itself, and so the chat's history, keeps the original.
function withholding(context: Context, withheld: Map<string, string>): Context {
  if (withheld.size === 0) return context;
  return {
    ...context,
    messages: context.messages.map(message => {
      if (message.role !== "toolResult") return message;
      let notice = withheld.get(describedMessages.get(message)!.id);
      return notice === undefined ? message : { ...message, content: [{ type: "text", text: notice }] };
    }),
  };
}

// What a response can show its reader: its text, its unredacted reasoning, and the tool calls it
// makes, whose arguments can carry text into a file, a page or a message.
function visibleOutput(response: AssistantMessage): AiCallTextPart[] {
  return response.content.flatMap((block): AiCallTextPart[] =>
      block.type === "text" && block.text ? [{ type: "text", text: block.text }]
      : block.type === "thinking" && !block.redacted && block.thinking
          ? [{ type: "text", text: block.thinking }]
      : block.type === "toolCall"
          ? [{ type: "text", text: `${block.name}(${JSON.stringify(block.arguments ?? {})})` }]
      : []);
}

/**
 * Asks the guard whether `response`, the finished response of the admitted call `callId`, may be
 * passed on. Returns the denial that withholds it, or undefined to release it. A response with no
 * text is released without asking. A guard that cannot screen, fails, times out or is still
 * deciding when the call is aborted withholds.
 */
async function screen(
    guard: AiCallGuardClient, callId: string,
    scope: Pick<AiCallScope, "callSite" | "initiator" | "audience">,
    response: AssistantMessage, signal?: AbortSignal): Promise<AiCallDeniedError | undefined> {
  let callSite = scope.callSite;
  let parts = visibleOutput(response);
  if (parts.length === 0) return undefined;
  let decision: AiCallOutputDecision;
  try {
    if (!guard.screenModelOutput) throw new Error("the guard asked for screening it cannot do");
    decision = await decisionWithin(guard.screenModelOutput(callId, {
      parts, initiator: { type: scope.initiator.type, id: scope.initiator.id },
      ...(scope.audience !== undefined ? { audience: scope.audience } : {}),
    }), signal);
  } catch (error) {
    logger.error("AI call guard failed to screen a response; withholding it", {
      event: "ai_call_guard.screen.failed", callId, callSite, error,
    });
    return new AiCallDeniedError(
        "This response could not be checked, so it was not shown. Try again later.",
        "guard_unavailable");
  }
  if (decision.action === "release") return undefined;
  let reason = decision.action === "withhold" ? decision.reason : "invalid_decision";
  logger.info("AI call guard withheld a model response", {
    event: "ai_call_guard.withheld", callId, callSite, reason,
  });
  return new AiCallDeniedError(
      decision.action === "withhold" ? decision.message : "This response was not allowed.", reason);
}

// Reports how an admitted call ended. Not awaited by the call: the request's own pending I/O keeps
// the Durable Object it runs in alive until this finishes.
function settle(guard: AiCallGuardClient, outcome: AiCallOutcome) {
  guard.afterModelCall(outcome).catch((error: unknown) => {
    logger.warn("AI call guard failed to settle a model call", {
      event: "ai_call_guard.after.failed", callId: outcome.callId, error,
    });
  });
}

function reportedUsage(usage: Usage | undefined): AiCallOutcome["usage"] {
  return usage && { input: usage.input, output: usage.output,
                    cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite };
}

/**
 * Makes `handle.stream` consult `guard` around every request, as one from `scope`'s call site
 * unless the request names its own (ModelStreamOptions.callSite). A denied request is never sent:
 * its stream ends at once with an error response that throwIfAiCallDenied() recognizes. When the
 * guard asks to screen a request's output, its stream forwards nothing until the response is
 * complete and released; a withheld response ends the stream with the same error, and none of its
 * events are forwarded. Instructions the guard gives are appended to that request alone, as a final
 * system message. Tool results the guard withholds reach the model as its notices instead, in this
 * request and every later one of the scope that replays them. Returns `handle` itself, modified, so `lastResponse` stays where the handle's own
 * stream writes it.
 */
export function guardModelHandle(
    guard: AiCallGuardClient | undefined, handle: ModelHandle, scope: AiCallScope): ModelHandle {
  if (!guard) return handle;
  // A cached resend replays a frozen provider payload outside stream(), so it cannot honor a
  // fresh guard decision or instructions. Do not expose it on guarded handles. A setter also
  // discards requests captured asynchronously by the inner stream after it finishes; clearing
  // lastRequest just once would leave that path open again. Normal provider prompt caching is
  // unchanged, and deployments without a guard keep background cache warming.
  Object.defineProperty(handle, "lastRequest", {
    configurable: true,
    get: () => undefined,
    set: () => {},
  });
  let stream = handle.stream;
  handle.stream = (model, context, { callSite, ...options } = {}) => {
    let callScope = callSite ? { ...scope, callSite } : scope;
    let guarded = createAssistantMessageEventStream();
    let fail = (errorMessage: string, denial?: AiCallDeniedError) => {
      let error: AssistantMessage = {
        role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
        usage: zeroUsage(), stopReason: "error", errorMessage, timestamp: Date.now(),
        ...(denial ? { diagnostics: [{ type: AI_CALL_DENIED, timestamp: Date.now(),
                                        details: { reason: denial.reason } }] } : {}),
      };
      guarded.push({ type: "error", reason: "error", error });
    };
    void (async () => {
      let admitted = await admit(guard, callScope,
          { kind: "language-model", maxOutputTokens: options.maxTokens ?? model.maxTokens },
          await describeContext(context), options.signal);
      if (admitted instanceof AiCallDeniedError) return fail(admitted.message, admitted);
      let response: AssistantMessage | undefined;
      try {
        let sent = withholding(context, admitted.withheld);
        let inner = stream(model, admitted.instructions === undefined ? sent : {
          ...sent,
          messages: [...sent.messages,
                     { role: "system", content: admitted.instructions, timestamp: Date.now() }],
        }, options);
        let held: AssistantMessageEvent[] | undefined = admitted.screenOutput ? [] : undefined;
        for await (let event of inner) {
          if (held) held.push(event);
          else guarded.push(event);
        }
        response = await inner.result();
        if (held) {
          let withheld = await screen(guard, admitted.callId, callScope, response, options.signal);
          if (withheld) return fail(withheld.message, withheld);
          for (let event of held) guarded.push(event);
        }
      } finally {
        let aiGatewayLogId = handle.lastResponse?.aiGatewayLogId;
        settle(guard, {
          callId: admitted.callId,
          status: response?.stopReason === "aborted" ? "aborted"
              : response === undefined || response.stopReason === "error" ? "failed"
              : "completed",
          usage: reportedUsage(response?.usage),
          ...(aiGatewayLogId !== undefined ? { aiGatewayLogId } : {}),
        });
      }
    })().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
    return guarded;
  };
  return handle;
}

/** Runs one resolved decision model (see getDecisionModel()). */
export type DecisionModel = (context: ClassifierContext) => Promise<ClassifierResult>;

/**
 * Makes `decide` consult `guard` around every call, passing the decision's state and questions as
 * one user message. A denied call throws AiCallDeniedError without reaching the model.
 */
export function guardDecisionModel(
    guard: AiCallGuardClient | undefined, decide: DecisionModel,
    scope: AiCallScope): DecisionModel {
  if (!guard) return decide;
  return async context => {
    let request = await describeMessage(
        "user", JSON.stringify({ state: context.state, questions: context.questions }));
    let admitted = await admit(guard, scope, { kind: "decision-model" }, [request]);
    if (admitted instanceof AiCallDeniedError) throw admitted;
    let result: ClassifierResult | undefined;
    try {
      result = await decide(context);
      return result;
    } finally {
      settle(guard, {
        callId: admitted.callId,
        status: result?.stopReason === "stop" ? "completed"
            : result?.stopReason === "aborted" ? "aborted" : "failed",
        usage: reportedUsage(result?.usage),
      });
    }
  };
}
