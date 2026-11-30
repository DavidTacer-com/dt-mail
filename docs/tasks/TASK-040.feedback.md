# TASK-040 feedback
Status: DONE (CI green on the PR; the deploy-reuse push step can only run on a merge to `main`)

## Models used (part — tier — subagent yes/no)
- Measurement, workflows, scripts, tests, docs — mid — no.

## Pipeline (CI duration, deploy duration, runs triggered)
Numbers, baseline and method: `docs/tasks/TASK-040-ci-speed.md` §After. Short form (full run, same runners): wall 10.6 → 4.2 min,
billed minutes 20 → 24–25 (worst case; skipping jobs is where minutes are saved), merge-to-live ≈ 4.1 → ≈ 1.5 min (estimate; push
step unmeasured). Runs on this PR: 46411251677, 46412009542, 46414065982 (3 shards), 46414895807 (2 shards, rejected); baseline
46412042411 on a throwaway PR (#123, closed unmerged; its branch `chore/ci-baseline-040` stays: the agent cannot delete remote branches).

## What I implemented
`changes` job + `infra/ci/changes.mjs`, `ci-ok` gate, sharded integration (2) and e2e (3), desktop-full/mobile-smoke on feature PRs,
conditional images, release-PR image artifact + `rehearse-reuse`, deploy reuse (`find-prebuilt.sh`, `reuse-images.sh`,
`relabel.Dockerfile`), `cache-warm.yml`, Playwright/Next caches, GHA layer cache removed, all actions pinned to SHAs, ADR-056, docs.

## Files changed (path — why)
`.github/workflows/{ci,deploy-prod,cache-warm}.yml`; `infra/ci/{changes.mjs,changes.test.mjs,e2e-run.sh}`;
`infra/deploy/{find-prebuilt.sh,reuse-images.sh,relabel.Dockerfile}` + two tests; `apps/web/playwright.config.ts` (mobile spec filter);
`package.json` (`test:sh`); docs: spec, ADR-056, `deployment.md`, `monorepo.md`.

## Deviations from the task (and why)
- No `dorny/paths-filter`: own tested script (no third-party action; follows the workspace graph).
- "Build once, share `pnpm build` through an artifact": not done for e2e, it is slower (wall) for the same minutes; Docker's repeated
  build is avoided by not building images on most PRs and by reusing the release PR's images on deploy.
- Docker GHA layer cache removed instead of "verified to hit": it hit only the dependency layer and cost more than it saved.
- Minutes of a full PR run rose (20 → 24–25); average over the last 50 PRs is about equal. Wall time and deploy time fell as asked.
- `cache-warm.yml` is the one workflow on a push to `dev` (ADR-019 amended in ADR-056).
- Deploy's push of the reused images is untested until the first release merge (everything before it was run on this PR).

## New dependencies
None (`actions/cache` pinned, already a GitHub-owned action).

## How to verify
`pnpm test:sh` — all passed (guard, find-prebuilt 17, reuse-images 17+, deploy-hook, server-doc, `changes` 13). PR #122 checks green.
Locally: `E2E_MOBILE_SPECS=shell,threads npx playwright test --list` → 42 mobile tests; without → 624.

## NOT RUN (item — reason)
- Push of the reused images to GHCR and the real *Deploy prod* path — needs a merge to `main` (Owner).
- Branch-protection with `ci-ok` — Owner setting.
- A web-only / api-only PR run — this PR changes the workflow, so `changes` always chooses everything; the skip rules are covered by
  `changes.test.mjs` and a replay of the last 50 PRs.

## Docs updated
Spec, ADR-056, `deployment.md`, `monorepo.md`.

## Open questions / risks
- If `main` ever holds something `dev` lacks, trees differ and every deploy builds from source (slower, never wrong).
- Integration/e2e start with verify: a lint error costs their minutes until the next push cancels them.

## Suggested commit message
ci: path-filtered, sharded pipelines and image reuse on deploy (TASK-040)
