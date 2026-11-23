import { z } from "zod";
import type { BillingPeriod } from "./entries.ts";

// Refusal counters (the administrator's AI usage report): how many model calls, or model
// responses, the AI call guard turned away in a month, by machine reason code and by principal.
// Counters only: a refusal is recorded as its reason code and who it was for, never what was asked
// or answered.

/**
 * A refusal's machine reason code, as the guard returns it to the Workshop (`ledger_principal_cap_reached`,
 * `moderation_hold`, `unknown_principal`, `model_unpriced`, ...). A withheld model response is the
 * same code prefixed `output_` (`output_moderation_block`). Lower-case words joined by underscores,
 * so no free text can be recorded as one.
 */
export const RefusalReason = z.string().regex(/^[a-z][a-z0-9_]{0,79}$/, "expected a machine reason code");
/** A refusal reason code. */
export type RefusalReason = z.infer<typeof RefusalReason>;

/** Refusals counted for one row of an {@link AiRefusalReport}. */
export interface RefusalCounts {
  /** Every refusal in the row. */
  total: number;
  /** The row's refusals per reason code. */
  byReason: Record<string, number>;
}

/** One stored counter: how often `reason` refused `principalId` (or no known principal) in a month. */
export interface RefusalCount {
  /** The reason code. */
  reason: string;
  /** Who was refused, or `null` when the guard could not tell (an unknown or agent initiator). */
  principalId: string | null;
  /** How many times. */
  count: number;
}

/**
 * The month's refusals. Every refusal lands in `district`, and in exactly one of `byPrincipal` and
 * `unattributed`, so those two sum to `district`.
 */
export interface AiRefusalReport {
  /** The UTC month. */
  period: BillingPeriod;
  /** Every refusal this month. */
  district: RefusalCounts;
  /** Per principal refused. */
  byPrincipal: Record<string, RefusalCounts>;
  /** Refusals of a caller who is no principal of the district: an unlinked user, an agent, or a directory that could not answer. */
  unattributed: RefusalCounts;
}

const emptyCounts = (): RefusalCounts => ({ total: 0, byReason: {} });

function add(counts: RefusalCounts, reason: string, count: number): void {
  counts.total += count;
  counts.byReason[reason] = (counts.byReason[reason] ?? 0) + count;
}

/** Builds an {@link AiRefusalReport} from a month's stored counters. */
export function refusalReport(period: BillingPeriod, counts: Iterable<RefusalCount>): AiRefusalReport {
  const report: AiRefusalReport = { period, district: emptyCounts(), byPrincipal: {}, unattributed: emptyCounts() };
  for (const { reason, principalId, count } of counts) {
    if (count <= 0) continue;
    add(report.district, reason, count);
    add(principalId === null ? report.unattributed : (report.byPrincipal[principalId] ??= emptyCounts()), reason, count);
  }
  return report;
}
