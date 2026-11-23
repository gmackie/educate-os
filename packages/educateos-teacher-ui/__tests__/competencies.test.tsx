// Competency attainments (ADR-0009 A2): a class's Competencies screen lists who attained what and
// in which state, lets the teacher approve a suggestion or withdraw a record, and records new ones.
import { screen, waitFor, within } from "@testing-library/dom";
import { describe, expect, it } from "vitest";
import type { DistrictApiClient } from "@educateos/api-client";
import { fakeDistrict, GOALS, IDS } from "./fakeDistrict.ts";
import { onScreen, renderApp } from "./render.tsx";

const HASH = `#/classes/${IDS.offering}/competencies`;
const CHEN = "prn_nf-teacher-chen";
const CO_TEACHER = {
  enrollment: { id: "enr_nf-teacher-chen", districtId: IDS.district, offeringId: IDS.offering, principalId: CHEN, role: "teacher", status: "active" },
  displayName: "Li Chen",
};

const attainment = (n: number, goal: (typeof GOALS)[number], status: "suggested" | "approved" | "withdrawn", proposed: { by: string; channel: string }) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  revision: 1,
  offeringId: IDS.offering,
  studentPrincipalId: IDS.amara,
  competency: goal,
  evidenceSubmissionIds: [],
  status,
  proposed: { ...proposed, at: "2026-11-20T10:00:00.000Z" },
  ...(status === "suggested" ? {} : { approved: { by: IDS.teacher, at: "2026-11-20T11:00:00.000Z" } }),
  ...(status === "withdrawn" ? { withdrawn: { by: IDS.teacher, at: "2026-11-21T11:00:00.000Z" } } : {}),
});

const [W1, W2] = GOALS as [(typeof GOALS)[number], (typeof GOALS)[number]];
const FROM_AGENT = attainment(1, W1, "suggested", { by: IDS.teacher, channel: "agent" });
const FROM_CO_TEACHER = attainment(2, W2, "suggested", { by: CHEN, channel: "http" });

const rowsOf = (table: HTMLElement) =>
  within(table).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").slice(0, 4).map((cell) => cell.textContent));

const unavailable = { status: 503, body: { code: "unavailable" as const, message: "down", correlationId: "req-7" } };

describe("the Competencies screen", () => {
  it("says what it is waiting for", async () => {
    const district = fakeDistrict();
    // Everything answers except the competency records.
    const client: DistrictApiClient = {
      call: ((name: string, ...args: unknown[]) =>
        name === "teacher.competencyAttainments" ? new Promise(() => {}) : (district.client.call as (...a: unknown[]) => unknown)(name, ...args)) as DistrictApiClient["call"],
    };
    await renderApp(client, HASH);
    await waitFor(() => expect(screen.getAllByRole("status").some((s) => s.textContent === "Loading competency records…")).toBe(true));
  });

  it("explains an empty class and that only approved records reach the CLR", async () => {
    await renderApp(fakeDistrict().client, HASH);
    await onScreen("Competencies · English 9 · Period 3");
    expect(await screen.findByText("No competency records yet")).toBeTruthy();
    expect(screen.getByText("Only approved competencies appear in a student's learner record (CLR)")).toBeTruthy();
  });

  it("shows a plain-words error and recovers on Try again", async () => {
    const district = fakeDistrict({ failures: { "teacher.competencyAttainments": unavailable } });
    const user = await renderApp(district.client, HASH);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The district didn't answer.");
    district.fail("teacher.competencyAttainments", undefined);
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No competency records yet")).toBeTruthy();
  });

  it("lists each record's state and who suggested it", async () => {
    const district = fakeDistrict({
      extraRoster: [CO_TEACHER],
      attainments: [FROM_CO_TEACHER, FROM_AGENT, { ...attainment(3, W1, "withdrawn", { by: IDS.teacher, channel: "http" }), studentPrincipalId: IDS.elena }],
    });
    await renderApp(district.client, HASH);
    const table = await screen.findByRole("table", { name: "Competency records in English 9 · Period 3" });
    expect(rowsOf(table)).toStrictEqual([
      ["Amara Okafor", `CCSS-ELA W.9-10.1${W1.statement}`, "Suggested", "An AI agent"],
      ["Amara Okafor", `CCSS-ELA W.9-10.2${W2.statement}`, "Suggested", "Li Chen (co-teacher)"],
      ["Elena Petrova", `CCSS-ELA W.9-10.1${W1.statement}`, "Withdrawn", "You"],
    ]);
    expect(screen.getByText("2 waiting for you")).toBeTruthy();
    // A withdrawn record has nothing left to do.
    expect(within(within(table).getAllByRole("row")[3]!).queryByRole("button")).toBeNull();
  });

  it("approves a suggestion", async () => {
    const district = fakeDistrict({ attainments: [FROM_AGENT] });
    const user = await renderApp(district.client, HASH);
    await user.click(await screen.findByRole("button", { name: "Approve CCSS-ELA W.9-10.1 for Amara Okafor" }));
    const table = screen.getByRole("table");
    await waitFor(() => expect(rowsOf(table)[0]![2]).toBe("Approved"));
    expect(district.callsTo("teacher.approveCompetencyAttainment").map((c) => c.input.params)).toStrictEqual([{ offeringId: IDS.offering, attainmentId: FROM_AGENT.id }]);
    expect(screen.queryByRole("button", { name: /^Approve / })).toBeNull();
  });

  it("withdraws only after the teacher confirms", async () => {
    const district = fakeDistrict({ attainments: [attainment(1, W1, "approved", { by: IDS.teacher, channel: "http" })] });
    const user = await renderApp(district.client, HASH);
    await user.click(await screen.findByRole("button", { name: "Withdraw CCSS-ELA W.9-10.1 for Amara Okafor" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("no longer appears in Amara Okafor's learner record (CLR)");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(district.callsTo("teacher.withdrawCompetencyAttainment")).toStrictEqual([]);

    await user.click(screen.getByRole("button", { name: "Withdraw CCSS-ELA W.9-10.1 for Amara Okafor" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, withdraw" }));
    await waitFor(() => expect(rowsOf(screen.getByRole("table"))[0]![2]).toBe("Withdrawn"));
    expect(district.callsTo("teacher.withdrawCompetencyAttainment")).toHaveLength(1);
  });

  it("says who may act when the district refuses", async () => {
    const district = fakeDistrict({
      attainments: [FROM_AGENT],
      failures: { "teacher.approveCompetencyAttainment": { status: 403, body: { code: "forbidden", message: "Only a teacher of this class can do this with its competency records." } } },
    });
    const user = await renderApp(district.client, HASH);
    await user.click(await screen.findByRole("button", { name: /^Approve / }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The district didn't allow that");
    expect(alert.textContent).toContain("Only a teacher of this class can do this with its competency records.");
    expect(alert.textContent).toContain("AI agents can only suggest a competency");
    expect(rowsOf(screen.getByRole("table"))[0]![2]).toBe("Suggested");
  });

  it("records a competency for an enrolled student, not offering one they already have", async () => {
    const district = fakeDistrict({ attainments: [attainment(1, W1, "approved", { by: IDS.teacher, channel: "http" })] });
    const user = await renderApp(district.client, HASH);
    const form = (await screen.findByRole("heading", { name: "Record a competency" })).closest("section")!;
    await user.click(within(form).getByRole("combobox", { name: "Student" }));
    // Only students still enrolled are offered.
    expect(screen.queryByRole("option", { name: "Elena Petrova" })).toBeNull();
    await user.click(await screen.findByRole("option", { name: "Amara Okafor" }));
    await user.click(within(form).getByRole("combobox", { name: "Competency" }));
    expect(screen.queryByRole("option", { name: new RegExp("W\\.9-10\\.1 ") })).toBeNull();
    await user.click(await screen.findByRole("option", { name: `CCSS-ELA W.9-10.2 · ${W2.statement}` }));
    await user.click(within(form).getByRole("button", { name: "Record competency" }));

    await waitFor(() => expect(rowsOf(screen.getByRole("table"))).toHaveLength(2));
    expect(district.callsTo("teacher.recordCompetencyAttainment").map((c) => c.input.body)).toStrictEqual([
      { studentId: IDS.amara, frameworkKey: W2.frameworkKey, competencyUri: W2.competencyUri },
    ]);
    expect(rowsOf(screen.getByRole("table"))[1]!.slice(2)).toStrictEqual(["Approved", "You"]);
  });

  it("explains why there is nothing to record when no standards fit", async () => {
    await renderApp(fakeDistrict({ learningGoals: { goals: [], approvedReleases: 0 } }).client, HASH);
    expect(await screen.findByText(/hasn't approved any learning standards yet/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Record competency" })).toBeNull();
  });

  it("is a section of the class", async () => {
    const user = await renderApp(fakeDistrict().client, `#/classes/${IDS.offering}/roster`);
    await user.click(await screen.findByRole("link", { name: "Competencies" }));
    await onScreen(/^Competencies/);
    expect(window.location.hash).toBe(HASH);
  });
});
