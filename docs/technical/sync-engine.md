# Sync engine — `apps/worker`

Status: **Built** (TASK-008 folder discovery, TASK-009 initial envelope sync, TASK-010 bodies, TASK-011 threading,
TASK-031-2 change records, TASK-012 incremental sync and the sync runner). Runs in the worker when it has a database and
the vault key (§Running the engine); on prod from the release that contains TASK-012-2.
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
| `src/envelopes/incremental.ts` | `storeNewMail` (phase A), `applyServerChanges` (phase B), `syncMailboxIncremental` → `{ folders, failedFolders, resets, newMessages, flagChanges, expunged, threadingFailures, modes }` (TASK-012-1) |
| `src/bodies/structure.ts` | `planBody(bodyStructure)`: which text parts to download, attachment metadata |
| `src/bodies/sanitize.ts` | `sanitizeMailHtml(html)` → `{ html, remoteImages }` (sanitize-html, ADR-025; since TASK-016d / ADR-039 it reduces content hidden on purpose to `display: none`, keeps `<body>` as a `<div>`, border longhands and long font stacks, and adds a generic family to a stack without one) |
| `src/bodies/fetch.ts` | `fetchBody(client, uid, fromName?)`, `BodyGoneError` |
| `src/bodies/resanitize.ts` | `resanitizeBodies(deps, mailboxId, { limit? })` → `{ settled, refetched, changed, kept, retried, remaining }`: bodies stored with older sanitiser rules fetched again (TASK-016e, ADR-040) |
| `src/bodies/snippets.ts` | `rebuildSnippets(deps, mailboxId, { limit? })` → `{ scanned, changed }`: rebuild of snippets built with older rules (TASK-011b, ADR-038) |
| `src/bodies/store.ts` | `storeBody`, `markBodyFailed` (both body stores reset `search_version`) |
| `src/search/index-messages.ts` | `indexSearch(deps, mailboxId, { limit? })` → `{ indexed }`, `searchBodyText(text, html)`: search documents of rows below `SEARCH_VERSION` (TASK-020, ADR-043) |
| `src/bodies/sync.ts` | `syncBodies(deps, mailboxId, { limit?, days?, now?, messageIds? })` → `{ fetched, failed, skippedFolders }` |
| `src/bodies/corpus.test-util.ts` | Test-only regression corpus of awkward MIME |
| `src/threads/subject.ts` | `normalizeSubject(subject)` |
| `src/threads/assign.ts` | `threadMessages(db, mailbox, { touched? })`, `refreshThreads`, `threadsOf`, `lockThreads` |
| `src/changes.ts` | `recordMailChanges(trx, mailbox, { messageUpserts, …, labelDeletes })`: change records for the mailbox's user (TASK-031-2) |
| `@dt-mail/db` `rules.ts` | Rules and blocked senders (TASK-060, ADR-079): `decide`, `queueRuleDecisions`, `queueRuleBackfill`, `applyRuleQueue` |
| `src/runner/lease.ts`, `src/runner/sync-runner.ts` | Mailbox leases; `startSyncRunner(deps, options)` → `{ owner, owned(), withMailbox(), wake(), stop() }` (TASK-012-2) |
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
  or `INBOX.Sent` with prefix `INBOX.`), never to `Clients/Archive`. After those (TASK-069, `roleByName`), a folder
  directly under INBOX (`INBOX.Trash` on a server whose NAMESPACE reports no prefix) or a top-level name with `INBOX.`
  written into it on a `/` server (`INBOX.Trash`, a flat copy of an `INBOX.` tree) takes the role by imapflow's name
  table, so DT Mail does not create a second Trash, Junk or Drafts at the root; a top-level folder or the server's
  attribute always wins over them. Folders of shared and other users' namespaces
  (NAMESPACE) and paths or names over 1000 characters are left out. A list without a selectable INBOX or with a
  duplicate path is rejected and nothing is applied.
- **Sent folders (TASK-056, ADR-075).** A mailbox can have several Sent folders: the server's `\Sent`, the "Sent Items"
  Outlook creates, the "Sent Messages" of iPhone Mail, the "Sent" DT Mail creates when there is none. `sentFolders`
  (`folders/discover.ts`) takes every folder the server marks `\Sent` and every top-level folder (directly under INBOX
  counts as top level, as does an `INBOX.` written into a flat name) named like a Sent folder (`SENT_NAMES`: English,
  Slovenian, Croatian, German, any case; plus anything imapflow's table maps to Sent). One is **main** (`special_use =
  'sent'`, `special_use_secondary = false`): imapflow's server or user pick; without one, a candidate not named plain
  "Sent" before "Sent" (the name DT Mail creates itself, so another name is the one other clients file into), then the
  shallower, then by path. The others are **secondary** (`special_use = 'sent'`, `special_use_secondary = true`). Every
  reader that takes Sent as a set (Poslano `view=sent`, view counts, search `in:sent`, contacts, sender-name seed, the
  own-copy flag) includes the secondaries; the readers that need the one Sent folder (the Sent copy of `outbox.send`,
  the un-trash target of own mail) take the main one. Not candidates: INBOX, `\Noselect`, folders the server gives
  another role, nested user folders ("Clients/Sent Items"), decorated user names ("Sent to clients").
- Known gaps: on a server without SPECIAL-USE, a `\Noselect` container named like a role takes imapflow's pick and the
  role stays empty; on a server whose shared folders are listed under the empty prefix they cannot be told apart. A Sent
  folder with a name outside both tables (a user's own name) is not found; no setting picks one by hand (ADR-075).
- `saveFolders` runs in one transaction under `pg_advisory_xact_lock(hashtextextended('folders:<mailbox id>', 0))`:
  a folder missing from the answer is marked `missing_since` and loses its role; it is purged only when a later run
  still misses it at least 10 minutes (`DEFAULT_PURGE_AFTER_MS`) after it was first missed. One short or broken LIST
  answer therefore deletes nothing (and, from TASK-009, no cached messages); a folder that comes back keeps its row and
  sync state. Then roles that move to another folder are cleared, new folders inserted, changed LIST columns updated.
  Sync state (`uidvalidity`, `uidnext`, `highestmodseq`, `last_synced_at`) is never written here. A list without INBOX
  is refused. Readers must ignore rows with `missing_since` set.
- A rename on the server by another client is a delete + add (IMAP has no folder id); the envelope sync re-reads the
  new folder. A rename in DT Mail (TASK-067, ADR-084) is done by the api, which updates the row in place (same id, mail
  and rules kept, subfolder paths follow).
- **Folder changes of the api (TASK-067, ADR-084).** `syncFolders` takes the database time before its LIST and passes it
  as `listedAt`; `saveFolders` drops the answer (`stale: true`, nothing saved) when `mailboxes.folders_changed_at` is at
  or after it, so a LIST read before the api created, renamed or deleted a folder cannot undo that change. The next
  discovery (≤ 10 minutes) saves as usual. When a purge removes a folder (deleted in another client), the rules that
  moved mail into it are turned off (`disableFolderRules`, `@dt-mail/db`), as the api does for its own delete.
- Names: imapflow decodes modified UTF-7 only when UTF8=ACCEPT is not enabled. The local Dovecot 2.4 accepts the ENABLE
  but still lists names in modified UTF-7, so such a path is stored encoded (`Ra&AQ0-uni`) and used as is in commands;
  `GET /folders` shows the name decoded (ADR-084).
- Read-only on the IMAP server.

## Initial envelope sync (TASK-009)
- Runs after folder discovery, over selectable, non-missing folders whose initial pass is not complete: INBOX first,
  then Sent, Drafts, Archive, …, the rest by path, Junk and Trash last. Each folder is opened read-only (EXAMINE).
- **Start of a pass** (`beginFolderPass`): first time, stores UIDVALIDITY, UIDNEXT and HIGHESTMODSEQ from the SELECT
  answer and sets `initial_sync_floor = UIDNEXT`. Mail that arrives later has UIDs ≥ that UIDNEXT and is TASK-012's.
  UIDVALIDITY differs from the stored one → every location of the folder is dropped, orphaned messages deleted, the
  pass restarts (`resets` in the result).
- **Batches**: `UID SEARCH 1:<floor-1>` (imapflow `strict`, so a truncated or garbled answer fails instead of
  silently skipping UIDs), newest first, 500 UIDs per batch (max 1000), `UID FETCH low:high` (envelope, flags,
  BODYSTRUCTURE, INTERNALDATE, RFC822.SIZE, `References`, `X-DT-Draft-Id`, `List-Unsubscribe` and `List-Unsubscribe-Post` headers). Rows without an envelope (unsolicited FETCH flag
  updates from another client) are ignored; one row per UID. Each batch commits in one transaction together with the
  new floor (= lowest UID of the batch, the floor only ever goes down), under the shared mailbox lock and the folder
  lock, and only if the folder's UIDVALIDITY is still the one the batch was read with. The inbox is usable after its
  first batch. A SELECT answer without UIDVALIDITY or UIDNEXT fails the folder.
- **Draft link** (TASK-031-3): the fetch also asks for `X-DT-Draft-Id`; exactly one valid UUID (any case) on a message
  flagged `\Draft` sets `messages.draft_id`, and only when a `drafts` row with that id belongs to the same tenant and
  mailbox (any sender can write the header; a sent copy still carrying it never becomes editable). The row always
  exists first: TASK-018's `draft.append` job is enqueued in the transaction that writes it. A message without the
  header keeps its link; deleting the draft clears it (FK); a changed link is recorded like a flag change.
- **List-Unsubscribe** (TASK-061, ADR-080, `envelopes/unsubscribe.ts`): the first https URI (≤ 2048 characters, no
  credentials; http and other schemes dropped), the first `mailto:` URI and the RFC 8058 one-click flag (exactly one
  `List-Unsubscribe-Post: List-Unsubscribe=One-Click` and an https URI) go to `messages.unsubscribe_*`, with
  `unsubscribe_checked = true`. URIs with control characters are dropped. A row stored before migration 0050 takes them
  when the batch upsert meets it again (another folder's copy).
- **Hostile headers**: every string is cleaned (NUL removed, lone UTF-16 surrogates → U+FFFD), ids over 500 UTF-8
  bytes are not stored (a too long Message-ID becomes the key `m#<sha256>`), size is clamped to the integer column.
  If the database still refuses a batch with a data error (SQLSTATE class 22 or 54), the batch is stored message by
  message and the refused ones are counted as `skipped`; the folder goes on. A failing folder is logged and counted
  (`failedFolders`); the other folders still run. Only a dead connection or the caller's `onBatch` ends the run.
- **Resumable, no duplicates**: a crash before commit loses the batch (it is fetched again); a crash after commit
  resumes below the stored floor; a batch stored twice changes nothing (upserts on `(mailbox_id, identity_key)` and
  `(folder_id, uid)`). Two runs on one mailbox store each message once (tested).
- **Locks**: envelope batches take a mailbox-wide advisory lock in shared mode; anything that removes locations (a
  UIDVALIDITY reset, a folder purge by discovery) takes it exclusively. Without this a removal could delete a message
  as orphaned while a batch of another folder gave it a new location (reproduced in review, now a test). Lock order:
  folder-discovery lock → mailbox lock → folder lock. The single-owner mailbox lock (Redis, architecture §4.1) is still
  TASK-012; until then two concurrent runs are safe but do double work.
- **De-duplication** (architecture §4.5): identity key `m:<Message-ID>`, or `h:<sha256 of date, first sender, subject,
  size>` when there is no usable Message-ID (date = Date header, else INTERNALDATE). The same message in two folders
  is one `messages` row with two `message_locations`. `received_at` is the earliest INTERNALDATE.
- Known limits of Message-ID identity: copies with the same Message-ID but different content (an older draft and the
  sent mail, a list copy with a footer) are one row with the envelope of the first copy seen; a mailer that reuses a
  constant Message-ID merges unrelated mail. Accepted for the beta (architecture §4.5).
- **Flags**: per location (the server's truth, incl. keywords such as `$Forwarded`); `messages.seen` = seen in every
  location, `flagged` / `answered` = in any, `draft` = in every location. Recomputed in the same transaction for the
  messages a batch touches and for those that lose a location (reset, purge).
- **Attachments**: `has_attachments` from BODYSTRUCTURE — a part with `Content-Disposition: attachment`, a named
  part, a non-text part without Content-ID, or an embedded message; inline images with a Content-ID and S/MIME or
  OpenPGP signatures do not count. No
  attachment or body content is fetched (bodies: TASK-010).
- Messages that lose their last location (folder purged by discovery, UIDVALIDITY reset) are deleted with it.
- After the initial pass: §Incremental sync. Change records: §Change records.
- Measured locally: 10 000 INBOX messages in 20 batches, both runs of the resume test together ≈ 3 s.

## Incremental sync (TASK-012-1, architecture §4.3)
`syncMailboxIncremental` runs over folders whose initial pass is complete (`initial_synced_at` set), Inbox first, each
opened read-only, in two phases:
- **Phase A, every folder** (`storeNewMail`): UIDVALIDITY differs from the stored one → `beginFolderPass` reset (every
  location dropped, orphans deleted, threads refreshed, the initial pass runs again; `resets`). Otherwise new mail:
  strict `UID SEARCH <stored UIDNEXT>:<UIDNEXT of this SELECT − 1>`, batches through `storeEnvelopeBatch` (a repeated
  batch stores nothing twice), threaded after each batch.
- **Phase B, every folder that passed A** (`applyServerChanges`), for all UIDs below phase A's UIDNEXT:
  - flags (`applyFlagChanges`, only changed locations written, derived flags, threads, change records): CONDSTORE
    `UID FETCH (FLAGS) (CHANGEDSINCE <stored HIGHESTMODSEQ>)`, skipped when HIGHESTMODSEQ did not move; else a full
    FLAGS fetch in windows of 5000 UIDs;
  - expunges (`removeLocations`, exclusive mailbox lock, orphans deleted, threads refreshed): with QRESYNC every UID of
    the `VANISHED (EARLIER)` the SELECT with the stored HIGHESTMODSEQ reports — trusted only when imapflow marks the
    SELECT as QRESYNC (`mailbox.qresync`; not for a reused open mailbox, NOMODSEQ or another UIDVALIDITY); else a strict
    `UID SEARCH` diff against the stored UIDs. A failed or truncated SEARCH fails the folder; it never looks like mass
    deletion;
  - `advanceFolder` stores phase A's UIDNEXT and HIGHESTMODSEQ, never backwards, only after both phases committed.
Why two phases: a message moved from INBOX to Archive gets its Archive location before its INBOX one is removed, so it
keeps its row, body, draft links and client state (review round 1; one phase deleted and re-created it).
Crash safety: a crash anywhere repeats the pass; all VANISHED UIDs are applied (also UIDs above the stored UIDNEXT,
stored by a pass that crashed before it advanced — review blocker). A HIGHESTMODSEQ below the stored one (index rebuild
with the same UIDVALIDITY) makes CHANGEDSINCE report nothing: that pass runs in full-diff mode and stores the server's
value. Mode per folder in `modes`: `qresync` / `condstore` / `full` (tests model a server without the extensions by
connecting without `ENABLE QRESYNC` and hiding the capabilities). Measured locally, no-op pass over a 10 000-message
INBOX: 90 ms with QRESYNC, 457 ms in full-diff mode (single-phase version; phase B adds one SELECT per folder). Scheduled by the sync
runner (§Running the engine).
Removal of many locations (folder purge, UIDVALIDITY reset, `removeLocations`) deletes orphans only among the affected
messages, in statements of 2000 (`ORPHAN_CHUNK`; 5000 took 0.29–0.46 s each, 2000 take 0.16–0.20 s): each deleted
message fires six foreign-key checks, and one 70 000-row delete took 4.3 s idle and passed the 10 s statement timeout
under load. Derived flags of messages that keep other locations are recomputed 5000 per statement (`FLAG_CHUNK`). The threads to refresh come from the
same read as the affected messages (no second join). `detachFolders` deletes the folders' locations in statements of
5000 messages (`LOCATION_CHUNK`) before the folder rows: the cascade of a 70 000-location folder in one statement (a
`pending_flag_ops` key check per row) took 0.7 s idle. `refreshThreads` (`@dt-mail/db`) deletes emptied threads first and
updates only the threads that still have messages, both 500 per statement (`THREAD_CHUNK`), with `jit` off for the update
statements (restored after): its planner estimate comes from statistics that still count the rows deleted earlier in the
same transaction, and above `jit_above_cost` Postgres compiled the statement with LLVM first — 0.4 s of pure CPU for an
update of zero rows in the purge (EXPLAIN ANALYZE: Inlining 52 ms, Optimization 195 ms, Emission 149 ms), seconds under
load (the purge test flake). The 70 000-message purge test runs with a 3 s statement budget; under the same heavy local load
its longest statement went from 0.79 s (the folder delete) to 0.30 s (TASK-012d feedback).

## Running the engine (TASK-012-2, ADR-029)
`apps/worker/src/main.ts` starts, when `PGHOST` and `DT_VAULT_KEYS_FILE` are set (prod compose: both), the **sync
runner** (`runner/sync-runner.ts`, off with `DT_SYNC=off`) and stream A's **mail job runner** (`jobs/runner.ts`), both
on the database-backed `DbMailboxDirectory` (mailbox row + profile + vault password).
- **Ownership** (`runner/lease.ts`): every 5 s (20 s before TASK-007b, ADR-035) the runner renews its `mailbox_leases` (60 s) and takes unowned or
  expired leases of active mailboxes, up to 100 per process. A lease lost to another worker stops that mailbox here;
  `stop()` releases all (Ctrl-C, SIGTERM); a killed worker's mailboxes move after 60 s (tested with two runners).
- **Per owned mailbox** a loop. Work runs in steps, each under `withMailbox` (one task per mailbox in this process).
  The job runner claims jobs (drafts, `outbox.send`) only of owned mailboxes that are not busy (`busy()`), and runs
  them under the same lock, so a job never waits behind a whole initial pass and never overlaps a sync step:
  1. a cycle: folder discovery (first cycle, then every 10 min) → initial pass of incomplete folders → incremental pass
     (again the initial pass after a UIDVALIDITY reset) → eager body runs (up to 20 × 500) → snippet rebuild of rows
     built with older rules (up to 10 × 200, database only, TASK-011b) → search indexing (up to 20 × 250, database
     only, TASK-020) → the sender-name seed while it is due (TASK-037, below) → one re-sanitise batch at most every
     60 s (TASK-016e), each its own step;
  2. the cycle runs at once on an IDLE event, on "Preveri novo pošto" (below) and every 2 min otherwise (folders other
     than INBOX are polled);
  3. every 3 s: a body requested by a client (`body_requested_at`, pending, fewer than 3 attempts) → a body run of 50;
     a run that fetched nothing (folder not selectable) is not repeated for 5 min.
  - **IDLE**: a second connection selects INBOX read-only and enters IDLE at once (imapflow's auto-IDLE waits 15 s);
    `exists` / `expunge` / `flags` wake the loop. A connection that ends within 60 s of opening counts as a failure and
    the next one waits 2 s, 4 s, … 5 min (review round 1: a server dropping IDLE caused 161 logins in 6 s without it);
    after a reconnect one cycle catches up. The IDLE client is closed on every exit path (drop, failed open, stop
    during connect). imapflow keeps IDLE alive (a socket timeout during IDLE sends NOOP and IDLE resumes).
  - **Failures**: logged as `describeError` codes; backoff 2 s → 5 min grows until a step succeeds. A **refused
    password** — `isRefusedPassword`: a NO to LOGIN with `AUTHENTICATIONFAILED`, `AUTHORIZATIONFAILED` or no code — sets
    the mailbox `auth_failed` (ADR-012) and releases its lease; `UNAVAILABLE`, `LIMIT` (too many connections), `INUSE`
    and the like are temporary and only back off (also in the job runner). A mailbox the directory no longer returns
    is dropped. A loop that throws anyway is logged and dropped, never an unhandled rejection.
  - Known limits: a lease lost mid-cycle finishes the current step before the loop stops (writers are idempotent);
    `stop()` waits for the running step, so a long initial-pass batch can exceed Docker's 10 s grace period (leases
    then expire after 60 s).
- Measured: change by a second IMAP client visible in the cache in < 5 s with a 60 s poll (IDLE test), and through the
  api in 700 ms in the local recipe (`local-environment.md` §Web against the local api).
- **Received HTML budget**: before sanitising, HTML is cut before its 30 001st tag (`MAX_HTML_TAGS`, body `truncated`);
  sanitize-html is quadratic in unclosed nesting (160 000 nested `<b>` ≈ 10 s, stream A), capped it stays below 3 s
  (tested).

## Check for new mail now (TASK-071, ADR-086) — Built
The api sends `NOTIFY dt_sync_now '<mailbox id>,…'` (`requestSyncNow` in `@dt-mail/db`) for `POST
/api/v1/mailboxes/sync-now`. `runner/sync-now.ts` (`listenSyncNow`, started in `main.ts` with the sync runner) holds one
LISTEN connection per worker process (`listenChannel`: reconnect 1 s → 30 s; log `sync-now listener up|down`) and
passes the ids to `SyncRunner.syncNow`, which wakes the loops of the mailboxes this process owns and ignores the rest
(their owner hears the same notice). Log `sync now requested` with a count only. The woken loop runs its normal cycle
(INBOX first in the incremental pass, then the other folders): every step under `withMailbox`, so no IMAP connection
beyond the loop's own, and a wake during a cycle sets the dirty flag once — any number of requests make one more cycle
(tested: ten requests during a cycle ≤ two cycles of logins, never two connections at a time). A loop in failure
backoff tries at once. A notice sent while the listener is down is lost; the poll still runs.

## Own writes show up at once (TASK-012c)
First prod use: the mailbox had no Drafts folder; `draft.append` created it at 07:40:10, but the sync only learned of
the folder at the next discovery (10 min interval), so the draft reached the Drafts view about 6 minutes late.
- The job runner wraps each job's IMAP client (`jobs/targets.ts`, `recordWriteTargets`): every successful `append`,
  `messageMove`, `messageCopy` or `messageDelete` (the selected folder) records its folder path — the draft copy and the
  removal of older or sent drafts, the Sent copy of `outbox.send`, move targets of `writeback.moves`, and any later
  write path of a job without further changes — and a `mailboxCreate` that really created a folder records it as
  created. Refused (`false`) or thrown commands record nothing.
- After the job (whatever its outcome: a send whose later step failed still has its Sent copy on the server), its
  connection closed, **still under the mailbox lock**, the runner calls the sync runner's `syncWrites`
  (`runner/own-writes.ts`, `syncOwnWrites`):
  1. a target that is not a known, live, selectable folder → folder discovery now (the 10-minute timer restarts);
  2. the initial pass of a target **the job created** (it holds only our message); a target that is new to the cache
     but existed on the server, or whose initial pass is running, may be large: it is left to the cycle, which is woken
     (`deferred`) — never an unbounded pass on the job runner that serves every mailbox (review round 1);
  3. one incremental pass: **new mail of every folder first** (phase A), then flags and expunges of the target folders
     only (`changesIn` of `syncMailboxIncremental`; the other folders do not advance and store the same new mail again
     on their next pass, an upsert without change). A message another client moved out of a target meanwhile thus gets
     its new location before the old one goes and keeps its row (review round 1: phase B of the target alone would
     have deleted and re-created it). A draft's older copy goes in the same pass.
  The change records reach `GET /api/v1/sync` at once. Failures are logged (`own writes sync failed`, codes only) and
  never change the job's outcome; the next cycle catches up. A folder found reset wakes the cycle.
- Only for mailboxes this process owns (`scope` = the sync runner). With `DT_SYNC=off` there is no follow-up.
- Measured (integration test, local Dovecot): a draft in a mailbox without Drafts is in `GET /threads?view=drafts`
  220–550 ms after its job was queued (the folder created by the APPEND); the next version replaces it in 210–510 ms;
  a Sent copy is in `view=sent` in ~330 ms. Cost per job: up to three short IMAP sessions (discovery only when a
  target is unknown) and one EXAMINE per folder for phase A; on a server without CONDSTORE the target's phase B is a
  full flag diff of that folder, as in every cycle.
- Log: `{"msg":"own writes synced","mailboxId":"…","discovered":true,"initial":1,"incremental":1,"deferred":0,"resets":0,"unknown":0,"ms":…}`.
- **Creating a missing role folder** (drafts: `findDraftsFolder`, Sent: `sentFolder` in `jobs/send.ts`): a plain
  `CREATE Drafts` / `CREATE Sent` (+ SUBSCRIBE, imapflow's `mailboxCreate`), never with `USE (\Drafts)`: imapflow
  2.12's `mailboxCreate` has no special-use argument and the local Dovecot 2.4.2 does not advertise CREATE-SPECIAL-USE
  (RFC 6154 §3), so that path could not be tested against the IMAP container. The role then comes from the server's
  LIST: servers that configure special-use per name (Dovecot `mailbox Drafts { special_use = \Drafts }`, the local
  `nodrafts.dt-mail.test` users) return `\Drafts` (`special_use_source = server`); others are matched by name at
  discovery (`name`, imapflow's table; the top-level `Drafts`/`Sent` always matches). Open: CREATE-SPECIAL-USE where
  advertised, once a test server offers it. `sentFolder` takes the main Sent folder of the cache (never a secondary
  one), else the main one of the server's LIST by the discovery rule (`sentFolders`), and creates `Sent` only when the
  server has no Sent folder at all.

## Write-back of user actions (TASK-013-1, ADR-031)
- The api changes the cache at once (`applyLocalFlagChanges` in `@dt-mail/db`: locations, derived flags, threads,
  change records) and records each changed flag in `pending_flag_ops` (wanted value + the server's previous one), then
  queues one `writeback.flags` mail job per mailbox (debounced).
- The job (`jobs/writeback.ts`, under the mailbox lock like every mail job of an owned mailbox) reads all pending flags
  of the mailbox, opens each folder read-write and sends `UID STORE +FLAGS` / `-FLAGS` per flag and value, at most
  `STORE_CHUNK` (1000) UIDs per command (imapflow packs a UID list into ranges). A row is removed only when it is
  unchanged since it was read (`created_at` compared as exact text), so a click during the STORE stays pending for the
  next job; the rows of one STORE go in one `DELETE … USING unnest(…)` (TASK-045: "mark all as read" leaves thousands,
  one statement each took seconds). Each chunk's rows go right after its STORE, so a job that dies midway resumes with
  only what was not written. `deletePending` (`@dt-mail/db`) does the same for the revert. A folder that is missing, not
  selectable or has another UIDVALIDITY cannot be written: its changes are reverted (below) for that folder only. A NO
  answer (`false`) is a failure of that folder: the other folders are still written, then the job fails and is retried
  with backoff (a dead connection ends it at once).
- While a row exists the sync keeps the local value of that flag: `applyFlagChanges` overrides the server's value,
  `storeEnvelopeBatch`'s upsert keeps the stored one. Our own STORE raises the message's modseq, so the next CONDSTORE
  pass reads its full flags again.
- Given up (last attempt, or the lease expiring at the last attempt): `revertPendingFlags` takes the thread lock, reads
  the pending rows, sets them back to `previous` (threads and change records follow), deletes exactly those rows and
  sets `folders.full_diff_requested_at`. The next incremental pass of such a folder does a full flag diff (CHANGEDSINCE
  cannot see a local revert) and clears the request only if it is still the one the pass read, so a revert during a
  pass is not lost. The lease-expiry revert runs after the claim transaction, never under the claim lock.
- Debounce and retries: a job that would go back to `queued` (retry, defer, lease expiry) while a queued twin with the
  same dedupe key exists ends `done` with code `superseded`: the twin carries all pending rows. (Before, the unique
  index refused the update and the leftover running job broke every later claim.) A twin starts with fresh attempts, so
  a STORE that keeps failing is retried as long as the user keeps acting; each run still writes every pending row.

### Moves (TASK-013-2, ADR-033)
- Local first: `applyLocalMoves` (`@dt-mail/db`) renames the location to the target folder under a **placeholder UID**
  (≥ 2³², from `local_uid_seq`) and records the source in `pending_moves` (folder, UID, UIDVALIDITY). The row keeps
  its flags, and pending flag changes follow it (`on update cascade`). A placeholder moved again only changes the
  target; moved back to its source, the worker cancels it without an IMAP command and the location gets its UID back.
- The sync never sees a placeholder: every query that compares the cache with the server is bounded by UIDNEXT
  (< 2³²): the strict UID SEARCH diff, the flag windows, CHANGEDSINCE and VANISHED. Readers that need an IMAP UID skip
  them: the body run, `\Answered` after a reply, attachment content (404 until the move is on the server, seconds),
  the flag write-back (a change on a placeholder waits; the move job queues `writeback.flags` afterwards).
- Job `writeback.moves` (`jobs/moves.ts`, one per mailbox, dedupe `moves:<mailbox>`, under the mailbox lock): per
  source folder, per target, at most 1000 UIDs per command:
  - `UID MOVE`; the placeholder takes the UID from COPYUID (if that UID is already stored, the placeholder goes).
  - Without MOVE, with UIDPLUS: `UID COPY`; then, **before** the source is touched, the placeholder becomes the copy
    (its COPYUID UID) and the row keeps only the source removal (`copied_uid`); then `\Deleted` + `UID EXPUNGE` of
    exactly those UIDs. A retry after a failed removal only removes: never a second COPY. A move the user changed during
    the COPY (undo included) gets a new pending move from the copy to where the user wants it.
  - A retry (attempt > 1) first looks for each message in its target by Message-ID: one found under a UID that is not
    stored locally is a MOVE or COPY of the last run whose answer was lost; it is recorded as a copy (the source removal
    is a no-op after a MOVE), so nothing is moved or copied twice and the message row (body, pending flags) stays. Neither MOVE nor UIDPLUS: permanent failure `move_unsupported` (a plain EXPUNGE would remove other messages
    marked `\Deleted`), reverted.
  - No COPYUID entry (or a target whose UIDVALIDITY is unknown or changed): the placeholder goes, the message comes back
    as new mail of the target on its next pass (a message left without locations is deleted and re-created then).
  - Moved on by the user while the command ran: the row continues from the message's new place on the server (and the
    job is queued again). A location the sync reads again where such a row starts is left alone by later moves.
  - A source or target that is missing, not selectable or reset: the move goes back at once (both folders do a full
    diff). One failing source folder does not hold back the others; a dead connection ends the job.
- Given up (last attempt, lease expiry at the last attempt, `move_unsupported`): `revertPendingMoves` puts every
  pending move of the mailbox back (`restorePendingMoves`: the original UID when the source still has that UIDVALIDITY
  and the UID is free, else the placeholder goes; after a COPY the copy stays and the source location is added back).
  Every restore, a cancel included, requests a full diff of both folders: while the location was a placeholder,
  CHANGEDSINCE and VANISHED for the source UID found no location. Pending flag changes left over are queued again
  (`writeback.flags`) after every move run and every revert.
- Folder purge or reset (`detachFolders`): pending moves from or to those folders go back first, so a purged target
  never takes the only local copy of a message that is still in its source on the server.
- Role folders the api created (ADR-044, `folders.server_create = 'pending'`): every `writeback.moves` run first
  creates them on the server (`jobs/role-folders.ts`): path under the personal namespace prefix; `CREATE path (USE
  (\Trash))` when the server has CREATE-SPECIAL-USE (a `USEATTR` refusal falls back to a plain CREATE), else imapflow's
  `mailboxCreate`; ALREADYEXISTS is success (the existing folder becomes ours). Then STATUS gives the UIDVALIDITY the
  MOVE's COPYUID is checked against, and the row takes the server's path with `server_create` cleared (under the
  folders lock; a row already at that path → refused). A NO/BAD answer marks the row `refused`: its moves are
  unwritable and go back at once (the messages never left their folder on the server), and the api answers the next
  action with `<role>_folder_not_created` for 10 minutes. A dead connection fails the job (retried). A move into a
  folder that became pending after the run's CREATE step waits for the next run. A created folder gets its initial pass
  in the same follow-up as the moves (TASK-012c `created`). Logged: role and response code, never folder names.
- Readers of pending and refused rows: the envelope sync (initial and incremental) skips them; folder discovery does not
  mark a pending row missing, clears `server_create` when the server lists the path, and takes a pending row's role
  away when the server now gives that role to another folder (the row is still created, as an ordinary folder); a
  refused row is treated like any folder the server does not list. `GET /folders` hides refused rows.

### Delete forever (TASK-023-1, ADR-045)
- Local first: `expungeLocally` (`@dt-mail/db`, called by the api's `deleteForever`, empty Trash and `discardDrafts`,
  TASK-018h: there for draft locations in Drafts, or `\Draft` outside Trash and Junk) removes the
  locations under the mailbox's exclusive envelope lock and thread lock, deletes messages left without a location (body
  and attachment rows cascade), refreshes threads and returns the change records. Each server copy becomes a
  `pending_expunges` row (folder, UID, UIDVALIDITY); a placeholder queues its move's source instead (the pending move
  goes), a COPY-fallback move with the source removal left queues both. The sync never reads a deleted copy back: its
  UID is below the stored UIDNEXT.
- Job `writeback.expunge` (`jobs/expunge.ts`, one per mailbox, dedupe `expunge:<mailbox>`, under the mailbox lock): per
  folder `UID STORE +FLAGS (\Deleted)` and `UID EXPUNGE` of at most 1000 UIDs (imapflow `messageDelete`); without
  UIDPLUS a plain `EXPUNGE` (also removes other `\Deleted` messages of that Trash; counted as `plain` in the log line).
  Rows of a folder that is gone, not selectable or reset are dropped unwritten. One failing folder does not hold back the
  others. Given up: the rows stay for the next expunge job of the mailbox (no revert; the local rows are gone).

## Removed mailboxes (TASK-023-2, ADR-046)
`DELETE /mailboxes/:id` deletes the lease row and sets `removing`: the owning runner's next lease tick (5 s) no longer
renews it, so the loop stops and closes its connections (IDLE included); `acquireLeases` takes only `active` rows and the
directory refuses a row without a credential, so no worker takes it again. `startMaintenance` (`maintenance/purge.ts`,
every worker, every 10 s) runs `purgeRemovedMailboxes` → `purgeMailboxData` per removed mailbox and logs
`mailbox removed` with ids and counts only. Two workers skip each other's batches (`skip locked`). Hourly the same loop
runs `purgePausedMailboxes` (TASK-023-3, ADR-048): further mailboxes paused (`auth_failed`) for 7 days lose their cache
but keep the row (`paused mailbox cache purged`, counts only). A refused password sets `paused_at` and pauses only an
`active` row (a `removing` one stays removing). Hourly too, `purgeOrphanUploadsLogged` (TASK-044, ADR-066) deletes
uploads no draft needs any more and that are older than 24 h (`purgeOrphanUploads`, `database.md` §0039), up to 20 passes
of 500; one `orphan uploads removed` line per user with `userId`, `uploads`, `bytes`, `ms` (never a file name).

## Bodies (TASK-010, ADR-011, ADR-025)
- **Which messages**: `syncBodies` takes the newest `limit` (500) messages with `body_state = 'pending'` received in the
  last 90 days (eager rule) and fewer than 3 fetch attempts; with `messageIds` exactly those, any age (lazy fetch on open; the API → worker request
  path: the API sets `body_requested_at` (`GET /messages/:id/body`, TASK-031) and the eager run takes those messages
  too, any age, before the others; the queue comes with TASK-012). Older mail stays `pending` (back-fill job later). One location per message,
  INBOX preferred; a folder whose UIDVALIDITY changed since the envelope sync (reset there first) or that cannot be
  opened any more (deleted on the server; discovery marks it missing) is skipped and counted (`skippedFolders`).
- **What is downloaded**: BODYSTRUCTURE first, then only the chosen text parts with their MIME headers
  (`BODY.PEEK[n.MIME]` + `BODY.PEEK[n]<0.N>`; a single-part message uses `HEADER` + `1`), at most 1 MB encoded per
  part and 2 MB per message. Rules (`planBody`): in `multipart/alternative` the first plain alternative for the text
  and the last HTML alternative (else the plain one) for the HTML view; unchosen alternatives (AMP, watch-html) are
  neither body nor attachment unless they carry a named file; in other multiparts every inline text part in order; a
  text part is body only without disposition or with `inline`; attachments, embedded messages, calendar parts and
  non-text parts are metadata only; S/MIME/PGP signatures are neither. Attachment parts are never downloaded.
- **Decoding**: mailparser per part (transfer encoding, charset, RFC 2047/2231 names); HTML-only mail gets its text
  from mailparser's HTML-to-text, with its `[url]` markers removed. NUL and lone surrogates are removed (`cleanText`).
  A part over the limit is cut (`truncated = true`).
- **HTML view**: the HTML parts and any plain parts next to them (a list footer in `multipart/mixed`) in document
  order, plain ones as escaped `<div style="white-space:pre-wrap">`, so no text is missing from the view.
- **HTML**: sanitised before storage (ADR-025): allow-listed tags/attributes, safe inline style properties without
  `url()` or viewport/container units (`vh`, `vw`, `vmin`, `vmax`, `dvh`, `cqh` …; ADR-034) (`background` as a colour
  only), absolute `http`/`https`/`mailto`/`tel` links and `#` anchors with
  `rel="noopener noreferrer nofollow"` (relative links lose their `href`), remote images moved to
  `data-dt-src` and counted in `remote_images`, `cid:` and small `data:image` kept. Scripts, handlers, forms, frames,
  objects, `<style>`, `<meta>`, SVG are removed. Quote markup of mail clients (`gmail_quote`, `gmail_attr`,
  `moz-cite-prefix`, `blockquote type="cite"`, Outlook's `divRplyFwdMsg` …) becomes `data-dt-quote="quote|attr|header"`;
  no class or id is stored (TASK-068, ADR-085; `BODY_VERSION` 2). The user's own draft HTML keeps only the classes
  `gmail_quote` and `gmail_attr`.
- **Snippet** (TASK-011b, ADR-038): `buildSnippet({ text, html, fromName })` of `@dt-mail/mail-html`, from the received
  HTML (before sanitising) and the text: the hidden preheader at the top of the HTML first (`display:none`,
  `max-height:0`, `opacity:0`, `mso-hide:all`, `font-size:0` …, padding characters removed), else the visible HTML text
  (sanitize-html as the parser: no tags, no `style`/`head` content, no hidden elements, no `blockquote` / Gmail quote and
  signature / Outlook reply header, no image `alt`), else the text/plain part (read as HTML when it carries HTML). Per
  line: stop at a signature, an "Original/Forwarded message" separator, an Outlook `____` line or `From:` + `Sent:`
  block; skip `>` quotes and attribution lines (English and Slovenian Gmail forms); drop URLs, URL-only parentheses and
  separator-only lines. Then no tag survives (also one cut off at the end), whitespace collapses, a leading copy of the
  sender's display name goes (when ≥ 20 characters remain), and the result is cut at 200 characters with `…`.
  `messages.snippet_version` records the rules version (`SNIPPET_VERSION`).
- **Message text for AI** (TASK-028, ADR-061): `messageText({ text, html })` of `@dt-mail/mail-html` uses the same
  per-line rules (text part first, else the visible HTML text) but keeps one line per source line and has no length cut.
  Read by the api's thread summary and draft reply, not stored.
- **Storage**: `message_bodies` (text, sanitised HTML), `attachments` (part id, name, type, encoded size, Content-ID,
  inline flag, `storage_key` null), `messages.snippet` / `snippet_version` / `body_state` / `body_error` — one transaction per message.
- **Failures**: every fetch is counted in `body_attempts` before it starts. Permanent failures set `failed` at once:
  `gone` (no message under the UID), `structure` (no BODYSTRUCTURE), `parse:<name>`, `db:<sqlstate>` of class
  22/23/54. Transient failures (`imap:<response code>` for NO/BAD, other SQLSTATEs, `conn:*`) leave the message
  `pending` with the kind in `body_error`; after 3 attempts it becomes `failed`. A message that kills the connection
  ends the run but its attempt is already counted, so it is given up after 3 runs instead of stalling the mailbox.
  The eager run never picks failed messages (no loop); a lazy request by id tries again and never overwrites a body
  that is already stored.

### Snippet rebuild (TASK-011b, ADR-038)
`rebuildSnippets` brings fetched messages with `snippet_version < SNIPPET_VERSION` to the current rules from their
stored body (`message_bodies`: text and sanitised HTML), 200 per transaction under the thread lock (ordered by id, rows
locked). Only changed snippets are written as change records and refresh their threads; a row without a stored body
keeps its snippet. Resumable by construction (progress is the version in each row). The sanitised HTML keeps `display`
but no other hiding style, so an old row whose preheader was hidden by `max-height:0` or `opacity:0` gets the preheader
followed by the first visible text. Log line: `{"msg":"snippets rebuilt","mailboxId":"…","scanned":200,"changed":143,"ms":310}`.

### Sender-name seed (TASK-037, ADR-050)
`src/mailbox/sender-name.ts` `seedSenderName(db, mailboxId)` → `seeded | none | waiting | done`. Only while
`display_name is null and display_name_seeded_at is null`. `waiting` until discovery has run and every Sent folder
(`special_use = 'sent'`) has stored its first newest-first batch (`initial_sync_floor` or `initial_synced_at` set). Then
the From name of the newest message (by `sent_at`) in Sent whose first From address is the mailbox's own
(case-insensitive); `usableName` drops an empty, over-200 or multi-line name. One conditional update sets the name (if
any) and `display_name_seeded_at` (`none` without a name, also when there is no Sent folder), with a change record
`mailbox` when a name was set. The runner stops calling it for the mailbox after any answer other than `waiting`.
Database only; the name is never logged.

### Body re-sanitise (TASK-016e, ADR-040)
`resanitizeBodies` brings fetched messages with `body_version < BODY_VERSION` (the sanitiser's rules version) up to
date. Per batch: first, database only, up to 500 rows without stored HTML, without a location on the server, or with
`MAX_RESANITIZE_ATTEMPTS` (3) transient failures keep what they have and get the current version; then up to 25 HTML
bodies, newest first, are fetched again over one connection (folders read-only, one location each, INBOX first, text
parts only) and stored by `replaceSanitizedBody`: text, HTML, remote-image count, truncation and snippet replaced in one
transaction under the thread lock, attachments untouched, only a row still `fetched` and below the version (a newer
store wins). A message gone from the server, without structure or undecodable keeps its stored body; a transient error
counts an attempt; a lost connection ends the batch. The runner runs one batch per cycle at most every 60 s per
mailbox (`RESANITIZE_GAP_MS`) until `remaining` is 0. Only changed bodies get change records. Log lines carry counts and
error kinds: `{"msg":"bodies resanitized","mailboxId":"…","settled":12,"refetched":25,"changed":21,"kept":1,"retried":0,"remaining":840,"ms":2300}`,
`{"msg":"body kept","mailboxId":"…","kind":"gone"}`.

### List-Unsubscribe backfill (TASK-061, ADR-080)
`backfillUnsubscribe` (`envelopes/unsubscribe-backfill.ts`) reads the two headers for rows with `unsubscribe_checked =
false` (stored before migration 0050). Per batch: database only, up to 5000 rows older than `UNSUBSCRIBE_BACKFILL_DAYS`
(90) or without a location on the server are marked checked (no button for them); then up to 500 recent rows, newest
first, one location each (INBOX first), are read with one `UID FETCH <uids> (BODY.PEEK[HEADER.FIELDS (LIST-UNSUBSCRIBE
LIST-UNSUBSCRIBE-POST)])` per folder over one connection, folders read-only, UIDVALIDITY checked; a UID gone from the
server is marked checked with nothing. The runner runs one batch per cycle at most every 60 s per mailbox
(`UNSUBSCRIBE_BACKFILL_GAP_MS`) until `remaining` is 0. Log: `{"msg":"unsubscribe headers backfilled","mailboxId":"…",
"settled":0,"read":500,"found":37,"remaining":1200,"ms":800}` (counts only).

### Search indexing (TASK-020, ADR-043)
`indexSearch` writes the search documents (`message_search`, `database.md` §0025) of messages with
`search_version < SEARCH_VERSION`, newest first, 250 per transaction, rows locked `for update skip locked`: a row whose
body is being stored is skipped and taken by a later batch, so a body is never missed. Document: subject (weight A),
`addressText` of From (B) and of To + Cc + Bcc (C), body text (D): the text part, else the HTML's visible text without
quoted replies (`htmlText`), a text part that carries HTML read as HTML. Envelope-only rows (body pending, lazy beyond
90 days) are indexed at once; `storeBody` and a changed `replaceSanitizedBody` set `search_version = 0`, so the body is
indexed in the next cycle. The runner runs up to 20 batches per cycle (5 000 messages), which is also the backfill of
existing mail after the release and the re-index after a bump of `SEARCH_VERSION` (database only, no IMAP; resumable).
No change records (nothing a client shows changes). Log line: `{"msg":"search indexed","mailboxId":"…","indexed":250,"ms":180}`.

## Threading (TASK-011, architecture §4.5)
- `threadMessages` gives every unthreaded message of a mailbox its thread, oldest first, 500 per transaction, under
  the per-mailbox thread lock:
  1. any of its ids (Message-ID, In-Reply-To, References) in `thread_refs` → that thread; ids of several threads →
     those threads are merged into the oldest (messages and refs move, the others are deleted);
  2. otherwise, only when the subject has a reply/forward prefix (a reply whose client dropped the headers): the same
     normalised subject (`Re:`/`Fwd:`/`AW:`/`Odg:`/`Odp:`/`SV:`/… and `[list]` tags removed, lower case, ≤ 500 UTF-8
     bytes), a thread whose span [first − 30 days, last + 30 days] contains the message, and a shared address other
     than the owner's (a sender of the thread among the message's From/To/Cc; owner = the mailbox user name when it is
     an address) → that thread. Plain repeated subjects (newsletters, alerts, "Invoice") never join by subject;
  3. otherwise a new thread.
  Every id of the message is recorded in `thread_refs`, so a reply that arrives before its parent still finds the
  conversation (all 24 arrival orders of a 4-message chain give one thread; tested). Threads never span mailboxes.
- Resolution is per chunk of 500 (oldest first): bulk reads of known refs and subject candidates, in-memory
  resolution with merge aliases, bulk writes (`unnest` updates, array parameters — no list of one bind parameter per
  message, so 70 000-message folders work).
- Aggregates (`message_count`, `unread_count`, first/last date, `has_attachments`, `flagged`, `participants` = senders
  latest first ≤ 10, `snippet`) are recomputed for every thread a run touches, and for the threads of `touched` messages
  (flag changes). Empty threads are deleted. Drafts never set the list (TASK-018f, ADR-063): `last_message_at` and `snippet`
  come from the newest message that is not a draft (`messages.draft`, i.e. `\Draft` in every location); a thread of drafts
  only takes them from its newest draft. `last_draft_at` = the newest draft's time (Drafts view order). A sent reply (its
  Sent copy has no `\Draft`) bumps the thread like received mail. `aggregate_version` = `THREAD_AGGREGATE_VERSION` (1).
- Backfill (`threads/aggregates.ts` `rebuildThreadAggregates`, each sync cycle, up to 5 batches of 2,000 threads): threads
  with an older `aggregate_version` are brought to the current rules; only those holding a draft are recomputed (others
  cannot differ), and only threads whose sort time or snippet changed get a change record. Resumable (progress is the
  version in the rows); database only; logs counts.
- Called by the envelope sync after every committed batch (with the batch's message ids), so the inbox list is complete
  after its first batch, and once more at the end of every envelope run, so messages left unthreaded by a failure or
  crash are picked up. A threading failure never fails a folder (threads are derived data); it is counted in
  `threadingFailures`. Body storage refreshes the thread snippet; removal of locations (UIDVALIDITY reset, folder
  purge) refreshes or deletes the affected threads.
- Lock order everywhere: envelope mailbox lock → folder lock → thread lock → message row locks. Envelope batches take
  the thread lock too, because they write the same `messages` rows (a row deadlock with threading was reproduced in
  review and is now a test).
- Known limits: a reply-prefixed subject can still chain a long run of replies without headers into one thread (the
  window is measured from the thread's span); the database does not enforce that a message and its thread belong to
  the same mailbox (all writers scope by mailbox; a composite FK can be added later).
- Change records: see §Change records.

## Mail jobs (`mail_jobs`, TASK-018)
IMAP write-backs queued by the api (and later by stream B's write-back paths, TASK-013) in the transaction of the data
change, run by the worker. One table for every kind:
| Column | Meaning |
|---|---|
| `kind` | `draft.append`, `draft.remove` (TASK-018), `forward.fetch` (TASK-018d); stream B adds its kinds (`flags.*`, `move`, `delete` …) |
| `payload` | jsonb, kind-specific (`{ draftId, version }`, `{ draftId, mailboxId }`); never mail content or addresses |
| `dedupe_key` | debounce: at most one **queued** job per `(mailbox_id, dedupe_key)`; a new one merges into it (kind and payload replaced, attempts reset, the earlier `run_after` kept), a **running** one never blocks the next |
| `state` | `queued` → `running` → `done` / `failed`; `attempts`, `run_after` (backoff), `last_error_code` (a code, never server text) |
Writers: `enqueueMailJob(trx, { tenantId, mailboxId, kind, payload, dedupeKey?, runAfter? })` from `@dt-mail/db`.

Consumer (`apps/worker/src/jobs/`, TASK-018-2):
- `claimNextJob`: one claim at a time per database (transaction advisory lock), oldest due job of the runner's kinds
  whose mailbox has no running job; `attempts + 1`. A running job without a heartbeat for 10 minutes is queued again
  (or failed when its attempts are used, `lease_expired`). The handler heartbeats every minute.
- Every later update names the claim (`state = running` and the claimed `attempts`): a run whose lease expired cannot
  overwrite the newer run's outcome.
- Outcomes: `completeJob`; `retryOrFail` (backoff 30 s, 1, 2, 4 min, `failed` after 5 attempts or at once for a
  permanent error); `deferJob` (no attempt counted, again in 5 minutes) when the mailbox is paused, missing or its
  credential unreadable. A refused password sets the mailbox `auth_failed` (as the sync does, ADR-012) and defers: no
  login per retry; the next sign-in reactivates the mailbox and the job runs.
- `last_error_code`: `mailbox_unavailable`, `credential_unavailable`, `imap_auth|network|tls|protocol`, `imap_command`,
  `invalid_message`, `message_too_large`, `lease_expired`. Log lines: job id, kind, code, error class only.
- `startMailJobRunner` (in `main.ts` when `PGHOST` and `DT_VAULT_KEYS_FILE` are set; the prod compose gives the worker
  neither yet): drains due jobs, then waits 2 s; one pass at a time. One job and one IMAP connection at a time.
- Mailboxes: `DbMailboxDirectory` (mailbox row, active server profile, password from the vault; only `active`
  mailboxes).

Send (`jobs/send.ts`, TASK-019-2), kind `outbox.send`:
- Under the outbox row lock (an undo takes the same one): `scheduled` → `sending` once `send_at` has passed (earlier:
  deferred to `send_at`, `not_due`, no attempt counted); `cancelled`, `sent`, `failed` → nothing.
- A random Message-ID on the sender's domain is stored before the submission (never the draft id). The wire message has
  no Bcc header (Bcc recipients are envelope recipients only) and no `X-DT-Draft-Id`; the Sent copy keeps the Bcc header
  (the user's own copy) and has no `X-DT-Draft-Id` either. In-Reply-To/References from the replied message.
- SMTP submission at most once (nodemailer, the mailbox's server profile, the vault password, logger off, TLS ≥ 1.2,
  EHLO name = the sender's domain, plain SMTP refused in production): `submit_started_at` is set right before it and
  cleared only on a definite refusal (an SMTP reply, or no connection); `smtp_accepted_at` is written right after the
  server accepted it (retried 3 times). A run that finds `submit_started_at` without `smtp_accepted_at` does not submit
  again: the outcome is unknown, the send ends `failed` (`smtp_unknown`) — never a second copy. Recipients the server
  refused while accepting the rest: `last_error_code` `partial_rejected` on a `sent` row (a count is not stored).
- Every outbox write of a run names `state = 'sending'`; a run that lost its claim (lease expired, the row ended by
  recovery) stops without touching the row or the draft (`ClaimLostError`); `retryOrFail` reports `lost` and the
  runner then leaves the outbox alone. A missing attachment fails the send (`draft_missing`) instead of sending without
  it. The wire message is capped at 30 MB (`message_too_large`).
- Then, each step safe to repeat: APPEND to Sent (`\Seen`) unless a copy with the Message-ID is there; `\Answered` on
  every location of the replied message in this mailbox (UIDVALIDITY checked); one transaction: outbox `sent`, the draft
  soft-deleted, `draft.remove` queued (same key as the draft's jobs, so a queued append is replaced).
- Errors: refused SMTP login → mailbox `auth_failed` and the send `failed` (`smtp_auth`; not held until a later
  sign-in); 5xx → failed at once (`smtp_rejected`); 4xx, network, a later step → retried (`send_step`); draft or
  attachment gone → `draft_missing`; unknown outcome → `smtp_unknown`. Whenever a send job ends for good (also by an
  expired lease with no attempts left) the outbox row ends too: `sent` if SMTP had accepted it (the draft deleted and
  `draft.remove` queued, as on success; code kept), else `failed` (the draft is editable and can be sent again).

- Scheduled send (TASK-065, ADR-083): the same job, queued for the chosen `send_at`; it waits in `mail_jobs` (a restart
  loses nothing) and runs once its time has come. The message's Date is `send_at` (when it went), not when the user
  scheduled it. A scheduled send due while its mailbox is paused (`auth_failed`, so no worker holds its lease and its
  jobs are not claimed) is failed by the maintenance loop every 10 s (`failPausedScheduledSends`: `mailbox_paused`, job
  done, a `draft` change), so it never leaves late after some later sign-in; an undo-window send still waits.

Drafts (`jobs/drafts.ts`):
- `draft.append` (queued by the api 10 s after the first save of a pause, later saves merge): builds the current version
  with `@dt-mail/mime` (Bcc kept: the user's own copy; In-Reply-To/References from the replied message; uploads as
  attachments; Message-ID `dt-draft.<id>.<version>@<sender domain>`), refuses messages over 30 MB or the server's
  APPENDLIMIT (`message_too_large`, permanent), APPENDs with `\Draft \Seen` and `X-DT-Draft-Id`, then deletes only
  the **older** copies (lower UIDs) of that draft: a second run of the same job never deletes the other's newer copy.
- `draft.remove`, or an append whose draft is deleted or now lives in another mailbox: deletes the copies in the job's
  mailbox; never creates a Drafts folder.
- Copies: SEARCH `HEADER X-DT-Draft-Id <id>` + `DRAFT` (strict), then each candidate's header is fetched and must equal
  the id exactly, with `\Draft` set: a forged list value, a copy without `\Draft`, other folders are never touched.
  A refused SEARCH/STORE/EXPUNGE throws (retried), never counts as "no copies".
- Delete: `UID EXPUNGE` of exactly those UIDs with UIDPLUS; without it only `\Deleted` is set (a plain EXPUNGE would also
  remove other `\Deleted` messages the user left there).
- Folder: synced `drafts` special-use folder, else the server's `\Drafts`, else a selectable folder named `Drafts`, else
  (append only) created at the path the server reports and subscribed. How a created folder gets its role and reaches the cache within seconds: §Own writes.

Forward (`jobs/forward.ts`, TASK-018d, ADR-054), kind `forward.fetch` (`{ draftId }`, key `forward:<draftId>`), queued
by `POST /messages/:id/forward` on the **original's** mailbox:
- Reads the draft's `pending` uploads with their source part (`uploads.source_attachment_id` → `attachments` → message).
  A copy whose source is gone or whose message now lives in another mailbox fails `unavailable`; one whose encoded size
  on the server cannot decode to ≤ 25 MB fails `too_large` without a download.
- Per message: the first location in this mailbox with a real UID, a known UIDVALIDITY and a present, selectable folder;
  `EXAMINE` (read-only), UIDVALIDITY compared, then `download(uid, part, decodeText: false)` per part (transfer encoding
  removed, bytes and charset kept), read with a 25 MB cap (more → `too_large`). A part the server does not have →
  `unavailable`; another location is tried when the folder is gone or its UIDVALIDITY changed; none left → all of that
  message's copies `unavailable`. A copy is written only while still `pending` (`state ready`, `content`, real `size`).
- A dropped connection throws (retried by the runner; copies already in stay in). When the job ends for good,
  `failForwardCopies` marks what is still pending `unavailable`: a copy never waits forever.
- Then `draft.append` is queued for the draft (merged with a queued one), so the Drafts copy carries the parts.
- `draft.append` and `outbox.send` build the body with `draftContent` (`jobs/draft-content.ts`): the user's HTML/text,
  then the forwarded part (`drafts.forwarded_html`, remote images back from `data-dt-src` to `src`; `forwarded_text`
  after a blank line), and the ready uploads (an upload with `content_id` is an inline part, `multipart/related`). An
  append leaves pending/failed copies out; a send with any of them fails (`draft_missing`; the api refuses it first).
  A forward has no In-Reply-To/References and no `X-Forwarded-Message-Id`.

## Change records (TASK-031-2)
Every change a client can see becomes a record for `GET /api/v1/sync` (`changes`, ADR-013), written by
`recordMailChanges` → `recordChanges` (`@dt-mail/db`) for the mailbox's user, as the **last** statement of the
transaction that changes the data: the per-user change lock is last in the lock order (envelope mailbox lock → folder
lock → thread lock → rows → change lock), so it is never held while waiting for a row. `detachFolders` and
`refreshThreads` only return what changed; their callers record it. A message is visible only with its thread, so an
unthreaded message (right after its first store, or when threading failed) never gets a record: threading records it.

| Writer | Records |
|---|---|
| `threadMessages` | `message` upsert for newly threaded messages and messages moved by a merge; `thread` upsert for every refreshed thread, delete for merged and emptied threads |
| `storeEnvelopeBatch` | `message` upsert for threaded messages whose location was added or changed or whose derived flags changed (a location stored again unchanged is not rewritten: the upsert's `where … is distinct from excluded`); their threads are refreshed in the same transaction and upserted. New messages are recorded when threading gives them a thread |
| `rebuildSnippets` | `message` upsert for threaded messages whose snippet changed and `thread` upsert for their refreshed threads; a row brought to the new version with the same snippet records nothing |
| `replaceSanitizedBody` (`resanitizeBodies`) | `message` upsert for threaded messages whose body or snippet changed, `thread` upsert when the snippet changed; a row brought to the new version unchanged records nothing |
| `storeBody`, `markBodyFailed`, `markBodyRetry` | `message` upsert (snippet, `bodyState`) and the refreshed thread; only a pending → failed change counts as a failure; a retry that stays pending records nothing |
| `detachFolders` (UIDVALIDITY reset in `beginFolderPass`, purge in `saveFolders`) | `message` delete for threaded messages left without a location, upsert for threaded ones that keep one; `thread` upsert/delete from the refresh |
| `saveFolders` | `label` upsert for added, changed and newly missing folders, delete for purged ones; `thread` upsert for threads in folders that went missing or came back (thread `folderIds` skip missing folders) |

A run that changes nothing records nothing, also a batch stored again after a crash (tested). An initial sync records
every folder, thread and message once, plus a thread upsert per batch and threading pass that touches it (clients
replay them once); a message in several folders adds a record per further folder. Within one transaction an
entity's repeats collapse to its last op (`recordChanges`), deletes after upserts.

## Next for stream B (open items, as of TASK-012-2)
- **TASK-031** (read endpoints, change records): built — `GET /api/v1/threads`, `GET /api/v1/threads/:id`,
  `GET /api/v1/messages/:id/body` (TASK-031-1, `api.md` §Threads and messages); change records above (TASK-031-2).
  Follow-up TASK-031-3: `messages.draft_id` from the `X-DT-Draft-Id` header (for TASK-018's drafts).
- Batch BODYSTRUCTURE fetches (TASK-010 review note); fewer polls of very large folders in full-diff mode.
- **TASK-013** (flags and moves, §Write-back): built. Open: telling the user when a write-back was reverted (stream C);
  "delete forever" (`\Deleted` + `UID EXPUNGE` in Trash) is not in the contract yet.

## Connection errors
`ImapConnectError.kind`: `auth` (any NO to LOGIN — the code separates `AUTHENTICATIONFAILED` from a transient
`UNAVAILABLE`), `network` (errno codes, `CONNECT_TIMEOUT`, `GREETING_TIMEOUT`, `NoConnection`), `tls` (certificate or
handshake), `protocol` (anything else). TASK-012 bases retry and backoff on it. The error keeps no `cause`, because
imapflow's error carries the server response, which can echo the user name.

## Errors passed to callers
`syncFolders` / `syncEnvelopes` log only name/kind/code, but rethrow the original error. imapflow errors carry server
response text and pg errors can carry key values in `detail`, so a caller (the scheduler of TASK-012) must log them
through `describeError` only, never the object.

## Logging
JSON lines through the worker's `Log`. Only ids, counts, durations and error name/kind/code — never folder names,
user names, passwords, subjects or server response text (DEVELOPMENT-RULES §17; asserted by the integration tests).

```
{"msg":"folders synced","mailboxId":"…","added":9,"updated":0,"missing":0,"removed":0,"unchanged":0,"ms":41}
{"msg":"folder sync failed","mailboxId":"…","error":"ImapConnectError:auth:AUTHENTICATIONFAILED","ms":12}
```

## Tests
- Unit (`pnpm test`): `folders/discover.test.ts`, `imap/connect.test.ts`.
- Unit: `envelopes/parse.test.ts`, `bodies/bodies.test.ts` (part selection, sanitiser attack list), `mail-html/src/snippet.test.ts` (snippet rules),
  `threads/subject.test.ts`.
- Integration (`pnpm test:int`, needs `pnpm env:up`): `folders/sync.int.test.ts`, `envelopes/sync.int.test.ts` (fixture
  mailbox, cross-folder de-duplication, 10 000-message resume after a simulated crash, the same batch twice, two
  concurrent runs, UIDVALIDITY reset, purge with orphan cleanup), `bodies/snippets.int.test.ts` (snippets at fetch time, rebuild of old rows), `bodies/sync.int.test.ts` (14-message regression
  corpus, fixture mailbox, 90-day rule, vanished message, lazy fetch by id), `threads/assign.int.test.ts` (arrival
  orders, merge, subject fallback, mailbox isolation, aggregates, concurrency, the fixture conversation end to end),
  `envelopes/incremental.int.test.ts` (each in QRESYNC, CONDSTORE and full mode: new mail, flags and keywords added and removed,
  adjacent expunges, move keeps the row, no-op; UIDVALIDITY reset; failing SEARCH; crash before advance; VANISHED after
  a crashed pass; HIGHESTMODSEQ going backwards), `changes.int.test.ts` (records of an initial sync, a no-op run, a flag-changing batch and the same batch again, bodies,
  failures and retries, unthreaded messages, UIDVALIDITY reset, merge, folders missing and purged), `runner/own-writes.int.test.ts` (TASK-012c: the worker as `main.ts` wires it plus the real api app on the same database; a draft into a mailbox without Drafts and a Sent copy in `GET /api/v1/threads` within 6 s, the new version replacing the old, a message moved out of the target by another client keeping its row, the code without the follow-up as a control). The 10k mailbox is loaded with `bulkImportInbox`
  (`packages/test-mail`, `doveadm import` in the container) in about a second. Each test uses a fresh Dovecot user
  (static passdb: any user on `dt-mail.test` logs in with the shared test password), so tests never see each other's
  folders and do not depend on `pnpm env:seed`. A server without SPECIAL-USE is simulated by deleting the capability
  from imapflow's capability map after login (Dovecot always advertises it), so the name fallback runs on a real LIST.

## Contacts (TASK-039, ADR-055)
`apps/worker/src/contacts`. After the search step of each sync cycle `indexContacts` counts up to 20 × 500 messages below
`CONTACTS_VERSION` (newest first, `for update skip locked`, one transaction per batch) into `contacts`: To/Cc/Bcc of
messages in a Sent folder as sent, the From of other mail as received; drafts and mail only in Drafts/Trash/Junk are
skipped. It is also the backfill (resumable through `messages.contacts_version`). `markSent` calls `recordSendContacts`
so a completed send is counted at once and its later Sent copy is not counted twice (matched by Message-ID). Logs counts
only. Backfill of 70 000 messages: 16 s in 140 batches (`pnpm test:load:contacts`). Status: Built.

## Snooze wake (TASK-059, ADR-078)
`apps/worker/src/snooze/wake.ts`, started in `main.ts` with the push dispatcher (every worker, every 15 s). `wakeDueSnoozes`
lists mailboxes with `snoozed_until <= now()` (50 per pass, oldest due first; index `threads_snooze_due`) and wakes each in
one transaction under its thread lock: one `UPDATE … returning id` clears the snooze and sets `woke_at` (so no thread is
woken twice, whichever pass or worker gets there first), the latest non-draft message of each thread still in the Inbox is
marked unread through `applyLocalFlagChanges` with a `writeback.flags` job, a `push_events` row kind `snooze` is queued,
and change records go out for every woken thread. Log `{ msg: "snooze woke", mailboxId, threads, notified }`; a failed pass
logs `snooze pass failed` with the error class.
New mail: `threadMessages` calls `wakeOnNewMail` (`@dt-mail/db`) for each chunk it threads: a message that is not a draft,
sits in the Inbox and was received after `snoozed_at` clears its thread's snooze (the thread is refreshed and recorded in
the same transaction). Tests: `apps/worker/src/snooze/wake.int.test.ts` (Dovecot, a fake push service).

## Reply reminders (TASK-064, ADR-082)
`startNudges` (`apps/worker/src/nudges/nudges.ts`, started by `main.ts` next to the maintenance loop, every 5 minutes, on
every worker) runs `runNudges`: `nudgeCandidates` (`@dt-mail/db`) reads up to 500 own messages that just became due —
the newest non-draft message of a conversation, located in a Sent folder of its mailbox, between `nudge_days` and
`nudge_days + 2` days old (`threads_mailbox_list` range per active mailbox), conversation not in Trash or Spam, no
`reply_nudges` row yet, user active with reminders on. `nudgeSkipReason` (`@dt-mail/core`) judges each from the envelope:
only own addresses → `self`; every recipient a no-reply/mailer address (`isAutomatedAddress`) → `no_reply`; more than 10
recipients → `bulk`; an automatic subject (out of office, …) or an answer to a no-reply/mailer sender → `automatic`.
`storeNudgeVerdicts` inserts one row per message (`on conflict do nothing`, so two workers judge a message once) and a
`thread` change per new active reminder (live clients refetch). Full batches repeat up to 10 times. Then
`clearStaleNudges` sets `cleared` on active rows whose conversation got a newer message or went to Trash/Spam, whose user
turned reminders off, or older than 14 days (with a change record each). Log line `reply nudges` with counts only. A
worker down for more than two days skips the messages that fell out of the window (never nudged late). Status: Built.

## Web Push queue and sender (TASK-022-3, ADR-058)
`storeEnvelopeBatch` takes an optional `hooks.created(trx, ids)` that runs last in its transaction with the ids of the
`messages` rows the batch created. Only `storeNewMail` (the incremental pass) passes one, and only for the Inbox
(`folders.special_use = 'inbox'`): `queueNewMailPush` inserts `push_events` for new, unread, non-draft mail not from one of
the user's own addresses, received within 24 h, for a switched-on mailbox of an active user with a device (`on conflict do
nothing`: once per message). The initial pass and a UIDVALIDITY reset never call it. `startPushDispatcher` (in `main.ts`,
every 2 s) sends them (`apps/worker/src/push/dispatch.ts`, rules in `push.md`). Logs `push sent` with ids and counts only.

## Rules and blocked senders (TASK-060, ADR-079)
- **Decision** (`queueRuleDecisions`, `@dt-mail/db` `rules.ts`): in `storeNewMail`'s Inbox hook, the same transaction that
  creates the messages' rows, before the push hook. Loads the user's enabled rules for the mailbox (its own and the
  all-mailbox ones, by `position`), the block list and the user's own addresses (every mailbox's `address`); nothing to do
  when the user has neither rules nor blocks. Per message (drafts skipped): own sender → nothing; a blocked From address
  or domain (subdomains included) → Spam, no rules; else matching rules in order add `mark_read` / `star` and the first
  usable move wins. One `mail_rule_queue` row per message (`on conflict do nothing`). Messages moved out of the Inbox or
  marked read are left out of `queueNewMailPush`.
- **Apply** (`applyRuleQueue`, 200 rows per transaction, `for update skip locked`): right after the batch is threaded
  (`applyQueuedRules` in `storeNewMail`; a failure there leaves the rows queued) and as a step of every cycle after the
  incremental pass. Role targets via `ensureRoleFolder` (created when missing, ADR-044), folder targets only when still
  the mailbox's, selectable and not Inbox / Drafts / Sent; then the thread lock, flags on every location of the message
  (`applyLocalFlagChanges`), the Inbox location moved (`applyLocalMoves`), `writeback.flags` / `writeback.moves` queued
  (dedupe as the api's), the rows deleted. A message with no Inbox location any more is skipped. Logs `rules applied`
  with counts (cycle step) and the pass's `ruleMoves` / `ruleFlags` in `incremental sync`.
- **Backfill**: the api's `queueRuleBackfill` queues the newest ≤ 1000 Inbox messages of a mailbox for one rule and a
  `rules.apply` mail job; the job runner runs it without an IMAP connection (`applyQueuedRules`), failures are retried.
- **Once, no loop**: only rows created in the Inbox by the incremental pass are decided (never the initial pass, a reset,
  another folder, an existing row moved back to the Inbox by the user or another client); no action targets the Inbox.
- Tests: `apps/worker/src/rules/rules.int.test.ts` (Dovecot; server state checked with a second client),
  `packages/db/src/rules.test.ts`. Status: Built.

## Automatic replies (TASK-083, ADR-091)
- **Decision** (`queueAutoReplies`, `apps/worker/src/auto-reply/queue.ts`): in `storeNewMail`'s Inbox hook, after the rules
  decided and the push queued, same transaction. Needs the mailbox's reply to be on now (`activeAutoReply`: setting on,
  inside the window by the database clock, mailbox and user active, non-empty text). Skips drafts, mail the envelope
  parser marked by its headers (`autoReplySuppressed`: `Auto-Submitted`, `Precedence`, `List-Id`, `List-Unsubscribe`,
  `X-Auto-Response-Suppress`, `X-Autoreply`, `X-Autorespond`, `Feedback-ID`; fetched with the envelope, not stored), mail
  the rules send to Spam / Trash (`QueuedDecisions.away`), own / no-reply senders and automatic subjects
  (`autoReplySkipReason`, `@dt-mail/core`), and mail older than the period start or 2 days. Queues `auto_reply_queue` rows
  and one `autoreply.send` mail job (dedupe `autoreply:<mailbox>`).
- **Send** (`runAutoReplyJob`, `send.ts`): run by the job runner with the mailbox's credential, no IMAP. Per row (`for
  update skip locked`): a row with `started_at` is dropped (outcome unknown, never twice); the setting is checked again;
  the daily cap (200) and once-per-sender-per-4-days-and-period (`auto_reply_sent` upsert with a `where`) decide; then
  `started_at` is set and the reply submitted over SMTP (`Auto-Submitted: auto-replied`, threaded, not filed in Sent).
  A 5xx drops that reply, a 4xx / no connection releases it and retries the job, a refused login pauses the mailbox. At
  most 50 per run, then the job queues itself again. Logs counts only.
- Tests: `apps/worker/src/auto-reply/auto-reply.int.test.ts` (Dovecot, one submission through Mailpit),
  `packages/core/src/auto-reply.test.ts`. Status: Built.
