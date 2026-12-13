# TASK-063 feedback
Status: DONE (waiting for CI)

## Models used
Lead only (no subagents).

## Pipeline
About 4 000 changed lines in all, so three PRs into `dev`, merged in order: #214 parser (`@dt-mail/core`, ADR-081,
spec), #215 backend (migration 0051, worker, api, regenerated client), #216 web (this file). Each later PR contains the
earlier ones' commits until they are merged (CI runs only for PRs into `dev`/`main`, so they are not based on each other).

## Product decisions (Owner unavailable; Gmail-like defaults)
| Question | Decision |
|---|---|
| Which part is "the invitation" | The `text/calendar` part first (the iMIP one), else an `application/ics` / `text/x-vcalendar` / `application/x-ics` part, else an octet-stream or text/plain file named `*.ics`. |
| Where the card is | Above the message body of that message (every message of a conversation that has one), not in drafts. The .ics stays in the attachment list too (as Gmail). |
| Time zone shown | The reader's browser zone. The organizer's wall time and zone name are added ("Po času organizatorja: …") only when they read differently; an all-day event is never shifted. |
| Unknown zone | Not guessed: shown as written with the zone's name. |
| Recurrence words | DAILY/WEEKLY/MONTHLY/YEARLY with interval, weekdays (weekly), count or until; anything else "Ponavlja se". One occurrence of a series says so. |
| When to offer Accept/Tentative/Decline | METHOD:REQUEST, not cancelled, organizer present and not the user, the user's mailbox among the attendees with RSVP=TRUE (RFC default is FALSE). Otherwise only "Dodaj v koledar". |
| Button labels | Sprejmi / Morda / Zavrni (Accept / Tentative / Decline), as the task names them. |
| Which mailbox answers | The attendee address that is one of the user's active mailboxes: the message's own mailbox first, then the user's others (an invitation forwarded between them). |
| Comment with the answer | Not offered (Gmail offers it behind a menu); the REPLY has no COMMENT. |
| Mail text of the answer | Subject "Sprejeto: / Morda: / Zavrnjeno: {title}", body "{name}: povabilo sprejeto." in the user's language; name = the mailbox's display name or address (never the CN the invitation gave). |
| Undo | The normal send window (10 s, "Odgovor bo poslan." + Razveljavi). Undo forgets the answer. |
| Changing the answer | Allowed any time; a new answer cancels one still in its window, otherwise it follows the one already sent (the organizer keeps the latest by DTSTAMP). |
| Answer shown | The latest answer sent from DT Mail that was not undone and did not fail; without one, the PARTSTAT the organizer's latest invitation records for the user (answered elsewhere). |
| Where answers appear | In Sent, like any sent message (threaded with the invitation when in the same mailbox; the invitation gets `\Answered`). Never in Drafts. |
| Add to calendar | Downloads the organizer's original .ics. "Odpri v Google Koledarju" sends only title, time, place and a simple RRULE to Google, in a new tab, when clicked. |
| CANCEL / REPLY | CANCEL: title struck through, "Dogodek je odpovedan.", no calendar links. REPLY: "Odgovori" with name — answer. |
| Unreadable calendar part | No card; the file stays a plain attachment (404 `invalid` / `too_large`). |

## What I implemented
- `@dt-mail/core`: `ical.ts` (strict reader/writer, limits), `ical-time.ts` (dates, zones incl. VTIMEZONE rules, DST,
  durations, simple RRULE), `invitation.ts` (`readInvitation`, `buildReply`).
- API `apps/api/src/invitations/`: `GET /messages/:id/invitation`, `POST /messages/:id/invitation/respond`; on-demand
  IMAP read through the attachment path with the shared part limiter, 10-minute parsed cache. `OutboxService` split
  into `scheduleSend` / `cancelScheduled` (undo soft-deletes an answer's hidden draft). Hidden drafts excluded from
  `GET/PUT/DELETE /drafts/:id` and MCP `list_drafts`. Api depends on workspace `@dt-mail/i18n` for the answer's text.
- Worker: `outbox.send` attaches `drafts.calendar_reply` (`@dt-mail/mime` `calendar` → nodemailer `icalEvent`); no
  `draft.remove` for a hidden draft.
- Migration `0051_invitations` (`drafts.calendar_reply`, `invitation_responses`).
- Web: `InvitationCard`, `_lib/invitation.ts`, `useRespondInvitation`, `TrackedSend.invitation` in undo and
  `SendTracker`; a `calendar` icon; fixtures `fixtureInvitation`, `InvitationStore` (fake api and e2e mock).
- i18n `invite.*` (sl, en). ADR-081. Docs `api.md`, `web.md`, `database.md`.

## Files changed (path — why)
- `packages/core/src/{ical,ical-time,invitation}.ts`, `index.ts`, `invitation.test.ts` — parser, model, REPLY, tests.
- `packages/db/src/migrations/0051_invitations.ts`, `index.ts`, `schema.ts` — migration and types.
- `packages/mime/src/build.ts` (+ test) — calendar alternative.
- `apps/worker/src/jobs/send.ts` (+ int test) — REPLY on the wire, no Drafts job.
- `apps/api/src/invitations/*` — endpoints, service, DTOs, int test; `drafts/outbox.service.ts`, `drafts/drafts.service.ts`,
  `mcp/tools.ts`, `media/media.module.ts`, `app.module.ts`, `package.json`.
- `packages/api-client/{openapi.json,src/schema.ts}` — regenerated.
- `apps/web/app/_components/{InvitationCard,MessageCard,SendTracker,Icon}.tsx`, `_lib/{invitation,send}.ts`,
  `_lib/api/{types,live,fake,fixtures}.ts`, `_lib/invitation.test.ts`, `e2e/{invitations.spec,mock-api}.ts`.
- `packages/i18n/src/{sl,en}.json`; `packages/db/src/mailbox-purge.int.test.ts`.

## Deviations from the task (and why)
- "Add to calendar" downloads the organizer's original .ics rather than a rewritten one (it carries recurrence,
  VTIMEZONE and exceptions that the card does not model; calendar apps import METHOD:REQUEST files).
- The answer mail has no comment field (see decisions).

## New dependencies
None (workspace `@dt-mail/i18n` added to `apps/api`).

## How to verify
- `pnpm test` — all unit tests pass; `npx vitest run packages/core/src/invitation.test.ts` — 71 passed.
- `pnpm env:up && pnpm env:seed && pnpm test:int` — all pass (Dovecot + Mailpit).
- `pnpm --filter @dt-mail/web build && cd apps/web && npx playwright test e2e/invitations.spec.ts` — 4 per project.

## Test results (real outputs, this session)
- `pnpm lint` clean; `pnpm typecheck` clean; `pnpm api:check` current.
- `pnpm test`: 93 files, 1246 tests passed.
- `pnpm test:int` (local Postgres, Dovecot, Mailpit): 85 files, 826 tests; one run had the invitations answer test
  failing because I changed its text expectation while the suite was running; re-run of
  `apps/api/src/invitations`: 6 passed.
- E2E desktop: `invitations`, `send`, `send-reliability`, `mcp-send`, `send-from-drafts`, `attachment-preview`,
  `forward`: 50 passed, 5 skipped. E2E mobile `invitations`: 4 passed.

## Deliberate breaks
- `buildReply` writing `SEQUENCE:0` instead of the invitation's: `invitation.test.ts` "builds a REPLY that reads back
  with the same UID, SEQUENCE and RECURRENCE-ID…" fails (1 failed | 70 passed); restored: 71 passed.

## NOT RUN
- Full e2e suite on both projects locally (CI runs it); only the specs touching sends, attachments and invitations.
- A real Google/Outlook organizer receiving the REPLY (no real mailboxes in tests, by rule). The wire format is checked
  through Mailpit (text/calendar; method=REPLY, ics content byte-equal).

## Docs updated
ADR-081; `docs/technical/api.md` §Meeting invitations; `web.md` §Meeting invitations; `database.md` §0051; this spec.

## Open questions / risks
- The parser is ours: new producer quirks may refuse an invitation (it then stays a plain attachment).
- Zones that are neither IANA nor described by a VTIMEZONE with yearly rules are shown as written.
- One IMAP fetch per api process per invitation per 10 minutes.
- Migration number 0051 and ADR-081 were reserved by the coordinator; 0048–0050 are siblings'.

## Suggested commit message
feat: meeting invitations (.ics) — card, iMIP REPLY through the outbox (TASK-063)
