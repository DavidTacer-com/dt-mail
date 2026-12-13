# TASK-065 — Scheduled send
Depends on: TASK-019 (outbox, send worker), TASK-018b (send and undo), TASK-042c (app sends)
Read first: docs/00-MANIFEST.md, ADR-032, ADR-051, ADR-076, ADR-083, `apps/api/src/drafts/outbox.*`, `apps/worker/src/jobs/send.ts`

## Goal
The composer's Send button gets a menu "Načrtuj pošiljanje": presets (tomorrow morning, tomorrow afternoon, Monday
morning) and a custom date and time in the user's time zone. A scheduled message is listed in "Načrtovano" with its time;
from there: cancel (back to Drafts, editable), change time, send now. The worker sends it at its time with no client
open, across restarts, never twice; a failure surfaces like other send failures; removing the mailbox cancels it. Not in
the past, at most a year ahead. It never appears as sent before it goes out.

## Scope
- Migration 0053: `outbox.scheduled`, index for Načrtovano.
- API: `POST /drafts/:id/send { sendAt }`; `GET /outbox`; `PATCH /outbox/:id`; `POST /outbox/:id/send-now`; Osnutki,
  its count, conversations and draft badges leave out a scheduled draft; mailbox removal cancels; OpenAPI + client.
- Worker: Date = send time; scheduled sends due on a paused mailbox fail (`mailbox_paused`); a failure records a change.
- Web: arrow beside Pošlji, `ScheduleDialog`, `/mail/scheduled` (`ScheduledList`), sidebar entry, failure toast,
  sl/en strings.

## Decisions already made
ADR-083. No new runtime dependency. Expand-only migration.

## Tests
- Integration: `apps/api/src/drafts/scheduled.int.test.ts`, `apps/worker/src/jobs/scheduled-send.int.test.ts`.
- Unit: `_lib/schedule.test.ts`, `_lib/scheduled.test.ts`, `live-sync.test.ts`.
- E2E (desktop + mobile): `e2e/scheduled-send.spec.ts`.

## Acceptance criteria
- Schedule from the composer, see it in Načrtovano, change the time, send now, cancel (draft reopens).
- Boundaries: 60 s past, 365 days ahead, exactly one of undoSeconds/sendAt; another user cannot see or change it.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, `pnpm test:int`, e2e green; `ci-ok` green.
