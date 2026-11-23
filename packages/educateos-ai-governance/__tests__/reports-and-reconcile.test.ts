import { describe, expect, it } from "vitest";
import {
  mergeCostSummaries, mergeUsageReports, NO_ACCOUNT_FACTS_REASON, parseCostExportCsv, parseCostExportJson, refusalReport, RefusalReason, SPLIT_LEDGER_NET_REASON, sumUsdNano, usageReport,
  type AdjustmentEntry, type AiCostSummary, type UsageReport, type UsageTotals,
} from "../src/index.ts";
import { AMARA, BIO_FALL, c, DMITRI, ELENA, ENG9, harness, MINI, MORGAN, paid, PERSONAL, SONNET, tokens, USHIST } from "./setup.ts";

function sum(rows: Iterable<UsageTotals>, field: keyof UsageTotals): number | string {
  const values = [...rows].map((row) => row[field]);
  return typeof values[0] === "string" || field.endsWith("UsdNano")
    ? sumUsdNano(values as string[])
    : (values as number[]).reduce((total, value) => total + value, 0);
}

/** Each breakdown must account for every nanodollar and token of the district total exactly once. */
function expectBreakdownsReconcile(report: UsageReport) {
  for (const field of ["requests", "attempts", "inputTokens", "outputTokens", "usageUsdNano", "adjustmentUsdNano", "totalUsdNano"] as const) {
    const district = report.district[field];
    expect(sum([...Object.values(report.byPrincipal), report.unattributed], field)).toBe(district);
    expect(sum([...Object.values(report.byOffering), report.personal, report.unattributed], field)).toBe(district);
    expect(sum(Object.values(report.byPool), field)).toBe(district);
    expect(sum(Object.values(report.byModel), field)).toBe(district);
  }
}

/** A month of Northfield use: three students and a teacher across three classes and personal work. */
async function aMonthOfUse() {
  const h = harness();
  const { ledger, clock } = h;
  const use = async (id: string, who: typeof AMARA, where: typeof BIO_FALL, model: typeof SONNET, cents: number, input: number, output: number) => {
    await ledger.reserve(id, who, where, model, c(cents + 20));
    await ledger.settle(id, paid(tokens(input, output), c(cents)));
  };
  clock.set("2026-10-05T15:00:00.000Z");
  await use("req-a1", AMARA, BIO_FALL, SONNET, 40, 4_000, 1_000);
  await use("req-a2", AMARA, ENG9, SONNET, 25, 2_500, 600);
  await use("req-a3", AMARA, PERSONAL, MINI, 5, 800, 200);
  await use("req-e1", ELENA, BIO_FALL, SONNET, 30, 3_000, 700);
  await use("req-e2", ELENA, USHIST, SONNET, 18, 1_800, 500);
  clock.set("2026-10-06T10:00:00.000Z");
  await use("req-d1", DMITRI, BIO_FALL, MINI, 12, 1_200, 300);
  await use("req-m1", MORGAN, BIO_FALL, SONNET, 50, 5_000, 1_500);
  // A failed request costs nothing and produces no usage event.
  await ledger.reserve("req-failed", DMITRI, USHIST, SONNET, c(30));
  await ledger.void("req-failed");
  return h;
}

describe("usage reports", () => {
  it("reconciles per-student and per-class cost and usage", async () => {
    const { ledger } = await aMonthOfUse();
    const report = await ledger.report();
    expectBreakdownsReconcile(report);

    expect(report.district).toMatchObject({ requests: 7, usageUsdNano: c(180), totalUsdNano: c(180) });
    expect(report.byPrincipal["prn_nf-student-amara"]).toMatchObject({ requests: 3, usageUsdNano: c(70), inputTokens: 7_300 });
    expect(report.byPrincipal["prn_nf-student-dmitri"]).toMatchObject({ requests: 1, usageUsdNano: c(12) });
    // Biology's class total is exactly its students' and teacher's use in Biology.
    const biology = (await ledger.usageEvents()).filter((event) => event.workspace.kind === "course" && event.workspace.offeringId === "off_nf-bio-fall-p2");
    expect(report.byOffering["off_nf-bio-fall-p2"]).toMatchObject({
      requests: biology.length,
      usageUsdNano: sumUsdNano(biology.map((event) => event.chargedUsdNano)),
      outputTokens: biology.reduce((total, event) => total + event.outputTokens, 0),
    });
    expect(report.byOffering["off_nf-bio-fall-p2"]).toMatchObject({ requests: 4, usageUsdNano: c(132) });
    expect(report.personal).toMatchObject({ requests: 1, usageUsdNano: c(5) });
    expect(report.byModel["openai/gpt-mini-example"]).toMatchObject({ requests: 2, usageUsdNano: c(17) });

    // Pool balances agree with the report's per-pool totals.
    const balances = await ledger.poolBalances("2026-10");
    for (const [poolId, totals] of Object.entries(report.byPool)) expect(balances[poolId]!.chargedUsdNano).toBe(totals.totalUsdNano);
  });
});

describe("merged usage reports", () => {
  it("equal the report of both ledgers' events and adjustments together", async () => {
    const { ledger } = await aMonthOfUse();
    await ledger.reconcile("bill-1", [{ requestId: "req-a1", day: "2026-10-05", model: SONNET, costUsdNano: c(45) }]);
    const events = await ledger.usageEvents();
    const adjustments = (await ledger.entries()).filter((entry): entry is AdjustmentEntry => entry.type === "adjustment");
    expect(adjustments).toHaveLength(1);
    const whole = await ledger.report();
    // Two ledgers splitting the month's events, one holding the adjustment, report as one ledger does.
    const merged = mergeUsageReports(usageReport(events.slice(0, 3), []), usageReport(events.slice(3), adjustments));
    expect(merged).toStrictEqual(whole);
    expectBreakdownsReconcile(merged);
    expect(mergeUsageReports(whole, usageReport([], []))).toStrictEqual(whole);
    expect(mergeUsageReports(whole, whole).byPrincipal["prn_nf-student-amara"]).toMatchObject({ requests: 6, inputTokens: 14_600 });
  });
});

describe("merged cost summaries", () => {
  const empty = { period: "2026-10", requests: 0, grossModelCostUsdNano: "0", reconciliationAdjustmentUsdNano: "0", heldUsdNano: "0", unknownCostRequests: 0, safetySpendUsdNano: "0" } as const;
  const estimated: AiCostSummary["net"] = { status: "estimated", accountId: "acct-1", grossUsageUsdNano: c(5), freeAllowanceAppliedUsdNano: c(1), planFeeUsdNano: c(500), netEstimatedUsdNano: c(504), allocations: [], unknownCostRequests: 0 };
  const unavailable = { status: "unavailable", reason: NO_ACCOUNT_FACTS_REASON } as const;

  it("sum every count and amount", () => {
    const a = { ...empty, requests: 2, grossModelCostUsdNano: c(10), reconciliationAdjustmentUsdNano: "-5", heldUsdNano: c(1), unknownCostRequests: 1, safetySpendUsdNano: c(2), net: unavailable } as AiCostSummary;
    const b = { ...empty, requests: 3, grossModelCostUsdNano: c(20), reconciliationAdjustmentUsdNano: "7", heldUsdNano: c(3), safetySpendUsdNano: c(1), net: unavailable } as AiCostSummary;
    expect(mergeCostSummaries(a, b)).toStrictEqual({
      period: "2026-10", requests: 5, grossModelCostUsdNano: c(30), reconciliationAdjustmentUsdNano: "2", heldUsdNano: c(4), unknownCostRequests: 1, safetySpendUsdNano: c(3),
      net: { status: "unavailable", reason: SPLIT_LEDGER_NET_REASON },
    });
  });

  it("keep the used ledger's net estimate when only one was used, and refuse to merge different months", () => {
    const used = { ...empty, requests: 4, grossModelCostUsdNano: c(5), net: estimated } as AiCostSummary;
    const unused = { ...empty, net: unavailable } as AiCostSummary;
    expect(mergeCostSummaries(unused, used).net).toStrictEqual(estimated);
    expect(mergeCostSummaries(used, unused).net).toStrictEqual(estimated);
    expect(() => mergeCostSummaries(used, { ...unused, period: "2026-11" } as AiCostSummary)).toThrow(/cannot merge/);
  });
});

describe("refusal reports", () => {
  it("count each refusal once in the district total and once by principal or as unattributed", () => {
    const report = refusalReport("2026-10", [
      { reason: "ledger_principal_cap_reached", principalId: "prn_a", count: 3 },
      { reason: "moderation_hold", principalId: "prn_a", count: 1 },
      { reason: "output_moderation_block", principalId: "prn_b", count: 2 },
      { reason: "unknown_principal", principalId: null, count: 4 },
      { reason: "model_unpriced", principalId: "prn_b", count: 0 },
    ]);
    expect(report).toStrictEqual({
      period: "2026-10",
      district: { total: 10, byReason: { ledger_principal_cap_reached: 3, moderation_hold: 1, output_moderation_block: 2, unknown_principal: 4 } },
      byPrincipal: {
        prn_a: { total: 4, byReason: { ledger_principal_cap_reached: 3, moderation_hold: 1 } },
        prn_b: { total: 2, byReason: { output_moderation_block: 2 } },
      },
      unattributed: { total: 4, byReason: { unknown_principal: 4 } },
    });
    expect(refusalReport("2026-10", [])).toStrictEqual({ period: "2026-10", district: { total: 0, byReason: {} }, byPrincipal: {}, unattributed: { total: 0, byReason: {} } });
  });

  it("accept only machine reason codes, never free text", () => {
    expect(RefusalReason.safeParse("ledger_principal_cap_reached").success).toBe(true);
    for (const text of ["", "Please help me with my essay", "moderation-hold", "a".repeat(81), "x@example.com"]) {
      expect(RefusalReason.safeParse(text).success).toBe(false);
    }
  });
});

describe("bill reconciliation", () => {
  it("matches billed requests by ID and records the variance as adjustment entries", async () => {
    const { ledger } = await aMonthOfUse();
    const historyBefore = await ledger.entries();
    const bill = parseCostExportCsv([
      "request_id,date,provider,model,cost_usd",
      "req-a1,2026-10-05,anthropic,claude-sonnet-example,0.47", // estimated 40, billed 47
      "req-e1,2026-10-05,anthropic,claude-sonnet-example,0.30", // exact
      "req-d1,2026-10-06,openai,gpt-mini-example,0.095", // 9.5 cents, exactly: estimated 12
      "req-failed,2026-10-06,anthropic,claude-sonnet-example,0.03", // voided, yet billed
    ].join("\n"));
    const result = await ledger.reconcile("bill-2026-10", bill);

    expect(result.lines.map((line) => [line.basis.kind === "request" && line.basis.requestId, line.estimatedUsdNano, line.actualUsdNano, line.varianceUsdNano]))
      .toEqual([
        ["req-a1", c(40), c(47), c(7)],
        ["req-e1", c(30), c(30), "0"],
        // Billed amounts are kept exactly, to the nanodollar, rather than rounded to cents.
        ["req-d1", c(12), "95000000", "-25000000"],
        ["req-failed", "0", c(3), c(3)],
      ]);
    expect(result.totals).toEqual({ estimatedUsdNano: c(82), actualUsdNano: "895000000", varianceUsdNano: "75000000", adjustmentUsdNano: "75000000" });
    expect(result.adjustments.map((adjustment) => [adjustment.basis.kind === "request" && adjustment.basis.requestId, adjustment.poolId, adjustment.deltaUsdNano, adjustment.attribution?.principalId]))
      .toEqual([
        ["req-a1", "fpl_nf-bio-fall", c(7), "prn_nf-student-amara"],
        ["req-d1", "fpl_nf-bio-fall", "-25000000", "prn_nf-student-dmitri"],
        ["req-failed", "fpl_nf-high", c(3), "prn_nf-student-dmitri"],
      ]);

    // History is appended to, never edited.
    const after = await ledger.entries();
    expect(after.slice(0, historyBefore.length)).toEqual(historyBefore);
    expect(after.slice(historyBefore.length).every((entry) => entry.type === "adjustment")).toBe(true);

    const report = await ledger.report();
    expectBreakdownsReconcile(report);
    expect(report.byPrincipal["prn_nf-student-amara"]).toMatchObject({ usageUsdNano: c(70), adjustmentUsdNano: c(7), totalUsdNano: c(77) });
    expect(report.byPrincipal["prn_nf-student-dmitri"]).toMatchObject({ usageUsdNano: c(12), adjustmentUsdNano: "5000000", totalUsdNano: "125000000" });
    const balances = await ledger.poolBalances("2026-10");
    expect(balances["fpl_nf-bio-fall"]!.chargedUsdNano).toBe(report.byPool["fpl_nf-bio-fall"]!.totalUsdNano);
  });

  it("is idempotent: re-importing the same bill adds nothing, and a changed bill needs a new run ID", async () => {
    const { ledger } = await aMonthOfUse();
    const csv = "request_id,date,provider,model,cost_usd\nreq-a1,2026-10-05,anthropic,claude-sonnet-example,0.47";
    await ledger.reconcile("bill-1", parseCostExportCsv(csv));
    const count = (await ledger.entries()).length;

    const again = await ledger.reconcile("bill-1", parseCostExportCsv(csv));
    expect(again.adjustments).toEqual([]);
    expect(again.lines[0]).toMatchObject({ varianceUsdNano: c(7), priorAdjustmentUsdNano: c(7), adjustmentUsdNano: "0" });
    expect(await ledger.reconcile("bill-1-reimport", parseCostExportCsv(csv))).toMatchObject({ adjustments: [] });
    expect((await ledger.entries()).length).toBe(count);

    const corrected = parseCostExportCsv(csv.replace("0.47", "0.50"));
    await expect(ledger.reconcile("bill-1", corrected)).rejects.toMatchObject({ code: "conflict" });
    const correction = await ledger.reconcile("bill-1-corrected", corrected);
    expect(correction.adjustments.map((adjustment) => adjustment.deltaUsdNano)).toEqual([c(3)]);
  });

  it("reconciles an ID-less bill by model and day, apportioning the variance across pools", async () => {
    const { ledger } = await aMonthOfUse();
    // On 5 October Sonnet was settled at 40 + 30 from Biology's pool and 25 + 18 from the school pool.
    const result = await ledger.reconcile("invoice-oct", parseCostExportJson({
      format: "educateos.ai-cost-export.v1",
      rows: [
        { date: "2026-10-05", provider: "anthropic", model: "claude-sonnet-example", cost_usd: "0.80" },
        { request_id: "", date: "2026-10-05", provider: "anthropic", model: "claude-sonnet-example", cost_usd: "0.43" },
        { date: "2026-10-07", provider: "anthropic", model: "claude-sonnet-example", cost_usd: "0.05" },
      ],
    }));
    expect(result.lines).toEqual([expect.objectContaining({ estimatedUsdNano: c(113), actualUsdNano: c(123), varianceUsdNano: c(10), adjustmentUsdNano: c(10) })]);
    expect(result.adjustments.map((adjustment) => [adjustment.poolId, adjustment.deltaUsdNano, adjustment.attribution]))
      .toEqual([["fpl_nf-bio-fall", "61946903", undefined], ["fpl_nf-high", "38053097", undefined]]);
    // A billed day with no ledger usage cannot be attributed to a pool; it is reported, not adjusted.
    expect(result.unmatched).toEqual([{ model: SONNET, day: "2026-10-07", actualUsdNano: c(5) }]);

    const report = await ledger.report();
    expectBreakdownsReconcile(report);
    expect(report.unattributed.adjustmentUsdNano).toBe(c(10));
    expect(report.district.totalUsdNano).toBe(c(190));
  });

  it("leaves still-held requests for a later run", async () => {
    const { ledger } = harness();
    await ledger.reserve("req-open", AMARA, BIO_FALL, SONNET, c(50));
    const result = await ledger.reconcile("bill-1", parseCostExportCsv("request_id,date,provider,model,cost_usd\nreq-open,2026-10-05,anthropic,claude-sonnet-example,0.20"));
    expect(result).toMatchObject({ unsettledRequestIds: ["req-open"], adjustments: [], lines: [] });
  });

  it("rejects a malformed export as a whole, naming the line", () => {
    const header = "request_id,date,provider,model,cost_usd";
    expect(() => parseCostExportCsv("id,date,cost\n")).toThrow(/header/);
    expect(() => parseCostExportCsv(`${header}\nreq-1,2026-10-05,anthropic,m,0.1\nreq-2,2026-10-05,mystery,m,0.1`)).toThrow(/line 3/);
    expect(() => parseCostExportCsv(`${header}\nreq-1,2026-10-05,anthropic,m,-0.10`)).toThrow(/line 2/);
    expect(() => parseCostExportCsv(`${header}\nreq-1,2026-10-05,anthropic,m,0.1234567891`)).toThrow();
    expect(() => parseCostExportJson({ format: "educateos.ai-cost-export.v1", rows: [{ date: "2026-10-05", provider: "openai", model: "m", cost_usd: 0.1 }] })).toThrow();
    expect(() => parseCostExportJson({ format: "educateos.ai-cost-export.v1", rows: [], extra: true })).toThrow();
    expect(() => parseCostExportJson({ format: "other.ai-cost-export.v1", rows: [] })).toThrow();
  });

  it("imports an export prepared before the EducateOS rename (SCHO-232)", () => {
    const row = { date: "2026-10-05", provider: "anthropic", model: "claude-sonnet-example", cost_usd: "0.80" } as const;
    expect(parseCostExportJson({ format: "schoolos.ai-cost-export.v1", rows: [row] })) // rename-educateos: keep
      .toEqual(parseCostExportJson({ format: "educateos.ai-cost-export.v1", rows: [row] }));
  });
});
