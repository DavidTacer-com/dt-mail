# TASK-008 — Folder discovery
Depends on: TASK-002 (Dovecot), TASK-004 (database). Account tables (`mailboxes`, `credentials`) come from stream A
(TASK-005/007); this task does not wait for them (ADR-023).
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-002, ADR-006, ADR-016, ADR-020, ADR-023),
docs/02-ARCHITECTURE.md §3, §4.1, §4.2 step 1, docs/DEVELOPMENT-RULES.md §17, docs/technical/database.md,
docs/technical/local-environment.md, `apps/worker/src`, `packages/test-mail/src`

## Goal
The worker can list the folders of a mailbox on its IMAP server and keep the `folders` table equal to that list:
each folder with its hierarchy, subscription, whether it holds messages, and its role (Inbox, Sent, Drafts, Trash,
Junk, Archive, All, Flagged) — from the server's SPECIAL-USE attributes, or from the folder name on a server without
them. The envelope sync (TASK-009) starts from these rows.

## Scope

### 1. Migration `0004_folders` (`packages/db`)
- Table `folders`: `id`, `tenant_id` (FK tenants), `mailbox_id`, `path` (decoded from modified UTF-7), `name`,
  `parent_path`, `delimiter` (one character or null), `special_use`, `special_use_source` (`server` | `name`),
  `subscribed`, `selectable`, `uidvalidity`, `uidnext`, `highestmodseq` (bigint, nullable, set from TASK-009),
  `last_synced_at`, `created_at`, `updated_at`.
- Constraints: unique (`mailbox_id`, `path`); at most one folder per role per mailbox (partial unique index); role and
  source both set or both null; a non-selectable folder has no role; unique (`tenant_id`, `id`) for later composite FKs.
- **No FK on `mailbox_id` yet**: `mailboxes` belongs to stream A. The migration that creates `mailboxes` adds
  `foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade` (agreed through the
  coordinator; recorded in the column comment and `database.md`).
- `schema.ts` types + `expectedColumns`; existing migration tests read the migration list from the registry instead
  of naming `0001_baseline`, so later migrations of any stream need no test edits.
- `@dt-mail/db/test-util` export (source condition only) so worker integration tests reuse the throwaway database.

### 2. Worker (`apps/worker/src`)
- `mailbox/account.ts`: `MailboxAccount` (mailbox id, tenant, IMAP endpoint with TLS mode, user name, password in
  memory only) and `MailboxDirectory` (`get(mailboxId)`); `StaticMailboxDirectory` for tests and local runs. Stream A's
  tables plug in later as another `MailboxDirectory`.
- `imap/connect.ts`: `connectMailbox(account)` (imapflow, logger off, timeouts) and `ImapConnectError` with
  `kind` = `auth` | `network` | `protocol` and a code; never server text.
- `folders/discover.ts`: `mapFolderList(entries)` / `listServerFolders(client)`. Special-use detection is imapflow's
  (RFC 6154 attributes when SPECIAL-USE is advertised, otherwise its table of localized names incl. Slovenian; one
  folder per role). On top: INBOX is always `inbox`; a `\Noselect`/`\NonExistent` folder gets no role; a server role
  wins over a name match; a list without a selectable INBOX or with a duplicate path is rejected
  (`IncompleteFolderListError`), so nothing is applied.
- `folders/store.ts`: `saveFolders(db, mailbox, folders)` in one transaction under a transaction advisory lock per
  mailbox: insert new, update changed LIST columns; a folder gone from the server is marked `missing_since` and
  purged only when still missing ≥ 10 min later (added in review round 1); never touches the sync state columns;
  clears moving roles first. Refuses a list without INBOX (second guard).
- `folders/sync.ts`: `syncFolders(deps, mailboxId)` = directory → connect → LIST → logout → save; one log line with
  counts and duration, or the error name/kind/code. No folder names, user names or passwords in logs.
- Not wired into `startWorker` yet: there is no mailbox source in prod until stream A's tables exist; scheduling,
  the mailbox lock and IDLE are TASK-012.

## Decisions already made (do not re-decide)
- IMAP is the source of truth (ADR-002): a folder gone from the server loses its row. Discovery only reads the server.
- Every row carries `tenant_id` (ADR-006). `imapflow` is in the fixed stack (ADR-003); no new dependency.
- Tests run against the local Dovecot only (DEVELOPMENT-RULES §17).

## Tests
- Unit: `mapFolderList` (server roles, localized name roles, one role per folder, server before name, no role on
  non-selectable folders, XLIST inbox ignored, hierarchy/subscription, rejected lists); `classifyConnectError`.
- Integration (Dovecot + Postgres, a fresh Dovecot user per test): full discovery incl. nested and unsubscribed
  folders and idempotent second run; rename and delete on the server (sync state of untouched folders kept); server
  without SPECIAL-USE (capability hidden from imapflow, real LIST answer) → roles from names; concurrent runs; wrong
  password → auth error, nothing stored, nothing secret logged; refused connection → network error; role move both
  directions; list without INBOX refused and nothing deleted; other mailboxes untouched; `folders` constraints by
  SQLSTATE.
- Deliberate breaks: INBOX guard, advisory lock, role-move clearing, role on a non-selectable folder.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, account tables (`mailboxes`, `credentials`, `mail_servers`), `apps/api`,
`apps/web`, `infra/prod/**`.

## Allowed dependencies
`imapflow` (already in the lockfile, ADR-003), workspace packages. Anything else: ask first.

## Acceptance criteria
- Fixture server folders mapped correctly, incl. a server without special-use (integration tests above).
- All checks pass: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int`.
- Proof pasted in `TASK-008.feedback.md`; deliberate breaks recorded; docs updated (`database.md`,
  `sync-engine.md`, `monorepo.md`).
