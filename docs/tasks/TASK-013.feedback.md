# TASK-013-1 feedback (flags: read/unread, star; write-back, revert, undo)
Status: DONE (Built; reaches prod with the next release). Moves are TASK-013-2 (`TASK-013-2.feedback.md`).
Spec: `TASK-013-writeback.md` §1–§3.

## Models used (part — tier — subagent yes/no)
- Plan, code, tests, docs — high — no (lead, stream B).
- Final review — high — yes (fresh-context subagent with Dovecot probes); findings in "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Recorded on the PR. No deploy (ADR-019).

## What I implemented
- `POST /api/v1/threads/actions` and `POST /api/v1/messages/actions` (`markRead`, `markUnread`, `star`, `unstar`,
  `restore`; thread moves answer 400 `not_supported` until TASK-013-2). Gmail rules: unread and star act on the latest
  message of a thread, read and unstar on all. Any id outside the caller's mailboxes → 404 for the whole request.
- Local first (ADR-031): `applyLocalFlagChanges` in `@dt-mail/db` changes locations, derived message flags, thread
  aggregates and change records in one transaction and records each changed flag in `pending_flag_ops` (wanted value +
  previous). One debounced `writeback.flags` mail job per mailbox (stream A's `mail_jobs`).
- Undo: `undo: { token, expiresAt }` — `undo_snapshots` row, single use, 10 minutes, the caller's own folders only,
  skipped for a folder whose UIDVALIDITY changed.
- Worker `jobs/writeback.ts`: every pending flag of the mailbox as `UID STORE ±FLAGS`, at most 1000 UIDs per command,
  per folder isolated; a row is deleted only if unchanged since it was read. Given up → `revertPendingFlags` (previous
  values back, `folders.full_diff_requested_at`, next pass a full flag diff).
- The sync keeps pending flags: `applyFlagChanges` and the `storeEnvelopeBatch` upsert keep the local value.
- Mail-state helpers moved from the worker to `packages/db/src/mail-state.ts` (worker modules re-export them).
- Queue (`jobs/queue.ts`): a job that would go back to `queued` while a queued twin with the same dedupe key exists ends
  `done` / `superseded` (retry, defer, lease expiry); the lease-expiry revert runs after the claim transaction.

## Files changed (path — why)
- `packages/db/src/{mail-state,index,schema}.ts`, `migrations/0018_flag_writeback.ts`, `migrations/index.ts`.
- `apps/api/src/mail/{actions.dto,actions.service,threads.controller,messages.controller,mail.queries,mail.module}.ts`,
  `actions.int.test.ts`; generated client.
- `apps/worker/src/jobs/{writeback,queue,runner}.ts`, `writeback.int.test.ts`; `envelopes/{store,incremental}.ts`;
  `threads/assign.ts`, `folders/store.ts`, `changes.ts` (re-exports).
- Docs: ADR-031, `api.md` §Thread and message actions, `database.md` §0018, `sync-engine.md` §Write-back, spec, this
  file.

## Deviations from the task (and why)
1. ADR number 031 (stream C merged ADR-030, TipTap, while this branch was open).
2. Review finding 5 (lock order) was fixed on the worker side only: the lease-expiry revert left the claim transaction.
   The api still enqueues after the local change — with that revert gone from the claim lock no worker path holds a
   `mail_jobs` row or the claim lock while waiting for a thread lock, and enqueueing first would have queued jobs for
   actions that change nothing (or, with a pre-check, could miss a job for a row a concurrent change made pending).

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check` — green.
- `pnpm env:up && pnpm env:seed && pnpm test:int` — green; `apps/worker/src/jobs/writeback.int.test.ts` (9, Dovecot),
  `apps/api/src/mail/actions.int.test.ts` (8).

## Test results (real outputs, counts)
Final, after review round 1 and merging `origin/dev` (TASK-018 UI):
```
pnpm lint / typecheck / build → exit 0
pnpm test            → Test Files 43 passed (43) · Tests 373 passed (373)
pnpm api:check       → openapi.json and src/schema.ts are current
pnpm test:int        → Test Files 34 passed (34) · Tests 303 passed (303) · Start at 20:16:08 · Duration 194.63s
writeback.int.test   → Tests 9 passed (9)   (jobs/ folder: 27 passed)
actions.int.test     → Tests 8 passed (8)
```

## Deliberate breaks (what was broken → failing output → restored → passing output)
Each applied alone, the named test run, the file restored (script in the session scratchpad); after restoring, the
files pass (counts above). Message ids in the tests are synthetic letters.
| Break | Failing output |
|---|---|
| retry ignores a queued twin (`state: "queued"`) | `× a change queued while the job runs (dedupe twin) does not wedge the queue…` (unique violation) |
| missing folder drops its rows instead of reverting | `× changes in a folder that went missing are reverted…` — `expected { 'h': '\Seen' } to deeply equal { 'h': '' }` |
| first failing folder throws at once | `× a folder whose STORE fails does not hold back the other folders` — `expected [ INBOX, Work ] to deeply equal [ INBOX ]` |
| `advanceFolder` clears the request unconditionally | `× a full-diff request made while a pass runs is not cleared by that pass` — `expected null not to be null` |
| phase B ignores the request | `× a write-back given up after the last attempt … forces a full diff` — `expected +0 to be 1` |
| one STORE for all UIDs | `× more than 1000 changes in one folder go out as bounded STOREs` — `expected [ 1050 ] to deeply equal [ 1000, 50 ]` |
| undo ignores UIDVALIDITY | `× undo skips a folder whose UIDVALIDITY changed…` — `expected [ '--' ] to deeply equal [ 'S-' ]` |

## NOT RUN (item — reason)
- Against the real mail server — not allowed (manifest); Dovecot only.
- UI — stream C wires the endpoints.

## Docs updated
ADR-031; `api.md`, `database.md`, `sync-engine.md`; the spec.

## Open questions / risks
- The user is not told when a write-back is reverted (the change records update the UI); a toast is a stream C
  follow-up.
- A twin job starts with fresh attempts, so a server that keeps refusing is retried as long as the user keeps acting
  (accepted, ADR-031).

## Review round 1 (fresh-context subagent, high tier, with Dovecot probes)
1. **blocker** — a job going back to `queued` while a queued twin existed hit the partial unique index; the job stayed
   `running` and after its lease the recovery update failed inside the claim transaction for every mailbox (probe:
   all claims threw). **Fixed:** twin-aware state (`done` / `superseded`) in retry, defer and lease recovery; test +
   break.
2. **should-fix** — the revert read the pending rows before taking the thread lock and deleted all rows of the mailbox,
   so a change committed in between was lost. **Fixed:** thread lock first, `for update`, only the rows read deleted.
3. **should-fix** — rows of a missing / non-selectable / reset folder were dropped, leaving the local value standing.
   **Fixed:** reverted for that folder; test + break.
4. **should-fix** — one failing folder stopped the whole mailbox's write-back. **Fixed:** per-folder isolation, the job
   fails at the end; test + break.
5. **should-fix** — lock-order cycle between the claim lock (revert inside it) and the api's thread lock + enqueue.
   **Fixed:** the lease-expiry revert runs after the claim transaction (see Deviations 2).
6. **should-fix** — `highestmodseq = null` as the full-diff signal was undone by a concurrent pass's `greatest(...)`.
   **Fixed:** `folders.full_diff_requested_at` (migration 0018, unmerged), cleared only if unchanged since the pass
   read it; tests + 2 breaks.
7. **should-fix** — one STORE with every UID of a large action. **Fixed:** chunks of 1000 (numeric arrays); test +
   break.
8. nits — undo entries without UIDVALIDITY: **fixed** (stored and checked; test + break, plus a forged foreign-folder
   entry); fresh attempts for a twin: **accepted, documented**.
Checked without findings: tenant/user scoping of the endpoints, the exact-version delete, the pending guards in the
sync, change records last in each transaction.

## Suggested commit message
`feat: read/unread and star actions with IMAP write-back, revert and undo (TASK-013-1)`
