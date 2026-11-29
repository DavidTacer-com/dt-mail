# TASK-018c feedback
Status: BUILT — a send is shown as sent only once the api accepted it; failures on the way are retried with the same
Idempotency-Key; a final failure keeps the window, its content and offers "Poskusi znova" (web only).

## Models used (part — tier — subagent yes/no)
- Investigation, spec, implementation, tests, docs — high — no (stream C13 lead).

## Pipeline (CI duration, deploy duration, runs triggered)
One PR run (see the PR). Nothing deploys from `dev`.

## What I implemented
- `_lib/send.ts`: `isTransient`, `retryDelay`, `withRetries`, `SEND_RETRY_BUDGET_MS` (150 s); `useSendDraft` retries
  with the same key; `sendErrorOf` locks only on 409 `conflict` `sending`/`sent`.
- `Composer.tsx`: waits for and retries a failed autosave before sending; "Pošiljanje …" + retry status line; on a final
  failure the window stays with its content, the reason shows inline and a sticky error toast offers "Poskusi znova".
- `use-draft.ts`: 409 `idempotency_in_progress` retried like a network failure, not a conflict; `retrying()`.
- i18n: `send.retry`, `send.retrying` (sl, en).

## Root cause (confirmed by reproduction)
Before the fix, in e2e against the mocked api: a send answered 409 `idempotency_in_progress` showed "To sporočilo se že
pošilja.", locked the draft and allowed the window to close; no outbox row existed. That 409 is what the api returns
for a retry with the same key after a request was cut off inside the api (deploy): the key stays `in_progress` for the
120 s lease. Network/502/503/500 showed only an inline error (no false success, but no retry either). Deliberate
break D3 below restores the old mapping and the in-progress tests fail with exactly that message.

## Files changed (path — why)
- `apps/web/app/_lib/send.ts`, `_lib/use-draft.ts`, `_components/Composer.tsx` — the fix.
- `apps/web/app/_lib/send.test.ts` — unit tests.
- `apps/web/e2e/send-reliability.spec.ts` (new), `e2e/mock-api.ts` (`sendFailures`, `holdDraftWrites`),
  `e2e/send.spec.ts` (two lost-answer tests now expect the automatic retry; same assertions on key and outbox rows).
- `apps/api/src/drafts/outbox.int.test.ts` — race and same-key integration tests (no api code change).
- `apps/web/e2e-stack/beta.spec.ts` — 503 once on send, Mailpit gets one message.
- `packages/i18n/src/{sl,en}.json`; docs: spec, this file, ADR-051, `docs/technical/web.md` §Send and undo.

## Deviations from the task (and why)
1. No optimistic close: the window stays (busy, "Pošiljanje …") until the api accepted. Restoring a closed window would
   race autosave and inline replies; staying open guarantees the text and attachments are never lost (ADR-051).
2. No migration and no api change: the api was correct; the fix is in how the web reads and retries its answers.

## New dependencies
None.

## How to verify (command — expected result)
- `pnpm test` — `send.test.ts` passes. `pnpm test:int` — `outbox.int.test.ts` passes.
- `pnpm build && pnpm --filter @dt-mail/web test:e2e` — `send-reliability.spec.ts`, `send.spec.ts` pass.
- `STACK_E2E_RESET=1 infra/local/stack-e2e.sh` — 11 passed, incl. the TASK-018c flow.

## Test results (real outputs, counts)
Final local run on 2026-11-29 (before the PR): `pnpm lint` clean; `pnpm typecheck` clean; `pnpm test` `Tests 733 passed
(733)`; `pnpm build` Done; `pnpm api:check` current; `pnpm test:int` `Test Files 53 passed (53)`, `Tests 459 passed (459)`;
`pnpm --filter @dt-mail/web test:e2e` `399 passed`, `167 skipped` (6.5 m). Stack E2E (`infra/local/stack-e2e.sh`)
`11 passed` (2.2 m), incl. "a 503 on the send … Mailpit gets one message (TASK-018c)". Focused: `send-reliability.spec.ts`
22 passed; `send.spec.ts` 25 passed; `outbox.int.test.ts` 9 passed; `send.test.ts` 14 passed.

## Deliberate breaks (what was broken → failing output → restored → passing output)
Each restored afterwards (files compared with the saved copies: identical); desktop project.
| # | Break | Failing output |
|---|---|---|
| D1 | `withRetries` throws at once (no retries) | `send-reliability.spec.ts`: `8 failed`, `3 passed` |
| D2 | a new Idempotency-Key per retry | `send-reliability` + `send.spec`: `10 failed`, `14 passed` (same-key assertions) |
| D3 | old mapping: every 409 = "sending", in-progress not transient | unit `3 failed`; e2e `2 failed` (409 in-progress tests: "To sporočilo se že pošilja." shown) |
| D4 | send does not retry a save that failed on the way | `1 failed` — "send while an autosave fails on the way …" |
After restore: `send-reliability.spec.ts` 22 passed (both projects), `send.spec.ts` 25 passed.

## NOT RUN
- Real deploy of the api while sending: simulated (in-progress key row, 503 after the api scheduled it, held row locks).
- Screen reader run: not available in the cloud session; roles asserted in e2e.

## Docs updated
`docs/03-DECISIONS.md` ADR-051, `docs/technical/web.md` §Send and undo, spec, this file.

## Open questions / risks
- During an outage the window is busy for up to 150 s before it gives up. A shorter in-progress lease, or releasing
  keys on api shutdown, would shorten that; left for a separate api task.
