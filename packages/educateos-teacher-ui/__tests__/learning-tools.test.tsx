// SCHO-179: a class's Learning tools section lists the outside tools the class offers, launched as
// its instructor, and the scores those tools sent, each named by the class roster and approved or
// declined by the teacher. Approved scores appear in the gradebook.
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/dom";
import { fakeDistrict, IDS } from "./fakeDistrict.ts";
import { fakeLtiPlatform, loginUrlFor, pendingScore, refusal } from "./fakeLtiPlatform.ts";
import { onScreen, renderApp } from "./render.tsx";

const PAGE = `#/classes/${IDS.offering}/tools`;
const GEOMETRY = { deploymentId: "pdp_geometry", toolId: "ptl_geometry", name: "Geometry Lab" };

const AMARA_SCORE = pendingScore("apr_amara", IDS.offering, IDS.amara, 8);
const ELENA_SCORE = pendingScore("apr_elena", IDS.offering, IDS.elena, 6.5, { comment: "Finished early." });
const OTHER_CLASS = pendingScore("apr_other", "off_other-class", IDS.noah, 9);

const tools = () => screen.findByRole("region", { name: "Tools in this class" });
const queue = () => screen.findByRole("region", { name: "Tool scores to review" });
const open = async (lti: ReturnType<typeof fakeLtiPlatform>) => {
  const user = await renderApp(fakeDistrict().client, PAGE, undefined, lti);
  await onScreen(/^Learning tools/);
  return user;
};

describe("a class's learning tools", () => {
  it("is a class section, and launches a tool as the class's instructor", async () => {
    const lti = fakeLtiPlatform({ [IDS.offering]: [GEOMETRY] });
    const user = await open(lti);
    const sections = screen.getByRole("navigation", { name: "Class sections" });
    expect(within(sections).getByRole("link", { name: "Learning tools" }).getAttribute("aria-current")).toBe("page");
    expect(document.title).toBe("Learning tools · English 9 · Period 3 · Teacher Studio");

    await user.click(within(await tools()).getByRole("button", { name: "Launch Geometry Lab" }));
    await waitFor(() => expect(lti.opened).toEqual([loginUrlFor(GEOMETRY.deploymentId)]));
    expect(lti.launches).toEqual([{ deploymentId: GEOMETRY.deploymentId, offeringId: IDS.offering }]);
  });

  it("says when the class has no tools", async () => {
    await open(fakeLtiPlatform({}));
    expect(await within(await tools()).findByText("No learning tools in this class")).toBeTruthy();
  });

  it("treats a district with no LTI Platform as no tools and nothing to review, without an error", async () => {
    const lti = fakeLtiPlatform({ [IDS.offering]: [GEOMETRY] }, [AMARA_SCORE]);
    lti.fail("offeringTools", refusal(404, "not-found", "This district runs no LTI Platform."));
    lti.fail("pendingScores", refusal(404, "not-found", "This district runs no LTI Platform."));
    await open(lti);
    expect(await within(await tools()).findByText("No learning tools in this class")).toBeTruthy();
    expect(await within(await queue()).findByText("Nothing to review")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says a launch failed, and the page keeps working", async () => {
    const lti = fakeLtiPlatform({ [IDS.offering]: [GEOMETRY] });
    lti.fail("startLaunch", refusal(403, "forbidden"));
    const user = await open(lti);
    await user.click(within(await tools()).getByRole("button", { name: "Launch Geometry Lab" }));
    expect((await within(await tools()).findByRole("alert")).textContent).toContain("You don't have permission to do that in this class.");
    expect(lti.opened).toEqual([]);
    expect(within(await queue()).getByText("Nothing to review")).toBeTruthy();
  });

  it("shows a load failure with a way to try again", async () => {
    const lti = fakeLtiPlatform({ [IDS.offering]: [GEOMETRY] }, [AMARA_SCORE]);
    lti.fail("pendingScores", refusal(503, "unavailable"));
    const user = await open(lti);
    const panel = await queue();
    await within(panel).findByRole("alert");
    lti.fail("pendingScores", undefined);
    await user.click(within(panel).getByRole("button", { name: "Try again" }));
    expect(await within(await queue()).findByRole("heading", { level: 3, name: "Amara Okafor" })).toBeTruthy();
  });
});

describe("tool scores to review", () => {
  it("lets a teacher approve a tool score on the shared approvals screen", async () => {
    const score = { ...AMARA_SCORE, studentName: "Amara Okafor" };
    const lti = fakeLtiPlatform({}, [score]);
    const user = await renderApp(fakeDistrict().client, "#/mcp", undefined, lti);
    await onScreen(/AI & MCP access/);
    const panel = await queue();
    expect(await within(panel).findByText("English 9 · Period 3")).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: "Approve 8 out of 10 for Amara Okafor from Geometry Lab" }));
    await waitFor(() => expect(lti.approved).toEqual([{ approvalId: score.approvalId, digest: score.digest }]));
  });

  it("lists this class's waiting scores by the roster's names, with the tool, the score and when it arrived", async () => {
    await open(fakeLtiPlatform({}, [AMARA_SCORE, ELENA_SCORE, OTHER_CLASS]));
    const panel = await queue();
    const items = await within(panel).findAllByRole("listitem");
    expect(items.map((item) => within(item).getByRole("heading", { level: 3 }).textContent)).toEqual(["Amara Okafor", "Elena Petrova"]);
    const amara = within(panel).getByRole("listitem", { name: "Amara Okafor" });
    expect(within(amara).getByText("Geometry Lab · Triangles practice")).toBeTruthy();
    expect(within(amara).getByText("8 out of 10")).toBeTruthy();
    expect(within(amara).getByText(/^Received/).querySelector("time")?.getAttribute("dateTime")).toBe(AMARA_SCORE.queuedAt);
    expect(within(panel).getByText("6.5 out of 10")).toBeTruthy();
    expect(within(panel).getByText("The tool's comment: Finished early.")).toBeTruthy();
    // Never an identifier, nor a name from outside the class's roster.
    expect(panel.textContent).not.toContain(IDS.amara);
    expect(panel.textContent).not.toContain("Name the directory has");
    expect(panel.textContent).toContain("Approving adds the score to the class gradebook.");
    expect(within(amara).getByRole("button", { name: "Approve 8 out of 10 for Amara Okafor from Geometry Lab" }).getAttribute("aria-describedby")).toBeTruthy();
  });

  it("says when nothing is waiting", async () => {
    await open(fakeLtiPlatform({}, [OTHER_CLASS]));
    expect(await within(await queue()).findByText("Nothing to review")).toBeTruthy();
  });

  it("approves a score with the digest reviewed, removes it, announces it and moves focus to the next", async () => {
    const lti = fakeLtiPlatform({}, [AMARA_SCORE, ELENA_SCORE]);
    const user = await open(lti);
    const panel = await queue();
    await user.click(await within(panel).findByRole("button", { name: "Approve 8 out of 10 for Amara Okafor from Geometry Lab" }));
    await waitFor(() => expect(within(panel).queryByRole("listitem", { name: "Amara Okafor" })).toBeNull());
    expect(lti.approved).toEqual([{ approvalId: AMARA_SCORE.approvalId, digest: AMARA_SCORE.digest }]);
    expect(document.activeElement).toBe(within(panel).getByRole("listitem", { name: "Elena Petrova" }));
    await waitFor(() => expect(screen.getAllByRole("status").some((s) => s.textContent?.includes("The score is in the gradebook."))).toBe(true));
  });

  it("declines a score with a reason, from the keyboard, and moves focus to the heading once the queue is empty", async () => {
    const lti = fakeLtiPlatform({}, [AMARA_SCORE]);
    const user = await open(lti);
    const panel = await queue();
    within(panel).getByRole("button", { name: "Decline 8 out of 10 for Amara Okafor from Geometry Lab" });
    (await within(panel).findByRole("button", { name: /^Decline/ })).focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Decline this score?" });
    const confirm = within(dialog).getByRole("button", { name: "Decline score" });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Retake scheduled.");
    await user.click(confirm);
    expect(await within(panel).findByText("Nothing to review")).toBeTruthy();
    expect(lti.declined).toEqual([{ approvalId: AMARA_SCORE.approvalId, reason: "Retake scheduled." }]);
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Tool scores to review"));
  });

  it("keeps a score whose approval failed, and says why", async () => {
    const lti = fakeLtiPlatform({}, [AMARA_SCORE]);
    lti.fail("approveScore", refusal(409, "conflict", "The score changed after you reviewed it."));
    const user = await open(lti);
    const panel = await queue();
    await user.click(await within(panel).findByRole("button", { name: /^Approve 8 out of 10/ }));
    const amara = within(panel).getByRole("listitem", { name: "Amara Okafor" });
    expect((await within(amara).findByRole("alert")).textContent).toContain("The score changed after you reviewed it.");
    expect(lti.approved).toEqual([]);
  });
});
