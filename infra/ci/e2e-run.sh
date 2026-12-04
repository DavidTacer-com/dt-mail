#!/bin/sh
# One shard of the web e2e suite (TASK-040, ADR-056). Run from apps/web:  sh ../../infra/ci/e2e-run.sh <shard> <of>
# Env: E2E_FULL=true  whole desktop + mobile matrix (release PRs, root or workflow changes).
#      otherwise      desktop project in full; mobile project only for the smoke specs below plus the specs this PR
#                     changed. A release PR (dev -> main) runs the full matrix unless its tree was already tested green
#                     (TASK-040b, ADR-072): then e2e is skipped there and a mobile-only regression in another spec is not caught.
set -eu
shard=${1:?shard} of=${2:?of}
# Layout-critical specs: shell and drawer, thread list, reading pane, composer, message body, the small-fixes layout checks.
SMOKE="shell threads thread-view compose small-fixes mail-body"

if [ "${E2E_FULL:-}" = "true" ]; then
  echo "e2e shard $shard/$of: full matrix (desktop + mobile)"
  exec pnpm exec playwright test --shard="$shard/$of"
fi

list=$SMOKE
# Specs changed by this PR (merge commit: HEAD^1 is the base branch). No usable diff = no extra specs.
for f in $(git diff --no-renames --name-only HEAD^1 HEAD -- e2e 2>/dev/null || true); do
  case "$f" in e2e/*.spec.ts) b=${f#e2e/}; list="$list ${b%.spec.ts}" ;; esac
done
for s in $list; do
  [ -f "e2e/$s.spec.ts" ] || { echo "e2e-run: no spec e2e/$s.spec.ts (fix SMOKE in infra/ci/e2e-run.sh)" >&2; exit 1; }
done
E2E_MOBILE_SPECS=$(printf '%s\n' $list | sort -u | paste -sd, -)
export E2E_MOBILE_SPECS
echo "e2e shard $shard/$of: desktop in full; mobile only for: $E2E_MOBILE_SPECS"
exec pnpm exec playwright test --shard="$shard/$of"
