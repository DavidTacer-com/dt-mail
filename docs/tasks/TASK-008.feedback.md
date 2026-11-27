# TASK-008 feedback
Status: DONE (Built; not scheduled in the running worker until stream A's `mailboxes` table exists)

## Models used (part — tier — subagent yes/no)
- Spec, migration, worker code, tests, docs — high — no (lead, stream B).
- Final review — high — yes (fresh-context subagent, read the code and ran the suites); findings in "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Filled in after the PR run (see the PR). No deploy: a push to `dev` starts no workflow (ADR-019).

## What I implemented
- Migration `0004_folders`: `folders` table (tenant, mailbox, path, name, parent, delimiter, role + role source,
  subscribed, selectable, sync-state columns for TASK-009/012), one role per mailbox, role only on selectable folders.
  No FK on `mailbox_id` yet (stream A owns `mailboxes`).
- `@dt-mail/db/test-util` export (source condition only) so worker integration tests reuse the throwaway database.
- Migration tests in `packages/db` now read the migration list from the registry; the next migration of any stream
  needs no edits there (they named `0001_baseline` and `0002_*` literally before).
- Worker: `MailboxDirectory` interface + `StaticMailboxDirectory`, `connectMailbox` + `ImapConnectError`,
  `mapFolderList` / `listServerFolders`, `saveFolders` (transaction + advisory lock, diff by path, role moves),
  `syncFolders` orchestration with content-free logging.

## Files changed (path — why)
- `packages/db/src/migrations/0004_folders.ts`, `migrations/index.ts`, `schema.ts` — the table and its types.
- `packages/db/src/folders.int.test.ts` — constraints by SQLSTATE.
- `packages/db/src/migrate.int.test.ts`, `cli.int.test.ts` — derive migration names from the registry.
- `packages/db/package.json` — `./test-util` export.
- `apps/worker/src/mailbox/account.ts`, `imap/connect.ts`, `folders/{discover,store,sync}.ts` — the feature.
- `apps/worker/src/folders/discover.test.ts`, `imap/connect.test.ts`, `folders/sync.int.test.ts`,
  `sync.test-util.ts` — tests and helpers.
- `apps/worker/package.json` (`@dt-mail/db`, `imapflow`; dev `@dt-mail/test-mail`), `tsconfig.build.json` (exclude
  `*.test-util.ts`), `pnpm-lock.yaml`.
- `docs/tasks/TASK-008-folder-discovery.md` (spec), `docs/technical/sync-engine.md` (new), `database.md`,
  `monorepo.md`, `docs/technical/README.md`, this file.

## Deviations from the task (and why)
1. Special-use name heuristics are imapflow's (2.12 ships a table of localized names incl. Slovenian, and picks one
   folder per role), not our own table. Writing a second table would only disagree with the library that sends the
   commands. Our layer adds the schema rules (INBOX, non-selectable, server before name, rejected lists).
2. "A server without special-use" is simulated: Dovecot always advertises SPECIAL-USE and its special-use folders are
   configured for every user, so the test deletes `SPECIAL-USE` (and `XLIST`, `IMAP4rev2`) from imapflow's capability
   map after login. The LIST answer is real; only imapflow's decision to trust attributes is switched off. A second
   Dovecot configuration without special-use was judged not worth an extra container.
3. `syncFolders` is not called by `startWorker` yet: there is no mailbox source in prod before TASK-007 (stream A);
   scheduling and the per-mailbox Redis lock are TASK-012 (architecture §4.1).
4. `folders` has `tenant_id` (ADR-006) although the architecture table §3 lists only `mailbox_id`; column names follow
   §3 (`special_use`), plus `special_use_source`, `name`, `parent_path`, `delimiter`, `subscribed`, `selectable`.

## New dependencies (package@version — why)
None new to the repo. `imapflow@^2.12.2` (already used by `packages/test-mail`, ADR-003) added to `apps/worker`.

## How to verify (command — expected result)
- `pnpm env:up && pnpm test:int` — 8 files, 53 tests pass (worker 11, db folders 12).
- `pnpm test` — 12 files, 100 tests pass.

## Test results (real outputs, counts)
After review round 1 (before it: 87 unit, 51 integration, all green):
```
pnpm lint            → eslint . --max-warnings=0 (no output, exit 0)
pnpm typecheck       → 0 errors
pnpm test            → Test Files 12 passed (12) · Tests 100 passed (100)
pnpm build           → ok (web: Done)
pnpm api:check       → api:check: openapi.json and src/schema.ts are current
pnpm test:int        → Test Files 8 passed (8) · Tests 53 passed (53)
```
Integration tests of this task (verbose reporter):
```
✓ folders/sync.int.test.ts > stores every folder with its role, hierarchy and subscription; a second run changes nothing
✓ … > follows a rename and a delete on the server and keeps the sync state of untouched folders
✓ … > server without SPECIAL-USE: roles come from folder names (source name)
✓ … > two concurrent runs for one mailbox store each folder once
✓ … > wrong password: auth error, nothing stored, no credentials in the log
✓ … > refused connection is a network error
✓ … saveFolders > moves a role from one folder to another without violating one-role-per-mailbox
✓ … saveFolders > parallel saves of one mailbox are serialised: no unique violation, each folder once
✓ … saveFolders > refuses a list without INBOX and keeps every stored folder
✓ … saveFolders > a short LIST answer (only INBOX) deletes nothing; the full answer brings every folder back with its sync state
✓ … saveFolders > touches only the given mailbox
✓ db folders.int.test.ts: 12 constraint tests (unique path, one role, 7 check rejections, tenant FK, bigint strings)
```
Real Dovecot behaviour found by the first run: a parent folder created implicitly by `CREATE Projects/Alpha` is not
subscribed (`Projects` → `subscribed = false`); the test expectation was corrected to the server's answer.

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. `saveFolders` INBOX guard removed (`if (false) throw`) →
   `× refuses a list without INBOX and keeps every stored folder` —
   `AssertionError: promise resolved "{ added: +0, updated: +0, …(2) }" instead of rejecting` (an empty list would
   have deleted all folders of the mailbox) → restored → `Tests 10 passed (10)`.
2. Advisory lock removed. First attempt: the existing tests **still passed** (`Tests 10 passed (10)`), because the
   saves did not overlap in time. The test was strengthened (pool warmed with `pg_sleep`, 5 rounds × 4 parallel
   saves); with the lock removed again →
   `× parallel saves of one mailbox are serialised` — `expected [ { status: 'rejected', … } ] to deeply equal []`,
   `"code": "23505"` ×3 → restored → `Tests 10 passed (10)`.
3. Role-move clearing disabled. First attempt: **passed**, because the role moved to a folder written after the one
   losing it. Test extended with the move back (taker written first) →
   `× moves a role from one folder to another without violating one-role-per-mailbox` → restored → passed.
4. `mapFolderList` allowed roles on non-selectable folders → unit
   `× never gives a role to a folder that cannot be selected` (`Tests 1 failed | 32 passed (33)`) → restored →
   `Tests 33 passed (33)`.

5. (review round 1) Absent folders purged at once instead of after the grace period →
   `× follows a rename and a delete on the server …` and
   `× a short LIST answer (only INBOX) deletes nothing …` (`Tests 2 failed | 9 passed (11)`) → restored →
   `Tests 11 passed (11)`.
6. (review round 1) Name-matched roles allowed at any depth →
   `× gives a name-matched role only to a top-level folder; a server role may be nested`
   (`Tests 1 failed | 45 passed (46)`) → restored → `Tests 46 passed (46)`.

## NOT RUN (item — reason)
- Worker Docker image build locally — the CI `images` job builds it on the PR; Docker Hub pulls are rate-limited here
  (images for `env:up` came from `mirror.gcr.io` and were re-tagged).
- Against `mail.datavallis.com` — never in automated tests (DEVELOPMENT-RULES §17); its capabilities are an open
  item for TASK-006.

## Docs updated
`docs/technical/sync-engine.md` (new), `database.md` (folders table, missing FK, registry-driven tests, test-util
export), `monorepo.md` (worker row), `docs/technical/README.md` (map row).

## Open questions / risks
- **FK `folders.mailbox_id → mailboxes`** must be added by the migration that creates `mailboxes` (stream A,
  TASK-007), or by stream B right after it lands. Needs agreement through the coordinator.
- Migration number: written as `0002`, renamed to `0004_folders` after stream A merged `0002_idempotency_keys` and
  `0003_changes` (merge of `dev` into this branch); rename again if another migration lands first.
- Name heuristics can pick a user folder named like a role on a server without SPECIAL-USE (ties broken
  alphabetically by imapflow). Accepted for now; a per-mailbox override can come with settings later.

## Review round 1 (fresh-context subagent, high tier)
Ran lint, typecheck, test (87), build, test:int (51), api:check: all green; probed Dovecot and imapflow with
throwaway scripts. No blockers. Findings and what was done:
1. should-fix — timeouts (`GREETING_TIMEOUT`, `CONNECT_TIMEOUT`, `NoConnection`) and TLS errors were classified as
   `protocol`. **Fixed:** explicit network codes, new kind `tls`; unit cases for each. `auth` on a transient
   `NO [UNAVAILABLE]` documented (the code tells it apart).
2. should-fix — a short but valid LIST (only INBOX, backend hiccup) deleted every other folder row; from TASK-009 that
   would cascade to cached mail. **Fixed:** soft delete. New column `missing_since` (in this migration, not merged yet); a
   missing folder loses its role and is purged only when still missing ≥ 10 min later; a returning folder keeps its row
   and sync state. New integration test + deliberate break 5.
3. nit — a `\Noselect` container can take imapflow's name pick, leaving the role empty. **Documented** as a known gap
   (code comment, `sync-engine.md`).
4. nit — name roles could go to nested user folders (`Clients/Archive`). **Fixed:** name-matched roles only at the top
   level of the personal namespace (`INBOX.Sent` allowed with prefix `INBOX.`); server roles may be nested. Unit tests +
   deliberate break 6.
5. nit — shared/other namespace folders were stored. **Fixed:** entries under shared/other NAMESPACE prefixes are left
   out; a duplicate path still rejects the list (safe failure) — documented.
6. nit — `ImapConnectError.cause` carried the server response (can echo the user name). **Fixed:** no `cause`; test.
7. nit — no command timeout (imapflow default 5 min). **Fixed:** `socketTimeout` 60 s.
8. nit — `selectable` never asserted against the real server. **Fixed:** the first integration test asserts it
   (`Projects` is `\NonExistent \Noselect` → false).
9. nit — one path over 1000 characters would fail the whole mailbox's transaction. **Fixed:** such entries are skipped.

## Merge of `dev` (TASK-004b-2)
- After the merge, on a reset local stack (`pnpm env:reset && pnpm env:up && pnpm env:seed`): lint ok, typecheck 0
  errors, `pnpm test` 16 files / 115 tests, build ok, api:check current, `pnpm test:int` 11 files / 79 tests, all
  green; `db:migrate` applies 0001–0004.
- Conflicts in `migrations/index.ts`, `schema.ts` (both kept) and the two migration tests (kept the registry-driven
  version; `dev` had listed `0002_idempotency_keys`/`0003_changes` literally). Migration renamed `0004_folders`.
- `changes` / `recordChange` (stream A): folder discovery writes no change records yet. Change records are per
  `user_id`, and the worker cannot map a mailbox to its user until `mailboxes` exists. Folder add/rename/remove
  should then emit `label` changes inside the same transaction (TASK-017 or the first task after TASK-007).

## Suggested commit message
`feat: folder discovery and folders table (TASK-008)`
