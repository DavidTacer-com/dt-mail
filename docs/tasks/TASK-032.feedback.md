# TASK-032 feedback
Status: BUILT — beta E2E against the real local stack (`pnpm test:e2e:stack`), run locally, not in CI.

## Models used (part — tier — subagent yes/no)
- Spec, implementation, runs, docs — high — no (stream C lead).
- Code review round 1 — high — yes (fresh context, read-only).

## Pipeline (CI duration, deploy duration, runs triggered)
One PR run (see the PR). The new suite does not run in CI (reason below); CI only type-checks and lints its files.

## What I implemented
- `infra/local/stack-e2e.sh` (`pnpm test:e2e:stack`): guarded reset of the local volumes, services, fixture mail,
  migrations, server profile, build, then the stack Playwright project.
- `apps/web/playwright.stack.config.ts`: built api (:3001), worker, standalone web (:3100), one-origin proxy (:3200).
- `apps/web/e2e-stack/proxy.mjs`: `/api/*` → api, the rest → web; Host kept; no dependency.
- `apps/web/e2e-stack/beta.spec.ts`: 6 flows — sign-in + seeded threads; HTML from a second IMAP client synced,
  sandboxed, remote image blocked, script inert; star and mark unread read back on Dovecot (and put back); archive →
  the message is in Archive and not in INBOX on Dovecot, undo by the server's token moves it back; reply →
  Mailpit with `In-Reply-To` + Sent copy (`\Seen`); undo send → nothing in Mailpit, the reopened draft sent again arrives.
- `apps/web` devDependency `@dt-mail/test-mail` (workspace) for the second IMAP client and Mailpit settings.

## Files changed (path — why)
- `infra/local/stack-e2e.sh`, `package.json` (`test:e2e:stack`) — the command.
- `apps/web/playwright.stack.config.ts`, `apps/web/e2e-stack/*`, `apps/web/package.json`, `apps/web/tsconfig.json`,
  `pnpm-lock.yaml` (workspace link only) — the suite.
- `docs/technical/local-environment.md` §Stack E2E, spec `TASK-032-beta-stack-e2e.md`, this file.

## Deviations from the task (and why)
1. Not in CI. The brief allowed CI "only if it fits the time budget". It would fit the 10-minute budget as a parallel
   job (≈ build 2–3 min + services + 80 s), but it needs the whole build and every service again next to the `e2e` job
   and depends on the worker's timing (lease ≤ 20 s, IDLE, job ticks), so a slow runner turns into red PRs that are not
   the PR's fault (§16.3). It runs before each release and after changes to sync, send or sign-in; the coordinator is
   asked to add it to the release checklist (HANDOFF is not edited by streams).
2. Archive was added after TASK-013-2 and TASK-015b merged (dev merged into this branch); other moves share its path.
3. "Arrives live" is "synced": the web app has no push before TASK-017, so the list shows a new message after a reload.
4. The run wipes the local volumes (with a guard): without it the fixture reseed changes UIDs under a cache from the
   previous run and the first flag action hit messages the sync was still replacing (found in the first runs:
   `writeback.flags` stored 0, `\Flagged` never reached Dovecot).

## New dependencies (package@version — why)
None from npm. `@dt-mail/test-mail@workspace:*` as a devDependency of `apps/web`.

## How to verify (command — expected result)
`STACK_E2E_RESET=1 pnpm test:e2e:stack` — `6 passed`. Without `STACK_E2E_RESET=1` and no terminal: exit 2 with
"set STACK_E2E_RESET=1 …"; with `DOCKER_HOST` set: exit 2 "refusing to run against a non-local Docker engine".

## Test results (real outputs, counts)
- With the archive flow (after merging dev with TASK-013-2 and TASK-015b), twice: `6 passed (1.4m)` and `6 passed
  (1.3m)`, exit 0, 92 s in all.
- Stack suite after review fixes (5 flows), twice in a row (`STACK_SKIP_BUILD=1`): run 1 `5 passed (1.3m)`, exit 0, 92 s in all;
  run 2 `5 passed (1.2m)`, exit 0, 85 s.
- Guards: `sh infra/local/stack-e2e.sh </dev/null` → "stack-e2e: set STACK_E2E_RESET=1 …", exit 2;
  `DOCKER_HOST=tcp://example:2375 STACK_E2E_RESET=1 …` → "refusing to run against a non-local Docker engine", exit 2.
- Repo checks after merging dev (TASK-013-2, TASK-015b): lint clean, typecheck clean, `pnpm test` `Tests 382 passed
  (382)`, `api:check` current, `pnpm test:e2e` `130 passed`, `46 skipped`, `pnpm test:int` `Tests 323 passed (323)`.
- Repo checks (before review fixes, same suite files otherwise): lint clean, typecheck clean, `pnpm test`
  `Tests 381 passed (381)`, build Done, `api:check` current, `pnpm test:e2e` `124 passed`, `46 skipped`,
  `pnpm test:int` `Tests 303 passed (303)`. After review fixes: lint and typecheck clean (only spec, proxy, script, config
  and docs changed).
- First runs before the reset (kept for the record): `star and mark unread …` failed — `Received array:
  ["$HasNoAttachment", "\\Seen"]` after 60 s (stale cache, deviation 4); later `["$HasNoAttachment", "\\Seen"]` vs
  `["\\Seen"]` (Dovecot keyword) → the helper compares system flags only.

## Deliberate breaks (what was broken → failing output → restored → passing output)
| # | Break | Failing output |
|---|---|---|
| D1 | `allow-scripts` added to the mail iframe sandbox (`MailFrame.tsx`) | `× a new HTML message …` — `Expected: "allow-same-origin allow-popups allow-popups-to-escape-sandbox" Received: "allow-same-origin allow-scripts …"` |
| D2 | undo does not call `DELETE /outbox/:id` (`send.ts`) | `× a send undone within the window …` — `Expected substring: "Pošiljanje je preklicano." Received string: "Preklic pošiljanja …"` |
| D3 | undo of a thread action does not call `restore` (`thread-actions.ts`) | `× archive moves the message …` — `Expected: 1 Received: 0` (the thread never came back) |
All restored; the full stack suite passed afterwards (above).

## NOT RUN
- Mobile project and other browsers: one Chromium desktop project (the mocked suite covers layouts).
- In CI (deviation 1).

## Docs updated
`docs/technical/local-environment.md` §Stack E2E, the spec, this file.

## Open questions / risks
- Add "`STACK_E2E_RESET=1 pnpm test:e2e:stack` green" to the release checklist (coordinator).
- Add a live-update flow once TASK-017 pushes changes.

## Review round 1
Code review (fresh context, high tier): nothing blocking. Findings and outcome:
1. risk: console filter hid failed api calls and a remote image fetch → api answers ≥ 500 and any request to the image
   host now fail the test.
2. risk: "arrives live" only proved the sync (reloads) → renamed and documented (no push before TASK-017).
3. risk: the undo test only proved an absence → the reopened draft is sent again and must arrive in Mailpit.
4. risk: a missing message read as "unread" → exact flags (`["\\Flagged"]`), null fails.
5. risk: Mailpit read once → polled.
6. risk: silent volume wipe, inherited `PG*`/`DT_TEST_*`, remote Docker → `STACK_E2E_RESET=1` or a y/N prompt, env
   unset, non-local engine refused.
7. risk: no release checklist item → asked of the coordinator (open question).
8. nit: port 3002 of the worker health server → documented.
9. nit: proxy error handling → upstream aborted on client close, cut connection instead of a truncated 200.
10. nit: wrong script path in a comment; `forbidOnly` → fixed.
11. nit: `dist` is used with `STACK_SKIP_BUILD=1` → documented.
