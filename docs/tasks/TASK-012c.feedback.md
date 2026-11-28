# TASK-012c feedback — own APPENDs show up within seconds
Status: DONE (Built; live on prod with the next release). Spec: `TASK-012c-own-appends.md`.

## Models used (part — tier — subagent yes/no)
- Investigation, code, tests, docs — high — no (lead, stream B).
- Fresh-context review — high — yes (one subagent, read-only, ran the unit and integration tests); findings in
  "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Recorded on the PR. No deploy (ADR-019).

## What I implemented
- `apps/worker/src/jobs/targets.ts` (new): `recordWriteTargets(client)` wraps the job's imapflow client and records the
  folders of successful `append`, `messageMove`, `messageCopy`, `messageDelete` (selected folder) and the folders a
  `mailboxCreate` really created.
- `apps/worker/src/jobs/runner.ts`: every job's client is wrapped; after the job (any outcome), connection closed, still
  inside `withMailbox`, `scope.syncWrites(mailboxId, paths, created)` runs.
- `apps/worker/src/runner/own-writes.ts` (new): `syncOwnWrites` — discovery when a target is not known locally; the
  initial pass of a target the job created; one incremental pass with new mail of every folder and changes of the
  targets only. Targets new to the cache but not created by us, or still in their initial pass, are left to the cycle
  (woken). `syncOwnWritesSafely` logs codes and never throws.
- `apps/worker/src/runner/sync-runner.ts`: `SyncRunner.syncWrites` (only for owned mailboxes; restarts the discovery
  timer when it discovered; wakes the cycle for deferred targets or resets).
- `apps/worker/src/envelopes/sync.ts`: `folderIds` option of `syncEnvelopes`; `incremental.ts`: `changesIn` option of
  `syncMailboxIncremental` (phase B only for those folders, phase A for all).
- `infra/local/dovecot/dt-mail.conf`: users of `nodrafts.dt-mail.test` get no auto-created Drafts (userdb field with a
  `regexp` expansion; every other user unchanged).

## APPEND into a missing role folder (asked in the task)
`findDraftsFolder` and `sentFolder` create the folder with a plain `CREATE Drafts` / `CREATE Sent` and SUBSCRIBE, never
with `USE (\Drafts)`. Reasons: imapflow 2.12's `mailboxCreate` takes only a path; the local Dovecot 2.4.2 does not
advertise CREATE-SPECIAL-USE (checked: CAPABILITY after login), so the special-use path could not be tested against the
IMAP container (DEVELOPMENT-RULES §17). The role then comes from the next LIST: a server that configures special-use per
name returns `\Drafts` (Dovecot `special_use = \Drafts`, proven in the test: role `drafts`); others are matched by name
by imapflow (`special_use_source = name`), which is what happened on prod (the draft did land in the Drafts view).
Documented in `sync-engine.md` §Own writes; CREATE-SPECIAL-USE is an open item once a test server offers it.

## Files changed (path — why)
- `apps/worker/src/jobs/{targets.ts,targets.test.ts}` (new), `jobs/runner.ts`.
- `apps/worker/src/runner/{own-writes.ts,own-writes.int.test.ts}` (new), `runner/sync-runner.ts`.
- `apps/worker/src/envelopes/{sync.ts,incremental.ts}` — folder options.
- `infra/local/dovecot/dt-mail.conf` — the no-Drafts test domain.
- Docs: this file, spec, `sync-engine.md` (§Own writes, drafts folder note, tests), `local-environment.md` (test domain).

## Deviations from the task (and why)
1. Initial pass in the follow-up only for a folder the job created (review finding 2): a large folder the cache had
   not seen yet would otherwise run a full initial pass on the single job runner. Such a target wakes the cycle instead.
2. The incremental pass reads new mail of every folder, not only of the targets (review finding 1, see below).
3. Removals (`messageDelete`) are recorded as well (review finding 3): a sent or deleted draft's copy leaves the
   Drafts view as fast as a new one arrives. Not separately tested end to end (the recorder is unit-tested).
4. The test reaches the api through its own test harness loaded at run time (computed import path): the worker does not
   depend on the api package, and `tsc` of the worker must not compile the api's decorators.

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm env:up` (restart `imap` if it was running: `docker compose restart imap`, the config changed).
- `pnpm vitest run --config vitest.int.config.ts apps/worker/src/runner/own-writes.int.test.ts` — 4 passed; prints the
  measured latencies.
- `pnpm vitest run apps/worker/src/jobs/targets.test.ts` — 3 passed.

## Test results (real outputs, counts)
- Integration, two consecutive runs after review round 1:
  ```
  draft visible in view=drafts 544 ms after the job was queued (folder created by the APPEND)
  second version synced 212 ms after it was queued
  Sent copy visible in view=sent 322 ms after the job was queued
        Tests  4 passed (4)
  draft visible in view=drafts 224 ms after the job was queued (folder created by the APPEND)
  second version synced 412 ms after it was queued
  Sent copy visible in view=sent 320 ms after the job was queued
        Tests  4 passed (4)
  ```
  (Before review round 1, three runs: 228/230/339 ms draft, 213/312/514 ms second version, 333/330/325 ms Sent.)
- Prod before the fix: ~6 minutes (07:40:10 → 07:46:18, discovery interval).
- Full checks: see the PR (lint, typecheck, test, build, api:check, test:int).

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. Follow-up call removed from `runner.ts` →
   `× draft.append into a mailbox without Drafts … 6412ms`, `× outbox.send: the Sent copy … 6246ms`,
   `Error: timed out after 6000 ms waiting for the draft in view=drafts` → restored → 3/3 passed.
2. Discovery of an unknown target skipped in `own-writes.ts` → `× draft.append into a mailbox without Drafts … 6394ms`
   (timed out) → restored → passed.
3. Phase A limited to the target folders (the reviewed bug) → `× a message another client moved out of the target
   meanwhile keeps its row … 582ms` (`- Expected + Received`) → restored → 4/4 passed.
- Control test (always on): with the code before the fix the draft is not in `view=drafts` 6 s after its job finished.

## Review round 1 (fresh-context subagent, high tier)
1. Bug — a filtered incremental pass ran phase B on the targets without phase A of the other folders: a message moved
   out of a target by another client lost its last location and was deleted and re-created. Fixed (`changesIn`: phase
   A for all folders); regression test + deliberate break 3.
2. Risk — an unbounded initial pass of a large, newly discovered folder on the job runner. Fixed (created folders only;
   others wake the cycle).
3. Nit — removals not followed up. Fixed (`messageDelete` recorded).
4. Nit — without MOVE, imapflow's `messageMove` calls the patched `messageCopy` with a normalised path. Commented; does
   not happen (moves.ts copies itself without MOVE).
5. Test gaps — the second version now asserts the stored subject is v2; the log check also looks for the recipient and
   the subject. No end-to-end test of `writeback.moves` here (its target is a known folder, same path as the Sent test;
   the recorder is unit-tested).
6. Nit — follow-up after a lost claim: harmless (own lease checked). No change.

## NOT RUN (item — reason)
- Against a server with CREATE-SPECIAL-USE — none available locally.
- Against prod — never (rules); the Owner sees it after the next release.

## Docs updated
`docs/technical/sync-engine.md`, `docs/technical/local-environment.md`, this file, the spec.

## Open questions / risks
- On a server without CONDSTORE each job's follow-up does a full flag diff of its target (as every cycle does); draft
  autosaves come at most every ~10 s per draft.
- Bodies of the new message follow the normal cycle or the lazy fetch (3 s after a client asks); the list shows the
  thread at once.

## Suggested commit message
`fix(worker): sync folders a mail job wrote into right after the job (TASK-012c)`
