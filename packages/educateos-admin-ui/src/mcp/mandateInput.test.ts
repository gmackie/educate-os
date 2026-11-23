import { describe, expect, it } from "vitest";
import { fakeMandateJws } from "../testing/fakeMandate.ts";
import { readMandateInput } from "./mandateInput.ts";

describe("reading a pasted mandate digest or mandate", () => {
  it("is empty for blank text", () => {
    expect(readMandateInput("  \n")).toEqual({ kind: "empty" });
  });

  it("takes a 64-character hex digest, lowercasing it as the district stores digests", () => {
    expect(readMandateInput(` ${"a".repeat(64)} `)).toEqual({ kind: "digest", digest: "a".repeat(64) });
    expect(readMandateInput("AB".repeat(32))).toEqual({ kind: "digest", digest: "ab".repeat(32) });
  });

  it("refuses a hex string of the wrong length, naming the length", () => {
    const read = readMandateInput("a".repeat(63));
    expect(read.kind).toBe("invalid");
    expect(read.kind === "invalid" && read.message).toMatch(/64 hexadecimal characters/);
  });

  it("refuses text that is neither a digest nor a compact JWS", () => {
    expect(readMandateInput("not a mandate").kind).toBe("invalid");
    expect(readMandateInput("a.b").kind).toBe("invalid");
  });

  it("decodes a mandate JWS into what it grants, without checking its signature", () => {
    const jws = fakeMandateJws();
    const read = readMandateInput(jws);
    expect(read).toEqual({
      kind: "jws",
      jws,
      preview: {
        issuer: "https://attest.example",
        subject: "prn_fk-teacher-1",
        tenant: "dst_fake",
        delegate: "https://agent.example/client",
        actions: ["read", "draft"],
        resources: ["gradebook"],
        purposes: ["grading"],
        validUntil: 4_102_444_800_000,
      },
    });
  });

  it("refuses a JWS that is not an agent mandate, or whose payload is not JSON", () => {
    expect(readMandateInput(fakeMandateJws({ schema: "attest.transaction-approval/v1" })).kind).toBe("invalid");
    expect(readMandateInput(fakeMandateJws({ delegate: "someone" })).kind).toBe("invalid");
    expect(readMandateInput("eyJ9.bm90LWpzb24.c2ln").kind).toBe("invalid");
  });
});
