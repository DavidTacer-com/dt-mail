# TASK-018b — Send and undo in the composer (web)
Depends on: TASK-018 UI (composer, PR #60), TASK-019-1 (send requests, PR #57), TASK-019-2 (worker sends, PR #58)
Read first: docs/technical/api.md §Send; docs/technical/web.md §Composer; ADR-013, ADR-022

## Goal
"Pošlji" sends the draft through the api with an undo window; the user sees a countdown with "Razveljavi", then
whether the message went out; a refused or failed send says why and the draft stays editable.

## Scope
### 1. Send from the composer
- Button "Pošlji" and Ctrl/Cmd+Enter. Before the request: at least one recipient, no invalid chip, uploads finished, the
  latest fields saved (`PUT`), autosave stopped. `POST /drafts/:id/send { undoSeconds: 10 }` with an `Idempotency-Key`
  kept per draft version (a retry after a lost answer is replayed, not a second send). Scheduled → the window closes.
- Refused → the window stays, autosave resumes, the reason is an alert in place of the save status: 429 with the wait
  from `Retry-After`, 400 `to` required / too many / other, 409 `sending` / `sent`, 404, network or 5xx.
### 2. Undo
- Countdown toast "Sporočilo bo poslano." + "Razveljavi N" (accessible name "Razveljavi pošiljanje", `z`), ending
  750 ms before the window measured from the answer's arrival. Default 10 s (`UNDO_SECONDS`; a user setting later).
- Undo = `DELETE /outbox/:id` → the draft reopens (under its conversation for an inline reply). 409 `expired` /
  `sending` → "Prepozno za razveljavitev …"; a network failure offers undo again while time is left.
### 3. Outcome
- After the window `GET /outbox/:id` is polled (1.5 s → 5 s after 20 s with a "takes longer" note → 15 s after 2 min,
  stop after 15 min). Sent → "Sporočilo je poslano.", lists and counts refetched. Failed → a toast that stays, with the
  reason from `errorCode` and "Odpri osnutek".
- A draft frozen by a send elsewhere: saves get 409 `sending`/`sent` → "locked" status, nothing more is saved.

## Decisions already made (do not re-decide)
Endpoints and states: api.md §Send (stream A). Default undo delay 10 s (coordinator). Toast model from TASK-015.

## Tests
- Unit (`send.test.ts`): error mapping, Retry-After parsing, wait units, poll delays, failure codes, fake api freeze /
  undo / sent / required.
- E2E (`send.spec.ts`, both projects): countdown + sent; undo reopens and edits; too late; failed + "Odpri osnutek"; rate
  limited then sends; required / invalid recipients; Ctrl+Enter + replayed lost answer; locked draft; inline reply undo.

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client`, `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Acceptance criteria
All checks green locally and in CI; screenshots desktop + mobile, light + dark (undo, failed, rate limited); review round
recorded in the feedback.
