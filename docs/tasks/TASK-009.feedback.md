# TASK-009 feedback
Status: DONE (Built; not scheduled in the running worker until stream A's `mailboxes` table exists)

## Models used (part — tier — subagent yes/no)
- Spec, migration, worker code, bulk import helper, tests, docs — high — no (lead, stream B).
- Final review — high — yes (fresh-context subagent); findings in "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Recorded on the PR. No deploy: a push to `dev` starts no workflow (ADR-019).

## What I implemented
- Migration `0005_messages`: `messages` (identity key unique per mailbox, envelope columns, derived flags,
  `has_attachments`, `thread_id` for TASK-011), `message_locations` (PK folder + UID, per-location flags and keywords,
  tenant-safe composite FKs with cascade), `folders.initial_sync_floor` / `initial_synced_at`.
- Worker `envelopes/`: envelope mapping and identity key, batch store (one transaction per batch with the folder's
  floor, per-folder advisory lock, UIDVALIDITY check, idempotent upserts, derived flags), pass start with UIDVALIDITY
  reset, orchestration newest-first in batches of 500 with INBOX first.
- Folder discovery now deletes messages left without any location when it purges a folder.
- `bulkImportInbox` in `packages/test-mail`: maildir + `doveadm import` in the container.

## Files changed (path — why)
- `packages/db/src/migrations/0005_messages.ts`, `migrations/index.ts`, `schema.ts` — tables and types.
- `packages/db/src/messages.int.test.ts` — constraints, cascades, cross-tenant FK.
- `apps/worker/src/envelopes/{parse,store,sync}.ts`, `parse.test.ts`, `sync.int.test.ts` — the feature and tests.
- `apps/worker/src/folders/store.ts` — orphan cleanup on purge.
- `packages/test-mail/src/bulk.ts`, `index.ts` — bulk fixture loader.
- `docs/tasks/TASK-009-envelope-sync.md` (spec), `docs/technical/sync-engine.md`, `database.md`,
  `local-environment.md`, `docs/technical/README.md`, this file.

## Deviations from the task (and why)
1. The 10k fixture is not loaded over IMAP APPEND: measured 97 s with 4 parallel connections, 77 s with 8 (Dovecot
   serialises appends to one mailbox; `mail_fsync = never` did not help, reverted). One connection: ~3 ms per message
   (≈ 31 s for 10k). `doveadm import` from a maildir inside the container: 2000 messages in 0.43 s. The helper needs
   the docker CLI, which local runs and the CI integration job have.
2. Flags are stored per location (the server's truth; a copy can be read in one folder and unread in another) and
   aggregated into `messages` (architecture §3 lists them on `messages` only).
3. No change records for `GET /sync` yet: `changes` is per user and the worker cannot map a mailbox to its user before
   `mailboxes` exists (same as TASK-008).
4. Concurrency across workers is made safe by idempotent writes and per-folder locks; the single-owner mailbox lock
   of architecture §4.1 stays in TASK-012.

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm env:up && pnpm env:seed && pnpm test:int` — 13 files, 94 tests pass; the 10k test prints its duration.
- `pnpm test` — 17 files, 138 tests pass.

## Test results (real outputs, counts)
```
pnpm lint            → eslint . --max-warnings=0 (exit 0)
pnpm typecheck       → 0 errors
pnpm test            → Test Files 17 passed (17) · Tests 138 passed (138)
pnpm build           → ok
pnpm api:check       → api:check: openapi.json and src/schema.ts are current
pnpm test:int        → Test Files 13 passed (13) · Tests 94 passed (94) · Duration 33.96s
```
Envelope integration tests (verbose):
```
✓ stores the fixture mailbox: folders, flags, addresses, references, attachments, UTF-8 subject
✓ one message in two folders is one row with two locations; flags combine
10k envelope sync: 2968 ms (both runs)
✓ 10k messages: newest first in batches of 500; a run stopped mid-way resumes without duplicates
✓ the same batch stored twice (crash after commit, before the next fetch) changes nothing
✓ two workers syncing the same mailbox at once store nothing twice
✓ UIDVALIDITY change: the folder's locations are dropped and rebuilt, no duplicate messages
✓ a folder purged by folder discovery takes its locations and orphaned messages along
```
The 10k test asserts: batches 1–3 have floors 9501, 9001, 8501 (newest first); after the crash 1500 messages and 1500
locations; the newest stored subject is "Bulk 9999"; the second run makes 17 batches, 8500 new messages; final 10 000
messages = 10 000 locations = 10 000 distinct keys; INBOX floor 1 and `initial_synced_at` set.

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. Identity key made unique per UID (no cross-folder de-duplication) →
   `× one message in two folders is one row with two locations; flags combine` (`Tests 1 failed | 6 passed (7)`) →
   restored → `Tests 7 passed (7)`.
2. Floor moved one batch too far (`low - batchSize`, skips messages) →
   `× 10k messages …` — `expected [ 9001, 8501, 8001 ] to deeply equal [ 9501, 9001, 8501 ]` and
   `× two workers …` — `expected { messages: 4, locations: 4, … } to deeply equal { messages: 8, locations: 8, … }`
   (`Tests 2 failed | 5 passed (7)`) → restored → `Tests 7 passed (7)`.
3. UIDVALIDITY change ignored (`const reset = false`) →
   `× UIDVALIDITY change: the folder's locations are dropped and rebuilt …` (`Tests 1 failed | 6 passed (7)`) →
   restored → passed.
4. No orphan cleanup when folder discovery purges a folder →
   `× a folder purged by folder discovery takes its locations and orphaned messages along` —
   `expected { messages: 8, locations: 7, … } to deeply equal { messages: 7, locations: 7, … }`
   (`Tests 1 failed | 17 passed (18)`) → restored → `Tests 18 passed (18)`.

## NOT RUN (item — reason)
- Worker image build locally — the CI `images` job builds it (Docker Hub rate limits here).
- A real server — never in automated tests (DEVELOPMENT-RULES §17).
- 100k+ messages — not measured; see open questions.

## Docs updated
`docs/technical/sync-engine.md` (initial envelope sync section), `database.md` (two tables, folder columns),
`local-environment.md` (`bulkImportInbox`), `docs/technical/README.md`.

## Open questions / risks
- FK `messages.mailbox_id` → `mailboxes` goes with the one for `folders.mailbox_id` (stream A / coordinator).
- Change records (`message` upserts) start when the worker can resolve the mailbox's user.
- Migration number `0005` is taken right before merge (ADR-023); rename if another stream merged one first.

## Suggested commit message
`feat: initial envelope sync, messages and message_locations (TASK-009)`
