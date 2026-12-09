#!/bin/sh
# Finds an earlier, green CI run that tested exactly <tree> (TASK-040b, ADR-072). A release PR (dev -> main) whose merge
# tree was already tested skips verify, integration and e2e; images and rehearse-reuse still run.
# Usage: find-tested.sh <owner/repo> <tree-sha>   -> prints "<run id> <full>" (full=1: that run ran the whole e2e matrix)
#   env: GH_TOKEN (actions: read); run inside a clone whose remote `origin` is the repository (shallow is fine: the script
#   fetches the history of dev and main without file contents).
# Prints the run id and `full` (1 or 0) and exits 0 only when, for an artifact `ci-tested-<tree>`:
#   - the artifact is not expired and is small (a claim file, nothing else);
#   - its run, as the API reports it, is this repository's `.github/workflows/ci.yml` on `pull_request`, from this repository
#     (never a fork), completed with conclusion `success`, and not the current run;
#   - the claim names a base and a head commit (and `full=1` when the run executed the whole desktop + mobile e2e matrix,
#     TASK-040c; absent or anything else = 0: the caller then still runs e2e); the head equals the run's head commit as the API reports it;
#   - the base is a commit of `dev` or `main` (ancestor of the branch tip);
#   - `git merge-tree` of base and head, computed here, merges cleanly into exactly <tree>.
# The claim only says which base the run merged with; it is never believed for the tree. Anything else (no artifact, a
# failed lookup or fetch, a mismatch) exits 1: the caller runs every test. Exit 2: bad usage.
set -u
repo=${1:-}
tree=${2:-}
case "$repo" in *[!A-Za-z0-9._/-]* | "" | */*/* | /* | */) echo "find-tested: bad repository '$repo'" >&2; exit 2 ;; esac
case "$repo" in */*) ;; *) echo "find-tested: bad repository '$repo'" >&2; exit 2 ;; esac
hex40() { case "$1" in "" | *[!0-9a-f]*) return 1 ;; esac; [ "${#1}" -eq 40 ]; }
hex40 "$tree" || { echo "find-tested: tree must be 40 lowercase hex characters" >&2; exit 2; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Newest first. Only plain numbers reach the shell: "<artifact id> <run id> <size>".
gh api "repos/$repo/actions/artifacts?name=ci-tested-$tree&per_page=30" \
  --jq '.artifacts[] | select(.expired == false) | "\(.id) \(.workflow_run.id) \(.size_in_bytes)"' > "$work/list" 2>/dev/null \
  || { echo "find-tested: artifact lookup failed" >&2; exit 1; }

history=""
fetch_history() {
  [ -n "$history" ] && return 0
  history=done
  # Commits and trees only (no file contents); blobs the merge needs are fetched on demand.
  if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = true ]; then unshallow=--unshallow; else unshallow=; fi
  git fetch -q --no-tags --filter=blob:none $unshallow origin \
    +refs/heads/dev:refs/remotes/origin/dev +refs/heads/main:refs/remotes/origin/main 2>/dev/null \
    || { echo "find-tested: fetching the history of dev and main failed" >&2; history=failed; }
}

while read -r aid rid size <&3; do
  case "$aid$rid$size" in "" | *[!0-9]*) continue ;; esac
  [ "$rid" != "${GITHUB_RUN_ID:-}" ] || continue
  [ "$size" -le 4096 ] || continue
  run=$(gh api "repos/$repo/actions/runs/$rid" \
    --jq '[.status, .conclusion, .event, (.path | split("@")[0]), .head_repository.full_name, .head_sha] | @tsv' 2>/dev/null) || continue
  status=$(printf '%s' "$run" | cut -f1); conclusion=$(printf '%s' "$run" | cut -f2); event=$(printf '%s' "$run" | cut -f3)
  path=$(printf '%s' "$run" | cut -f4); head_repo=$(printf '%s' "$run" | cut -f5); run_head=$(printf '%s' "$run" | cut -f6)
  [ "$status" = completed ] && [ "$conclusion" = success ] && [ "$event" = pull_request ] || continue
  [ "$path" = ".github/workflows/ci.yml" ] && [ "$head_repo" = "$repo" ] || continue
  hex40 "$run_head" || continue

  # The claim: two lines `base=<sha>` and `head=<sha>`, written by that run's ci-ok job.
  gh api "repos/$repo/actions/artifacts/$aid/zip" > "$work/claim.zip" 2>/dev/null || continue
  unzip -p "$work/claim.zip" tested.txt 2>/dev/null | head -c 512 > "$work/claim" || continue
  base=$(sed -n 's/^base=//p' "$work/claim" | head -n 1)
  head=$(sed -n 's/^head=//p' "$work/claim" | head -n 1)
  full=$(sed -n 's/^full=//p' "$work/claim" | head -n 1)
  [ "$full" = 1 ] || full=0
  hex40 "$base" && hex40 "$head" || continue
  [ "$head" = "$run_head" ] || { echo "find-tested: run $rid: claimed head is not the run's head" >&2; continue; }

  fetch_history
  [ "$history" = done ] || exit 1
  git fetch -q --no-tags --filter=blob:none origin "$base" "$head" 2>/dev/null || continue
  if ! git merge-base --is-ancestor "$base" refs/remotes/origin/dev 2>/dev/null \
    && ! git merge-base --is-ancestor "$base" refs/remotes/origin/main 2>/dev/null; then
    echo "find-tested: run $rid: base $base is not on dev or main" >&2; continue
  fi
  merged=$(git merge-tree --write-tree "$base" "$head" 2>/dev/null) || { echo "find-tested: run $rid: merge has conflicts" >&2; continue; }
  merged=$(printf '%s\n' "$merged" | head -n 1)
  [ "$merged" = "$tree" ] || { echo "find-tested: run $rid tested tree $merged, not $tree" >&2; continue; }
  echo "$rid $full"
  exit 0
done 3< "$work/list"
echo "find-tested: no green run tested tree $tree" >&2
exit 1
