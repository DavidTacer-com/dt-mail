# TASK-018b feedback
Status: BUILT — send with an undo window, outcome tracking, send limits and frozen drafts in the composer (web only).

## Models used (part — tier — subagent yes/no)
- Spec, implementation, tests, docs — high — no (stream C lead).
- Code review round 1 — high — yes (fresh context, read-only, diff only).
- Design review rounds 1–2 — high — yes (a new reviewer each round, screenshots + DESIGN.md only).

## Pipeline (CI duration, deploy duration, runs triggered)
One PR run (see the PR). Nothing deploys from `dev`.

## What I implemented
- `MailApi.sendDraft` / `outbox` / `cancelSend` (live, fake, e2e mock); `ApiError.retryAfter` from `Retry-After`;
  `conflictIssue()` for 409 `details`.
- `_lib/send.ts`: `useSendDraft` (send with `UNDO_SECONDS = 10`, countdown toast, undo → `DELETE /outbox/:id` → draft
  reopens), `useSends` store, error mapping, wait units, poll delays, failure codes.
- `SendTracker.tsx`: polls `GET /outbox/:id` after the window and reports sent / failed ("Odpri osnutek") once.
- Composer: "Pošlji" and Ctrl/Cmd+Enter with recipient checks, upload wait, save, idempotent send, refusal reasons
  (rate limit with the wait, required, too many, sending/sent, gone, network), form inert while sending.
- `useDraftSave`: `locked` status on 409 `sending`/`sent`, `stop`/`resume`/`lock`/`version`.
- Toasts: deadline countdown, sticky, second action, bold title, error variant in a `role="alert"` region, a queue that
  keeps a countdown or a failure on screen.
- RichEditor: Mod-Enter no longer inserts a line break (it sends).
- Fake API: errors thrown by the fixtures now reject the call (they escaped the timer before).

## Files changed (path — why)
- `apps/web/app/_lib/send.ts`, `_components/SendTracker.tsx` — new: send, undo, tracking.
- `apps/web/app/_components/Composer.tsx`, `_lib/use-draft.ts`, `_components/RichEditor.tsx` — send from the composer.
- `apps/web/app/_components/Toaster.tsx`, `_lib/toast.ts`, `_components/MailShell.tsx` — toasts, tracker mounted.
- `apps/web/app/_lib/api/{types,live,fake,fixtures}.ts` — contract, outbox in the fixture store.
- `apps/web/e2e/send.spec.ts` (new), `mock-api.ts`, `compose.spec.ts` (old "not available" test removed),
  `threads.spec.ts` (error toast now in the alert region), `screenshots.spec.ts`.
- `apps/web/app/_lib/send.test.ts` — unit tests. `packages/i18n/src/{sl,en}.json` — strings (`compose.sendLater` removed).
- `docs/technical/web.md` §Send and undo, spec `TASK-018b-send-undo.md`, this file, `TASK-018b/*.png`.

## Deviations from the task (and why)
1. Undo window measured locally from the answer's arrival minus 750 ms, not from `sendAt` (a device clock can be wrong);
   the server's `Date` header only shortens it.
2. Tracking is per tab and in memory: a reload stops following a send (it still goes out; Sent shows it).
3. Default 10 s is a constant (`UNDO_SECONDS`); the user setting is for later as agreed.

## New dependencies (package@version — why)
None.

## How to verify (command — expected result)
- `pnpm test` — `apps/web/app/_lib/send.test.ts` passes.
- `pnpm build && pnpm test:e2e` — `send.spec.ts` passes on desktop and mobile.
- Fake UI: `NEXT_PUBLIC_DT_API=fake` build, write a message, Pošlji → countdown → "Sporočilo je poslano.".

## Test results (real outputs, counts)
Before review (2026-11-27 ~20:30 UTC): lint clean; typecheck clean; `pnpm vitest run apps/web` `Tests 48 passed (48)`;
e2e `116 passed`, `42 skipped` (2.0 m); `pnpm test:int` `Test Files 32 passed (32)`, `Tests 286 passed (286)`;
`api:check` "openapi.json and src/schema.ts are current".
After review fixes: see "Review round 1".

## Deliberate breaks (what was broken → failing output → restored → passing output)
Each restored afterwards; `send.spec.ts` passed again (`9 passed` / `13 passed` desktop).
| # | Break | Failing output |
|---|---|---|
| D1 | new Idempotency-Key on every send (no reuse per version) | `× Ctrl+Enter sends …; a lost answer is retried with the same key` — `Expected substring: "Sporočilo bo poslano."` (the retry got 409 sending) |
| D2 | undo does not call `DELETE /outbox/:id` | `× undo within the window cancels the send …`, `× undo too late says so …` — `2 failed` |
| D3 | toast queue off (`waits` always false) | `× a second send's countdown is not replaced …` — `Expected substring: "Sporočilo bo poslano." Received string: "Sporočilo je poslano."` |
| D4 | 409 on the send request neither locks nor resumes (review finding 1) | `× the send request itself finds the draft already sending …` — `toHaveText` "To sporočilo se pošilja ali je že poslano …" not shown |
A first attempt at D4 replaced `lock()` by `resume()`; the test still passed (autosave then locks via its own 409),
which is correct behaviour, so the break was redone as "neither".

## NOT RUN
- Real send against the local stack (Dovecot submission + Mailpit) from the browser: planned for the stack E2E (task 3
  of this stream). The api and worker sides are covered by TASK-019's integration tests (`pnpm test:int` green here).
- Screen reader run (VoiceOver/NVDA): not available in the cloud session; roles and names asserted in e2e.

## Docs updated
`docs/03-DECISIONS.md` ADR-032, `docs/technical/web.md` (§Send and undo, tests), this file, the spec.

## Open questions / risks
- A user setting for the undo delay (0–30 s) can replace `UNDO_SECONDS` later.
- Sends are not in `/sync` yet; another tab learns of a send only through 409s on its own saves.

## Review round 1
Code review (fresh context, high tier) — findings and outcome:
1. bug: 409 on the send request stopped autosave without locking → window could not close. Fixed: `save.lock()`;
   test "the send request itself finds the draft already sending …".
2. bug: an outcome toast replaced another send's countdown; a sticky failure could be overwritten. Fixed: toast queue
   (`waits`), unit test + e2e "a second send's countdown is not replaced …".
3. risk: replayed answer after the window showed a fresh 10 s countdown. Fixed: `remainingMs` from the `Date` header
   shortens the countdown; e2e "a replayed answer whose window is over shows no countdown".
4. risk: typing / discard during the send request. Fixed: form `inert` while sending, discard guarded; focus back to
   Pošlji on refusal.
5. risk: sticky "Preklic …" / "Pošiljanje …" left behind. Fixed: the undo and the tracker dismiss their own toasts.
6. nit a11y: failures now in a `role="alert"` region; an undone draft's window returns focus to `#main`.
7. test gaps: double click (one POST), the 409 path, overlap and replay are now tested.

Design review round 1 (independent): FAIL — error toast not distinguishable, mobile layout of the failed toast, copy,
countdown unit, 40 px targets, widths, number/unit wrap. All seven changes made: warning mark + left edge + bold
"Sporočilo ni bilo poslano." + `role="alert"`; stacked on mobile; copy outcome → reason → action; "Razveljavi (10 s)";
44 px controls below 768 px; toast spans the gutters on mobile; no-break spaces in waits.

Design review round 2 (new reviewer): FAIL on responsive 6, no Critical/High. Changes made: the left border removed
(it drew in the paper colour); only failures stack on a phone (the undo toast is one row); "čez 30 minut" joined with
a no-break space and the refusal gets its own row above "Pošlji" on a phone; the undo duration is read out once
(`hint`, "Razveljavite lahko še 9 sekund.") and the fixed window recorded as ADR-032; a circle alert icon instead of
the Junk triangle.

Design review round 3 (new reviewer): **PASS** (all scores 8; round 2 changes 1–5 done). Three Low notes left as they
are: the mobile refusal text sits 4 px right of "Pošlji"; the mobile failure's action row is right-aligned; the desktop
failure toast (max 560 px) crosses the list/reading divider (a floating layer, accepted). Follow-up: the undo-delay
user setting (ADR-032).

## Results after review fixes and the merge of `dev` (TASK-013-1)
`pnpm lint` clean; `pnpm typecheck` clean; `pnpm test` `Tests 381 passed (381)`; `pnpm build` Done; `pnpm api:check`
"openapi.json and src/schema.ts are current"; `pnpm test:e2e` `124 passed`, `46 skipped` (2.2 m); screenshots `4 passed`;
`pnpm test:int` `Test Files 34 passed (34)`, `Tests 303 passed (303)`.
