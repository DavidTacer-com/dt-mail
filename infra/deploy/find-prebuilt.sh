#!/bin/sh
# Finds the CI run that already built and validated the exact tree about to be deployed (TASK-040, ADR-056).
# Usage: find-prebuilt.sh <owner/repo> <tree-sha>      env: GH_TOKEN (actions: read)
# Prints the run id and exits 0 when ALL of these hold for an artifact `dt-mail-images-<tree>`:
#   - not expired;
#   - its run is the repository's own `.github/workflows/ci.yml` on `pull_request` (a fork's run never qualifies),
#     completed with conclusion `success` (every job, e2e included, passed);
#   - the run's head commit has exactly this tree, as GitHub reports it (never the artifact's own claim).
# Anything else (no artifact, a failed lookup, a mismatch) exits 1: the caller builds from source. Exit 2: bad usage.
set -u
repo=${1:-}
tree=${2:-}
case "$repo" in *[!A-Za-z0-9._/-]* | "" | */*/* | /* | */) echo "find-prebuilt: bad repository '$repo'" >&2; exit 2 ;; esac
case "$repo" in */*) ;; *) echo "find-prebuilt: bad repository '$repo'" >&2; exit 2 ;; esac
case "$tree" in "" | *[!0-9a-f]*) echo "find-prebuilt: tree must be lowercase hex" >&2; exit 2 ;; esac
[ "${#tree}" -eq 40 ] || { echo "find-prebuilt: tree must have 40 characters" >&2; exit 2; }

# Newest first; the API returns them that way. Only ids and plain numbers reach the shell.
ids=$(gh api "repos/$repo/actions/artifacts?name=dt-mail-images-$tree&per_page=30" \
  --jq '.artifacts[] | select(.expired == false) | .workflow_run.id' 2>/dev/null) || { echo "find-prebuilt: artifact lookup failed" >&2; exit 1; }

for id in $ids; do
  case "$id" in "" | *[!0-9]*) continue ;; esac
  run=$(gh api "repos/$repo/actions/runs/$id" \
    --jq '[.status, .conclusion, .event, (.path | split("@")[0]), .head_repository.full_name, .head_sha] | @tsv' 2>/dev/null) || continue
  status=$(printf '%s' "$run" | cut -f1); conclusion=$(printf '%s' "$run" | cut -f2); event=$(printf '%s' "$run" | cut -f3)
  path=$(printf '%s' "$run" | cut -f4); head_repo=$(printf '%s' "$run" | cut -f5); head_sha=$(printf '%s' "$run" | cut -f6)
  [ "$status" = completed ] && [ "$conclusion" = success ] && [ "$event" = pull_request ] || continue
  [ "$path" = ".github/workflows/ci.yml" ] && [ "$head_repo" = "$repo" ] || continue
  case "$head_sha" in "" | *[!0-9a-f]*) continue ;; esac
  head_tree=$(gh api "repos/$repo/commits/$head_sha" --jq '.commit.tree.sha' 2>/dev/null) || continue
  [ "$head_tree" = "$tree" ] || continue
  echo "$id"
  exit 0
done
echo "find-prebuilt: no validated build for tree $tree" >&2
exit 1
