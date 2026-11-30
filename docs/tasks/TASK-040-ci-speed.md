# TASK-040 — Faster, cheaper CI and deploy
Depends on: TASK-003/003b (images, deploy), TASK-014 (e2e job), ADR-019 (no deployed dev)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-017, 019, 021, 056), docs/DEVELOPMENT-RULES.md §16,
docs/technical/deployment.md, docs/technical/monorepo.md §CI, `.github/workflows/*`, `Dockerfile`, `infra/deploy/*`

## Goal
Owner, 2026-11-30: many parallel PRs used up the 2,000 included Actions minutes; the repo is public now, but the pipelines
should use fewer minutes and deploys should be faster. A PR gets its answer sooner, a merge to `main` is live sooner, and
nothing a check guaranteed before is lost.

## Measurements before (last 20 green PR runs and 9 deploys, 2026-11-28…30, private-repo runners)
Medians from `gh api repos/DavidTacer-com/dt-mail/actions/runs` and `/runs/{id}/jobs`.

| Job | Median | Main steps (median) |
|---|---|---|
| verify | 2.7 min | install 8 s · lint 10 s · typecheck 40 s · test 20 s · build 47 s · api:check 20 s |
| integration | 6.2 min | env:up 22 s · `test:int` 322 s |
| e2e | 13.1 min (p90 15.4) | install 4 s · web build 25 s · **Playwright install 19 s** · `test:e2e` 726 s |
| images (PR) | 3.4 min | api build 156 s (builds the shared stage), worker 5 s, web 7 s, buildx setup+post 24 s |
| *Deploy prod* images | 3.4 min | api 149 s, worker 8 s, web 9 s |
| *Deploy prod* deploy | 0.7 min | SSH deploy + smoke 33 s |

A PR run: wall 14.9 min (e2e waited for verify), ~28 billed minutes (rounded up per job). Merge to live: ~3.4 + 0.7 + queue ≈ 4.3 min.
Findings: (1) `concurrency` with cancel-in-progress already existed. (2) e2e is 1 Playwright worker on a 2-vCPU runner:
its 726 s equals the sum of the test durations (753 s measured locally). Mobile is 45 % of it. (3) The Docker layer cache
only ever hit the *dependency* layer (`deps`), and downloading it took 12–38 s (median 21 s), as long as `pnpm fetch`;
the `build` layer can never hit because the source changes; exporting the cache cost 11–28 s more. (4) Every PR re-ran
`pnpm build` in Docker (83 s) although verify had just built the same code. (5) Caches written by a PR run are visible to that
PR only, and nothing runs on `dev`, so no cache could be shared between PRs.

## Scope
### 1. `changes` job (`infra/ci/changes.mjs`)
- Reads the PR diff (`git diff --no-renames HEAD^1 HEAD`) and the workspace dependency graph; emits verify / integration /
  e2e / images / full. Own script instead of `dorny/paths-filter`: no third-party action to pin and trust, tested
  (`infra/ci/changes.test.mjs`, 13 cases, in `pnpm test:sh`), and the areas follow `workspace:` dependencies, so a new package is
  covered without editing it.
- docs-only → nothing heavy (except `docs/SERVER.md`, which a shell test reads → verify). web closure → e2e. api/worker
  closure (and every package with `*.int.test.ts`) → integration. Dockerfile, any `package.json`, lockfile, tsconfig,
  `next.config`, `infra/prod/compose.yml`, workflows → images. Lockfile/workflow/root config → everything. Base `main` → everything.
  Unknown paths → verify only. No diff → everything (fail safe).
- Skipped jobs report "skipped" (green). `ci-ok` (`if: always()`) fails when any needed job failed or was cancelled; it is the one
  check to require.

### 2. Parallelism and shards
- integration and e2e no longer wait for verify. integration 2 shards (`vitest --shard`), e2e 3 shards (`playwright --shard`). Two shards were tried too (run 46414895807: wall 5.8 min, 24 billed minutes against 4.2 min and 24-25 with three), so three stay.
  Cost: a lint failure also spends the other jobs' minutes; cancel-in-progress stops them on the next push.
- E2E matrix: release PRs and root/workflow changes run desktop + mobile in full. A feature PR runs desktop in full and mobile
  for `shell threads thread-view compose small-fixes mail-body` + the specs the PR changed (`infra/ci/e2e-run.sh`,
  `E2E_MOBILE_SPECS` in `playwright.config.ts`; a missing spec name fails the job). Justification: these six specs hold the
  layout-sensitive mobile behaviour (drawer, list, reading pane, full-screen composer, body width); the other mobile specs repeat
  desktop logic. A mobile-only regression elsewhere is caught on the release PR, before prod. Local measurement: mobile = 340 of
  753 test-seconds, the smoke subset ≈ 122 of them.

### 3. Caches and building once
- `pnpm` store (setup-node, unchanged). Playwright browsers: `~/.cache/ms-playwright`, key = Playwright version; on a hit only
  `install-deps` runs. `cache-warm.yml` writes it (and the pnpm store) on `dev` when the lockfile, `apps/web/package.json` or `.nvmrc`
  change, and Mon/Thu, so every PR reads it (the only workflow on a push to `dev`; no secrets, builds nothing).
- Next.js build cache + `apps/web/tsconfig.tsbuildinfo` (the only incremental tsc state in the repo) per PR.
  Other packages have no incremental tsc; adding `incremental` to `tsconfig.base.json` changes local and Docker builds for
  ~15 s, not done.
- **Docker layer cache removed** (finding 3). Measured in section "After".
- Build once and share: **not done for e2e**. Sharing `pnpm build` through an artifact would make e2e wait for verify (90 s) plus
  upload/download, while each shard's own web build takes 19 s and runs in parallel: slower wall, same minutes.
  The image build in Docker repeating `pnpm build` is avoided differently: images are built only when Docker inputs change,
  and the deploy reuses the release PR's images (section 4).

### 4. Images and deploy
- PR images only when the Dockerfile, a manifest, the lockfile, tsconfig, `next.config`, compose or a workflow changes, and always
  on a release PR. Source-only changes cannot break the Docker build that `pnpm build` in verify did not already catch; the
  release PR builds everything anyway.
- A release PR (base `main`) builds from its **head** commit, labels the images with `dev.dt-mail.source-tree=<tree>` and keeps them
  as artifact `dt-mail-images-<tree>` (97 MB for the three images, measured locally). `rehearse-reuse` runs the deploy's steps on it
  without pushing.
- *Deploy prod* `images` job: `find-prebuilt.sh` (tree of the merge commit → artifact → its run must be this repository's `ci.yml`,
  event `pull_request`, completed `success`, head commit with exactly that tree, all asked from the API) then `reuse-images.sh`
  (download, `docker load`, label check, stamp with the merge SHA via `relabel.Dockerfile` = ENV + label, **no new layer**, push).
  Failure at any point → the normal build. Hook, migrate-before-up (ADR-021), smoke and rollback are untouched; the smoke check
  still sees the merge SHA from web, api and worker.
- Tests: `find-prebuilt.test.sh` (17), `reuse-images.test.sh` (17) with stub `gh`/`docker`; the relabel step run for real on a local
  Docker (ENV and label replaced, layer digests identical, CMD kept).

### 5. Security
- All actions pinned to commit SHAs (tag in a comment). CI has no secrets, read-only token, `persist-credentials: false`; no
  `pull_request_target`. Fork PRs run `ci.yml` without secrets; their artifacts never qualify (`head_repository` check). The deploy
  needs `main` + environment `prod`.
- Owner steps in GitHub → Settings: see "Owner steps".

## Decisions already made (do not re-decide)
ADR-056. ADR-019 stays: only `cache-warm.yml` runs on a push to `dev`. Server and deploy hook unchanged (no Owner step on the server).

## Tests
`pnpm test:sh` (guard, find-prebuilt, reuse-images, deploy-hook, server-doc, `node --test infra/ci/changes.test.mjs`); workflows
proved by their own runs on this PR (below). Local: e2e shard script, `playwright --list` with `E2E_MOBILE_SPECS`.

## Must not touch
`infra/prod/*` (deploy hook, compose), `infra/deploy/smoke.sh`, `infra/deploy/guard.sh`, `Dockerfile`, the server.

## Allowed dependencies
None (no new npm packages; no third-party action beyond the pinned ones already used + `actions/cache`).

## After (this PR's own runs, `ubuntu-latest` as of today)
The PR changes `ci.yml`, so every run below is the worst case: all jobs, full desktop + mobile matrix. Baseline = the unchanged
pipeline on the same runners, run on a throwaway PR (#123, closed unmerged, run 46412042411).

| | before (46412042411) | after (46411251677 / 46412009542 / 46414065982) |
|---|---|---|
| wall time of a full PR run | 10.6 min | **3.7–4.8 min** (median 4.2) |
| billed minutes, full run | 20 | 24–25 (changes 1, ci-ok 1, a 3-way shard rounds up three times) |
| compute minutes | 19.0 | 18.8–21.3 |
| verify | 109 s | 90 s |
| integration | 344 s | 165 s ‖ 138 s (2 shards) |
| e2e | 525 s | 177 / 248 / 272 s (3 shards; test part 116–208 s, setup ≈ 65 s each) |
| images | 162 s (api step 119 s, with cache import/export) | 99 s (api step 63–78 s, no cache) |
| `ci-ok` / `changes` / `rehearse-reuse` | – | 4 s / 7 s / 19 s |

Older private-repo runners (the 20-run medians above): wall 14.9 min, 28 billed minutes.
**Minutes** of a full run do not fall (small jobs and shard setup are paid in whole minutes); they fall where jobs are skipped.
Replay of the last 50 PRs merged to `dev` through `changes.mjs`: 10 docs-only (0 minutes before, now 2: `changes` + `ci-ok`, ≈ 15 s of
work), 25 touch api/worker/db or shared packages (integration), 36 touch the web closure (e2e), only 5 need images, 4 need the full
matrix. With the measured job times that is ≈ 16 billed minutes per PR on average against ≈ 16 before (20 for PRs with CI, 0 for
docs-only): **about equal in minutes, 60 % less wall time.** The repo being public makes the minutes free now; they matter again
only if it goes private. If minutes must fall further, the Owner's options, cheapest first: mobile e2e only on release PRs (−35 % of
e2e), integration only for api/worker/db paths (already), 2 e2e shards (same minutes, +1.5 min wall).

Merge to live (*Deploy prod*): before images 3.4 min + deploy 0.7 min ≈ 4.1 min.
After, with reuse: checkout 3 s + `find-prebuilt.sh` (verified against the real API on this PR's run: it returns the run id for the
tree) + download, load, label check and stamp 10 s (measured by `rehearse-reuse`: 19 s whole job) + registry login and push of 97 MB
(~20 s, **not measured**: only a push to `main` can do it) + deploy 0.7 min ≈ **1.5 min**. Fallback (tree differs, artifact
expired): build without the layer cache, api step 63–78 s instead of 119–149 s ≈ 2 min images + 0.7 min deploy.

## Owner steps
GitHub only, nothing on the server (deploy hook, compose and `smoke.sh` are unchanged):
1. Settings → Actions → General → *Fork pull request workflows from outside collaborators*: **Require approval for all outside
   collaborators** (the repo is public).
2. Same page → *Workflow permissions*: **Read repository contents and packages permissions**; leave *Allow GitHub Actions to create
   and approve pull requests* off. Keep *Send write tokens* / *Send secrets to workflows from pull requests* off (defaults).
3. Same page → *Actions permissions*: allow GitHub-owned and the listed actions only, and turn on **Require actions to be pinned to a
   full-length commit SHA** (all actions in the repo are).
4. Secrets: only in environment `prod` (`PROD_SSH_HOST`, `PROD_SSH_PRIVATE_KEY`, `PROD_SSH_KNOWN_HOSTS`), none at repository level; `prod`
   deployment branches: `main` only (already). A fork PR cannot reach them: `ci.yml` has no secrets and `pull_request` from a fork gets none.
5. Optional: Settings → Branches → rule for `dev` and `main` requiring the check **`ci-ok`** (green when the needed jobs passed and the
   rest were skipped). Docs-only PRs now show `changes` + `ci-ok` (before: no checks).
6. After this merges, the first push to `dev` that touches the lockfile (or *Actions → Cache warm → Run workflow*) fills the shared
   Playwright/pnpm caches; until then each PR run installs the browsers (+18 s per e2e shard).
7. At the first release PR: `rehearse-reuse` must be green; at its merge *Deploy prod* logs "CI run … built and validated tree". If it
   says "building from source" the deploy still works, just slower.

## Acceptance criteria
- Numbers before/after in the feedback and below. CI green; `ci-ok` green.
- The first release PR after this merges shows `rehearse-reuse` green; its merge shows "CI run … built and validated tree" in *Deploy prod*.
