# TASK-015b feedback
Status: BUILT — thread list undo by the server's undo token (ADR-031), web only.

## Models used (part — tier — subagent yes/no)
- Spec, implementation, tests, docs — high — no (stream C lead).
- Code review round 1 — high — yes (fresh context, read-only).

## Pipeline (CI duration, deploy duration, runs triggered)
One PR run (see the PR). Nothing deploys from `dev`.

## What I implemented
- `MailApi.threadAction` → `{ items, undo }`; `restoreThreads(token)` (`{ action: "restore", undoToken }`, no ids).
- `useThreadAction`: the toast's "Razveljavi" / `z` restores by token; "Razveljavljeno." on success, "Razveljavitev ni
  več mogoča." on 404, the generic failure otherwise; lists, counts and threads refetched. No token → no undo (the
  client-side inverse action is gone).
- `ThreadStore.perform` / `restore` (fake API and e2e mock): snapshots of only the fields an action changed, single use;
  mock option `movesNotSupported` (today's api answer for moves).
- Fake API: errors thrown by the fixtures reject the call (same fix as in PR #62, identical text, merges cleanly).

## Files changed (path — why)
- `apps/web/app/_lib/thread-actions.ts` — undo by token.
- `apps/web/app/_lib/api/{types,live,fake,fixtures}.ts` — contract and fixture snapshots.
- `apps/web/app/_lib/api/threads.test.ts`, `apps/web/e2e/threads.spec.ts`, `apps/web/e2e/mock-api.ts` — tests.
- `packages/i18n/src/{sl,en}.json` — `toast.undone`, `toast.undoExpired`.
- `docs/technical/web.md` §Thread list, spec `TASK-015b-server-undo.md`, this file.

## Deviations from the task (and why)
1. Task brief: "switch the list's undo from the client-side inverse to the server token". The fallback to the inverse
   for moves without a token was built first, then removed after review: against the real api a move without a token
   means nothing changed, and an inverse would move a thread this action never touched.
2. Messages (`/messages/actions`) are not used by the web app yet; nothing to switch there.

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm test` — `apps/web/app/_lib/api/threads.test.ts` passes (undo tokens).
- `pnpm build && pnpm test:e2e` — `threads.spec.ts` passes on desktop and mobile.

## Test results (real outputs, counts)
After review fixes (2026-11-27 ~21:40 UTC): lint clean; typecheck clean; `pnpm test` `Tests 374 passed (374)`; build
Done; `api:check` current; `pnpm test:e2e` `107 passed`, `41 skipped` (1.8 m); `pnpm test:int` first run
`Tests 1 failed | 302 passed (303)` — `apps/worker/src/threads/assign.int.test.ts` "purging a folder of 70 000 messages"
hit `canceling statement due to statement timeout` in `refreshThreads` (stream B's code, untouched here; the machine was
busy with a parallel unit run); the file alone `Tests 12 passed (12)`, the whole suite again `Tests 303 passed (303)`.
Reported to the coordinator as a possible flake.

## Deliberate breaks (what was broken → failing output → restored → passing output)
Each restored afterwards; the suite passed again.
| # | Break | Failing output |
|---|---|---|
| D1 | undo sends the client inverse instead of `restore` | `× archives a selection optimistically, and undo brings it back`, `× undo with the z key`, `× undo of a star with a token that was already used …` (desktop) |
| D2 | 404 on restore shown as the generic failure | `× undo of a star with a token that was already used …` — `expect(locator).toBeVisible() failed` |
| D3 | fixture restore puts back `flagged` even when the action did not change it | `× undo tokens: only what changed, once; …`, `Tests 1 failed \| 9 passed (10)` |

## NOT RUN
- Against the real api in a browser: planned for the stack E2E (stream C task 3); the api's restore is covered by
  stream B2's integration tests (`pnpm test:int`).

## Docs updated
`docs/technical/web.md`, the spec, this file.

## Open questions / risks
- Undo is no longer optimistic: restored rows that had left the view come back with the refetch (two round trips).
- Every silent mark-read on opening a thread creates an unused server snapshot (api side, harmless).

## Review round 1
Code review (fresh context, high tier): no serious bugs; request shape matches the DTO (`threadIds` optional for
`restore`). Findings and outcome:
1. risk: fixture restore put back whole threads, not only the changed fields → fixed (field-level snapshots) + a
   same-thread unit test (archive, star, undo archive keeps the star).
2. risk: tests only covered moves with tokens, which the api refuses today → added mark read + undo by token, and a
   `movesNotSupported` mode with "an archive the api refuses comes back and says so; no undo is offered"; the `z` test
   checks the token and "Razveljavljeno.".
3. risk: the inverse fallback could move a thread the action never touched → removed (deviation 1).
4. nit: undo not optimistic → noted under risks.
5. nit: a meaningless assertion on a copy → removed.
6. nit: unused snapshots from silent mark-read → noted.
