# TASK-011 feedback
Status: DONE (Built; runs inside the envelope sync, which is not scheduled until TASK-012 / stream A's `mailboxes`)

## Models used (part — tier — subagent yes/no)
- Spec, migration, threading code, tests, docs — high — no (lead, stream B).
- Final review — high — yes (fresh-context subagent); findings in "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Recorded on the PR. No deploy (ADR-019).

## What I implemented
- Migration `0009_threads`: `threads` (list aggregates), `thread_refs` (Message-ID → thread), FK
  `messages.thread_id → threads` (set null), indexes.
- Worker `threads/`: `normalizeSubject`; `threadMessages` (refs → merge → subject fallback → new thread, chunks of 500
  resolved in memory and written in bulk, thread lock); `refreshThreads` (aggregates, empty threads deleted).
- Wiring: envelope sync threads after each batch (with the batch's message ids); body storage refreshes the thread
  snippet; `detachFolders` refreshes/deletes affected threads.

## Files changed (path — why)
- `packages/db/src/migrations/0009_threads.ts`, `migrations/index.ts`, `schema.ts`, `threads.int.test.ts`.
- `apps/worker/src/threads/{subject,assign}.ts`, `subject.test.ts`, `assign.int.test.ts`.
- `apps/worker/src/envelopes/{store,sync}.ts`, `sync.int.test.ts` — thread wiring, `messageIds` in batch results.
- `apps/worker/src/bodies/store.ts` — thread lock + snippet refresh.
- `docs/tasks/TASK-011-threading.md` (spec), `docs/technical/sync-engine.md`, `database.md`, this file.

## Deviations from the task (and why)
1. The first implementation threaded one message at a time (4–6 queries each). The 10k envelope test then took
   41.7 s instead of 3 s. Rewritten to resolve a chunk of 500 in memory after bulk reads and write it in bulk: 5.2 s.
2. The "shared address" of the subject fallback is a sender of the thread among the message's From/To/Cc. Every mail
   in a mailbox shares the owner's address, so "overlapping participants" in the literal sense would match always.
3. Change records for `GET /sync` (`thread` upserts/deletes) wait for the mailbox → user mapping (as in TASK-008/009).

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm test` — 22 files, 204 tests pass.
- `pnpm env:up && pnpm env:seed && pnpm test:int` — 19 files, 149 tests pass.

## Test results (real outputs, counts)
```
pnpm lint            → exit 0
pnpm typecheck       → 0 errors
pnpm test            → Test Files 22 passed (22) · Tests 204 passed (204)
pnpm build           → ok
pnpm api:check       → current
pnpm test:int        → Test Files 19 passed (19) · Tests 149 passed (149) · Duration 64.61s
10k envelope sync (now including threading): 5198 ms (both runs); before the rewrite 41697 ms
```
Threading integration tests: 24 arrival orders of a 4-message chain → one thread each; merge (`{ threaded: 1,
merged: 1 }`); subject fallback (match + 4 separate); mailbox isolation; aggregates (count 3, unread 2, participants
latest first, unread 0 after a flag refresh); 3 concurrent runs over 150 conversations → 150 threads of 4; fixture
mailbox → 6 threads for 8 messages, the 3-message conversation across INBOX and Sent as one; snippet after bodies;
purge of a folder deletes its single-message thread.

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. No merge of threads → `× two conversations found unrelated are merged …` — `expected { threaded: 1, merged: 0 }
   to deeply equal { threaded: 1, merged: 1 }` → restored → passed.
2. Ids not recorded in `thread_refs` → the same test fails the same way. The 24-orders test still passed: the subject
   fallback joins the chain too (same subject and people), which is why the merge test uses another subject.
3. Subject fallback without the address check → `× subject fallback …` — `expected 4 to be 5` → restored → passed.
4. Threads of touched messages not refreshed → `× aggregates …` — `expected 2 to be +0` → restored → passed.
5. No thread lock. With the first, small concurrency test the break **passed** (the runs did not overlap); test
   enlarged to 150 conversations → `× two threading runs at once …` — `expected [ … ] to have a length of 150 but
   got 450` → restored → `Tests 7 passed (7)`.

## NOT RUN (item — reason)
- 100k-message mailbox — not measured; 10k with threading takes 5.2 s in total.

## Docs updated
`docs/technical/sync-engine.md` (Threading), `database.md` (threads, thread_refs, FK).

## Open questions / risks
- `threads.mailbox_id` needs the FK to `mailboxes` with `folders` and `messages` (stream A).
- Migration number `0009` is taken right before merge (ADR-023).

## Suggested commit message
`feat: threading by References with subject fallback, threads table (TASK-011)`
