# TASK-009 — Initial sync: envelopes
Depends on: TASK-008 (folders). Account tables (`mailboxes`, `credentials`) come from stream A (TASK-005/007); the
worker is still driven by `MailboxDirectory` (ADR-023).
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-002, ADR-006, ADR-011, ADR-020, ADR-023),
docs/02-ARCHITECTURE.md §3, §4.2, §4.5, docs/DEVELOPMENT-RULES.md §17, docs/technical/sync-engine.md,
docs/technical/database.md, docs/tasks/TASK-008.feedback.md

## Goal
After folder discovery the worker copies the envelope and flags of every message of a mailbox into Postgres: newest
first, in batches, resumable after a crash, and without ever storing a message twice. The same message in two folders
is one message with two locations. The inbox is usable after its first batch. Bodies (TASK-010), threads (TASK-011)
and changes after the initial pass (TASK-012) are not part of this task.

## Scope

### 1. Migration `0005_messages` (`packages/db`)
- `messages`: tenant, mailbox, `identity_key` (unique per mailbox), Message-ID, In-Reply-To, References (text[]),
  subject, from/to/cc/bcc/reply-to (jsonb arrays of `{name, address}`), `sent_at` (Date header), `received_at`
  (earliest INTERNALDATE), size, `has_attachments`, derived flags `seen`/`flagged`/`answered`/`draft`, `thread_id`
  (nullable, TASK-011). No FK on `mailbox_id` yet (same rule as `folders`).
- `message_locations`: primary key (`folder_id`, `uid`), tenant, message, modseq, per-location flags and keywords;
  composite FKs to `folders` and `messages` with cascade.
- `folders`: `initial_sync_floor`, `initial_synced_at` (progress of the initial pass).
- `schema.ts` types and `expectedColumns`; constraint tests.

### 2. Worker (`apps/worker/src/envelopes`)
- `parse.ts`: `envelopeRow(FetchMessageObject)`; Message-ID normalisation; References parsing (unfold, de-duplicate,
  keep the newest 100); `hasAttachment(BODYSTRUCTURE)`; identity key `m:<Message-ID>` or `h:<sha256 of date, first
  sender, subject, size>` (architecture §4.5).
- `store.ts`: `beginFolderPass` (first run: store UIDVALIDITY/UIDNEXT/HIGHESTMODSEQ, floor = UIDNEXT; UIDVALIDITY
  changed: drop the folder's locations and orphaned messages, restart); `storeEnvelopeBatch` (one transaction per
  batch with the new floor, per-folder advisory lock, refuses a batch read under another UIDVALIDITY, upserts so a
  repeated batch changes nothing, derived flags refreshed); `finishFolderPass`; `deleteOrphanMessages` (also called by
  folder discovery when it purges folders).
- `sync.ts`: `syncEnvelopes(deps, mailboxId, { batchSize = 500, onBatch })`: folders in role order (INBOX first,
  Junk/Trash last), EXAMINE, `UID SEARCH` below the floor, newest first, `UID FETCH` per batch. Logs counts only.
- Not scheduled in the running worker yet (no mailbox source in prod before TASK-007; scheduling is TASK-012).

### 3. Test support (`packages/test-mail`)
- `bulkImportInbox(user, messages)`: maildir + `doveadm import` inside the container, for the 10k fixture.

## Decisions already made (do not re-decide)
- IMAP is the source of truth; the cache can be rebuilt (ADR-002). Read-only on the server in this task.
- Envelopes and flags for all mail; bodies for 90 days are TASK-010 (ADR-011). No attachment content is fetched.
- Batches of 500, newest first (architecture §4.2). Identity by Message-ID with the hash fallback (§4.5).
- Every row carries `tenant_id` (ADR-006). `imapflow` only (ADR-003).

## Tests
- Unit: Message-ID normalisation, References, attachment detection, identity key, envelope mapping incl. a message
  without envelope data.
- Integration (Dovecot + Postgres): fixture mailbox (counts per folder, flags, attachment flag, UTF-8 subject,
  references, addresses); second run stores nothing; one message in two folders (one row, combined flags); message
  without Message-ID; **10 000 messages** newest first in batches of 500 with a simulated crash after batch 3 and a
  resume without duplicates; the same batch stored twice; two concurrent runs; UIDVALIDITY change; folder purge
  removes orphaned messages; no mail data in logs; table constraints.
- Deliberate breaks: no cross-folder de-duplication, floor moved too far, UIDVALIDITY ignored, no orphan cleanup.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, account tables, `apps/api`, `apps/web`, `infra/prod/**`.

## Allowed dependencies
`imapflow` (in the worker since TASK-008), workspace packages. Anything else: ask first.

## Acceptance criteria
- 10k-message fixture syncs; restart mid-sync produces no duplicates (integration test above, real output in the
  feedback file).
- All checks pass: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int`.
- Feedback with real outputs, deliberate breaks and review round; docs updated (`sync-engine.md`, `database.md`,
  `local-environment.md`).
