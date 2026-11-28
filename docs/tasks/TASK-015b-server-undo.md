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
- No token: nothing changed on the server, no undo (the client inverse is gone). Moves are refused by the api until
  TASK-013-2; the list puts the rows back and says the action failed.
- Fake API and e2e mock: undo snapshots with the api's rules (only the fields an action changed, single use;
  `movesNotSupported` option for today's api).

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client`, `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Tests
- Unit: `ThreadStore.perform`/`restore` (only what changed, once, no token when nothing changed).
- E2E (`threads.spec.ts`): archive + undo and mark read + undo send `restore` with the token; `z` likewise with
  "Razveljavljeno."; a used token says so; Junk delete undo goes back to Junk; a refused move comes back without undo.

## Acceptance criteria
All checks green locally and in CI; feedback with results and deliberate breaks.
