// MCP 2026-07-28: an AI client that queued a write sends the teacher to #/mcp/<approval ID> to decide it.
import { screen, within } from "@testing-library/dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDistrict } from "./fakeDistrict.ts";
import { renderApp } from "./render.tsx";

const pending = [
  { id: "apr_older", tool: "create_module", input: { title: "Unit 3" } },
  { id: "apr_linked", tool: "create_announcement", input: { title: "Lab tomorrow" } },
];

describe("the approval link an AI client opens", () => {
  const scrolled = vi.fn();
  // jsdom does no layout, so it has no scrollIntoView; record where the page asks to scroll.
  beforeEach(() => {
    scrolled.mockClear();
    Element.prototype.scrollIntoView = function (this: Element) { scrolled(this); };
  });

  it("lists the linked request first and marks it", async () => {
    await renderApp(fakeDistrict({ mcpPending: pending }).client, "#/mcp/apr_linked");
    expect(await screen.findByText("Your AI client is waiting on the request marked below")).toBeTruthy();
    const section = screen.getByRole("region", { name: /Pending approvals/ });
    const first = within(section).getAllByText(/^create_/)[0]!;
    expect(first.textContent).toBe("create_announcement");
    const card = section.querySelector("[aria-current='true']")!;
    expect(within(card as HTMLElement).getByText("Requested just now")).toBeTruthy();
    expect(within(card as HTMLElement).getByRole("button", { name: "Approve" })).toBeTruthy();
    expect(scrolled).toHaveBeenCalledWith(card);
  });

  it("says when the linked request is no longer waiting", async () => {
    await renderApp(fakeDistrict({ mcpPending: pending }).client, "#/mcp/apr_gone");
    expect(await screen.findByText("That request is no longer waiting")).toBeTruthy();
    expect(document.querySelector("[aria-current='true']")).toBeNull();
  });
});
