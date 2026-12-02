# TASK-045 feedback — Select all and mark all as read
Status: DONE (PR open; not merged by the stream)

## Models used (part — tier — subagent yes/no)
- Plan, api, worker, web, tests, docs — high — no subagents (one lead session, stream B12).

## What I implemented
- **API** (ADR-069): `GET /threads/count` → `{ threads, unreadThreads, asOf }` and `POST /threads/actions/all`
  `{ action: markRead|markUnread, view, folderId?, mailboxId?|domain?, unread?, before? }` → `{ threads, changed }`.
  One resolver `viewScope` (extracted from `listThreads`) serves the list, the count and the action. The action reads the
  view's thread ids once, then changes them in transactions of 500 under the mailbox's thread lock with
  `applyLocalFlagChanges` (pending flags, `writeback.flags` job, change records → realtime). Cutoff: only locations with
  `created_at <= before` (the count's `asOf`, at most now). No undo. One log line with counts and duration only.
- **Worker**: the flag write-back deletes the written pending rows of a STORE chunk in one statement (was one per row);
  per-folder grouping without quadratic copying; `deletePending` in `@dt-mail/db` for the revert path.
- **Web**: a sticky list toolbar with the header checkbox (mixed state) and "⋯" → "Označi vse kot prebrano"; the banner
  ("Izbranih je 50 pogovorov na tej strani. Izberi vseh 100 pogovorov v »Prejeto«" / "Izbranih je vseh 100 … Počisti
  izbor"); whole-view mode in the bulk bar (only read/unread enabled, others `aria-disabled` with the reason in the
  tooltip, Backspace/Delete do nothing); confirm above 50 conversations with the count and the plain (ink) button
  (`ConfirmDialog` `tone: "plain"`); toast with the count and "Razveljavitev ni mogoča."; `useViewAction` with optimistic
  rows (kept read in Unread). Fake api and e2e mock implement both endpoints.

## Files changed (path — why)
- `apps/api/src/mail/{mail.queries,actions.service,actions.dto,threads.controller}.ts` — scope resolver, count, action.
- `packages/db/src/mail-state.ts`, `apps/worker/src/jobs/writeback.ts` — batched pending-row deletes.
- `apps/web/app/_components/{ThreadList,ConfirmDialog}.tsx`, `apps/web/app/_lib/{select-all,thread-actions,i18n}.ts`,
  `apps/web/app/_lib/api/*` — UI and client.
- `packages/i18n/src/{sl,en}.json` — strings (Slovenian plural forms).
- `packages/api-client/*` — regenerated (`pnpm api:generate`; `api:check` current).
- Tests: `action-matrix.int.test.ts` (extended), `view-action.int.test.ts`, `select-all.test.ts`, `e2e/select-all.spec.ts`,
  `e2e-stack/beta.spec.ts` (new case), `e2e/screenshots.spec.ts` (TASK-045 shots).
- Docs: ADR-069, `technical/api.md`, `technical/web.md`, `technical/sync-engine.md`, this spec and feedback.

## Deviations from the task (and why)
- **No migration** (0043 stays unused): the existing indexes and `message_locations.created_at` suffice.
- The bulk bar in whole-view mode says "100 izbranih" (the plain count): "Vsi v pogledu (100)" was cut off in the
  440 px list column next to seven buttons; the banner says it is the whole view.
- The header checkbox moved out of the bulk bar into the list toolbar (one "Izberi vse" checkbox, always visible).
  A click on a mixed box selects every loaded row (as before and as a native checkbox), not Gmail's "clear".
- PR size: ~1 500 changed lines including the regenerated OpenAPI client and 24 screenshots' spec code; above ADR-023's
  guideline only through generated files.

## New dependencies
None.

## How to verify
- `pnpm test:int -- apps/api/src/mail/view-action.int.test.ts apps/api/src/mail/action-matrix.int.test.ts` — all green.
- `TASK045_THREADS=10000 pnpm exec vitest run --config vitest.int.config.ts apps/api/src/mail/view-action.int.test.ts -t "threads read"` — prints time and longest lock wait.
- `pnpm --filter @dt-mail/web exec playwright test e2e/select-all.spec.ts`.
- `STACK_E2E_RESET=1 pnpm test:e2e:stack` (wipes local volumes) — the TASK-045 case.

## Test results (this session, 2026-12-02)
- `pnpm lint` — clean (`eslint . --max-warnings=0`). `pnpm typecheck` (api, web, worker, db) — no errors. `pnpm api:check` —
  "openapi.json and src/schema.ts are current".
- `pnpm test` — `Test Files 85 passed (85)`, `Tests 995 passed (995)`.
- `pnpm test:int` — `Test Files 78 passed (78)`, `Tests 760 passed (760)`.
- Matrix alone: `Tests 94 passed (94)` (70 existing + 24 new cells: 12 views/scopes × read/unread).
- `view-action.int.test.ts`: `Tests 6 passed (6)`.
- Performance (local Docker Postgres, statistics analysed as autovacuum would have):
  - 5 000 threads: `{"threads":5000,"ms":2016,"probes":159,"maxLockWaitMs":127}`
  - 10 000 threads: `{"threads":10000,"ms":2340,"probes":24,"maxLockWaitMs":171}` — another writer waits at most one
    batch for the mailbox's thread lock.
  - Found on the way: before analysing, the per-thread `EXISTS` form of the id snapshot and the count took 3.1 s and
    3.4 s for 10 000 threads (nested loop on stale statistics); rewritten to be driven by the view's locations. The test
    runs `analyze` after its bulk insert (a real mailbox's tables have statistics).
- Mocked e2e, full suite: `660 passed`, 3 failed: `threads.spec.ts` "select all, then clear" ×2 (real: my first version
  cleared on a mixed box — fixed, see Deviations) and `pwa.spec.ts` offline (desktop; passes alone, see below). After the
  fix: `pwa, threads, select-all, range-select, unread-sticky` — `93 passed`; `select-all + threads` — `42 passed`.
- Stack E2E (`STACK_E2E_RESET=1 sh infra/local/stack-e2e.sh`): `17 passed (3.2m)`, including
  "“Označi vse kot prebrano” over 60 new unread messages in All inboxes: every INBOX message is \Seen on the server
  (TASK-045)" — a second IMAP client finds 0 unseen messages in alice's and bob's INBOX.

## Deliberate breaks
1. View filter dropped from the action's id snapshot (`${inView}` removed) → matrix: `Tests 23 failed | 1 passed | 70
   skipped (94)` (archive/starred/trash/junk/drafts/one-mailbox cells changed threads outside the view). Restored → 94 passed.
2. Cutoff ignored (the three `created_at <= cutoff` conditions removed) → `AssertionError: expected { threads: 2, changed:
   4 } to deeply equal { threads: 1, changed: 2 }` in the cutoff test. Restored → 6 passed.
3. Mailbox loop widened to every mailbox of the database → isolation test still passed: the view condition is built from
   the caller's own folders (defence in depth). Then `scopeOf` without its `user_id` filter → `AssertionError: expected
   { threads: 24, changed: 24 } to deeply equal { threads: 4, changed: 4 }`. Restored → 6 passed.

## Screenshots (`docs/tasks/TASK-045/`, fixture mail only)
Desktop and phone, light and dark: `*-toolbar`, `*-page-selected` (banner), `*-all-selected` (desktop: the disabled
Archive's tooltip), `*-confirm`, `*-done` (toast), `*-menu`.

## NOT RUN
- A deliberate break of the stack E2E case (it would need a broken worker build; the integration tests cover the pending
  rows and job, and the existing write-back tests cover the STORE).
- A real mailbox with 3 777 unread (never automated against real mail).

## Open questions / risks
- `pwa.spec.ts` "offline: a page never opened …" failed once in the full mocked run under load and passed when re-run with
  four other specs; not touched by this task (service-worker timing). Worth watching in CI.
- A very large view (100 000+) runs for tens of seconds in one request; the work is done in short transactions and is
  finished by sending it again if the request is cut.
- Moves, star and delete on a whole view are not offered (v1, ADR-069).

## Suggested commit message
`feat(TASK-045): select all and mark all as read by view scope (ADR-069)`
