// What each of the AI call guard's refusal reason codes means, as an administrator reads it. The
// codes are the guard's (`ledger_<denial>` from the ledger, `moderation_<decision>` from Hall
// Monitor, and so on); a withheld model response is the same code prefixed `output_`. A code this
// list does not know is shown as it is, so a new one is never hidden.

const REASONS: Record<string, string> = {
  unknown_principal: "Not linked to anyone in the district",
  agent_initiator: "Started by an agent, not a person",
  context_unavailable: "The district directory could not be read",
  source_eligibility_unavailable: "AI was not available for this person",
  model_unpriced: "Model not allowed (no price set)",
  request_already_completed: "Repeated request",
  image_unscreened: "Image that safety checks cannot read",
  guard_error: "The AI call guard failed",
  unknown_call: "Response to a request the guard did not admit",
  moderation_hold: "Held by the safety check",
  moderation_block: "Blocked by the safety check",
  moderation_support: "Safety check pointed to a trusted adult",
  moderation_unavailable: "Safety check unavailable",
  safety_budget_exhausted: "Safety reserve used up",
  ledger_principal_cap_reached: "Personal monthly cap reached",
  ledger_pool_exhausted: "Funding pool used up",
  ledger_no_funding_pool: "No funding pool for this class or space",
  ledger_ai_spending_disabled: "AI spending turned off",
  ledger_model_not_allowed: "Model not allowed",
  ledger_model_disabled: "Model turned off",
  ledger_model_unknown: "Model not in the catalog",
  ledger_term_closed: "Term closed",
  ledger_not_enrolled: "Not enrolled in the class",
  ledger_unknown_offering: "Class not found",
  ledger_unknown_principal: "Not found in the district directory",
  ledger_cross_district: "Another district's person",
  ledger_request_already_completed: "Repeated request",
  tool_result_injection: "Document kept from an agent: possible prompt injection",
  tool_result_withheld: "Document kept from an agent by the safety check",
};

/** A refusal reason code as words: "Personal monthly cap reached", or "Response withheld: Blocked by the safety check". */
export function refusalReasonLabel(reason: string): string {
  if (reason.startsWith("output_")) return `Response withheld: ${refusalReasonLabel(reason.slice("output_".length))}`;
  return REASONS[reason] ?? reason;
}
