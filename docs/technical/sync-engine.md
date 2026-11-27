# Sync engine — `apps/worker`

Status: **Built** (TASK-008 folder discovery). Not yet wired into the running worker: there is no mailbox source in
prod until the account tables of stream A exist (TASK-007); scheduling, the mailbox lock and IDLE come in TASK-012.
Design: `docs/02-ARCHITECTURE.md` §4.

## Layout
| Path | What |
|---|---|
| `src/mailbox/account.ts` | `MailboxAccount`, `MailboxDirectory` (`get(mailboxId)`), `StaticMailboxDirectory` (tests, local runs) |
| `src/imap/connect.ts` | `connectMailbox(account)` (imapflow, logger off, 15 s connect/greeting and 60 s socket timeouts), `ImapConnectError` (`auth` / `network` / `tls` / `protocol` + code, no `cause`) |
| `src/folders/discover.ts` | `listServerFolders(client)`, `mapFolderList(entries)`, `IncompleteFolderListError` |
| `src/folders/store.ts` | `saveFolders(db, mailbox, folders, { now?, purgeAfterMs? })` → `{ added, updated, missing, removed, unchanged }` |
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
  always subscribed. A role matched by name only goes to a folder at the top level of the personal namespace (`Sent`,
  or `INBOX.Sent` with prefix `INBOX.`), never to `Clients/Archive`. Folders of shared and other users' namespaces
  (NAMESPACE) and paths or names over 1000 characters are left out. A list without a selectable INBOX or with a
  duplicate path is rejected and nothing is applied.
- Known gaps: on a server without SPECIAL-USE, a `\Noselect` container named like a role takes imapflow's pick and the
  role stays empty; on a server whose shared folders are listed under the empty prefix they cannot be told apart.
- `saveFolders` runs in one transaction under `pg_advisory_xact_lock(hashtextextended('folders:<mailbox id>', 0))`:
  a folder missing from the answer is marked `missing_since` and loses its role; it is purged only when a later run
  still misses it at least 10 minutes (`DEFAULT_PURGE_AFTER_MS`) after it was first missed. One short or broken LIST
  answer therefore deletes nothing (and, from TASK-009, no cached messages); a folder that comes back keeps its row and
  sync state. Then roles that move to another folder are cleared, new folders inserted, changed LIST columns updated.
  Sync state (`uidvalidity`, `uidnext`, `highestmodseq`, `last_synced_at`) is never written here. A list without INBOX
  is refused. Readers must ignore rows with `missing_since` set.
- A rename on the server is a delete + add (IMAP has no folder id); the envelope sync re-reads the new folder.
- Read-only on the IMAP server.

## Connection errors
`ImapConnectError.kind`: `auth` (any NO to LOGIN — the code separates `AUTHENTICATIONFAILED` from a transient
`UNAVAILABLE`), `network` (errno codes, `CONNECT_TIMEOUT`, `GREETING_TIMEOUT`, `NoConnection`), `tls` (certificate or
handshake), `protocol` (anything else). TASK-012 bases retry and backoff on it. The error keeps no `cause`, because
imapflow's error carries the server response, which can echo the user name.

## Logging
JSON lines through the worker's `Log`. Only ids, counts, durations and error name/kind/code — never folder names,
user names, passwords, subjects or server response text (DEVELOPMENT-RULES §17; asserted by the integration tests).

```
{"msg":"folders synced","mailboxId":"…","added":9,"updated":0,"missing":0,"removed":0,"unchanged":0,"ms":41}
{"msg":"folder sync failed","mailboxId":"…","error":"ImapConnectError:auth:AUTHENTICATIONFAILED","ms":12}
```

## Tests
- Unit (`pnpm test`): `folders/discover.test.ts`, `imap/connect.test.ts`.
- Integration (`pnpm test:int`, needs `pnpm env:up`): `folders/sync.int.test.ts`. Each test uses a fresh Dovecot user
  (static passdb: any user on `dt-mail.test` logs in with the shared test password), so tests never see each other's
  folders and do not depend on `pnpm env:seed`. A server without SPECIAL-USE is simulated by deleting the capability
  from imapflow's capability map after login (Dovecot always advertises it), so the name fallback runs on a real LIST.
