# TASK-013 — Write-back queue and the action endpoints
Depends on: TASK-012 (sync runner, per-mailbox lock), TASK-031 (thread/message endpoints), TASK-018 (`mail_jobs`).
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-002, ADR-013, ADR-029, ADR-030), docs/02-ARCHITECTURE.md
§4.4, docs/technical/sync-engine.md, docs/technical/api.md §Threads and messages

## Goal
A user's read/unread, star, archive, delete and move is visible at once in every client and reaches the IMAP server
shortly after; a refused change goes back; every action can be undone exactly. Each action is verified on the server
by a second IMAP client.

## Delivery (two PRs, ADR-023 size rule)
- **TASK-013-1 — flags** (§1–§3). Feedback: `TASK-013.feedback.md`.
- **TASK-013-2 — moves** (archive, moveToInbox, trash, untrash, spam, notSpam, move): local move, `UID MOVE` with the
  COPY + `\Deleted` + `UID EXPUNGE` fallback, revert, undo. Feedback: `TASK-013-2.feedback.md`.

## Scope (TASK-013-1)
### 1. Endpoints (`apps/api/src/mail`)
- `POST /api/v1/threads/actions { threadIds[1..500], action, folderId?, undoToken? }` → `{ items: ThreadSummary[],
  undo: { token, expiresAt } | null }`; flag actions `markRead | markUnread | star | unstar` and `restore`; move
  actions answer 400 `not_supported` until TASK-013-2.
- `POST /api/v1/messages/actions { messageIds[1..500], action, undoToken? }` → `{ items: MessageMeta[], undo }`.
- Foreign or unknown id → 404 for the whole request, nothing changed; `Idempotency-Key` by the global interceptor.
### 2. Local change and undo (ADR-030)
- `applyLocalFlagChanges` (`@dt-mail/db`): locations, derived flags, threads, change records, `pending_flag_ops`.
- `undo_snapshots`: single use, 10 minutes, the caller's only.
- Migration `0018_flag_writeback`; derived-flag / thread / change helpers moved from the worker to `@dt-mail/db`.
### 3. Worker
- Mail job `writeback.flags` (one per mailbox, debounced) writes all pending flags (`UID STORE`), removes rows that did
  not change meanwhile; given up → `revertPendingFlags`. The sync keeps pending flags.

## Decisions already made (do not re-decide)
- Undo = server snapshot + `restore` with an opaque single-use token (coordinator / stream C).
- Use stream A's `mail_jobs` / `enqueueMailJob` and the sync runner's per-mailbox lock. No new dependencies.

## Tests
- API integration: every action, Gmail thread rules, job debounce, undo exact + single use + expiry + other user,
  authz (whole request 404, nothing changed), validation boundaries (0/1/500/501 ids, duplicates, upper case), 401.
- Worker integration against Dovecot (second client): flags reach the server; a sync pass before the write-back keeps
  the local change; a change during the STORE stays pending; given up → revert + full diff; envelope re-store keeps a
  pending flag.
- Deliberate breaks of each guard.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, `apps/web`, stream A's draft/send logic (beyond the shared runner wiring).

## Acceptance criteria
- Each flag action verified on the server by a second IMAP client (tests above, real output).
- All checks pass: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int`.
- Feedback with real outputs, deliberate breaks and review round; docs updated.
