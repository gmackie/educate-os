import type { WorkerEntrypoint } from "cloudflare:workers";
import type { AiChatAuthorInfo, AiModelProvider } from "./api";

/**
 * Where in the Workshop a model call comes from. Every language-model and decision-model request
 * carries one, so a guard can apply a different policy to, say, an agent step and a chat title.
 * Each step of an agent turn is labelled by what started the turn: steers the agent reads mid-turn
 * arrive as user messages of that turn's next step, whatever its label.
 */
export type AiCallSite =
  /** A step of an agent turn started by a user's message, including a new chat's first. */
  | "chat.message"
  /** A step of an agent turn started by a message sent through the external message gateway. */
  | "chat.external"
  /** A step of an agent turn started by steers sent while the previous turn ran. */
  | "chat.steer"
  /** A step of an agent turn started by calls that gadget code made to the chat's agent. */
  | "agent.callback"
  /** A step of the first turn of an agent a gadget spawned, on the prompt the gadget gave it. */
  | "agent.spawn"
  /**
   * A step of an agent turn started some other way: a retry, a blueprint merge review, or a turn
   * resumed from a record made before turns named their cause.
   */
  | "chat.agent"
  /** A request that compacts a chat's history during an agent turn. */
  | "chat.compaction"
  /** The title generated for a new chat from its first message. */
  | "chat.title"
  /** The workspace title generated from a chat's log. */
  | "gadget.title"
  /** A binding name chosen for a resource the agent or user connected. */
  | "chat.binding-name"
  /** A call through a gadget's language-model binding. */
  | "gadget.llm"
  /** A call through a gadget's decision-model binding. */
  | "gadget.decision"
  /** An admin's test of a gateway model. */
  | "admin.model-test"
  /** A call from a site that names none; a guard should treat it as the strictest case. */
  | "unattributed";

/** One part of a message passed to the guard: its text, or a reference to an attachment. */
export type AiCallMessagePart =
  | { type: "text"; text: string }
  /**
   * An image or PDF attachment, by reference. `digest` is the hex SHA-256 of the attachment's
   * base64 data as the model receives it; the bytes themselves are not sent.
   */
  | { type: "image"; mimeType: string; digest: string };

/**
 * A message about to reach a model that the guard has not been shown before for the same chat. Only
 * content a model did not produce is passed: user messages, tool results (which carry external
 * data) and a caller-supplied system prompt. Assistant messages and the Workshop's own system
 * messages are not.
 */
export type AiCallMessage = {
  /**
   * Hex SHA-256 of the message's role, tool name and parts. The same content always has the same
   * id, so a guard can cache its verdict by it.
   */
  id: string;
  /** Who the message is from, in the model transcript's terms. */
  role: "system" | "user" | "toolResult";
  /** The tool whose result this is, for a `toolResult` message. */
  toolName?: string;
  /** The message's text and attachment references, in order. */
  parts: AiCallMessagePart[];
};

/**
 * Content-free description of one model call, plus the messages new to the guard. Passed to
 * {@link AiCallGuard.beforeModelCall} before the request is sent.
 */
export type AiCallDescriptor = {
  /** Unique to this attempt. {@link AiCallOutcome.callId} names it again. */
  callId: string;
  /**
   * The same for attempts that send the same context in the same scope (a retried request), and
   * different for the next step of a turn. Best-effort: settle budgets by `callId`, not by this.
   */
  logicalRequestId: string;
  /** Whether the call streams from a language model or asks a decision model. */
  kind: "language-model" | "decision-model";
  /** Where the call comes from. */
  callSite: AiCallSite;
  /**
   * Who the call is made for. For `type: "gadget"`, `id` is the gadget's owner. Asserted by the
   * Workshop, which authenticated it.
   */
  initiator: Pick<AiChatAuthorInfo, "type" | "id">;
  /** The workspace the call belongs to, when it belongs to one. */
  gadgetId?: string;
  /**
   * For a call through a gadget's model binding, the audience the binding was declared for, when
   * it was: the `audience` of the blueprint the gadget was made from (a
   * grade band such as `"6-8"`, say). Set by the Workshop when the binding is created, never by the
   * gadget's code. It says whom the blueprint's author meant the gadget for, not who is reading it,
   * so a guard should let it make moderation stricter only. The Workshop gives it no meaning.
   */
  audience?: string;
  /** The chat the call belongs to, when it belongs to one. */
  chatId?: number;
  /** The configured model the call runs. */
  model: { provider: AiModelProvider; id: string };
  /** The response cap the request asks for, when it has one: the most output it can bill. */
  maxOutputTokens?: number;
  /**
   * The messages of this request the guard has not been shown for this chat's agent turns (every
   * agent-turn call site, compaction included, shares one record), for another call site in this
   * chat, or, outside a chat, for this workspace's call site. The Workshop guarantees
   * at-least-once: no message reaches a model without having been passed here in a call the guard
   * let proceed, but one may be passed again, for example after the Workshop restarts or when a
   * replay renders it differently. Never logged by the Workshop.
   */
  newMessages: AiCallMessage[];
  /**
   * Set when the Workshop honours {@link AiCallDecision} `withheldToolResults` for this call. A
   * Workshop that predates it omits this and ignores that field, so a guard must refuse such a call
   * rather than ask it to withhold a tool result.
   */
  withholdsToolResults?: boolean;
};

/**
 * A tool result the model must not read: a `toolResult` message among the call's
 * {@link AiCallDescriptor.newMessages}, by its {@link AiCallMessage.id}, and the notice the model
 * reads in its place.
 */
export type AiCallWithheldToolResult = {
  /** The withheld message's {@link AiCallMessage.id}. */
  id: string;
  /** Plain text of at most {@link MAX_AI_CALL_INSTRUCTIONS_LENGTH} characters. */
  notice: string;
};

/**
 * The maximum length of each guidance field in {@link AiCallDecision} and each
 * {@link AiCallWithheldToolResult} notice, in UTF-16 code units.
 */
export const MAX_AI_CALL_INSTRUCTIONS_LENGTH = 4000;

/** The guard's answer to {@link AiCallGuard.beforeModelCall}. */
export type AiCallDecision =
  /** Send the request. */
  | {
      action: "proceed";
      /**
       * Hold the model's response until {@link AiCallGuard.screenModelOutput} releases it. Nothing
       * of a screened response reaches its reader before then. Honoured for language-model calls
       * only: a decision model answers with probabilities, not text. A Workshop that predates
       * output screening ignores it, so a guard must not rely on it being honoured.
       */
      screenOutput?: boolean;
      /**
       * Guidance for the model on this request only, such as how to coach a learner: plain text of
       * at most {@link MAX_AI_CALL_INSTRUCTIONS_LENGTH} characters, or the call is denied as an
       * invalid decision. The Workshop appends it to the request as a final system message (pi's
       * "additional instructions"), after the newest message, so the prompt before it, and its
       * cache, are unchanged. It is never stored in the chat's history, shown to the user, or
       * passed to the guard again as a new message. Honoured for language-model calls only.
       */
      instructions?: string;
      /**
       * Additional system guidance for this language-model request only when its transcript
       * contains a tool result the guard withheld, including one replayed from an earlier step.
       * The guard may return this field on every step. When it applies, the Workshop appends it
       * after any `instructions` in the same final system message. This field has its own
       * {@link MAX_AI_CALL_INSTRUCTIONS_LENGTH} limit. Older Workshops ignore it.
       */
      instructionsWhenToolResultsWithheld?: string;
      /**
       * Tool results to keep from the model while the rest of the request proceeds, so an agent can
       * carry on past one item a guard held. Honoured only when the call's
       * {@link AiCallDescriptor.withholdsToolResults} is set. The Workshop replaces the whole
       * content of each such message with its notice in this request, and in every later request
       * of the same scope that replays it (or passes the message to the guard again, as new, once
       * it no longer remembers the notice). The chat's history keeps the original. An entry that
       * names no `toolResult` message among the call's new messages, or whose notice is too long,
       * denies the call as an invalid decision.
       */
      withheldToolResults?: AiCallWithheldToolResult[];
    }
  /**
   * Do not send it. The request fails as a model failure would, before reaching the provider.
   */
  | {
      action: "deny";
      /** Machine-readable reason, e.g. `"budget_exhausted"`. Logged; must hold no message text. */
      reason: string;
      /** Shown to the user in place of the model's response. */
      message: string;
    };

/** A text part of a model's response: what {@link AiCallModelOutput} is made of. */
export type AiCallTextPart = Extract<AiCallMessagePart, { type: "text" }>;

/**
 * What a model's response shows its reader, passed to {@link AiCallGuard.screenModelOutput}: its
 * text, its reasoning that is not redacted, and each tool call it makes (as `name(arguments)`, the
 * arguments as JSON, since they can carry text that ends up shown, in a file or page), as text
 * parts in order.
 */
export type AiCallModelOutput = {
  /** The response's text, never empty: a response with none of it is released unscreened. */
  parts: AiCallTextPart[];
  /**
   * Who the admitted call was made for, as its {@link AiCallDescriptor.initiator} said, so the
   * output is screened for the same reader. A Workshop that predates it omits it.
   */
  initiator?: AiCallDescriptor["initiator"];
  /**
   * The admitted call's {@link AiCallDescriptor.audience}, named again so the output is screened
   * for the same audience. Absent when the call had none, or from a Workshop that predates it.
   */
  audience?: string;
};

/** The guard's answer to {@link AiCallGuard.screenModelOutput}. */
export type AiCallOutputDecision =
  /** Pass the response on as the model sent it. */
  | { action: "release" }
  /** Discard it. The request fails as a denied one does, and none of the response is shown. */
  | {
      action: "withhold";
      /** Machine-readable reason, e.g. `"moderation_block"`. Logged; must hold no response text. */
      reason: string;
      /** Shown to the user in place of the model's response. */
      message: string;
    };

/**
 * Token usage of a call, as its provider reported it. The counts are disjoint: `input` excludes the
 * cached prompt tokens counted in `cacheRead` and `cacheWrite`, so the prompt's total is their sum,
 * and `output` includes any reasoning tokens.
 */
export type AiCallUsage = {
  /** Prompt tokens read neither from nor into the provider's cache. */
  input: number;
  /** Response tokens, reasoning included. */
  output: number;
  /** Prompt tokens read from the provider's cache. */
  cacheRead: number;
  /** Prompt tokens written to the provider's cache. */
  cacheWrite: number;
};

/** How a call the guard let proceed ended. Passed to {@link AiCallGuard.afterModelCall}. */
export type AiCallOutcome = {
  /** The {@link AiCallDescriptor.callId} of the call. */
  callId: string;
  /** Whether the model answered, the request failed, or it was cancelled. */
  status: "completed" | "failed" | "aborted";
  /**
   * What the provider reported, which for a failed or cancelled call may be partial or zero.
   * Absent when the provider reported none.
   */
  usage?: AiCallUsage;
  /** The AI Gateway log of the request, when it went through one; its cost can be read there. */
  aiGatewayLogId?: string;
};

/**
 * An optional deployment-provided service, bound to the Workshop backend as `AI_CALL_GUARD`, that
 * the backend consults around every model call: to reserve and settle a budget, and to moderate the
 * new messages before a model reads them. When it is not bound, model calls run unguarded.
 */
export interface AiCallGuard extends WorkerEntrypoint {
  /**
   * Called before each model request is sent, including each step of an agent turn. A rejection
   * counts as a denial: a configured guard is mandatory, so the call fails closed.
   */
  beforeModelCall(call: AiCallDescriptor): Promise<AiCallDecision>;

  /**
   * Called once each call that the guard let proceed has ended. Not awaited by the request: a
   * failure here is logged and does not affect the call.
   */
  afterModelCall(outcome: AiCallOutcome): Promise<void>;

  /**
   * Called once a call whose decision asked for `screenOutput` has finished, with what its response
   * shows the reader, before any of it is passed on. A rejection, or no answer within the
   * Workshop's deadline, withholds the response; so does asking for screening without implementing
   * this method, which guards written before it existed lack. Called before
   * {@link afterModelCall} for the same call.
   */
  screenModelOutput(callId: string, output: AiCallModelOutput): Promise<AiCallOutputDecision>;
}
