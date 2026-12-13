# TASK-059 — Snooze ("remind me later")
Depends on: TASK-031 (thread views), TASK-013-1 (actions, undo, flag write-back), TASK-017 (realtime), TASK-022 (Web Push)
Read first: docs/00-MANIFEST.md, ADR-027, ADR-031, ADR-042, ADR-058, ADR-078, `mail.queries.ts`, `actions.service.ts`,
`apps/worker/src/push/dispatch.ts`, `ThreadList.tsx`, `ThreadView.tsx`

## Goal
The user snoozes a conversation from the list (row action, selection bar) or the open conversation: presets (later today,
tomorrow morning, this weekend, next week) or a date and time of their own, in their time zone. It leaves the Inbox, is
listed in a new "Odloženo" (Snoozed) view with its wake time, and at the wake time it is back on top of the Inbox, unread,
with a push notification and a live update. Unsnooze from Odloženo. New mail in a snoozed conversation wakes it at once.
Undo toast after snoozing.

## Scope
1. **Data** (migration 0048, expand-only): `threads.snoozed_until`, `snoozed_at`, `woke_at`; indexes for the Snoozed view,
   the due scan and the Inbox order `greatest(last_message_at, woke_at)`; `push_events` kind `snooze` with `thread_id`.
2. **API**: `POST /threads/actions` `snooze` (`until`) and `unsnooze`, undo by token, `trash`/`spam` end a snooze;
   `view=snoozed`; Inbox list, count, `GET /views`, `GET /folders` without snoozed threads; `snoozedUntil` on summaries
   and the thread detail. OpenAPI + api-client regenerated.
3. **Worker**: a wake loop (every 15 s, every worker, exactly once per thread), latest message unread with write-back, a
   reminder push, change records; threading wakes a snoozed thread on new Inbox mail.
4. **Web**: picker dialog, controls in row bar, selection bar and thread toolbar, Odloženo view with wake times, unsnooze,
   toast with undo; fake api and e2e mock.
5. **Docs**: ADR-078, `api.md`, `database.md`, `sync-engine.md`, `push.md`, `web.md`, feedback with product decisions.

## Decisions already made
- IMAP mapping: local state only (ADR-078); the message stays in INBOX on the server, other clients are unaffected.
- No new runtime dependency; i18n in sl and en (`packages/i18n`).

## Tests
- Integration (api): hide/list/count/order, keyset paging of Snoozed, unsnooze on top, undo (re-snooze and first snooze),
  trash ends a snooze with undo, validation (`required`, `in_past`, `too_far`, `invalid`, `only_snooze`), other users.
- Integration (worker, Dovecot + fake push service): due wake once, three racing passes wake once, not in Inbox → only
  cleared, reminder payload (content and hidden), new reply wakes, old message threaded later does not.
- Unit (web): presets in local time (weekdays, Friday, weekend, month/year end, future), formatting, view rules, fixture store.
- E2E (desktop + mobile): row bar, picker presets and focus, Escape, undo, selection bar with own date/time and a past
  time refused, wake on top unread, snooze/unsnooze from the open conversation, Odloženo with wake time.
- Deliberate breaks: wake without clearing `snoozed_until`; Inbox without the snooze filter.

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`; IMAP write-back other than the existing flag write-back.

## Acceptance criteria
- All checks pass: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:int`, `pnpm api:check`, `pnpm build`, e2e.
- Feedback written with product decisions and real outputs; docs updated.
