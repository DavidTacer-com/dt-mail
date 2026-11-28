# TASK-012d feedback — folder purge within the statement budget
Status: DONE (Built). Spec: `TASK-012d-purge-statement-budget.md`.

## Models used (part — tier — subagent yes/no)
- Investigation (EXPLAIN ANALYZE), code, tests, docs — high — no (lead, stream B).
- Fresh-context review — high — yes; see "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Recorded on the PR. No deploy (ADR-019).

## What I found (EXPLAIN ANALYZE, `auto_explain` with analyze, buffers, triggers, nested statements, inside the test's transaction)
Every statement of the 70 000-message purge on origin/dev, idle (statements over 20 ms):
| Statement | ms | Where the time goes |
|---|---|---|
| `refreshThreads` UPDATE (70 threads, 0 rows left) | 400 | **399 ms JIT** (Generation 2.6, Inlining 52, Optimization 195, Emission 149 ms): estimated cost 1 044 204 (`Seq Scan on messages rows=70000`, actual 0) > `jit_above_cost` 100 000 and the inline/optimize thresholds 500 000 |
| `delete from folders` | 706–793 | plan 0.05 ms; the cascade of 70 000 `message_locations` and a `pending_flag_ops` key check per row |
| orphan `delete from messages`, 14 × 5000 | 290–460 each | six foreign-key checks per row (locations, bodies, attachments, two draft links, pending moves; ~55 ms each per 5000) |
| `select distinct` affected messages | 213–260 | one 70 000-row join |
| `delete from threads` | 15–350 | plan 6 ms; varies run to run (the `messages.thread_id` set-null trigger) |

JIT is pure CPU and scales with load; whether it kicks in depends on the table statistics at that moment (in one run under
load the old UPDATE took 8.8 ms without JIT — autoanalyze had not seen the 70 000 rows yet). That is the flake: a 0.4 s
compile on an idle machine, several seconds on a loaded CI runner, against the test's 3 s budget.

## What I implemented
- `packages/db/src/mail-state.ts` `refreshThreads`: emptied threads are deleted first; the aggregate UPDATE runs only for
  threads that still have messages (none in a full purge), 500 per statement (`THREAD_CHUNK`), with `jit` off for those
  statements via `set_config('jit', 'off', true)` and the caller's value restored after. Same return value.
- `refreshThreads` also deletes emptied threads 500 per statement; `refreshDerivedFlags` recomputes 5000 messages per
  statement (`FLAG_CHUNK`) (review round 1).
- `apps/worker/src/envelopes/store.ts` `detachFolders`: the folders' locations are deleted in statements of 5000
  messages (`LOCATION_CHUNK`, via the `message_locations_message` index) before the folder rows (whatever is left goes
  with the folder or the final delete, as before); orphan delete chunk 5000 → 2000 (`ORPHAN_CHUNK`).
- No timeout changed, no index added (the existing `message_locations_message` and `messages_thread` indexes are used).

## Files changed (path — why)
- `packages/db/src/mail-state.ts`, `apps/worker/src/envelopes/store.ts` — the fix.
- `apps/worker/src/threads/assign.int.test.ts` — new partial-purge test.
- Docs: `sync-engine.md` (removal of many locations), spec, this file.

## Deviations from the task (and why)
- The old code did not fail locally in 10 runs under load (5 with parallel integration suites, 5 also with four CPU busy
  loops on 4 cores): the flake needs the JIT plan (statistics state) and a slow runner at once. The proof is therefore the
  per-statement timings and the removed JIT, plus 10 green runs after the fix.

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm vitest run --config vitest.int.config.ts apps/worker/src/threads/assign.int.test.ts` — 13 passed.

## Test results (real outputs, counts)
- Longest statements of the purge, same heavy load (4 CPU busy loops + parallel integration suites), one run each:
  ```
  == base (origin/dev)          statements: 21, total ms: 6313
  793.016 delete from "folders" where "id" in ($1)
  457.592 delete from "messages" …
  == fix                        statements: 55, total ms: 6258
  299.313 delete from threads t …
  260.507 select distinct "message_locations"."message_ …
  194.318 delete from "messages" …
  ```
  Idle, fix: location chunks 58–83 ms, orphan chunks (2000) ~160–200 ms, no `refreshThreads` UPDATE in a full purge,
  no JIT plan in the purge.
- Load runs (5 consecutive each, `Tests 1 passed | … skipped`):
  - parallel `envelopes/sync.int.test.ts` + `incremental.int.test.ts` in a loop: base 5/5, fix 5/5;
  - the same plus 4 CPU busy loops: base 5/5, fix 5/5.
- After review round 1 (final code): 5 more consecutive runs with the parallel suites: 5/5 `Tests 1 passed | 12 skipped (13)`.
- Full checks (final code): lint, typecheck, `pnpm test` 385 passed, build, api:check, `pnpm test:int` 328 passed.

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. `jit` not restored in `refreshThreads` → `× purging a folder some messages also live elsewhere … AssertionError:
   expected 'off' to be 'on'` → restored → 13 passed.
3. Only the first update chunk run → `× purging a folder some messages also live elsewhere … AssertionError: expected
   [ …(500) ] to have a length of 600 but got 500` → restored → 13 passed.
2. The UPDATE also over the emptied threads (old order) → still passes: it then matches no rows; the difference is only
   the plan and its JIT, measured above, not observable functionally.

## Review round 1 (fresh-context subagent, high tier) — no bugs
1. Risk — the emptied-thread DELETE was one statement (two key actions per thread; a purge of single-message threads
   deletes as many threads as messages). Fixed: 500 per statement.
2. Risk — `refreshDerivedFlags` was one statement for every message that keeps another location. Fixed: 5000 per
   statement (`FLAG_CHUNK`).
3. Nit — the test checked one refreshed thread only. Fixed: all 600 by a grouped count; deliberate break 3. It cannot
   observe that JIT was off (the effect is the plan only); covered by the EXPLAIN measurements.
4. Nit — `current_setting` and `set_config` in one SELECT relied on evaluation order. Fixed: two statements.
5. Nit — the docs' timing claim and the 2000 orphan chunk: the docs now state the measured numbers.

## NOT RUN (item — reason)
- A reproduction of the original failure — not reproducible locally (above).

## Docs updated
`docs/technical/sync-engine.md`, this file, the spec.

## Open questions / risks
- Other large statements of the sync could hit the JIT the same way when statistics are stale; `jit` off for the app's
  connections (pool option) would cover them all — a broader decision, not taken here.

## Suggested commit message
`fix(sync): keep a large folder purge well under the statement budget (TASK-012d)`
