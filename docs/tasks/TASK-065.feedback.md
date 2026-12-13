# TASK-065 feedback — Scheduled send
Status: DONE (PR into `dev`, not merged)

## Models used (part — tier — subagent yes/no)
All parts (design, API, worker, web, tests, docs) — high — no subagents.

## Product decisions (Owner unavailable; Gmail-like defaults, ADR-083)
1. **One mechanism**: a scheduled send is an `outbox` row with a chosen `send_at` and `scheduled = true`; no second
   scheduler. Same freeze, job, worker, at-most-once submission, Sent copy and rate limits (counted when requested).
2. **Presets**: Jutri zjutraj 08:00, Jutri popoldne 13:00, V ponedeljek zjutraj 08:00 (hidden when Monday is tomorrow,
   it would repeat the first), plus "Datum in čas" (`datetime-local`). All in the browser's time zone, which the dialog
   names ("Časovni pas: Europe/Ljubljana"). No account time-zone setting exists; the browser's is the user's.
3. **Limits**: at most 365 days ahead; a time up to 60 s in the past is sent at once (slow device clock); older is refused.
   The dialog refuses a past time or more than a year ahead before calling the api.
4. **Where it shows**: only in Načrtovano while it waits — not in Osnutki, the Drafts count, the conversation or a thread's
   draft badge. The IMAP Drafts copy stays on the server (other clients see a draft, never a sent message). Cancel puts
   it back in Osnutki and reopens it in a composer. Načrtovano appears in the sidebar below Osnutki only while something
   is scheduled (or the page is open), with a count (red when one failed).
5. **Editing a scheduled message**: frozen like any send; to edit, the user cancels (it reopens) and schedules again
   (Gmail does the same: "Cancel send" puts it back in drafts).
6. **Send now** makes it due at once and the tab follows it like a normal send ("Pošiljanje …", then sent/failed).
7. **Failures**: shown like other send failures — Načrtovano keeps a failed scheduled send for 7 days (until the draft is
   sent again or deleted) with "Ni poslano · <reason>" and "Odpri osnutek"; a tab that saw it fail shows the sticky
   error toast "Načrtovano sporočilo ni bilo poslano." No Web Push for failures (not asked; in-app only).
8. **Paused mailbox** (refused password) at the scheduled time: the send fails at once with `mailbox_paused` ("Nabiralnik
   je zaustavljen … vnesite novo geslo") instead of leaving hours or days late after a later sign-in. An undo-window
   send keeps its old behaviour (waits).
9. **Mailbox removal** cancels its waiting sends in the same transaction (`mailbox_removed`).
10. **Date header** of a scheduled message = the time it went (`send_at`), not when it was scheduled.
11. **MCP** `send_draft` keeps the undo window; connected apps cannot schedule.

## What I implemented
- Migration `0053_scheduled_send` (reserved number): `outbox.scheduled`, index `outbox_user_scheduled`.
- API (`apps/api/src/drafts/outbox.*`, `drafts.controller.ts`): `POST /drafts/:id/send { sendAt }` (exactly one of
  `undoSeconds`/`sendAt`), `GET /outbox`, `PATCH /outbox/:id`, `POST /outbox/:id/send-now`; cancel/patch/schedule/failure
  record a `draft` change (ids only). `mail.queries.ts` `scheduledCopy` leaves the scheduled draft out of Osnutki, its
  count, the conversation and `draftCount`. `mailboxes.service.ts` cancels on removal. OpenAPI + api-client regenerated.
- Worker: Date = `send_at` for scheduled sends; `failPausedScheduledSends` in the maintenance loop (10 s);
  `finishFailedSend` records a `draft` change.
- Web: arrow + disclosure beside Pošlji (`SendOptions` in `Composer.tsx`), `ScheduleDialog`, `_lib/schedule.ts` (presets,
  custom time, labels), `_lib/scheduled.ts` (query, failure detection), `ScheduledList` + `ScheduledFailures`,
  `/mail/scheduled`, sidebar entry, clock icon, live-sync keys, `useCancelScheduled`, `SendTracker` refreshes Načrtovano,
  `mailbox_paused` message, sl/en strings; fake api and e2e mock.

## Deviations from the task
- PR size: about 1,620 changed lines without the generated api-client (about 2,280 with it), a little over ~1,500.
- Scheduled drafts are hidden from the conversation rather than shown there with a "Načrtovano" badge (smaller and
  Gmail-like); the thread's stored `message_count` still counts the IMAP copy.
- Search results can still find the scheduled draft's IMAP copy (search was not changed).

## New dependencies
None.

## How to verify
- `pnpm test:int apps/api/src/drafts/scheduled.int.test.ts apps/worker/src/jobs/scheduled-send.int.test.ts`
- `cd apps/web && pnpm exec playwright test e2e/scheduled-send.spec.ts` (desktop + mobile)
- In the app: write a message → arrow beside Pošlji → Načrtuj pošiljanje → Jutri zjutraj → Načrtovano in the sidebar.

## Test results (this session, 2026-12-13)
- `pnpm lint` clean; `pnpm typecheck` clean; `pnpm test`: 93 files, 1166 tests passed; `pnpm api:check`: current.
- `scheduled.int.test.ts`: 6 passed; `scheduled-send.int.test.ts`: 2 passed.
- `pnpm test:int` (whole suite, before merging dev): 86 files, 827 tests passed.
- E2E `scheduled-send.spec.ts`: 7 passed (desktop 4, mobile 3; the sidebar test is desktop only), and 28/28 with
  `--repeat-each 4`. Neighbouring specs `send`, `compose`, `shell`, `drafts-discard` (desktop + mobile): 94 passed.
- Schedule unit tests also pass with `TZ=America/Los_Angeles`.

## Deliberate breaks
1. Drafts view without `and not ${scheduledCopy}` → `scheduled.int.test.ts` "not in Osnutki …" failed
   (`inDrafts: 1` expected 0); restored → 6 passed.
2. `scheduleTime` without the `far` check → "exact limits …" failed; restored → passed.
3. `failPausedScheduledSends` without `m.status = 'auth_failed'` → the paused-mailbox test failed (the active mailbox's
   send was failed too); restored → 2 passed.

## NOT RUN
- Stack E2E (`pnpm test:e2e:stack`) — not needed for this PR per CI; the release checks run it.
- A real mailbox — never (rules).

## Docs updated
`docs/03-DECISIONS.md` (ADR-083), `docs/technical/api.md`, `web.md`, `database.md`, `sync-engine.md`, this file and the spec.

## Open questions / risks
- Moving or deleting a conversation that holds a scheduled draft's IMAP copy (e.g. "Delete" on the thread in the Inbox)
  acts on the copies the thread holds; a draft being sent answers 409 as before (TASK-018h). Not changed here.
- Another IMAP client can delete the Drafts copy; the send still goes (the DT Mail draft row is what is sent).
