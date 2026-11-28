# TASK-012d — Folder purge stays well under the statement budget
Depends on: TASK-012-1 (chunked orphan delete in `detachFolders`), TASK-011 (threads).
Read first: docs/technical/sync-engine.md (§Incremental sync, removal of many locations), TASK-012.feedback.md.

## Goal
The integration test "purging a folder of 70 000 messages" (`apps/worker/src/threads/assign.int.test.ts`, 3 s budget per
statement) failed twice under load, now in `refreshThreads` (an earlier fix chunked the orphan delete). Find the slow
statement with EXPLAIN ANALYZE and make the purge path chunked or indexed so every statement stays well under the budget
under load. Raising timeouts is not a fix.

## Scope
1. EXPLAIN ANALYZE of every statement of the 70 000-message purge.
2. Fix the slow statements in `detachFolders` (`apps/worker`) and `refreshThreads` (`@dt-mail/db`); behaviour unchanged.
3. Timings before/after; the test passes repeatedly while other integration suites run in parallel.

## Decisions already made (do not re-decide)
- No new dependency; no change of the database server's configuration; the test budget stays 3 s.

## Tests
- The existing 70 000-message purge test, 5 consecutive runs under load (parallel integration suites, also with CPU
  busy loops), before and after.
- New: a partial purge with more threads than one update chunk (emptied threads deleted, the rest refreshed, the
  caller's `jit` setting restored). Deliberate break: the restore removed.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, `apps/web`, `apps/api`, `infra/prod/**`.

## Acceptance criteria
- Longest statement of the purge clearly below the old one; no JIT compilation in the purge; all checks green.
