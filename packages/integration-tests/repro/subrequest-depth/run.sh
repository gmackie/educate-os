#!/usr/bin/env bash
# Records one J4-like agent turn and prints its call chain and edge loop depths. See README.md.
#
#   packages/integration-tests/repro/subrequest-depth/run.sh [--keep-patch] [--no-build]
#
# Env: REPRO_STEPS (13), REPRO_STEP_DELAY_MS (4500), REPRO_REOPEN_AT_MS (53000; 0 for none),
# REPRO_DEPTH_LIMIT (32; 0 to record depths without enforcing).
#
# Applies instrumentation.patch (dev-only, workshop-backend) for the run and reverts it after,
# unless --keep-patch. --no-build boots the Workshop the last build copied into
# workshop-backend/.wrangler/validate, ignoring later source changes. The build step runs the integration tests' prebuild, so the Workers the
# harness boots include the patch.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../../.." && pwd)"
PATCH="$HERE/instrumentation.patch"
keep_patch=false
build=true
for arg in "$@"; do
  case "$arg" in
    --keep-patch) keep_patch=true ;;
    --no-build) build=false ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

cd "$ROOT"
applied=false
if git apply --check "$PATCH" 2>/dev/null; then
  git apply "$PATCH"
  applied=true
elif ! git apply --reverse --check "$PATCH" 2>/dev/null; then
  echo "instrumentation.patch neither applies nor is applied; update it for the current overseer.ts" >&2
  exit 1
fi
revert() {
  if $applied && ! $keep_patch; then git apply --reverse "$PATCH"; fi
}
trap revert EXIT

if $build; then pnpm --filter @gadgets/integration-tests run test:prebuild; fi
pnpm exec vitest run -c "$HERE/vitest.config.ts"
node "$HERE/analyze.ts" "$HERE/out/events.json"
