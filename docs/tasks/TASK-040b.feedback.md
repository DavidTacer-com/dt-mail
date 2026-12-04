# TASK-040b feedback
Status: DONE on the PR (the skip itself can only show on a release PR `dev → main`; proven by unit tests and a replay)

## Models used (part — tier — subagent yes/no)
- Design, script, tests, workflow, docs — high — no.

## Pipeline (CI duration, deploy duration, runs triggered)
Before (last five release PRs): wall 5.9–12.7 min, 31–47 billed minutes. Expected after on a skipped release: ≈ 3 min wall,
≈ 6 billed minutes (changes + images + rehearse-reuse + ci-ok, measured parts of the same runs). This PR changes the workflow,
so its own run is a full run (`changes`: workflow changed → everything).

## What I implemented
`ci-ok` uploads a claim `ci-tested-<tree>` (base and head of the merge it tested) when green and its tests ran;
`infra/ci/find-tested.sh` verifies a claim through the API and a locally recomputed `git merge-tree`; `changes` on a release
PR turns verify/integration/e2e off on a match and links the run in the job summary. ADR-072 (amends ADR-056).

## Files changed (path — why)
`.github/workflows/ci.yml` (changes: lookup, outputs tree/base/head/tested_by, `actions: read`; ci-ok: claim upload);
`infra/ci/find-tested.sh` + `find-tested.test.sh` (25 cases); `package.json` (`test:sh`); `infra/ci/e2e-run.sh` (comment);
docs: ADR-072, TASK-040b spec, this file, `technical/monorepo.md`, `technical/deployment.md`.

## Deviations from the task (and why)
- The claim is an artifact with base and head, not the tree: the tree is never taken from a run, it is recomputed, so a run
  that changed its own `ci.yml` cannot claim a tree it did not test (ADR-072 §Why it cannot be spoofed).
- No throwaway release PR (not agreed); proof is the unit test with real git plus a replay of releases #175–#185 against
  the real API and a real clone (spec §Replay).
- `actionlint` could not be run in this session (download refused); the workflow is validated by this PR's own CI run and a YAML parse.

## New dependencies
None (`zip`/`unzip`, `git merge-tree --write-tree` ≥ 2.38 are on the GitHub runners).

## How to verify
`pnpm test:sh` → `find-tested.test: all passed` (25), other shell tests and `changes` 13/13 unchanged. On the PR: `changes`
writes the plan as before and `ci-ok` uploads `ci-tested-<tree>`. On the next release PR: the `changes` summary says
"Tree … was already tested green by run …" and only images + rehearse-reuse run.

## NOT RUN (item — reason)
- A real release PR with the skip — needs a merge into `dev` and a release PR (coordinator/Owner).
- actionlint — tool download refused in this session.

## Docs updated
ADR-072, TASK-040b spec, `monorepo.md` §CI, `deployment.md` §CI.

## Open questions / risks
- **Coverage given up (Owner-approved skip, stated in ADR-072):** on a skipped release the full mobile e2e matrix does not
  run anywhere (feature PRs run mobile for the layout-critical specs plus the specs they change), and jobs the last feature
  PR skipped by its diff are not re-run before production. If that is too much, the narrower option is to keep only
  `e2e` with the mobile project on a skipped release (≈ half of e2e).
- If GitHub's merge ever differs from `git merge-tree` for a clean merge, the trees differ and the release runs in full
  (slower, never wrong).

## Suggested commit message
ci: a release PR skips the tests when its tree was already tested green (TASK-040b)
