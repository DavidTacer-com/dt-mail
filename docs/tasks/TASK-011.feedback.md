# TASK-011 feedback
Status: DONE (Built; runs inside the envelope sync, which is not scheduled until TASK-012 / stream A's `mailboxes`)

## Models used (part — tier — subagent yes/no)
- Spec, migration, threading code, tests, docs — high — no (lead, stream B).
- Final review — high — yes (fresh-context subagent); findings in "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Recorded on the PR. No deploy (ADR-019).

## What I implemented
- Migration `0011_threads`: `threads` (list aggregates), `thread_refs` (Message-ID → thread), FK
  `messages.thread_id → threads` (set null), indexes.
- Worker `threads/`: `normalizeSubject`; `threadMessages` (refs → merge → subject fallback → new thread, chunks of 500
  resolved in memory and written in bulk, thread lock); `refreshThreads` (aggregates, empty threads deleted).
- Wiring: envelope sync threads after each batch (with the batch's message ids); body storage refreshes the thread
  snippet; `detachFolders` refreshes/deletes affected threads.

## Files changed (path — why)
- `packages/db/src/migrations/0011_threads.ts`, `migrations/index.ts`, `schema.ts`, `threads.int.test.ts`.
- `apps/worker/src/threads/{subject,assign}.ts`, `subject.test.ts`, `assign.int.test.ts`.
- `apps/worker/src/envelopes/{store,sync}.ts`, `sync.int.test.ts` — thread wiring, `messageIds` in batch results.
- `apps/worker/src/bodies/store.ts` — thread lock + snippet refresh.
- `docs/tasks/TASK-011-threading.md` (spec), `docs/technical/sync-engine.md`, `database.md`, this file.

## Deviations from the task (and why)
1. The first implementation threaded one message at a time (4–6 queries each). The 10k envelope test then took
   41.7 s instead of 3 s. Rewritten to resolve a chunk of 500 in memory after bulk reads and write it in bulk: 5.2 s.
2. The subject fallback (architecture §4.5: "normalised subject + overlapping participants within 30 days") is
   narrowed after review round 1: only reply-prefixed subjects, and the shared address must not be the owner's (the
   owner is on every mail, and the first rule — a thread sender — still matched through the owner's own replies).
   Without the prefix rule a weekly newsletter became one thread of months.
3. Change records for `GET /sync` are **not** in this PR, although the mapping mailbox → user exists now: they move to
   TASK-031 together with the read endpoints that stream C consumes (agreed scope; listed in `sync-engine.md` "Next
   for stream B").

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm test` — see "Test results" (final run).
- `pnpm env:up && pnpm env:seed && pnpm test:int` — see "Test results".

## Test results (real outputs, counts)
Final, after review round 1 and the merges of `dev` (TASK-007-1, TASK-007-2, TASK-030a), on a reset stack:
```
pnpm db:migrate      → … up 0009_accounts · up 0010_session_kinds · up 0011_threads: Success
pnpm lint            → exit 0
pnpm typecheck       → 0 errors
pnpm test            → Test Files 24 passed (24) · Tests 224 passed (224)
pnpm build           → ok
pnpm api:check       → current
pnpm test:int        → Test Files 21 passed (21) · Tests 188 passed (188) · Duration 115.59s
10k envelope sync (with threading, thread lock in batches): 6089 ms (both runs, previous merge state)
```
Before the review (first commit):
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

6. (review round 1) No byte cap on the subject key → `× a hostile 1000-character CJK subject is capped and threads`
   → restored → passed.
7. (review round 1) No thread lock in envelope batches. With the first version of the deadlock test (identity keys
   and arrival times in the same order) the break **passed**; reordered so the batch upsert and threading lock rows in
   opposite orders → `× no deadlock between threading and a concurrent envelope batch …` (repeated 40P01 until the
   20 s test timeout) → restored → `Tests 1 passed`.
8. (review round 1) Owner's address counted as shared → `× subject fallback ignores the owner's own address …` —
   `expected 2 to be 3` → restored → passed.
9. (review round 1) Subject fallback for any subject (no reply prefix) → same test — `expected 1 to be 6` (the weekly
   digest became one thread) → restored → passed.
10. (review round 1) Threads looked up after the locations are deleted (a bug of the first fix attempt) → `× fixture
    mailbox … a purge updates it` — `to have a length of 5 but got 6` and `× purging a folder of 70 000 messages` —
    `expected { m: '0', th: '70' } to deeply equal { m: '0', th: '0' }` → restored → passed.

## NOT RUN (item — reason)
- 100k-message mailbox — not measured; 10k with threading takes 5.2 s in total.

## Docs updated
`docs/technical/sync-engine.md` (Threading), `database.md` (threads, thread_refs, FK).

## Open questions / risks
- `threads.mailbox_id` needs the FK to `mailboxes` with `folders` and `messages` (stream A).
- Migration renamed `0009_threads` → `0010_threads` → `0011_threads` after stream A merged `0009_accounts` (TASK-007-1) and `0010_session_kinds` (TASK-007-2); FK
  `threads → mailboxes` added, tests converted to `createTestMailbox`.

## Review round 1 (fresh-context subagent, high tier)
Ran lint, typecheck, test (204), build, test:int (149) and scripts against Postgres (deadlock, 70k purge, hostile
subject, resolver scenarios, 20k/40k benchmark). Findings:
1. **blocker** — a 1000-character CJK subject exceeded the btree limit (54000) and stopped threading for the mailbox;
   the error after each committed batch also failed every folder after one batch. **Fixed:** subject key capped at
   500 UTF-8 bytes (+ DB check), threading failures no longer fail a folder; test + break 6.
2. **blocker (regression)** — purge/reset of a folder with ≥ 65 536 messages failed (one bind parameter per message id
   in `threadsOf`). **Fixed:** array parameters (`= any($1::uuid[])`), thread lookup by folder join; 70 000-message
   test + break 10.
3. should-fix — row deadlock between threading and envelope batches (13 of 30 runs). **Fixed:** batches take the thread
   lock (mailbox → folder → thread → rows); test + break 7.
4. should-fix — messages left unthreaded for good after a failure on a folder's last batch. **Fixed:** threading once
   more at the end of every envelope run.
5. should-fix — subject fallback merged through the owner's own address. **Fixed:** `selfAddresses` excluded; test +
   break 8.
6. should-fix — subject matches chained a weekly newsletter into one endless thread. **Fixed:** subject fallback only
   for reply-prefixed subjects; remaining chaining of header-less replies documented; test + break 9.
7. should-fix (performance) — one UPDATE per loaded thread for the subject fill. **Fixed:** one `unnest` statement for
   threads stored without a subject only.
8. nit — queries not scoped by tenant/mailbox. **Fixed** for every threading query (refs, threads, senders, updates,
   refresh, delete); a composite FK message↔thread mailbox is **documented** as a later option.
9. nit — snippet of the latest message that has one; leftover refs; missing prefixes. Snippet rule **documented**;
   `Odp:`/`Ynt:` added; leftover refs harmless (accepted).
10. should-fix (tests) — **Fixed:** in-chunk merge chain test (new into new into existing, no orphan refs); purge test
    now checks a multi-message thread's counts drop (4 → 3, unread 2 → 1); owner, newsletter, hostile subject,
    70k purge and deadlock tests.
11. nit — docs. **Fixed** (lock order, fallback rule, this file).
Benchmark note from the review: 40k messages in chains of 5 took 34.7 s of threading, 22.5 s of it in the subject-fill
loop that finding 7 removed; not re-measured on a quiet machine.

## Suggested commit message
`feat: threading by References with subject fallback, threads table (TASK-011)`
