# TASK-012 feedback (part 1: TASK-012-1 incremental folder pass)
Status: DONE (Built; not scheduled until TASK-012-2). Part 2 (running the engine) follows with `TASK-012-2.feedback.md`.

## Models used (part — tier — subagent yes/no)
- Plan, code, tests, docs — high — no (lead, stream B).
- Final review — high — yes (fresh-context subagent with Dovecot probes); findings in "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Recorded on the PR. No deploy (ADR-019).

## What I implemented
- `apps/worker/src/envelopes/incremental.ts`: `syncMailboxIncremental` in two phases — `storeNewMail` (UIDVALIDITY check
  → reset; new mail above the stored UIDNEXT) for every folder, then `applyServerChanges` (flags via CONDSTORE
  `CHANGEDSINCE` or a full diff; expunges via QRESYNC `VANISHED` or a strict `UID SEARCH` diff; advance).
- `apps/worker/src/envelopes/store.ts`: `applyFlagChanges`, `removeLocations`, `advanceFolder` (`exactModseq` for a
  HIGHESTMODSEQ that went backwards), `deleteOrphanMessages(…, candidates)`.
- `apps/worker/src/envelopes/parse.ts`: `flagState` (shared with `envelopeRow`).
- `apps/worker/src/imap/connect.ts`: `qresync` (default on).

## Files changed (path — why)
- `apps/worker/src/envelopes/{incremental,store,parse}.ts`, `incremental.int.test.ts` (new), `imap/connect.ts`.
- Docs: spec `TASK-012-incremental-sync.md`, `sync-engine.md` (§Incremental sync, layout, tests, next), this file.

## Deviations from the task (and why)
1. Split into two PRs (ADR-023): this one is the pass itself; scheduling, ownership, IDLE and the mailbox directory are
   TASK-012-2. "Change appears within seconds" and "kill a worker, another resumes" are proven there.
2. Two phases per mailbox pass instead of one pass per folder (review finding 3): new mail of every folder is stored
   before any expunge, so a message moved out of INBOX keeps its row.

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check` — green.
- `pnpm env:up && pnpm env:seed && pnpm test:int` — green; `apps/worker/src/envelopes/incremental.int.test.ts`.

## Test results (real outputs, counts)
Final, after the purge fix and merging `origin/dev` (TASK-018-2, TASK-016):
```
pnpm lint / typecheck / build → exit 0
pnpm test            → Test Files 41 passed (41) · Tests 355 passed (355)
pnpm api:check       → current
pnpm test:int        → Test Files 29 passed (29) · Tests 261 passed (261) · Start at 18:58:28 · Duration 149.27s
```
After review round 1 and merging `origin/dev` (8c95887):
```
pnpm lint / typecheck / build → exit 0
pnpm test            → Test Files 38 passed (38) · Tests 347 passed (347)
pnpm api:check       → current
pnpm test:int        → Test Files 28 passed (28) · Tests 252 passed (252) · Start at 18:37:57 · Duration 136.15s
incremental.int.test → Tests 11 passed (11)
```
Before the review: `pnpm test:int` 28 files / 250 tests (133.87 s); incremental tests 9.
Timing probe (temporary test, removed), 10 000-message INBOX, no-op pass (single-phase version):
```
qresync no-op pass over 10k: 90 ms {"qresync":6,"condstore":0,"full":0}
full no-op pass over 10k: 457 ms {"qresync":0,"condstore":0,"full":6}
```

## Deliberate breaks (what was broken → failing output → restored → passing output)
Each break was run with `/tmp/claude-0/brk.sh` (replace a fragment, run the test file, restore, run again); restored runs
all `Tests 9 passed (9)` before the review, `Tests 11 passed (11)` after.
1. I1 new mail skipped → all three "new mail …" tests and the move tests fail (6 ×); after the review rerun as I1' →
   `× a message moved …`.
2. I2 VANISHED ignored (QRESYNC) → `× new mail …` (qresync) — `expected { folders: 6, … } to match object { …
   expunged … }` and `× a message moved …` — `[ 'x@…', 'y@…' ] to deeply equal [ 'y@…' ]`; proves the QRESYNC path was
   really used.
3. I3 CONDSTORE flag fetch skipped → `expected 0 to be greater than or equal to 2` (qresync + condstore).
4. I7 full-diff flag windows skipped → same assertion (full).
5. I4 failed SEARCH treated as "no messages" → `× a failing UID SEARCH …` — `expected 0 to be greater than or equal to
   1` (the folder no longer fails; it would have deleted everything).
6. I5 folder advanced before its steps → `× a failing UID SEARCH …` (state moved) and `× a crash after new mail was
   stored …` — `expected 3 to be 4` (**lost mail**); after the review rerun as I5' (advance in phase A) → the SEARCH test
   fails again.
7. I6 UIDVALIDITY not checked → `× a UIDVALIDITY change resets …` — `expected +0 to be 1`.
8. R1 (review) VANISHED filtered below the stored UIDNEXT → `× QRESYNC: mail stored by a crashed pass and then expunged
   …` — `expected { …(3) } to deeply equal { …(2) }`.
9. R2 (review) HIGHESTMODSEQ regression ignored → `× a HIGHESTMODSEQ below the stored one …` — `expected 0 to be greater
   than or equal to 1`.
10. R3 (review) expunge right after each folder's new mail (one phase) → `× a message moved …` in all three modes.

## NOT RUN (item — reason)
- A server without CONDSTORE/QRESYNC for real — modelled by connecting without `ENABLE QRESYNC` and hiding the
  capabilities (Dovecot always offers them).
- The reused-open-mailbox case of the `mailbox.qresync` check (review finding 4) — no deliberate break: each pass opens
  every folder fresh on its own connection, so the guard cannot be triggered by a test without rewriting imapflow state.
- 70 000-message folder pass — not measured; full mode costs 14 FETCH windows per pass (note for TASK-012-2's polling).

## Docs updated
`docs/technical/sync-engine.md`, spec.

## Open questions / risks
- Full-diff mode on very large folders on every poll: TASK-012-2 should poll such folders less often.

## Follow-up: the 70 000-message purge timeout (coordinator, from stream A2)
After merging `origin/dev` (TASK-018-2, TASK-016) the full `pnpm test:int` failed once:
```
× purging a folder of 70 000 messages works … 39249ms
error: canceling statement due to statement timeout   ❯ threadsOfFolders apps/worker/src/threads/assign.ts:350
Test Files 1 failed | 28 passed (29) · Tests 1 failed | 260 passed (261)
```
Run alone on the old code it then failed again (`37947ms`). Probe (EXPLAIN ANALYZE, temporary test, removed): the
threads join took 99 ms on fresh statistics, but the orphan delete of 70 000 messages took **4.3 s idle** —
`Trigger for constraint message_locations… time=896 calls=70000`, bodies 764, attachments 831, the two draft links
813 and 783. Fix: `detachFolders` takes the threads from its first read (no second join) and deletes orphans only among
the affected messages, in chunks of 5000. The test now runs the purge under `set local statement_timeout = '3s'`:
```
✓ purging a folder of 70 000 messages works … 13164ms   (setup inserts included)
break: ORPHAN_CHUNK = 1 000 000 → × purging a folder of 70 000 messages works … (statement timeout) → restored → Tests 12 passed (12)
```

## Review round 1 (fresh-context subagent, high tier, with Dovecot probes)
1. **blocker** — in QRESYNC mode, mail stored by a pass that crashed before advancing and then expunged stayed in the
   cache forever (VANISHED filtered below the stored UIDNEXT; probe: cache `{k1,k2,k3}` vs server `{k1,k3}`).
   **Fixed:** every VANISHED UID is applied; test + break R1.
2. **should-fix** — a HIGHESTMODSEQ going backwards (index rebuild) hid every change ("never backwards"). **Fixed:** that
   pass runs a full diff and stores the server's value (`exactModseq`); test + break R2.
3. **should-fix** — a move out of INBOX deleted and re-created the message row (body, draft links, client state lost).
   **Fixed:** two phases; the move test now asserts the same ids; break R3.
4. **should-fix (latent)** — VANISHED trusted without imapflow's `mailbox.qresync` (reused open mailbox, NOMODSEQ).
   **Fixed:** checked; no break possible (see NOT RUN).
5. nits — the test modes did not model a server without QRESYNC (ENABLE already sent): **fixed** (`connectMailbox(…, {
   qresync: false })`); test gaps (VANISHED range, flag removal, crash-then-expunge, modseq reset, ids across a move):
   **added**; modseq-only changes not written: **accepted** (not visible); stored modseq "0": **accepted** (full fetch,
   correct); full mode on 70k folders: **noted** for TASK-012-2.
Checked without findings: the flag SQL, `removeLocations` locking and orphan candidates, concurrency with the initial
pass (UIDVALIDITY re-check, `FolderChangedError`), UID boundaries, failure handling, logs.

## Suggested commit message
`feat: incremental folder sync with QRESYNC, CONDSTORE and full-diff fallback (TASK-012-1)`
