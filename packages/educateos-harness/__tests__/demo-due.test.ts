import { describe, expect, it } from "vitest";
import { demoDueRule } from "../src/district-app.ts";

const at = (iso: string) => Date.parse(iso);

describe("demoDueRule", () => {
  it("gives two weeks when the term has room", () => {
    expect(demoDueRule("2027-06-04", at("2026-12-07T08:00:00Z"))).toEqual({ kind: "after-install", days: 14 });
  });

  it("ends on or before the term's last day when it ends within two weeks", () => {
    expect(demoDueRule("2026-12-18", at("2026-12-07T08:00:00Z"))).toEqual({ kind: "after-install", days: 10 });
    const due = new Date(at("2026-12-07T08:00:00Z") + 10 * 86_400_000).toISOString().slice(0, 10);
    expect(due <= "2026-12-18").toBe(true);
  });

  it("sets no due date once the term has no whole day left", () => {
    expect(demoDueRule("2026-12-18", at("2026-12-17T12:00:00Z"))).toEqual({ kind: "none" });
    expect(demoDueRule("2026-12-18", at("2027-01-05T12:00:00Z"))).toEqual({ kind: "none" });
  });
});
