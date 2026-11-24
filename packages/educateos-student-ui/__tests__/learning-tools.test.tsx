// SCHO-179: a class page lists the outside learning tools the class offers, each opened through a
// launch the district starts and the browser follows; nothing shows where there are none, or where
// the district runs no LTI Platform.
import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { ENGLISH, fakeDistrict, READING_K2 } from "./fakeDistrict.ts";
import { fakeLtiPlatform, loginUrlFor, refusal } from "./fakeLtiPlatform.ts";
import { renderApp } from "./render.tsx";

const GEOMETRY = { deploymentId: "pdp_geometry", toolId: "ptl_geometry", name: "Geometry Lab" };
const READER = { deploymentId: "pdp_reader", toolId: "ptl_reader", name: "Story Reader" };

const panel = () => screen.findByRole("region", { name: "Learning tools" });
/** Waits until the class page has loaded, so a section that is absent is absent for good. */
const classLoaded = () => screen.findByRole("heading", { level: 2, name: "Activities" });

describe("learning tools on a class page", () => {
  it("lists the class's tools, and opening one starts a launch and sends the browser to the tool", async () => {
    const lti = fakeLtiPlatform({ [ENGLISH]: [GEOMETRY, READER] });
    const user = userEvent.setup();
    await renderApp(fakeDistrict(), `/courses/${ENGLISH}`, undefined, undefined, { lti });
    const section = await panel();
    expect(within(section).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Geometry Lab", "Story Reader"]);

    await user.click(within(section).getByRole("button", { name: "Open Story Reader" }));
    await waitFor(() => expect(lti.opened).toEqual([loginUrlFor(READER.deploymentId)]));
    expect(lti.launches).toEqual([{ deploymentId: READER.deploymentId, offeringId: ENGLISH }]);
  });

  it("opens a tool from the keyboard", async () => {
    const lti = fakeLtiPlatform({ [ENGLISH]: [GEOMETRY] });
    const user = userEvent.setup();
    await renderApp(fakeDistrict(), `/courses/${ENGLISH}`, undefined, undefined, { lti });
    within(await panel()).getByRole("button", { name: "Open Geometry Lab" }).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(lti.opened).toEqual([loginUrlFor(GEOMETRY.deploymentId)]));
  });

  it("shows nothing when the class offers no tools", async () => {
    const lti = fakeLtiPlatform({});
    await renderApp(fakeDistrict(), `/courses/${ENGLISH}`, undefined, undefined, { lti });
    await classLoaded();
    await waitFor(() => expect(lti.listed()).toBe(1));
    expect(screen.queryByRole("region", { name: "Learning tools" })).toBeNull();
  });

  it.each([
    ["a district with no LTI Platform", refusal(404, "not-found", "This district runs no LTI Platform.")],
    ["a class the student may not list tools in", refusal(403, "forbidden")],
  ])("shows nothing, and no error, for %s", async (_case, error) => {
    const lti = fakeLtiPlatform({ [ENGLISH]: [GEOMETRY] }, { list: error });
    await renderApp(fakeDistrict(), `/courses/${ENGLISH}`, undefined, undefined, { lti });
    await classLoaded();
    await waitFor(() => expect(lti.listed()).toBe(1));
    expect(screen.queryByRole("region", { name: "Learning tools" })).toBeNull();
    expect(screen.queryByText(/learning tools/i)).toBeNull();
  });

  it("says the tools couldn't be loaded when the district fails, and the class page still works", async () => {
    const lti = fakeLtiPlatform({ [ENGLISH]: [GEOMETRY] }, { list: refusal(503, "unavailable") });
    await renderApp(fakeDistrict(), `/courses/${ENGLISH}`, undefined, undefined, { lti });
    expect(within(await panel()).getByRole("alert").textContent).toContain("We couldn't load this class's learning tools");
    expect(screen.getByRole("heading", { level: 2, name: "Activities" })).toBeTruthy();
  });

  it("says a tool couldn't be opened, and stays on the page", async () => {
    const lti = fakeLtiPlatform({ [ENGLISH]: [GEOMETRY] }, { launch: refusal(409, "conflict", "This tool is not available in this class right now.") });
    const user = userEvent.setup();
    await renderApp(fakeDistrict(), `/courses/${ENGLISH}`, undefined, undefined, { lti });
    await user.click(within(await panel()).getByRole("button", { name: "Open Geometry Lab" }));
    const alert = await within(await panel()).findByRole("alert");
    expect(alert.textContent).toContain("We couldn't open Geometry Lab");
    expect(alert.textContent).toContain("This tool is not available in this class right now.");
    expect(lti.opened).toEqual([]);
    expect(within(await panel()).getByRole("button", { name: "Open Geometry Lab" }).hasAttribute("disabled")).toBe(false);
  });

  it("gives a K-2 class large buttons", async () => {
    const lti = fakeLtiPlatform({ [READING_K2]: [READER] });
    await renderApp(fakeDistrict({ youngClass: true }), `/courses/${READING_K2}`, undefined, undefined, { lti });
    const button = within(await panel()).getByRole("button", { name: "Open Story Reader" });
    expect(button.className).toContain("text-lg");
  });

  it("offers no tools where the app has no LTI Platform, as a host that embeds it", async () => {
    await renderApp(fakeDistrict(), `/courses/${ENGLISH}`);
    await classLoaded();
    expect(screen.queryByRole("region", { name: "Learning tools" })).toBeNull();
  });
});
