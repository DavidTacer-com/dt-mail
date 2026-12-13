# TASK-064 — Reply reminder (Gmail "nudges")
Depends on: TASK-031 (thread list), TASK-050 (own by location), TASK-056 (several Sent folders), TASK-017 (live sync)
Read first: docs/00-MANIFEST.md, ADR-082, `packages/db/src/reply-nudges.ts`, `apps/worker/src/nudges/nudges.ts`

## Goal
When the user sent a message and nobody answered in the conversation within N days (default 3; per user: off / 2 / 3 / 5 /
7), the conversation comes back to the top of the Inbox with a quiet "Poslano pred 3 dnevi. Odgovora še ni." and one-tap
**Opomni** (reply all to the same recipients) and **Opusti**.

## Rules
- Only when the user's message is the conversation's newest non-draft message and is in a Sent folder (own by location).
- Not to only the user's own addresses, not when every recipient is a no-reply/mailer address, not for mailings (> 10
  recipients) or automatic answers (subject, or an answer to a no-reply/mailer sender), not in Trash/Spam.
- Once per sent message; any newer message, Opusti, archive/delete/spam/move of the conversation, or reminders off
  clears it; it also goes after 14 days.
- No push notification; no per-message opt-in in the composer (ADR-082).
- State of its own (`reply_nudges`), nothing shared with snooze (TASK-059).

## Scope
- Migration `0052_reply_nudges` (`users.nudge_days`, `reply_nudges`); `@dt-mail/db` `reply-nudges.ts`.
- `@dt-mail/core` `nudges.ts` (`nudgeSkipReason`, day options).
- Worker `nudges/nudges.ts`: `startNudges` every 5 min, bounded batches, counts-only log.
- API `nudges` module: `GET /nudges`, `PUT /nudges/:id/dismissal`, `GET|PUT /nudges/settings`; thread moves dismiss.
  OpenAPI + api-client regenerated.
- Web: reminders on top of the Inbox (`_lib/nudges.ts`, `_components/Nudges.tsx`), settings section, fixtures/mock, i18n
  sl + en.
- Docs: ADR-082, `database.md`, `api.md`, `sync-engine.md`, `web.md`.

## Tests
- Unit: `core/nudges.test.ts` (envelope rules), `web/_lib/nudges.test.ts` (merge, optimistic updates, days).
- Integration: `db/reply-nudges.int.test.ts` (window, setting, Sent location, Trash/Spam, paused mailbox, once, clearing,
  dismiss, cascade), `worker/nudges/nudges.int.test.ts` (verdicts, counts-only log), `api/nudges/nudges.int.test.ts` (list,
  scope, other user 404, read-time check, dismiss, moves, settings).
- E2E `nudges.spec.ts` (desktop + mobile): on top once, Opomni opens reply all, Opusti with CSRF, not in other views or
  search, settings, archive closes it.
