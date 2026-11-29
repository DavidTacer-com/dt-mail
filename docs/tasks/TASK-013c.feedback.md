# TASK-013c feedback — missing Trash, Archive or Junk created on first use (hotfix)
Status: DONE (Built; live on prod with its own release). Spec: `TASK-013c-missing-role-folders.md`. ADR-044, migration 0026.

## Models used (part — tier — subagent yes/no)
- Investigation, code, tests, docs — high — no (lead, stream B6).

## Pipeline (CI duration, deploy duration, runs triggered)
- Recorded on the PR. No deploy (ADR-019).

## Root cause (confirmed)
A mailbox freshly created on the hosted server has only INBOX. `applyMove` (apps/api/src/mail/actions.service.ts) found
no folder with role `trash` and answered 409 `conflict` / `no_trash_folder`; the web showed "Dejanje ni uspelo.
Poskusite znova." for every error. Reproduced against the local Dovecot with an INBOX-only user, on the code of
origin/dev (4b220ec), with the new integration test (one-off log line added to print the answer):
```
ORIGINAL CODE ANSWER 409 [{"field":"action","issue":"no_trash_folder"}]
AssertionError: expected 409 to be 200 // Object.is equality
```
Archive (`no_archive_folder`) and Spam (`no_junk_folder`) take the same path.

## What I implemented
- Migration `0026_folder_server_create`: `folders.server_create` (`pending` | `refused`) + `server_create_at`.
- `packages/db/src/role-folders.ts`: `ensureRoleFolder` — under the mailbox's `folders:` advisory lock (the one
  `saveFolders` takes) finds the role's row, or revives a refused one after 10 minutes, or gives a role-less folder of
  that name the role, or inserts a pending row. Name: most common known name among other mailboxes on the same server
  profile (fixed list), else Trash / Archive / Junk.
- `apps/api/src/mail/actions.service.ts`: `trash` / `archive` / `spam` call it per mailbox before reading folders; 409
  `<role>_folder_not_created` (refused < 10 min) or `no_<role>_folder` (name taken by a folder that cannot hold the
  role); label change records after the thread locks; a row inserted for an action that moved nothing goes again.
- `apps/worker/src/jobs/role-folders.ts`: `createPendingFolders` at the start of every `writeback.moves` run —
  namespace prefix, `CREATE … (USE (\Trash))` with CREATE-SPECIAL-USE (USEATTR → plain CREATE), ALREADYEXISTS = success,
  STATUS for UIDVALIDITY, row takes the server path; NO/BAD → `refused` (logged: role and response code only).
- `apps/worker/src/jobs/moves.ts`: a target that is pending or refused is not writable (→ restore); a target that became
  pending after the CREATE step waits for the next run. `targets.ts`: `noteCreatedFolder` for the USE path.
- `apps/worker/src/folders/store.ts`: pending rows are not missing; a listed path clears `server_create`; a pending row
  yields its role when the server gives the role to another folder. Envelope sync (initial, incremental) skips pending
  and refused rows. `GET /folders` hides refused rows.
- Web: `actionErrorKey` (apps/web/app/_lib/thread-actions.ts) maps 409 `<role>_folder_not_created`, 409
  `no_<role>_folder` and 404 to specific toasts; i18n keys `toast.error.*` (sl, en). Generic text only otherwise.
- Local Dovecot: users of `inboxonly.dt-mail.test` have only INBOX; `dev-profile.sql` matches that domain.

## Files changed (path — why)
- `packages/db/src/migrations/0026_folder_server_create.ts`, `migrations/index.ts`, `schema.ts` — new columns.
- `packages/db/src/role-folders.ts`, `index.ts` — shared helper (api).
- `apps/api/src/mail/actions.service.ts`, `threads.controller.ts` (doc comment), `account/account.controller.ts` —
  create on first use, errors, hide refused rows.
- `apps/worker/src/jobs/role-folders.ts`, `moves.ts`, `runner.ts`, `targets.ts` — server CREATE before the MOVE.
- `apps/worker/src/folders/store.ts`, `envelopes/sync.ts`, `envelopes/incremental.ts` — readers of the new state.
- `apps/web/app/_lib/thread-actions.ts`, `packages/i18n/src/{sl,en}.json` — specific toasts.
- Tests: `apps/worker/src/runner/role-folders.int.test.ts` (new), `apps/worker/src/jobs/role-folders.test.ts` (new),
  `apps/api/src/mail/actions.int.test.ts`, `apps/worker/src/folders/sync.int.test.ts`,
  `apps/web/app/_lib/thread-actions.test.ts`, `apps/web/e2e/{threads.spec.ts,mock-api.ts}`,
  `apps/web/e2e-stack/beta.spec.ts`.
- `infra/local/dovecot/dt-mail.conf`, `infra/local/dev-profile.sql` — INBOX-only test users.
- Docs: ADR-044, `api.md`, `sync-engine.md`, `database.md`, `web.md`, `local-environment.md`, this spec and feedback.

## Deviations from the task (and why)
- Lock: the mailbox's existing `folders:` advisory lock instead of a new mailbox+role key. It covers mailbox+role and
  also serialises with folder discovery, which inserts folder rows of the same mailbox (two keys would allow a unique
  violation between an action and discovery).
- "The mail_servers profile" has no folder names; the server's convention is read from the role folders of other
  mailboxes on the same profile, restricted to a fixed list of known names (no user-chosen name crosses mailboxes).
- The first action whose CREATE the server refuses shows as done and the thread returns seconds later without a
  message (the TASK-017 change stream shows the thread back; as for every reverted write-back, ADR-031). The specific error is shown for the
  next action (10-minute window). Recorded in ADR-044.
- A real refused CREATE in the tests: a folder name over 255 characters, which Dovecot refuses with `NO [CANNOT]`
  (the pending row is seeded with that name). CREATE-SPECIAL-USE is not offered by the local Dovecot: unit test with a
  fake client only.

## New dependencies
None.

## How to verify (command — expected result)
- `pnpm env:up && pnpm vitest run --config vitest.int.config.ts apps/worker/src/runner/role-folders.int.test.ts` — 6 passed.
- `pnpm vitest run --config vitest.int.config.ts apps/api/src/mail/actions.int.test.ts` — 18 passed.
- `STACK_E2E_RESET=1 pnpm test:e2e:stack --trace off` — 8 passed, including "a further mailbox with only INBOX".

## Test results (real outputs, counts) — final code, rebased on origin/dev 2bcf651, 2026-11-29
- `pnpm lint` — clean (`--max-warnings=0`); `pnpm typecheck` — no errors; `pnpm api:check` — "openapi.json and
  src/schema.ts are current".
- `pnpm test` — `Test Files 57 passed (57) · Tests 620 passed (620)` (incl. `role-folders.test.ts` 8,
  `actionErrorKey` 3, i18n key parity).
- `pnpm test:int` — `Test Files 45 passed (45) · Tests 412 passed (412)`. New: `role-folders.int.test.ts` 6 (trash /
  archive / spam create the folder on the server and move the message; reuse; 4 concurrent actions → one folder;
  ALREADYEXISTS; "Deleted Items" convention; refused CREATE), `actions.int.test.ts` 5 new (18 in the file),
  `sync.int.test.ts` 1 new.
- `pnpm --filter @dt-mail/web test:e2e --trace off` — `270 passed` (on fe165e0; the later search merge changed no web
  code) (the refused-Trash hover Delete case passes on
  desktop; skipped on mobile, hover actions are desktop only).
- `STACK_E2E_RESET=1 pnpm test:e2e:stack --trace off` — `9 passed (1.5m)` (on 2bcf651), incl. "a further mailbox with only INBOX:
  hover Delete works, and Trash appears on the server with the message".

## Deliberate breaks
1. API without `ensureRoleFolder` (the old 409): role-folders integration test →
   `AssertionError: expected 409 to be 200` (1 failed). Restored → passes.
2. `ensureRoleFolder` without the folders lock: api concurrent test →
   `expected [ 500, 500, 200, 500, 500, 500 ] to deeply equal [ 200, 200, 200, 200, 200, 200 ]`; worker concurrent test →
   `expected [ 200, 500, 500, 500 ] to deeply equal [ 200, 200, 200, 200 ]`. Restored → passes.
3. A refused CREATE thrown (retried) instead of marked refused: refused test →
   `Error: timed out after 15000 ms waiting for the move write-back`. Restored → passes.
4. Folder discovery marking pending rows missing: discovery test → `AssertionError: expected [ …(2) ] to deeply equal
   [ …(2) ]` (1 failed). Restored → 12 passed.
After restoring 1–3: `role-folders.int.test.ts` + `actions.int.test.ts` → `Test Files 2 passed (2) · Tests 24 passed (24)`.

## NOT RUN
- CREATE-SPECIAL-USE against a real server — the local Dovecot does not announce it (unit-tested with a fake client).
- Against `mail.datavallis.com` — never in automated tests (DEVELOPMENT-RULES §17); the Owner checks on prod after release.

## Docs updated
ADR-044; `docs/technical/api.md`, `sync-engine.md`, `database.md`, `web.md`, `local-environment.md`.

## Open questions / risks
- No toast for a reverted move (first refused CREATE): the change stream shows the thread back, nothing says why.
- The hosted server's real naming: other mailboxes there decide (e.g. "Deleted Items"); a server whose mailboxes in
  our cache all lack the role gets "Trash" / "Archive" / "Junk".
