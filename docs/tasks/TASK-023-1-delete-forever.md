# TASK-023-1 — Delete forever and empty Trash
Depends on: TASK-013-2 (move write-back, ADR-033), TASK-015b (server-token undo), TASK-034 (hover actions, ADR-041)
Read first: docs/00-MANIFEST.md; docs/03-DECISIONS.md (ADR-031, ADR-033, ADR-041); docs/technical/sync-engine.md
§Write-back, §Moves, §Mail jobs; docs/technical/api.md §Thread and message actions; docs/technical/web.md §Thread list;
`TASK-013-2.feedback.md`, `TASK-015b.feedback.md`, `TASK-034.feedback.md`

Part 1 of TASK-023 (Owner's choice, 2026-11-29). Part 2: removing a mailbox (`TASK-023-2-remove-mailbox.md`). Part 3:
purging paused attachments (`TASK-023-3-purge-paused.md`).

## Goal
In Trash, a user can delete threads for good ("Trajno izbriši") from a row's hover actions or the bulk bar, and empty
the whole Trash ("Izprazni smetnjak"), each after a confirm dialog that says it cannot be undone. The cache changes at
once; the worker expunges the messages on the IMAP server.

## Scope
### 1. API
- `POST /threads/actions` action `deleteForever` (threads only): the threads' locations in Trash (role `trash`, listed)
  go; copies in other folders stay (Gmail in Trash). `undo: null`; no undo snapshot.
- `POST /views/trash/empty` `{ mailboxId? }` → `{ removed }`: every location in Trash when the request starts, of one of
  the caller's mailboxes or of all of them, in transactions of 2000 locations (`EMPTY_TRASH_BATCH`).
- Both use `expungeLocally` (`@dt-mail/db`): exclusive envelope lock + thread lock of the mailbox, locations removed,
  orphan messages deleted (bodies and attachment rows cascade; attachment content is never stored, `storage_key` is
  always null today), threads refreshed, change records last; a `pending_expunges` row per server copy and one
  `writeback.expunge` job per mailbox (`mail_jobs`, dedupe `expunge:<mailbox>`).
- A move into Trash not yet written (placeholder): the source copy is queued and the pending move goes. A COPY-fallback
  move whose source removal is left: copy and source are queued.
- OpenAPI regenerated.

### 2. Worker
- Job `writeback.expunge`: per folder `UID STORE +FLAGS (\Deleted)` + `UID EXPUNGE` (UIDPLUS), 1000 UIDs per command;
  without UIDPLUS a plain `EXPUNGE` (risk: other `\Deleted` messages of that folder go too; accepted for Trash only, counted
  as `plain`). Rows of a reset, missing or unselectable folder are dropped unwritten. Given up: rows stay for the next job.
- `deleteOrphanMessages` and the mailbox location locks move from the worker to `@dt-mail/db` (shared with the api).

### 3. Web
- Trash only: hover action and bulk-bar action "Trajno izbriši" with a confirm dialog ("Tega ni mogoče razveljaviti").
- "Izprazni smetnjak" in the Trash view when the list is not empty, with a confirm dialog; mailbox scope sends
  `mailboxId`, All inboxes sends none.
- Optimistic removal, a toast without undo, both locales, design tokens, keyboard and screen-reader friendly dialog.

## Decisions already made (do not re-decide)
ADR-044 (this task). Local first + mail jobs (ADR-031). Placeholders and COPYUID (ADR-033). No new dependency.

## Tests
- Unit (web): `actionsFor` / `quickActions` in Trash and elsewhere; dialog texts and plurals.
- Integration (api, `trash.int.test.ts`): Trash copies deleted with body and attachment rows, other copies kept, job
  queued, change records, no undo snapshot; outside Trash nothing changes; user B gets 404 for A's thread and nothing of
  A's or B's changes; empty Trash per mailbox (more than one batch) and for all mailboxes; foreign `mailboxId` 404.
- Integration (worker, `expunge.int.test.ts`, Dovecot): exactly the UID is expunged (another client's `\Deleted` copy
  stays with UIDPLUS), a sync before the job does not bring it back, placeholder and COPY-fallback moves, reset folder
  never written, plain EXPUNGE without UIDPLUS, another user's mailbox untouched.
- E2E (web, mock api): hover action only in Trash, dialog cancel / confirm / Escape, request bodies, bulk, empty Trash in
  both scopes; screenshots of the dialogs (light/dark, desktop/mobile) and a design review.
- Deliberate breaks: skip the IMAP delete; skip queuing a placeholder's source.

## Must not touch
Sign-in, sync passes (no new sync condition), other write-back jobs' behaviour.

## Allowed dependencies
None new.

## Acceptance criteria
- In Trash, delete forever and empty Trash remove the threads at once; a second IMAP client no longer sees them after
  the worker ran; nothing outside Trash and nothing of another user changes.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm test:int && pnpm test:e2e` pass; `pnpm api:check` clean.
- Feedback written with real outputs, deviations listed; docs updated.
