# TASK-044 feedback
Status: DONE (Built). ADR-066, migration 0039 (after TASK-028b's 0038).

## Models used (part — tier — subagent yes/no)
Plan, implementation, tests, docs — high — no subagents (data deletion: one lead end to end).

## Pipeline
Local only before the PR; CI result in the PR.

## What I implemented
- `@dt-mail/db` `purgeOrphanUploads` / `referencedUploads` (`packages/db/src/upload-cleanup.ts`): an upload goes when it is
  older than 24 h and no live draft, no draft deleted within 24 h and no draft with a scheduled/sending outbox row lists
  it. Candidates are read without locks; per user the `uploads:<user>` advisory lock, then the candidate rows
  `FOR UPDATE SKIP LOCKED`, then the references again in a new statement, then the delete.
- api `checkRefs` reads the listed uploads `FOR KEY SHARE` (draft create and update), closing the race with a save.
- worker `purgeOrphanUploadsLogged` in the hourly part of `startMaintenance` (≤ 20 passes of 500 candidates); one log
  line per user: `userId`, `uploads`, `bytes`, `ms`.
- Migration `0039_upload_cleanup`: GIN index `drafts_attachment_ids`.

## Files changed (path — why)
- `packages/db/src/upload-cleanup.ts` — the cleanup; `packages/db/src/index.ts` — export.
- `packages/db/src/migrations/0039_upload_cleanup.ts`, `migrations/index.ts` — GIN index.
- `apps/api/src/drafts/drafts.service.ts` — `forKeyShare()` in `checkRefs`.
- `apps/api/src/drafts/uploads.controller.ts` — comment (no longer "TASK-024").
- `apps/worker/src/maintenance/purge.ts` — hourly cleanup with logging.
- Tests: `packages/db/src/upload-cleanup.int.test.ts`, `apps/api/src/drafts/upload-cleanup.int.test.ts`,
  `apps/worker/src/maintenance/uploads.int.test.ts`.
- Docs: ADR-066, `database.md` (§0013 uploads, §0039), `api.md` (uploads), `sync-engine.md` (maintenance), this task.

## Deviations from the task (and why)
- The cleanup function lives in `@dt-mail/db` (like `purgeMailboxData`), not in the worker, so the api integration test
  can race it against a real `PUT /drafts/:id`. The worker only schedules and logs it.
- `afterLock` option on `purgeOrphanUploads`: a test hook that runs with the rows locked; production never passes it.

## New dependencies
None.

## How to verify
- `pnpm test:int -- packages/db/src/upload-cleanup.int.test.ts apps/api/src/drafts/upload-cleanup.int.test.ts apps/worker/src/maintenance/uploads.int.test.ts` — 11 passed.
- On a running stack: an upload not attached to any draft, with `created_at` older than 24 h, is gone after the worker's
  next hourly maintenance pass; the worker log shows `orphan uploads removed` with the user id and counts.

## Test results (real outputs)
New tests (2026-12-01 12:34):
```
 ✓ apps/api/src/drafts/upload-cleanup.int.test.ts > … a PUT that reaches an upload the cleanup holds waits, finds it gone and answers `unknown`; the draft keeps no dangling id 139ms
 ✓ apps/api/src/drafts/upload-cleanup.int.test.ts > … an old upload saved into a draft stays; discarding the draft leaves it for the grace period, then it goes 80ms
 ✓ apps/api/src/drafts/upload-cleanup.int.test.ts > … the cleanup gives the quota back: a user at 250 MB can upload again once the orphans are gone 39ms
 ✓ packages/db/src/upload-cleanup.int.test.ts > … removes only unreferenced uploads older than the grace period; the quota drops by their size; a second run removes nothing 123ms
 ✓ packages/db/src/upload-cleanup.int.test.ts > … a scheduled send keeps the uploads of its draft even when the draft row is marked deleted 19ms
 ✓ packages/db/src/upload-cleanup.int.test.ts > … a draft save holding the upload row (FOR KEY SHARE) is skipped, and keeps the upload once it commits 42ms
 ✓ packages/db/src/upload-cleanup.int.test.ts > … a draft save that reaches the row while the cleanup holds it finds it deleted, never lists a deleted upload 36ms
 ✓ packages/db/src/upload-cleanup.int.test.ts > … two cleanups at once remove each orphan once 40ms
 ✓ packages/db/src/upload-cleanup.int.test.ts > … finds the drafts listing an upload through the GIN index 8ms
 ✓ apps/worker/src/maintenance/uploads.int.test.ts > … removes them in passes until none is left; one log line per user with ids and counts 69ms
 ✓ apps/worker/src/maintenance/uploads.int.test.ts > … startMaintenance runs the cleanup on its first pass 65ms
 Test Files  3 passed (3)
      Tests  11 passed (11)
```
Whole repo:
```
pnpm lint        → eslint . --max-warnings=0 (no output, exit 0)
pnpm typecheck   → all packages Done
pnpm test        → Test Files 78 passed (78), Tests 955 passed (955)
pnpm api:check   → openapi.json and src/schema.ts are current
pnpm test:int    → Test Files 73 passed (73), Tests 687 passed (687), Duration 404.95s
```

## Deliberate breaks
1. `checkRefs` without `.forKeyShare()` →
   ```
   × a PUT that reaches an upload the cleanup holds waits, finds it gone and answers `unknown`; the draft keeps no dangling id 3889ms
   Error: the PUT never waited on the upload row
   Tests  1 failed | 2 passed (3)
   ```
   restored → `Tests  3 passed (3)`.
2. Recently deleted drafts no longer protect their uploads (`or d.deleted_at > now() - …` → `or false`) →
   ```
   × removes only unreferenced uploads older than the grace period; …
   AssertionError: expected { uploads: 4, bytes: 1700 } to deeply equal { uploads: 3, bytes: 1500 }
   Tests  1 failed | 5 passed (6)
   ```
   restored → `Tests  6 passed (6)`.
3. The outbox guard never matches (`o.state in ('none')`) →
   ```
   × removes only unreferenced uploads older than the grace period; …
   × a scheduled send keeps the uploads of its draft even when the draft row is marked deleted
   AssertionError: expected { uploads: 4, bytes: 1900 } to deeply equal { uploads: 3, bytes: 1500 }
   AssertionError: expected Set{} to deeply equal Set{ 'ef05a0d1-…' }
   Tests  2 failed | 4 passed (6)
   ```
   restored → `Tests  6 passed (6)`.

## NOT RUN
- Stack E2E (`pnpm test:e2e:stack`) — no web change; the api race is covered by the integration test.
- Prod: never touched.

## Docs updated
ADR-066; `docs/technical/database.md`, `api.md`, `sync-engine.md`; this spec and feedback.

## Open questions / risks
- A composer left open for more than 24 h with a file it never saved, or a client re-adding an upload id it took off a
  draft more than 24 h after the upload, gets 400 `attachmentIds: unknown` on the next save; the web shows its generic
  save error and the user uploads the file again. Accepted (ADR-066).
- First run on prod removes the whole backlog of orphans at once (≤ 20 × 500 per hour); each delete is one short
  transaction per user.
- `deleteExpiredIdempotencyKeys` is still unscheduled (TASK-024); not in this task's scope.

## Suggested commit message
feat: orphan uploads leave the quota — worker cleanup after 24 h, no race with a draft save (TASK-044)
