// The district's opt-in GATE-12 decision ledger (ADR-0017): when `DISTRICT_CONFIG.decisionLedger`
// turns it on, the hourly Cron Trigger (schedule.ts) seals the leaves appended since the latest
// epoch into RFC 6962 Merkle epochs, at most once per `sealIntervalMinutes`, and optionally anchors
// each root (ATTE-19). The appends themselves happen in the audit trail (durable-stores.ts).
import { createHttpDecisionRootAnchor, type DecisionLedger, type DecisionRootAnchor } from "@educateos/policy";
import type { DistrictDecisionLedgerSettings } from "./config.ts";

/** The most epochs one scheduled run seals, so a long backlog cannot hold the object for long. */
export const MAX_EPOCHS_PER_RUN = 10;

/**
 * Slack subtracted from the interval: the Cron Trigger fires at the same minute each hour, but a
 * seal's own timestamp lands a little after it, so exactly one interval later would just miss.
 */
const SEAL_SLACK_MS = 5 * 60_000;

/** What one scheduled seal did. Counts only. */
export interface LedgerSealOutcome {
  /** Whether sealing was due: false when the latest epoch is younger than the interval. */
  due: boolean;
  /** Epochs sealed now. */
  epochs: number;
  /** Leaves those epochs cover. */
  leaves: number;
  /** Epochs sealed now whose root an anchor did not accept (`anchor: null`). */
  unanchored: number;
}

/** The ledger's scheduled sealing, as `startDistrict` hands it to the Durable Object. */
export interface DistrictDecisionLedger {
  /** Seals the waiting leaves when sealing is due. Throws when the ledger cannot be sealed (a broken chain, say). */
  seal(): Promise<LedgerSealOutcome>;
}

/** The anchor `settings` names, posting through `fetch` with `token` as a bearer secret when set. */
export function decisionRootAnchor(settings: DistrictDecisionLedgerSettings, options: { fetch?: typeof fetch; token?: string | undefined }): DecisionRootAnchor | undefined {
  if (settings.anchor === undefined) return undefined;
  return createHttpDecisionRootAnchor({
    url: settings.anchor.url,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.token === undefined || options.token === "" ? {} : { authorization: `Bearer ${options.token}` }),
  });
}

/** Scheduled sealing of `ledger` under `settings`. */
export function districtDecisionLedger(
  ledger: DecisionLedger,
  settings: DistrictDecisionLedgerSettings,
  options: { anchor?: DecisionRootAnchor | undefined; now?: () => number } = {},
): DistrictDecisionLedger {
  const now = options.now ?? Date.now;
  return {
    async seal() {
      const latest = await ledger.latestEpoch();
      if (latest !== undefined && now() - latest.sealedAt < settings.sealIntervalMinutes * 60_000 - SEAL_SLACK_MS) {
        return { due: false, epochs: 0, leaves: 0, unanchored: 0 };
      }
      const outcome: LedgerSealOutcome = { due: true, epochs: 0, leaves: 0, unanchored: 0 };
      const maxLeaves = settings.maxLeavesPerEpoch ?? 10_000;
      for (let i = 0; i < MAX_EPOCHS_PER_RUN; i++) {
        const sealed = await ledger.sealEpoch({ maxLeaves, ...(options.anchor === undefined ? {} : { anchor: options.anchor }) });
        if (sealed === null) break;
        outcome.epochs += 1;
        outcome.leaves += sealed.size;
        if (options.anchor !== undefined && sealed.anchor === null) outcome.unanchored += 1;
        if (sealed.size < maxLeaves) break;
      }
      return outcome;
    },
  };
}
