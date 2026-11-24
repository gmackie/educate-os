// Vite+ per-package settings. The kit uses only Web APIs and jose, so the suite runs in Node.
import { withVitestTask } from "@gadgets/scripts/vitest-task";

export default withVitestTask({ run: { tasks: { build: { command: "tsc" } } } }, "vitest run");
