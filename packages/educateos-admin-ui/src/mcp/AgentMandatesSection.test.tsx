// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/dom";
import { FAKE_MANDATE_JWS_DIGEST, fakeDistrict } from "../testing/fakeDistrict.ts";
import { fakeMandateJws } from "../testing/fakeMandate.ts";
import { renderConsole } from "../testing/renderConsole.tsx";

const OLDER = "1".repeat(64);
const NEWER = "2".repeat(64);
const REVOKED = [
  { digest: OLDER, revokedBy: "prn_fk-teacher-1" as never, revokedAt: "2026-11-01T10:00:00.000Z", via: "subject" as const },
  { digest: NEWER, revokedBy: "prn_fk-admin" as never, revokedAt: "2026-11-20T10:00:00.000Z", via: "admin" as const },
];

const section = async () => screen.findByRole("region", { name: "Agent mandates" });

describe("Agent mandate revocation", () => {
  it("explains that revocation is immediate and permanent, and says when nothing is revoked", async () => {
    renderConsole(fakeDistrict().client, "mcp");
    const region = await section();
    expect(within(region).getByText(/checks revocations on every MCP call/)).toBeTruthy();
    expect(within(region).getByText(/cannot be undone/)).toBeTruthy();
    expect(await within(region).findByText("No mandates revoked")).toBeTruthy();
  });

  it("lists revocations newest first with a truncated, copyable digest, who revoked it and on what authority", async () => {
    renderConsole(fakeDistrict({ agentMandates: { revocations: REVOKED } }).client, "mcp");
    const table = await screen.findByRole("table", { name: "Revoked agent mandates" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("222222222222…222222")).toBeTruthy();
    expect(within(rows[0]!).getByText("District admin")).toBeTruthy();
    expect(within(rows[0]!).getByText("prn_fk-admin")).toBeTruthy();
    expect(within(rows[1]!).getByText("Its subject")).toBeTruthy();
    expect(within(rows[0]!).getByRole("button", { name: /Copy digest/ })).toBeTruthy();
  });

  it("shows the district's error when the revocations cannot be read", async () => {
    renderConsole(fakeDistrict({ agentMandates: { revocations: "unreadable" } }).client, "mcp");
    const region = await section();
    expect(await within(region).findByText("Could not load agent mandate revocations")).toBeTruthy();
    expect(within(region).getByText(/could not be read\. \(reference req-mandates\)/)).toBeTruthy();
  });

  it("validates a digest before it can be revoked", async () => {
    const { user } = renderConsole(fakeDistrict().client, "mcp");
    const region = await section();
    const button = within(region).getByRole("button", { name: "Revoke mandate" });
    expect(button.hasAttribute("disabled")).toBe(true);
    await user.type(within(region).getByLabelText("Mandate digest or mandate"), "abc123");
    expect(within(region).getByText(/64 hexadecimal characters/)).toBeTruthy();
    expect(button.hasAttribute("disabled")).toBe(true);
  });

  it("revokes by digest only after confirmation, then lists it", async () => {
    const district = fakeDistrict();
    const { user } = renderConsole(district.client, "mcp");
    const region = await section();
    await user.type(within(region).getByLabelText("Mandate digest or mandate"), "3".repeat(64));
    await user.click(within(region).getByRole("button", { name: "Revoke mandate" }));

    const confirm = await screen.findByRole("alertdialog", { name: "Revoke this agent mandate?" });
    expect(district.calls.some((c) => c.name === "admin.revokeAgentMandate")).toBe(false);
    await user.click(within(confirm).getByRole("button", { name: "Revoke permanently" }));

    expect(await within(region).findByText("Mandate revoked")).toBeTruthy();
    expect(district.calls.find((c) => c.name === "admin.revokeAgentMandate")?.input).toEqual({ body: { digest: "3".repeat(64) } });
    const table = await within(region).findByRole("table", { name: "Revoked agent mandates" });
    expect(within(table).getByText("333333333333…333333")).toBeTruthy();
    expect((within(region).getByLabelText("Mandate digest or mandate") as HTMLTextAreaElement).value).toBe("");
  });

  it("sends nothing when the confirmation is cancelled", async () => {
    const district = fakeDistrict();
    const { user } = renderConsole(district.client, "mcp");
    const region = await section();
    await user.type(within(region).getByLabelText("Mandate digest or mandate"), "3".repeat(64));
    await user.click(within(region).getByRole("button", { name: "Revoke mandate" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(district.calls.some((c) => c.name === "admin.revokeAgentMandate")).toBe(false);
  });

  it("says when the digest was already revoked", async () => {
    const { user } = renderConsole(fakeDistrict({ agentMandates: { revocations: REVOKED } }).client, "mcp");
    const region = await section();
    await screen.findByRole("table", { name: "Revoked agent mandates" });
    await user.type(within(region).getByLabelText("Mandate digest or mandate"), OLDER);
    await user.click(within(region).getByRole("button", { name: "Revoke mandate" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Revoke permanently" }));
    expect(await within(region).findByText("Already revoked")).toBeTruthy();
  });

  it("previews a pasted mandate before confirming, sends it once and never logs it", async () => {
    const log = vi.spyOn(console, "log");
    const district = fakeDistrict();
    const { user } = renderConsole(district.client, "mcp");
    const region = await section();
    const jws = fakeMandateJws();
    const field = within(region).getByLabelText("Mandate digest or mandate");
    await user.click(field);
    await user.paste(jws);

    const preview = within(region).getByLabelText("Mandate preview");
    expect(within(preview).getByText("https://attest.example")).toBeTruthy();
    expect(within(preview).getByText("prn_fk-teacher-1")).toBeTruthy();
    expect(within(preview).getByText("https://agent.example/client")).toBeTruthy();
    expect(within(preview).getByText("read, draft")).toBeTruthy();
    expect(within(preview).getByText("gradebook")).toBeTruthy();

    await user.click(within(region).getByRole("button", { name: "Revoke mandate" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(within(confirm).getByText("https://agent.example/client")).toBeTruthy();
    await user.click(within(confirm).getByRole("button", { name: "Revoke permanently" }));

    expect(await within(region).findByText("Mandate revoked")).toBeTruthy();
    const sent = district.calls.filter((c) => c.name === "admin.revokeAgentMandate");
    expect(sent).toEqual([{ name: "admin.revokeAgentMandate", input: { body: { mandate: jws } } }]);
    expect(await within(region).findByText(`${FAKE_MANDATE_JWS_DIGEST.slice(0, 12)}…${FAKE_MANDATE_JWS_DIGEST.slice(-6)}`, { selector: "td *" })).toBeTruthy();
    expect(document.body.textContent).not.toContain(jws);
    expect(JSON.stringify(localStorage)).not.toContain(jws.split(".")[1]);
    expect(log.mock.calls.flat().join(" ")).not.toContain(jws.split(".")[1]);
    log.mockRestore();
  });

  it("shows the district's refusal when the caller may not revoke", async () => {
    const { user } = renderConsole(fakeDistrict({ agentMandates: { refuseRevoke: true } }).client, "mcp");
    const region = await section();
    await user.type(within(region).getByLabelText("Mandate digest or mandate"), "4".repeat(64));
    await user.click(within(region).getByRole("button", { name: "Revoke mandate" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Revoke permanently" }));
    expect(await within(region).findByText("Could not revoke the mandate")).toBeTruthy();
    expect(within(region).getByText(/Only a district administrator can revoke this agent mandate/)).toBeTruthy();
    await waitFor(() => expect(within(region).queryByText("Mandate revoked")).toBeNull());
  });

  it("is not shown to a person who is not an administrator", async () => {
    const district = fakeDistrict({ caller: "not-administrator" });
    renderConsole(district.client, "mcp");
    expect(await screen.findByText(/not an administrator/i)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Agent mandates" })).toBeNull();
  });
});
