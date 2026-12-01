# TASK-044 — Orphan upload cleanup
Depends on: TASK-018 (drafts, uploads), TASK-018d (forward copies, ADR-054), TASK-019 (outbox), TASK-023-2/3 (worker
maintenance loop)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-054, ADR-066), docs/technical/database.md (§0013, §0033),
`apps/api/src/drafts/drafts.service.ts`, `apps/api/src/drafts/uploads.controller.ts`, `apps/worker/src/maintenance/purge.ts`

## Goal
Uploads that no draft or send needs any more (draft discarded or sent, file taken off a draft, composer closed before a
save, forward copies of a discarded forward) are removed by the worker after a grace period, so they stop counting toward
the user's 250 MB quota and storage does not grow without end.

## Scope
1. `@dt-mail/db` `purgeOrphanUploads(db, { graceMs?, batch?, afterLock? })` (`upload-cleanup.ts`): deletes an upload
   older than the grace period (24 h) that no live draft lists, no draft deleted within the grace period lists, and no
   draft with a `scheduled`/`sending` outbox row lists. Per user: `uploads:<user>` advisory lock, candidate rows
   `FOR UPDATE SKIP LOCKED`, references read again in a new statement, delete. Returns per-user counts (ids, counts).
2. api `checkRefs` (draft create/update) reads the listed uploads `FOR KEY SHARE`, so a save and the cleanup never race.
3. worker: `startMaintenance` runs `purgeOrphanUploadsLogged` hourly (up to 20 passes of 500); one log line per user with
   user id, uploads, bytes, ms.
4. Migration `0039_upload_cleanup`: GIN index `drafts_attachment_ids` (expand-only).
5. ADR-066; technical docs (database, api, sync-engine).

## Decisions already made (do not re-decide)
- Grace period 24 h, measured from the upload's creation and from the deletion of the last draft listing it.
- Never removed: an upload listed by a live draft, by a draft with a scheduled/sending outbox entry, or younger than the
  grace period. Lock order: the existing `drafts:<user>` → `uploads:<user>` → change lock; the cleanup never waits on a
  row lock.
- Removal of the user deletes their uploads by foreign key (unchanged); a removed mailbox's drafts go with the mailbox
  purge and their uploads with the next cleanup pass.
- Logs carry ids and counts only, never file names or content.

## Tests
- Integration (`packages/db/src/upload-cleanup.int.test.ts`): referenced uploads survive (live draft, draft deleted 23 h
  ago, deleted draft with a scheduled or sending send), orphans older than 24 h go (never attached, draft deleted 25 h
  ago, pending forward copy), young orphans stay, the quota sum drops by exactly their sizes, another user's rows are
  untouched, a second run removes nothing, a finished send releases its uploads, a save holding the row is skipped and
  keeps the upload, a save reaching a row the cleanup holds finds it gone, two cleanups at once remove each orphan once,
  the GIN index is used.
- Integration (`apps/api/src/drafts/upload-cleanup.int.test.ts`): a real `PUT /drafts/:id` racing the cleanup answers
  400 `attachmentIds: unknown` and leaves no dangling id; a discarded draft keeps its upload for 24 h, then it goes; a
  user at 250 MB can upload again after the cleanup.
- Integration (`apps/worker/src/maintenance/uploads.int.test.ts`): passes until none left, log lines carry no file name,
  `startMaintenance` runs the cleanup.
- Deliberate breaks: no `FOR KEY SHARE` in `checkRefs`; no recently-deleted guard; no outbox guard.

## Must not touch
Upload API shape, quota numbers, mailbox purge, user deletion.

## Allowed dependencies
None new.

## Acceptance criteria
- Orphans older than 24 h are gone after a maintenance pass and the quota counts only what drafts need.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm test:int` pass; `api:check` current.
- Feedback written with real outputs and deliberate breaks; docs updated.
