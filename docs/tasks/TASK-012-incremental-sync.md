# TASK-012 — Incremental sync, IDLE, mailbox ownership
Depends on: TASK-009 (initial envelope sync), TASK-011 (threads), TASK-031-2 (change records), TASK-007 (mailboxes,
vault credentials).
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-002, ADR-011, ADR-013, ADR-024), docs/02-ARCHITECTURE.md
§4.1–§4.3, docs/technical/sync-engine.md, docs/tasks/TASK-009.feedback.md, TASK-031-2.feedback.md

## Goal
After the initial pass the cache follows the server: a change made by another IMAP client (new mail, read/star flags,
deletes, moves) appears within seconds; a worker that dies hands its mailboxes to another one.

## Delivery (two PRs, ADR-023 size rule)
- **TASK-012-1 — incremental folder pass** (§1). Feedback: `TASK-012.feedback.md`.
- **TASK-012-2 — running the engine** (§2): ownership lease, scheduler, IDLE, database-backed mailbox directory, lazy
  body runs, received-HTML budget, the "web against local api" recipe. Feedback: `TASK-012-2.feedback.md`.

## Scope

### 1. Incremental folder pass (`apps/worker/src/envelopes/incremental.ts`, TASK-012-1)
- `syncFolderIncremental(db, client, mailbox, folder)` for a folder whose initial pass is complete, opened read-only:
  - UIDVALIDITY moved → `beginFolderPass` reset (locations dropped, initial pass again).
  - New mail: UIDs from the stored UIDNEXT up to the UIDNEXT of this SELECT, in batches through `storeEnvelopeBatch`,
    threaded after each batch.
  - Flags of known messages: CONDSTORE `UID FETCH … (FLAGS) (CHANGEDSINCE <stored>)`; without CONDSTORE a full FLAGS
    diff in windows of 5000 UIDs; only changed locations are written (`applyFlagChanges`).
  - Expunges of known messages: QRESYNC `VANISHED (EARLIER)` from the SELECT with the stored HIGHESTMODSEQ; without it
    a strict `UID SEARCH` diff (a failed or truncated answer fails the folder, never deletes) (`removeLocations`).
  - `advanceFolder` stores the SELECT's UIDNEXT / HIGHESTMODSEQ only after every step committed (never backwards).
- `syncMailboxIncremental(deps, mailboxId)`: all complete folders, Inbox first; one folder's failure does not stop the
  others. `connectMailbox` enables QRESYNC when offered.
- Change records through the existing writers.

### 2. Running the engine (TASK-012-2)
Specified in that PR: mailbox ownership with heartbeat and takeover, scheduling of folder discovery / initial /
incremental / body runs, IDLE on INBOX and polling of other folders, the database-backed `MailboxDirectory`, lazy body
requests, a size/time budget for received HTML before sanitising, the local-stack recipe for stream C.

## Decisions already made (do not re-decide)
- IMAP is the source of truth (ADR-002); EXAMINE only in sync; no new dependencies in part 1.

## Tests (part 1)
- Integration against Dovecot, each in QRESYNC, CONDSTORE and full-diff mode (capabilities hidden from our code): new
  mail, flags and keywords, expunge, move between folders, a no-op pass records no change; UIDVALIDITY reset and
  rebuild without duplicates; a failing UID SEARCH deletes nothing and does not advance; a crash after a stored batch
  repeats without duplicates.
- Deliberate breaks of every step (could lose or duplicate mail, DEVELOPMENT-RULES §17).

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, `apps/web`, stream A's tables and endpoints, `infra/prod/**`.

## Allowed dependencies
Part 1: none new.

## Acceptance criteria
- A change made by a second IMAP client is in the cache after the next pass (tests above, real output).
- All checks pass: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int`.
- Feedback with real outputs, deliberate breaks and review round; docs updated.
