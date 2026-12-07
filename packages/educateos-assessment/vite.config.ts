// Vite+ per-package settings. The suite runs in Node: it checks the record-format helper and that
// the deprecated re-exports are the `@educateos/lms-records` originals.
import { withVitestTask } from "@gadgets/scripts/vitest-task";

export default withVitestTask({
  run: {
    tasks: {
      // A pure typecheck: the root tsconfig sets `noEmit`.
      build: { command: "tsc" },
    },
  },
}, "vitest run");
