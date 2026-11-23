// Importing the package leaves the global built-ins as it found them. `jsonld`'s browser bundle
// carries core-js polyfills that install themselves on whichever built-in lacks a method, so
// `data-integrity.ts` loads it on the first canonicalization rather than at import: on Node 24 an
// import put `Uint8Array.prototype.toBase64` in every program importing this package, and jose,
// taking it as native, called it on another realm's arrays and broke the demo's Clever sign-in.
import { describe, expect, it } from "vitest";

const BUILTINS: Record<string, object> = {
  globalThis,
  "Array.prototype": Array.prototype,
  "ArrayBuffer.prototype": ArrayBuffer.prototype,
  "Uint8Array": Uint8Array,
  "Uint8Array.prototype": Uint8Array.prototype,
  "Object": Object,
  "Promise": Promise,
  "String.prototype": String.prototype,
  "Map": Map,
  "Set.prototype": Set.prototype,
  "Iterator": globalThis.Iterator ?? {},
};

function ownKeys(): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(BUILTINS).map(([name, target]) => [name, Reflect.ownKeys(target).map(String).toSorted()]),
  );
}

describe("importing @educateos/portability", () => {
  it("adds nothing to the global built-ins", async () => {
    // zod keeps its registry on globalThis by design; load it first so only this package is measured.
    await import("zod");
    const before = ownKeys();
    await import("../src/index.ts");
    expect(ownKeys()).toEqual(before);
  });
});
