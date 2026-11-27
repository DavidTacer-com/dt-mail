# Sync engine — `apps/worker`

Status: **Built** (TASK-008 folder discovery, TASK-009 initial envelope sync). Not yet wired into the running worker: there is no mailbox source in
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
| `src/envelopes/parse.ts` | `ENVELOPE_QUERY`, `envelopeRow(msg)`, `normalizeMessageId`, `parseReferences`, `hasAttachment`, `identityKey` |
| `src/envelopes/store.ts` | `beginFolderPass`, `storeEnvelopeBatch`, `finishFolderPass`, `refreshDerivedFlags`, `deleteOrphanMessages`, `FolderChangedError` |
| `src/envelopes/sync.ts` | `syncEnvelopes(deps, mailboxId, { batchSize?, onBatch? })` → `{ folders, batches, messages, locations, resets }` |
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

## Initial envelope sync (TASK-009)
- Runs after folder discovery, over selectable, non-missing folders whose initial pass is not complete: INBOX first,
  then Sent, Drafts, Archive, …, the rest by path, Junk and Trash last. Each folder is opened read-only (EXAMINE).
- **Start of a pass** (`beginFolderPass`): first time, stores UIDVALIDITY, UIDNEXT and HIGHESTMODSEQ from the SELECT
  answer and sets `initial_sync_floor = UIDNEXT`. Mail that arrives later has UIDs ≥ that UIDNEXT and is TASK-012's.
  UIDVALIDITY differs from the stored one → every location of the folder is dropped, orphaned messages deleted, the
  pass restarts (`resets` in the result).
- **Batches**: `UID SEARCH 1:<floor-1>`, newest first, 500 UIDs per batch, `UID FETCH low:high` (envelope, flags,
  BODYSTRUCTURE, INTERNALDATE, RFC822.SIZE, `References` header). Each batch commits in one transaction together with
  the new floor (= lowest UID of the batch), under a per-folder advisory lock, and only if the folder's UIDVALIDITY
  is still the one the batch was read with. The inbox is usable after its first batch.
- **Resumable, no duplicates**: a crash before commit loses the batch (it is fetched again); a crash after commit
  resumes below the stored floor; a batch stored twice changes nothing (upserts on `(mailbox_id, identity_key)` and
  `(folder_id, uid)`). Two workers on one mailbox store each message once (tested; the single-owner lock is TASK-012).
- **De-duplication** (architecture §4.5): identity key `m:<Message-ID>`, or `h:<sha256 of date, first sender, subject,
  size>` when there is no usable Message-ID. The same message in two folders is one `messages` row with two
  `message_locations`. `received_at` is the earliest INTERNALDATE.
- **Flags**: per location (the server's truth, incl. keywords such as `$Forwarded`); `messages.seen` = seen in every
  location, `flagged` / `answered` / `draft` = in any (recomputed for the touched messages in the same transaction).
- **Attachments**: `has_attachments` from BODYSTRUCTURE — a part with `Content-Disposition: attachment`, a named
  part, a non-text part without Content-ID, or an embedded message; inline images with a Content-ID do not count. No
  attachment or body content is fetched (bodies: TASK-010).
- Messages that lose their last location (folder purged by discovery, UIDVALIDITY reset) are deleted with it.
- Not yet: change records for `GET /sync` (need `mailboxes` → user, stream A), threads (TASK-011), new mail, flag
  changes and expunges after the initial pass (TASK-012).
- Measured locally: 10 000 INBOX messages in 20 batches, both runs of the resume test together ≈ 3 s.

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
- Unit: `envelopes/parse.test.ts`.
- Integration (`pnpm test:int`, needs `pnpm env:up`): `folders/sync.int.test.ts`, `envelopes/sync.int.test.ts` (fixture
  mailbox, cross-folder de-duplication, 10 000-message resume after a simulated crash, the same batch twice, two
  concurrent runs, UIDVALIDITY reset, purge with orphan cleanup). The 10k mailbox is loaded with `bulkImportInbox`
  (`packages/test-mail`, `doveadm import` in the container) in about a second. Each test uses a fresh Dovecot user
  (static passdb: any user on `dt-mail.test` logs in with the shared test password), so tests never see each other's
  folders and do not depend on `pnpm env:seed`. A server without SPECIAL-USE is simulated by deleting the capability
  from imapflow's capability map after login (Dovecot always advertises it), so the name fallback runs on a real LIST.
