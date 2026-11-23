// The EducateOS AI call guard Worker (SCH-01b, ADR-0007). The Workshop backend binds its
// `EducateOsAiCallGuard` entrypoint as `AI_CALL_GUARD`; the district ledger is the
// `DistrictAiLedger` Durable Object, reached through `ctx.exports`. A nightly Cron Trigger runs the
// ledger's reconciliation. README.md explains the design.

import { WorkerEntrypoint } from "cloudflare:workers";
import { validateRpc } from "capnweb-validate";
import type {
  AiCallDecision,
  AiCallDescriptor,
  AiCallGuard,
  AiCallModelOutput,
  AiCallOutcome,
  AiCallOutputDecision,
} from "@gadgets/workshop-shared/ai-call-guard";
import type { AiCostSummary, AiProjectionReport, AiRefusalReport, UsageReport } from "@educateos/ai-governance";
import type { GuardFundingPools, GuardLedgerReader } from "@educateos/district-app/guard-directory";
import { createLogger } from "@gadgets/observability/logger";
import { readGuardConfig, type GuardConfig } from "./config.ts";
import { reportUnfundedOfferedModels } from "./coverage.ts";
import { configuredGuardDirectory, DistrictGuardContextResolver, StaticGuardContextResolver, type GuardContextResolver } from "./context.ts";
import { AiCallGuardService } from "./guard.ts";
import { gatewayLogSource } from "./gateway-logs.ts";
import { hallMonitorClient } from "./hall-monitor.ts";
import { runReconciliation } from "./reconciliation.ts";

export { DistrictAiLedger } from "./ledger-object.ts";

const logger = createLogger<{ reason: string }>({ component: "educateos.ai-guard" });

/** The `AI_CALL_GUARD` entrypoint: EducateOS budgets and Hall Monitor moderation around every model call. */
@validateRpc()
export class EducateOsAiCallGuard extends WorkerEntrypoint<Cloudflare.Env> implements AiCallGuard {
  /** Reserves the call's spend and moderates its new messages; see `AiCallGuardService`. */
  async beforeModelCall(call: AiCallDescriptor): Promise<AiCallDecision> {
    return this.#service().beforeModelCall(call);
  }

  /** Settles the call's spend exactly once; see `AiCallGuardService`. */
  async afterModelCall(outcome: AiCallOutcome): Promise<void> {
    return this.#service().afterModelCall(outcome);
  }

  /** Screens a held response before the Workshop releases it; see `AiCallGuardService`. */
  async screenModelOutput(callId: string, output: AiCallModelOutput): Promise<AiCallOutputDecision> {
    return this.#service().screenModelOutput(callId, output);
  }

  #service(): AiCallGuardService {
    const config = readGuardConfig(this.env.AI_GUARD_CONFIG);
    reportUnfundedOfferedModels(config);
    const ledger = this.ctx.exports.DistrictAiLedger.getByName(config.districtId);
    return new AiCallGuardService({
      config,
      ledger,
      resolver: contextResolver(this.env, config),
      hallMonitor: hallMonitorClient(this.env, config),
      gatewayLogs: gatewayLogSource(this.env),
      // After the decision is returned, so counting adds no latency and its failure changes nothing.
      // Like the guard's own logs, only the error's name: its message could echo what was recorded.
      recordRefusal: (refusal) => this.ctx.waitUntil(ledger.recordRefusal(refusal).then(
        (counted) => {
          if (!counted) logger.warn("a refusal reason is not a machine code; not counted", { event: "ai_guard.refusal.unrecorded", reason: "invalid_reason" });
        },
        (error: unknown) => {
          logger.warn("a refusal could not be counted", { event: "ai_guard.refusal.unrecorded", reason: refusal.reason, error: error instanceof Error ? error.name : "unknown" });
        },
      )),
    });
  }
}

/**
 * The `AI_GUARD_USAGE` entrypoint for the district Worker: the district ledger's usage, cost,
 * funding-pool, projection and refusal reports, for the district administrator's AI reports
 * (`GuardLedgerReader` in `@educateos/district-app`). Read-only and content-free. Bind it to the
 * district Worker alone.
 */
@validateRpc()
export class EducateOsAiUsage extends WorkerEntrypoint<Cloudflare.Env> implements GuardLedgerReader {
  /** The ledger's usage report, with the district it is for. */
  async usageReport(): Promise<{ districtId: string; report: UsageReport }> {
    const { districtId } = readGuardConfig(this.env.AI_GUARD_CONFIG);
    return { districtId, report: await this.ctx.exports.DistrictAiLedger.getByName(districtId).report() };
  }

  /** The ledger's cost summary for this month, with the district it is for. */
  async costSummary(): Promise<{ districtId: string; summary: AiCostSummary }> {
    const { districtId } = readGuardConfig(this.env.AI_GUARD_CONFIG);
    return { districtId, summary: await this.ctx.exports.DistrictAiLedger.getByName(districtId).costSummary() };
  }

  /** The guard's own funding pools (`AI_GUARD_CONFIG.fundingPools`) this month, with the district it is for. */
  async fundingPools(): Promise<{ districtId: string; funding: GuardFundingPools }> {
    const { districtId } = readGuardConfig(this.env.AI_GUARD_CONFIG);
    return { districtId, funding: await this.ctx.exports.DistrictAiLedger.getByName(districtId).fundingPools() };
  }

  /** The guard's pools' month-end projection, with the district it is for. */
  async projection(): Promise<{ districtId: string; projection: AiProjectionReport }> {
    const { districtId } = readGuardConfig(this.env.AI_GUARD_CONFIG);
    return { districtId, projection: await this.ctx.exports.DistrictAiLedger.getByName(districtId).projection() };
  }

  /** This month's refusals by reason and principal, with the district it is for. */
  async refusals(): Promise<{ districtId: string; refusals: AiRefusalReport }> {
    const { districtId } = readGuardConfig(this.env.AI_GUARD_CONFIG);
    return { districtId, refusals: await this.ctx.exports.DistrictAiLedger.getByName(districtId).refusals() };
  }
}

/** The configured context resolver: the district's records, or static bindings in tests and development. */
function contextResolver(env: Cloudflare.Env, config: GuardConfig): GuardContextResolver {
  if (config.contextSource === "static") return new StaticGuardContextResolver(config);
  return new DistrictGuardContextResolver(env.EDUCATEOS_DISTRICT ?? configuredGuardDirectory(config), config);
}

export default {
  /** The guard has no HTTP surface. */
  async fetch(): Promise<Response> {
    return new Response(null, { status: 404 });
  },

  /** The nightly reconciliation (see `runReconciliation`), on the Cron Trigger in cloudflare.config.ts. */
  async scheduled(controller, env, ctx): Promise<void> {
    const config = readGuardConfig(env.AI_GUARD_CONFIG);
    await runReconciliation({
      ledger: ctx.exports.DistrictAiLedger.getByName(config.districtId),
      gatewayLogs: gatewayLogSource(env),
      scheduledTime: new Date(controller.scheduledTime),
    });
  },
} satisfies ExportedHandler<Cloudflare.Env>;
