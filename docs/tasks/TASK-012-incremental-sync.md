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
- `syncMailboxIncremental(deps, mailboxId)` over folders whose initial pass is complete, Inbox first, read-only, in two
  phases: A (`storeNewMail`) for every folder — UIDVALIDITY moved → `beginFolderPass` reset; new mail from the stored
  UIDNEXT up to the SELECT's, batched through `storeEnvelopeBatch`, threaded; then B (`applyServerChanges`) for every
  folder — flags (CONDSTORE `CHANGEDSINCE`, else a full FLAGS diff in windows of 5000; `applyFlagChanges`), expunges
  (QRESYNC `VANISHED` when the SELECT really used QRESYNC, else a strict `UID SEARCH` diff; `removeLocations`), then
  `advanceFolder` to phase A's state. A HIGHESTMODSEQ that went backwards → full diff, store the server's value.
  `connectMailbox` enables QRESYNC when offered.
- Change records through the existing writers.

### 2. Running the engine (TASK-012-2)
- Migration `0017_mailbox_leases`; `runner/lease.ts` (acquire, renew, release; 60 s lease, 20 s tick); ADR-029.
- `runner/sync-runner.ts`: per owned mailbox a loop — discovery (every 10 min), initial pass, incremental pass (on IDLE
  events and every 2 min), eager bodies; requested bodies every 3 s; IDLE on INBOX on a second connection; backoff;
  a refused password → `auth_failed` + lease released; `withMailbox` shared with the mail job runner, which claims jobs
  of owned mailboxes only.
- `main.ts` starts both runners with `DbMailboxDirectory`; prod compose gives the worker `PG*` (+ the existing vault
  mount); `DT_SYNC=off` keeps only the job runner.
- Received HTML cut before its 30 001st tag before sanitising (`MAX_HTML_TAGS`).
- `docs/technical/local-environment.md` §Web against the local api + `pnpm env:profile`.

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
None new (both parts).

## Acceptance criteria
- A change made by a second IMAP client is in the cache after the next pass (tests above, real output).
- All checks pass: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int`.
- Feedback with real outputs, deliberate breaks and review round; docs updated.
