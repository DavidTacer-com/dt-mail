#!/bin/sh
# Deploy guard (TASK-003, DEVELOPMENT-RULES §9): only main may deploy, and only to prod (ADR-019).
# Usage: guard.sh <git-ref> <environment>   e.g. guard.sh refs/heads/main prod
case "${1:-}:${2:-}" in
  refs/heads/main:prod)
    echo "guard: ${1} -> ${2} allowed"
    exit 0
    ;;
esac
echo "guard: '${1:-}' -> '${2:-}' is not allowed (only refs/heads/main -> prod)" >&2
exit 1
