#!/bin/sh
# Smoke check after a deploy (TASK-003): web /healthz and API /api/v1/health report the expected SHA, / answers 200.
# Usage: smoke.sh <base-url> <expected-sha> [api-base-url]
# Env: SMOKE_TIMEOUT (seconds, default 90), SMOKE_INTERVAL (seconds, default 3).
set -u

if [ $# -lt 2 ] || [ -z "$1" ] || [ -z "$2" ]; then
  echo "usage: smoke.sh <base-url> <expected-sha> [api-base-url]" >&2
  exit 2
fi
base=${1%/}
sha=$2
api=${3:-$base}
api=${api%/}
timeout=${SMOKE_TIMEOUT:-90}
interval=${SMOKE_INTERVAL:-3}
case "$timeout$interval" in
  *[!0-9]*) echo "SMOKE_TIMEOUT and SMOKE_INTERVAL must be whole seconds" >&2; exit 2 ;;
esac

# check <url>: succeeds when the URL answers 200 with status ok and the expected SHA. Sets $last.
check() {
  last=$(curl -sS -m 5 -w '\nHTTP %{http_code}' "$1" 2>&1) || return 1
  printf '%s' "$last" | grep -q '^HTTP 200$' || return 1
  printf '%s' "$last" | grep -qF '"status":"ok"' || return 1
  printf '%s' "$last" | grep -qF "\"sha\":\"$sha\"" || return 1
}

start=$(date +%s)
while :; do
  ok=1
  for url in "$base/healthz" "$api/api/v1/health"; do
    if ! check "$url"; then
      ok=0
      failed=$url
      break
    fi
  done
  [ $ok -eq 1 ] && break
  if [ $(( $(date +%s) - start )) -ge "$timeout" ]; then
    echo "smoke FAILED after ${timeout}s: $failed did not report sha $sha" >&2
    echo "last response:" >&2
    printf '%s\n' "$last" >&2
    exit 1
  fi
  sleep "$interval"
done

# "/" redirects to the app or the sign-in page (TASK-014b): follow at most 3 redirects, stay on the same origin, end on 200.
out=$(curl -sS -m 10 -L --max-redirs 3 -o /dev/null -w '%{http_code} %{url_effective}' "$base/") || out="000 -"
code=${out%% *}
final=${out#* }
case "$final" in
  "$base"/*) ;;
  *) echo "smoke FAILED: $base/ ended on another origin: $final" >&2; exit 1 ;;
esac
if [ "$code" != "200" ]; then
  echo "smoke FAILED: $base/ answered $code (after redirects, at $final)" >&2
  exit 1
fi
echo "smoke OK: web, api and / at $base report sha $sha"
