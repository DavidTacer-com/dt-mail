# TASK-009 feedback
Status: DONE (Built; not scheduled in the running worker until stream A's `mailboxes` table exists)

## Models used (part — tier — subagent yes/no)
- Spec, migration, worker code, bulk import helper, tests, docs — high — no (lead, stream B).
- Final review — high — yes (fresh-context subagent); findings in "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Recorded on the PR. No deploy: a push to `dev` starts no workflow (ADR-019).

## What I implemented
- Migration `0006_messages`: `messages` (identity key unique per mailbox, envelope columns, derived flags,
  `has_attachments`, `thread_id` for TASK-011), `message_locations` (PK folder + UID, per-location flags and keywords,
  tenant-safe composite FKs with cascade), `folders.initial_sync_floor` / `initial_synced_at`.
- Worker `envelopes/`: envelope mapping and identity key, batch store (one transaction per batch with the folder's
  floor, per-folder advisory lock, UIDVALIDITY check, idempotent upserts, derived flags), pass start with UIDVALIDITY
  reset, orchestration newest-first in batches of 500 with INBOX first.
- Folder discovery now deletes messages left without any location when it purges a folder.
- `bulkImportInbox` in `packages/test-mail`: maildir + `doveadm import` in the container.

## Files changed (path — why)
- `packages/db/src/migrations/0006_messages.ts`, `migrations/index.ts`, `schema.ts` — tables and types.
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
4. Concurrency: idempotent writes, a per-folder lock and a mailbox-wide lock (shared for batches, exclusive for
   removals, added in review round 1 after the reviewer reproduced a lost message). The single-owner mailbox lock of
   architecture §4.1 stays in TASK-012; until then two concurrent runs are safe but duplicate work. (The first draft
   of this item claimed per-folder locks were enough; they were not.)

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm env:up && pnpm env:seed && pnpm test:int` — 14 files, 111 tests pass; the 10k test prints its duration.
- `pnpm test` — 19 files, 154 tests pass.

## Test results (real outputs, counts)
Final, after review round 1 and the merge of `dev` (TASK-005), on a reset stack:
```
pnpm db:migrate      → … up 0005_credentials: Success · up 0006_messages: Success
pnpm lint            → exit 0
pnpm typecheck       → 0 errors
pnpm test            → Test Files 19 passed (19) · Tests 154 passed (154)
pnpm build           → ok
pnpm api:check       → current
pnpm test:int        → Test Files 14 passed (14) · Tests 111 passed (111) · Duration 47.65s
```
Before the review (first commit):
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

5. (review round 1) Exclusive mailbox lock removed from removals (`beginFolderPass` reset, `detachFolders`) →
   `× a UIDVALIDITY reset of one folder never deletes a message a concurrent batch is giving a location elsewhere` —
   `expected [] to deeply equal [ { folder_id: …, uid: "999" } ]` (the message and the concurrent batch's location
   were deleted) → restored → `Tests 10 passed (10)`. First attempt removed the *shared* lock in
   `storeEnvelopeBatch` instead: the test still passed, because it opens its own transaction with the shared lock;
   the break that matters is on the removal side.
6. (review round 1) Text cleaning disabled (`cleanText` returns its input) →
   `× hostile headers …` — `"messages": 2, "skipped": 3` instead of `5 / 0`: the database refused the NUL and
   surrogate rows, the per-message fallback stored the rest and the folder still completed (`failedFolders: 0`) →
   restored → passed.
7. (review round 1) No flag refresh after detaching folders →
   `× flags are recomputed when a folder goes …` — `expected { subject: 'm', seen: false, … } to deeply equal
   { subject: 'm', seen: true, … }` → restored → passed.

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
- Migration renamed `0005_messages` → `0006_messages` after stream A merged `0005_credentials`; rename again if
  another migration lands first.
- Unsolicited FETCH rows with a UID (servers other than Dovecot) are filtered by "has an envelope"; Dovecot sends them
  without UID, so there is no integration test for that shape.

## Review round 1 (fresh-context subagent, high tier)
Ran lint, typecheck, test (138), build, test:int (94) and throwaway scripts against Dovecot/Postgres. Findings:
1. **blocker** — one hostile mail (NUL in subject or display name, lone surrogate in a display name, ~990-character
   multibyte Message-ID over the btree limit) failed its batch on every run and stopped the whole mailbox.
   **Fixed:** `cleanText` on every string, ids capped at 500 UTF-8 bytes (`m#<sha256>` key for longer ones), size
   clamped, per-message fallback on data errors (`skipped`), per-folder error isolation (`failedFolders`). Test with
   the four reproduced fixtures + break 6.
2. should-fix — orphan cleanup raced a batch of another folder and deleted a message still on the server (reproduced
   by the reviewer). **Fixed:** mailbox lock, shared for batches and exclusive for removals; test + break 5.
3. should-fix — imapflow's non-strict SEARCH can drop UIDs silently, then the folder is marked complete. **Fixed:**
   `strict: true`.
4. should-fix — unsolicited FETCH rows (another client's flag change) come out of `fetch()`; with a UID they would
   create a bogus message or a duplicate (folder, uid) in one insert. **Fixed:** rows without envelope ignored, one
   row per UID.
5. should-fix — derived flags stale after a location is removed. **Fixed:** `detachFolders` recomputes them; test +
   break 7.
6. should-fix (design) — Message-ID identity merges differing copies; `draft = bool_or` marked sent mail as draft;
   hash fallback without INTERNALDATE merged header-less alerts. **Fixed:** `draft` = in every location; INTERNALDATE
   in the hash when there is no Date header (unit test). Merge of differing copies **documented** as a known limit.
7. should-fix — feedback and docs overclaimed concurrency safety. **Fixed** (text corrected, race test added).
8. nit — floor could move up under a slower concurrent run. **Fixed:** `least()`.
9. nit — UIDVALIDITY flapping between two concurrent runs (heals, no stale batch written). **Accepted**; the owner
   lock in TASK-012 removes it.
10. nit — SELECT without UIDVALIDITY/UIDNEXT. **Fixed:** the folder fails with a clear error.
11. nit — one folder's error aborted the run. **Fixed** (with 1).
12. nit — `batchSize` unbounded (pg parameter limit). **Fixed:** clamped to 1…1000.
13. nit — upsert writes a tuple for every known message. **Accepted** for now (only `received_at = least(...)`).
14. nit — S/MIME/PGP signatures counted as attachments. **Fixed** + unit cases.
15. nit — bulk-import maildirs stay in the container's `/tmp` (no `rm` in the image). **Documented**
    (`pnpm env:reset` clears them).
16. nit — rethrown errors carry server/DB detail. **Documented** in `sync-engine.md` (callers log via
    `describeError` only).

## Suggested commit message
`feat: initial envelope sync, messages and message_locations (TASK-009)`
