#!/bin/sh
# Tests for guard.sh. Run: sh infra/deploy/guard.test.sh
set -u
guard="$(dirname "$0")/guard.sh"
fails=0
expect() { # expect <0|1> <ref> <env>
  sh "$guard" "$2" "$3" >/dev/null 2>&1
  got=$?
  if [ "$got" -eq "$1" ]; then echo "ok   $2 -> $3 (exit $got)"; else echo "FAIL $2 -> $3: exit $got, want $1"; fails=$((fails + 1)); fi
}
expect 0 refs/heads/main prod
expect 1 refs/heads/dev prod
expect 1 refs/heads/main dev
expect 1 refs/heads/feat/TASK-003b-prod-deploy prod
expect 1 refs/tags/v1 prod
expect 1 "refs/heads/main " prod
expect 1 "" prod
expect 1 refs/heads/main ""
expect 1 "" ""
[ "$fails" -eq 0 ] && echo "guard.test: all passed" || { echo "guard.test: $fails failed"; exit 1; }
