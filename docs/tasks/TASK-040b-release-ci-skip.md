# TASK-040b — A release PR does not re-run tests on a tree that was already tested
Depends on: TASK-040 (ADR-056: `changes` job, `ci-ok`, release-PR images, `rehearse-reuse`, `find-prebuilt.sh`)
Read first: docs/00-MANIFEST.md, ADR-056, ADR-072, `.github/workflows/ci.yml`, `infra/deploy/find-prebuilt.sh`, `docs/technical/monorepo.md` §CI

## Goal
Owner (2026-12-04): "Če si že poganjal teste, zakaj jih ponovno?" After a feature PR into `dev` is green and squash-merged,
the release PR `dev → main` ran verify, integration ×2 and e2e ×3 again on the identical tree. Skip the tests on a release
PR when exactly that tree was already validated green; only build the images (*Deploy prod* reuses them, ADR-056).

## Measurements before (last five release PRs, `gh api …/actions/runs/{id}/jobs`)
| Release | CI run | Wall | Billed (rounded up per job) | changes + images + rehearse-reuse + ci-ok |
|---|---|---|---|---|
| #185 | 47356074148 | 7.1 min | 35 min | 176 s |
| #183 | 47281253500 | 11.7 min | 39 min | 173 s |
| #181 | 47198479754 | 5.9 min | 31 min | 142 s |
| #179 | 47187025796 | 10.6 min | 40 min | 158 s |
| #175 | 46949735690 | 12.7 min | 47 min | — (images waited for a runner) |

In all five the release merge tree equals `git merge-tree` of the last feature PR's head and the `dev` commit before its squash
(replay below), so each of them would have been skipped.

## Scope
1. **Claim**: `ci-ok`, when green and the run ran its own tests, uploads `ci-tested-<tree>` with `tested.txt`
   (`base=<HEAD^1>`, `head=<HEAD^2>` of the PR merge commit; outputs of `changes`). 30 days, `overwrite`, `continue-on-error`.
2. **Lookup** `infra/ci/find-tested.sh <repo> <tree>` (release PRs, in `changes`, `actions: read`): artifact → run via API
   (ci.yml, `pull_request`, this repo as head repository, completed/success, not this run) → claim (≤ 4 KB, 40-hex) → claimed
   head = run head → base ancestor of `dev` or `main` → `git merge-tree --write-tree base head` clean and equal to the tree.
   Prints the run id; any failure exits 1 (run everything); bad usage exits 2.
3. **Plan override**: on a hit `verify`, `integration`, `e2e` = false; output `tested_by`; job summary links the run.
   `images` and `rehearse-reuse` unchanged; `ci-ok` unchanged (still fails when images fail).
4. Tests `infra/ci/find-tested.test.sh` (in `pnpm test:sh`): stub `gh`, real git (shallow clone of a local bare repo with
   `dev`, `main`, a feature, a conflicting and a stray commit). 25 cases.
5. Docs: ADR-072, `monorepo.md` §CI, `deployment.md` §CI, `e2e-run.sh` comment.

## Must not touch
Feature-PR job selection (`changes.mjs`), `deploy-prod.yml`, repo settings, prod, servers.

## Acceptance criteria
- A release PR whose merge tree a green run of this repository tested: only changes, images, rehearse-reuse, ci-ok run.
- A release PR after `dev` moved (combined tree never tested), a hotfix on `main`, no or expired claim, any API or git error:
  everything runs, as before.
- Nothing a fork or an unmerged PR writes can cause the skip (ADR-072 §Why it cannot be spoofed). No secrets, no write permission.
- `pnpm test:sh` passes; CI green on this PR.

## Replay against real runs (dry run)
A wrapper `gh` that fabricates only the artifact list and the claim zip (base = squash commit's parent, head = the feature
run's `head_sha` from the API) and passes every other call to the real API; `find-tested.sh` ran in a fresh `--depth 2`
clone of `dev` from GitHub:

| Release | Feature run | Result | Time |
|---|---|---|---|
| #185 (tree d3d8a58) | 47354978335 | match, exit 0 | 1.2 s |
| #183 (2c85b63) | 47280505109 | match | 1.2 s |
| #181 (f3f504f) | 47196666405 | match | 1.2 s |
| #179 (5d3fa91) | 47183499918 | match | 1.3 s |
| #175 (4187542) | 46947861373 | match | 2.3 s |
| tree of #185 with the honest claims of #183, #181, #179 ("dev moved") | — | "tested tree …, not d3d8a58…", exit 1 | — |

## Expected after
Release PR after a clean squash: changes (~15 s) → images (~1.5–2.3 min) → rehearse-reuse (~25 s) → ci-ok ≈ **3 min wall,
≈ 6 billed minutes** (vs 6–13 min, 31–47 min). First real measurement: the first release PR whose last merged feature PR ran with this
workflow (this PR's own run already writes a claim, so the release that ships it can skip if nothing merges after it).
