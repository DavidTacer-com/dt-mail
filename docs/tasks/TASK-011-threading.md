# TASK-011 — Threading
Depends on: TASK-009 (messages), TASK-010 (snippets). Account tables from stream A are still not used.
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-002, ADR-006, ADR-023), docs/02-ARCHITECTURE.md §3, §4.5,
docs/technical/sync-engine.md, docs/technical/database.md

## Goal
Messages of a mailbox are grouped into conversations the way users expect from Gmail: by References / In-Reply-To,
with a subject fallback, also when replies arrive before their parents. Each thread carries what the thread list needs
(counts, unread, dates, senders, snippet, attachment and star flags), kept current when messages, flags, bodies or
folders change.

## Scope

### 1. Migration `0011_threads` (`packages/db`)
- `threads`: `id`, `tenant_id`, `mailbox_id`, `subject_norm`, `first_message_at`, `last_message_at`, `message_count`,
  `unread_count`, `has_attachments`, `flagged`, `participants` (jsonb), `snippet`, timestamps; list and subject indexes.
- `thread_refs` (`mailbox_id`, `ref_id`) → `thread_id`: every Message-ID a thread has seen.
- `messages.thread_id` FK → threads (set null); indexes on `thread_id` and unthreaded messages.
- FK `threads (tenant_id, mailbox_id)` → `mailboxes` (cascade); `subject_norm` ≤ 500 UTF-8 bytes.

### 2. Worker (`apps/worker/src/threads`)
- `normalizeSubject`: reply/forward prefixes of common languages incl. Slovenian `Odg:`, counters (`Re[2]:`), list tags.
- `threadMessages(db, mailbox, { touched, selfAddresses })`: ids → `thread_refs` (merge when several threads match);
  else, for reply-prefixed subjects only, subject + 30-day window + shared address other than the owner's (review
  round 1); else new thread; records ids; recomputes aggregates of touched threads; deletes
  empty threads; 500 messages per transaction; per-mailbox thread lock.
- `refreshThreads`, `threadsOf`, `lockThreads` for the other writers.
- Wiring: envelope sync threads after every batch; body storage refreshes the thread snippet; `detachFolders`
  (UIDVALIDITY reset, folder purge) refreshes or deletes affected threads. Lock order: envelope mailbox lock → thread
  lock → row locks.

## Decisions already made (do not re-decide)
- References / In-Reply-To first, subject + participants within 30 days as fallback; threads never span mailboxes
  (architecture §4.5).
- Every row carries `tenant_id` (ADR-006). No new dependencies.

## Tests
- Unit: `normalizeSubject` (prefixes, languages, counters, list tags, empty).
- Integration: every arrival order of a 4-message chain → one thread; merge of two threads by a linking message; subject
  fallback (match, other people, outside 30 days, no subject); mailbox isolation; aggregates and refresh after a flag
  change; three concurrent runs; fixture conversation across INBOX and Sent through folder + envelope + body sync;
  folder purge updates and deletes threads; table constraints.
- Deliberate breaks: no merge, no `thread_refs`, subject fallback without address check, no refresh of touched
  threads, no thread lock.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, account tables, `apps/api`, `apps/web`, `infra/prod/**`.

## Allowed dependencies
None new.

## Acceptance criteria
- Fixture conversations group as expected; out-of-order arrival still threads (tests above, real output in the
  feedback file).
- All checks pass: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int`.
- Feedback with real outputs, deliberate breaks and review round; docs updated.
