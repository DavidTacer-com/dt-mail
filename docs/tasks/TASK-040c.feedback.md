# TASK-040c feedback
Status: built on the PR; the release-PR branch of the workflow can only show on a real `dev → main` PR (unit tests below)

## Models used (part — tier — subagent yes/no)
- Design, CI script and tests, ThreadList fix, e2e, docs — Sonnet tier — no.

## What I implemented
- Claim `full=1|0`; `find-tested.sh` prints `<run id> <full>`; `changes` keeps e2e on a hit unless `full=1`.
- `ThreadList` navigation coalescing (`nav`: one replace in flight, latest wanted address wins).
- e2e for quick keys with slow navigation; the per-key URL wait removed from the keys spec.

## Proof (real output, this session)
- `sh infra/ci/find-tested.test.sh`: all passed (new `full` cases included).
- Old `ThreadList` + new spec: fails — after ArrowDown, ArrowUp back to the row the URL still shows, the URL ended on the other
  row (`Expected …001004, Received …001005`): the old code skipped the replace because `id === openId` read the lagging URL.
  This, not out-of-order resolution, was the real bug (Next serialises replaces in order; a burst alone passes on the old code).
- New `ThreadList`: `threads-in-list`, `threads`, `list-keys`, `range-select`, `unread-sticky`, `drafts-discard` specs pass
  (desktop; threads-in-list and threads also on mobile). `tsc --noEmit` and eslint on the touched files clean.

## Choice for (1) and why
Claim-based `full` check, not "always run full mobile e2e on release PRs": desktop e2e can also be path-skipped, and full e2e is
the longest job, so always running it would remove most of ADR-072's saving. Cost: a release after a normal web PR now runs e2e
(feature PRs are `full` only on root/workflow changes). Details in the ADR-072 amendment.

## Open / not done
- Verify and integration are still skipped on a hit although feature PRs path-skip them (accepted in ADR-072, unchanged).
- Real release-PR behaviour is untested until the next `dev → main` PR; check the `changes` job summary line.
