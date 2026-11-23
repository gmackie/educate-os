// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/dom";
import { STUDENT_NAMES, fakeDistrict } from "../testing/fakeDistrict.ts";
import { renderConsole } from "../testing/renderConsole.tsx";
import { refusalReasonLabel } from "./refusalReasons.ts";

describe("AI usage refusals", () => {
  it("counts the AI call guard's refusals by reason, and people only as a number", async () => {
    const { container } = renderConsole(fakeDistrict({ aiGuard: true }).client, "ai-usage");
    const refusals = await screen.findByRole("region", { name: "Refused requests this month" });
    expect(within(refusals).getByText("The AI call guard refused 9 requests: 6 requests from 2 people in the district, and 3 requests from sign-ins not linked to anyone in it.")).toBeTruthy();
    for (const [reason, n] of [["Personal monthly cap reached", "4"], ["Not linked to anyone in the district", "3"], ["Response withheld: Blocked by the safety check", "2"]]) {
      expect(within(within(refusals).getByRole("row", { name: new RegExp(reason!) })).getByText(n!)).toBeTruthy();
    }
    expect(container.textContent).not.toMatch(/prn_/);
    for (const name of STUDENT_NAMES) expect(container.textContent).not.toContain(name);
  });

  it("has no refusals section when the AI call guard does not run for the district", async () => {
    renderConsole(fakeDistrict().client, "ai-usage");
    await screen.findByRole("region", { name: "By class" });
    expect(screen.queryByRole("region", { name: "Refused requests this month" })).toBeNull();
  });

  it("names a reason code it does not know by the code itself", () => {
    expect(refusalReasonLabel("ledger_principal_cap_reached")).toBe("Personal monthly cap reached");
    expect(refusalReasonLabel("output_moderation_hold")).toBe("Response withheld: Held by the safety check");
    expect(refusalReasonLabel("some_new_reason")).toBe("some_new_reason");
  });
});
