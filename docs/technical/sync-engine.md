# Sync engine — `apps/worker`

Status: **Built** (TASK-008 folder discovery). Not yet wired into the running worker: there is no mailbox source in
prod until the account tables of stream A exist (TASK-007); scheduling, the mailbox lock and IDLE come in TASK-012.
Design: `docs/02-ARCHITECTURE.md` §4.

## Layout
| Path | What |
|---|---|
| `src/mailbox/account.ts` | `MailboxAccount`, `MailboxDirectory` (`get(mailboxId)`), `StaticMailboxDirectory` (tests, local runs) |
| `src/imap/connect.ts` | `connectMailbox(account)` (imapflow, logger off, 15 s timeouts), `ImapConnectError` (`auth` / `network` / `protocol` + code) |
| `src/folders/discover.ts` | `listServerFolders(client)`, `mapFolderList(entries)`, `IncompleteFolderListError` |
| `src/folders/store.ts` | `saveFolders(db, mailbox, folders)` → `{ added, updated, removed, unchanged }` |
| `src/folders/sync.ts` | `syncFolders(deps, mailboxId)`: directory → connect → LIST → logout → save, one log line |
| `src/sync.test-util.ts` | Test-only: `freshUser(prefix)` (a new empty Dovecot user), `testAccount(user)` |

## Mailbox source
The sync code only sees `MailboxDirectory`. Until `mailboxes` and `credentials` exist (stream A), tests build accounts
for the local Dovecot users with `testAccount`. The database-backed directory (mailbox row + decrypted credential,
ADR-007) is added once those tables are on `dev`; nothing else changes. TLS modes: `implicit` (993), `starttls`
(refused if the server does not offer it), `none` (local Dovecot only).

## Folder discovery (TASK-008)
- LIST through imapflow 2.12. Role detection is imapflow's: RFC 6154 attributes when SPECIAL-USE is advertised
  (stored as `special_use_source = server`), otherwise its table of localized folder names, Slovenian included
  (`name`). imapflow assigns each role to one folder (user hint > server > exact name > decorated name, then shallower
  path, then alphabetical).
- Our rules on top (`mapFolderList`): INBOX is always `inbox` (source `name`, RFC 3501); a `\Noselect` or
  `\NonExistent` folder is stored with `selectable = false` and no role; a server role wins over a name match; INBOX is
  always subscribed. A list without a selectable INBOX or with a duplicate path is rejected and nothing is applied.
- `saveFolders` runs in one transaction under `pg_advisory_xact_lock(hashtextextended('folders:<mailbox id>', 0))`:
  deletes rows of folders gone from the server, clears roles that move to another folder, inserts new folders,
  updates changed LIST columns. Sync state (`uidvalidity`, `uidnext`, `highestmodseq`, `last_synced_at`) of a folder
  that still exists is never written here. It refuses a list without INBOX (second guard against wiping a mailbox's
  folders after a bad LIST answer).
- A rename on the server is a delete + add (IMAP has no folder id); the envelope sync re-reads the new folder.
- Read-only on the IMAP server.

## Logging
JSON lines through the worker's `Log`. Only ids, counts, durations and error name/kind/code — never folder names,
user names, passwords, subjects or server response text (DEVELOPMENT-RULES §17; asserted by the integration tests).

```
{"msg":"folders synced","mailboxId":"…","added":9,"updated":0,"removed":0,"unchanged":0,"ms":41}
{"msg":"folder sync failed","mailboxId":"…","error":"ImapConnectError:auth:AUTHENTICATIONFAILED","ms":12}
```

## Tests
- Unit (`pnpm test`): `folders/discover.test.ts`, `imap/connect.test.ts`.
- Integration (`pnpm test:int`, needs `pnpm env:up`): `folders/sync.int.test.ts`. Each test uses a fresh Dovecot user
  (static passdb: any user on `dt-mail.test` logs in with the shared test password), so tests never see each other's
  folders and do not depend on `pnpm env:seed`. A server without SPECIAL-USE is simulated by deleting the capability
  from imapflow's capability map after login (Dovecot always advertises it), so the name fallback runs on a real LIST.
