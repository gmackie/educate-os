import { defineConfig } from "vitest/config";

/** The repro's own Vitest config. Run by run.sh, never by `pnpm test`: one recorded turn, not a check. */
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["repro.test.ts"],
    // The integration tests' setup: it checks the prebuilt Workers exist and tells the harness to
    // use them rather than rebuild.
    globalSetup: ["../../src/global-setup.ts"],
    testTimeout: 15 * 60_000,
    hookTimeout: 180_000,
  },
});
