# TASK-015b — Thread list undo by the server's token (web)
Depends on: TASK-015 (thread list, PR #49), TASK-013-1 (thread actions with undo snapshots, merged c41a625)
Read first: docs/technical/api.md §Thread and message actions; ADR-031; docs/technical/web.md §Thread list

## Goal
"Razveljavi" (and `z`) after a thread action puts back exactly what that action changed, using the api's undo token,
instead of the client sending the inverse action (which could undo other changes and did not know the earlier state).

## Scope
- `MailApi.threadAction` returns `{ items, undo }`; `restoreThreads(token)` sends `{ action: "restore", undoToken }`.
- `useThreadAction`: undo with the token when the answer has one; success → "Razveljavljeno.", 404 (used or older than
  10 min) → "Razveljavitev ni več mogoča.", other errors → the generic failure; lists, counts and threads refetched.
- No token: moves fall back to the client inverse (the api answers moves only with TASK-013-2); a flag action without a
  token changed nothing and offers no undo.
- Fake API and e2e mock: undo snapshots with the api's rules (only changed threads, single use; `noMoveUndo` option).

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client`, `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Tests
- Unit: `ThreadStore.perform`/`restore` (only what changed, once, no token when nothing changed).
- E2E (`threads.spec.ts`): archive + undo sends `restore` with the token; `z` likewise; a used token says so; Junk
  delete undo without a token still goes back to Junk.

## Acceptance criteria
All checks green locally and in CI; feedback with results and deliberate breaks.
