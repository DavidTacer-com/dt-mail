# TASK-063 — Meeting invitations (.ics)
Depends on: TASK-019 (send pipeline), TASK-030c / TASK-053 (attachment parts over IMAP), TASK-016 (reading)
Read first: docs/00-MANIFEST.md, ADR-011, ADR-074, ADR-081, `outbox.service.ts`, `attachment-source.ts`, `MessageCard.tsx`

## Goal
A message with a `text/calendar` part or an `.ics` attachment (METHOD REQUEST / CANCEL / REPLY) shows an invitation card
at the top of the message: title, date and time in the user's time zone (the original zone noted), location, organizer,
attendee count, recurrence in plain words when simple (otherwise "repeats"). Accept / Tentative / Decline send a
standards-compliant iMIP REPLY to the organizer from the invited mailbox through the existing send pipeline (undo
window applies); the answer is remembered, shown and can be changed. "Add to calendar" downloads the .ics and offers a
Google Calendar link; no calendar is built in. CANCEL shows "cancelled"; a REPLY shows who answered what. No answer is
offered when the user is not an attendee or RSVP is not requested.

## Scope
### 1. Parser and writer (`@dt-mail/core`)
- `ical.ts`: content lines (unfolding CRLF/LF/CR + space/tab, BOM), parameters (quoted values, lists, RFC 6868), TEXT
  escaping both ways, BEGIN/END tree, folding at 75 octets; limits `ICS_LIMITS`; `IcsError(kind)`.
- `ical-time.ts`: DATE / DATE-TIME (UTC, TZID, floating), zone resolution (IANA via Intl, X-LIC-LOCATION, VTIMEZONE
  yearly rules), DST gap/overlap, DURATION, simple RRULE.
- `invitation.ts`: `readInvitation` (method, UID, SEQUENCE, RECURRENCE-ID, summary, location, start/end, status,
  organizer, attendees with PARTSTAT/RSVP/CUTYPE, count, recurrence) and `buildReply`.
### 2. API
- `GET /messages/:id/invitation`, `POST /messages/:id/invitation/respond` (`apps/api/src/invitations`).
- `scheduleSend` / `cancelScheduled` extracted from `OutboxService`; undo soft-deletes an answer's hidden draft.
- Hidden drafts excluded from `GET/PUT/DELETE /drafts/:id` and MCP `list_drafts`.
### 3. Worker
- `outbox.send` attaches `drafts.calendar_reply` as `text/calendar; method=REPLY` (+ `invite.ics`); no `draft.remove`
  for a hidden draft. `@dt-mail/mime` `buildMessage({ calendar })`.
### 4. Database — migration `0051_invitations`
- `drafts.calendar_reply`; table `invitation_responses`.
### 5. Web
- `InvitationCard` above the body; `_lib/invitation.ts` (detection, when, recurrence words, Google link);
  `useRespondInvitation`, `TrackedSend.invitation`, `SendTracker` outcomes; i18n `invite.*` (sl, en).

## Decisions already made (do not re-decide)
ADR-081. Product defaults chosen by the agent (Owner unavailable): see `TASK-063.feedback.md` §Product decisions.

## Tests
- Unit `packages/core/src/invitation.test.ts` (71): content lines, structure/limits, Google- and Outlook-like
  invitations, zones (IANA, Windows VTIMEZONE summer/winter/change day, unknown, DST gap and overlap), all-day, UTC +
  DURATION, floating, CANCEL/REPLY/OTHER, overrides, refusals, caps, recurrence, durations, folding, REPLY round trip,
  injection through text.
- Unit `packages/mime/src/build.test.ts` (calendar part), `apps/web/app/_lib/invitation.test.ts` (15).
- Integration `apps/api/src/invitations/invitations.int.test.ts` (Dovecot: read over IMAP, 404s, no RSVP / not invited
  / cancel / REPLY, answer → hidden draft + outbox + REPLY content, change within window, undo, answer on its way,
  PARTSTAT from the invitation, other user, validation); `apps/worker/src/jobs/send.int.test.ts` (REPLY on the wire via
  Mailpit, no Drafts job); `packages/db/src/mailbox-purge.int.test.ts` (answers go with the mailbox).
- E2E `apps/web/e2e/invitations.spec.ts` (reader in New York: card content, Google link, accept + undo, changed answer,
  sent, no buttons / cancelled / REPLY, unreadable calendar part).

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new (workspace `@dt-mail/i18n` added to the api).

## Acceptance criteria
- The card shows for REQUEST, CANCEL and REPLY with the fields above; time in the reader's zone with the original noted.
- Answers go to the organizer from the invited mailbox as METHOD:REPLY with the same UID/SEQUENCE/RECURRENCE-ID and the
  user's ATTENDEE with PARTSTAT, with the undo window; remembered and changeable.
- No buttons without RSVP=TRUE or when the user is not an attendee; "Add to calendar" still offered.
- Malformed or oversized calendar parts never break the reader: the file stays a plain attachment.
