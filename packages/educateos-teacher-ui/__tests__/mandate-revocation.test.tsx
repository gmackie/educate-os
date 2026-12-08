// Attest agent mandates (ADR-0017): a teacher pastes a mandate they gave an AI agent, sees what it
// allows, and revokes it. The pasted mandate is a credential, so it is never logged or kept.
import { screen, waitFor, within } from "@testing-library/dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { previewMandate } from "../src/mcp/mandatePreview.ts";
import { fakeDistrict, IDS } from "./fakeDistrict.ts";
import { renderApp } from "./render.tsx";

const b64url = (value: unknown) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// Still valid whenever the test runs: the panel marks a mandate past its end "(already expired)"
// against the wall clock. On a whole minute, as the panel shows it to the minute.
const VALID_UNTIL = Math.floor((Date.now() + 60 * 86_400_000) / 60_000) * 60_000;
const PAYLOAD = {
  schema: "attest.agent-mandate/v1",
  id: "mdt-1",
  issuer: "https://learn.northfield.example",
  subject: IDS.teacher,
  tenant: IDS.district,
  delegate: { clientId: "https://lesson-helper.example/client", keyThumbprint: "a".repeat(43) },
  audience: "https://learn.northfield.example/mcp",
  actions: ["create_announcement", "list_assignments"],
  constraints: { resources: [`offering:${IDS.offering}`], purposes: ["lesson-planning"], terms: {} },
  issuedAt: Date.UTC(2026, 10, 1),
  validFrom: Date.UTC(2026, 10, 1),
  validUntil: VALID_UNTIL,
  statusRef: "https://learn.northfield.example/status",
  mayDelegate: false,
  maxDelegationDepth: 0,
};
const jwsOf = (payload: unknown) => `${b64url({ alg: "ES256", kid: "k1" })}.${b64url(payload)}.${"s".repeat(86)}`;
const MANDATE = jwsOf(PAYLOAD);

const panel = async () => (await screen.findByRole("heading", { name: "Revoke an agent mandate" })).closest("section")!;
const field = (scope: HTMLElement) => within(scope).getByRole("textbox", { name: "Agent mandate" }) as HTMLTextAreaElement;

afterEach(() => vi.restoreAllMocks());

describe("reading a pasted mandate", () => {
  it("shows its agent, actions, resources and expiry", () => {
    const read = previewMandate(`  ${MANDATE}\n`);
    expect(read).toStrictEqual({
      ok: true,
      mandate: {
        subject: IDS.teacher, issuer: PAYLOAD.issuer, delegate: PAYLOAD.delegate.clientId, actions: PAYLOAD.actions,
        resources: PAYLOAD.constraints.resources, purposes: PAYLOAD.constraints.purposes, validUntil: new Date(VALID_UNTIL),
      },
    });
  });

  it("tells a non-JWS from a signed document that isn't a mandate", () => {
    expect(previewMandate("edum_abc123")).toStrictEqual({ ok: false, problem: "not-jws" });
    expect(previewMandate("a.%%%.c")).toStrictEqual({ ok: false, problem: "not-jws" });
    expect(previewMandate("a.bm90LWpzb24.c")).toStrictEqual({ ok: false, problem: "not-jws" });
    expect(previewMandate(jwsOf({ ...PAYLOAD, schema: "attest.agent-approval/v1" }))).toStrictEqual({ ok: false, problem: "not-mandate" });
    expect(previewMandate(jwsOf({ ...PAYLOAD, actions: "all" }))).toStrictEqual({ ok: false, problem: "not-mandate" });
  });
});

describe("revoking an agent mandate", () => {
  it("previews, confirms, revokes and clears the pasted mandate without logging or keeping it", async () => {
    const logged = [vi.spyOn(console, "log"), vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error"), vi.spyOn(console, "debug")];
    const district = fakeDistrict();
    const user = await renderApp(district.client, "#/mcp");
    const section = await panel();
    const revoke = within(section).getByRole("button", { name: "Revoke mandate" });
    expect(revoke.hasAttribute("disabled")).toBe(true);

    await user.click(field(section));
    await user.paste(MANDATE);
    expect(within(section).getByText(PAYLOAD.delegate.clientId)).toBeTruthy();
    expect(within(section).getByText("create_announcement")).toBeTruthy();
    expect(within(section).getByText(`offering:${IDS.offering}`)).toBeTruthy();
    expect(within(section).getByText(new Date(VALID_UNTIL).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }))).toBeTruthy();
    expect(within(section).queryByText("This mandate wasn't issued for you")).toBeNull();

    await user.click(revoke);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(`${PAYLOAD.delegate.clientId} will no longer be able to act for you`);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(district.callsTo("teacher.revokeAgentMandate")).toStrictEqual([]);

    await user.click(revoke);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, revoke" }));
    expect(await within(section).findByText("Mandate revoked")).toBeTruthy();
    expect(district.callsTo("teacher.revokeAgentMandate").map((c) => c.input.body)).toStrictEqual([{ mandate: MANDATE }]);
    expect(field(section).value).toBe("");

    const kept = [...Object.values({ ...localStorage }), ...Object.values({ ...sessionStorage }), window.location.href];
    expect(kept.some((value) => value.includes(MANDATE.split(".")[1]!))).toBe(false);
    for (const spy of logged) expect(JSON.stringify(spy.mock.calls)).not.toContain(MANDATE.split(".")[1]!);
  });

  it("says when what was pasted isn't a mandate", async () => {
    const user = await renderApp(fakeDistrict().client, "#/mcp");
    const section = await panel();
    await user.click(field(section));
    await user.paste("edum_not-a-mandate");
    expect(within(section).getByText(/That isn't a mandate/)).toBeTruthy();
    expect(within(section).getByRole("button", { name: "Revoke mandate" }).hasAttribute("disabled")).toBe(true);
  });

  it("warns before sending a mandate that names someone else", async () => {
    const user = await renderApp(fakeDistrict().client, "#/mcp");
    const section = await panel();
    await user.click(field(section));
    await user.paste(jwsOf({ ...PAYLOAD, subject: "prn_nf-teacher-chen" }));
    expect(await within(section).findByText("This mandate wasn't issued for you")).toBeTruthy();
  });

  it("explains a refusal", async () => {
    const district = fakeDistrict({
      failures: { "teacher.revokeAgentMandate": { status: 403, body: { code: "forbidden", message: "You can revoke only agent mandates you are the subject of." } } },
    });
    const user = await renderApp(district.client, "#/mcp");
    const section = await panel();
    await user.click(field(section));
    await user.paste(MANDATE);
    await user.click(within(section).getByRole("button", { name: "Revoke mandate" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, revoke" }));
    const alert = await within(section).findByRole("alert");
    expect(alert.textContent).toContain("The district didn't revoke it");
    expect(alert.textContent).toContain("You can revoke only agent mandates you are the subject of.");
    // The teacher can fix and try again without pasting it again.
    expect(field(section).value).toBe(MANDATE);
  });

  it("shows a district failure in plain words", async () => {
    const district = fakeDistrict({
      failures: { "teacher.revokeAgentMandate": { status: 503, body: { code: "unavailable", message: "down", correlationId: "req-9" } } },
    });
    const user = await renderApp(district.client, "#/mcp");
    const section = await panel();
    await user.click(field(section));
    await user.paste(MANDATE);
    await user.click(within(section).getByRole("button", { name: "Revoke mandate" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, revoke" }));
    await waitFor(() => expect(within(section).getByRole("alert").textContent).toContain("The district didn't answer."));
  });
});
