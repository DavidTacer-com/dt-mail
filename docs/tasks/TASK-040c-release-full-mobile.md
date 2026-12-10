# TASK-040c — A release may skip e2e only on a tree a full e2e run tested; arrow keys keep the URL on the last row
Depends on: TASK-040b (ADR-072), TASK-051 (threads in the list)
Read first: docs/00-MANIFEST.md, ADR-056, ADR-072, `.github/workflows/ci.yml`, `infra/ci/find-tested.sh`, `infra/ci/e2e-run.sh`,
`apps/web/app/_components/ThreadList.tsx` (keyboard handler)

## Goal
Two follow-ups of the failed release PR #199 (fixed by #201):
1. **CI.** Feature PRs run the mobile e2e project only for the layout-critical specs and the specs they touch, so the TASK-051
   chevron regression (covering taps, mobile only) passed its own PR. A release PR that skips tests because the tree was
   already tested green (TASK-040b) could ship the same kind of regression without the full mobile matrix ever running.
2. **Product race (web).** In the thread list, arrow keys call `router.replace` per key; under slow navigation the URL could end
   on a row that was not the last key's.

## Scope
1. `ci-ok` writes `full=1|0` into the claim (`full` plan and `e2e` job `success`). `find-tested.sh` prints `<run id> <full>`
   (missing or odd = 0). `changes` skips verify and integration on a hit, e2e only when `full=1`; otherwise e2e runs in full.
   Choice and reasons: ADR-072 amendment (a "claim says full" check beats "always run full mobile e2e on release PRs", which
   would not cover a path-skipped desktop e2e and would drop most of the saving).
2. `ThreadList`: the keys set selection and focus at once; the URL goes through `nav` (one `router.replace` in flight, the
   latest wanted address kept, sent when the URL has caught up; same-as-URL sends nothing; 3 s release guard).
3. Tests: `infra/ci/find-tested.test.sh` (+4 cases: `full=1`, `full=0`, junk `full`, full does not rescue a wrong tree; output
   now `<id> <full>`); e2e `quick arrow keys with slow navigation` in `threads-in-list.spec.ts` (every `_rsc` request delayed
   300–450 ms); the per-key URL wait of the C38 workaround is removed from the keys spec.
4. Docs: ADR-072 amendment, `monorepo.md` §CI, `web.md` keys, `e2e-run.sh` comment.

## Must not touch
`changes.mjs` job selection for feature PRs, `deploy-prod.yml`, repo settings, prod. No secrets, no write permissions.

## Acceptance criteria
- Release PR on a tree tested only by a non-full run: verify and integration skipped, e2e runs the whole matrix.
- Release PR on a tree tested by a full run: unchanged skip. No claim or any error: everything runs.
- Quick keys with delayed navigation end on the last key's row (URL, focus, reading pane); the new e2e fails on the old code
  (URL ended on the row of the first key) and passes now.
- `pnpm test:sh`, the touched specs, lint, typecheck; CI green.
