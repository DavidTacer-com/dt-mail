# TASK-082 — Star a single message in an expanded conversation
Depends on: TASK-051 (conversations in the list), TASK-034c (row star), TASK-013 (flag write-back). No new ADR, no migration,
no api change.
Read first: `apps/web/app/_components/ThreadList.tsx` (`SubRows`), `apps/api/src/mail/actions.service.ts` (`onMessages`).

## Goal
Owner report 2026-12-30 (a user's request, screenshot): in a conversation that several clients answer, the user can only
star the whole conversation, so the replies that still need something cannot be told apart ("lahko si dam samo celi
thread pod zvezdico … mi je ful nepregledno"). Outlook flags every message of a conversation on its own.

## Scope
- Each sub-row of an expanded conversation has a star at its right edge (the same slot as the conversation row's star):
  filled while the message is starred, an outline on hover (always shown on touch screens, which have no hover). A click
  stars / unstars that one message (`POST /messages/actions`, which already existed: local at once, IMAP `\Flagged` by the
  worker). The button is outside the sub-row's link (no navigation), out of the Tab order; the `s` key on a focused
  sub-row stars that message instead of the conversation. Not offered in Trash and Junk (as the row star).
- The conversation is starred while any of its messages is (`threads.flagged = bool_or`, unchanged), so it stays in
  "Z zvezdico" until its last starred message is unstarred. The conversation's own star keeps Gmail's rule (star → latest
  message, unstar → all messages).
- Web: `MailApi.starMessages`, `useMessageStar` (`_lib/message-star.ts`; optimistic detail + list caches, then refetch;
  no undo toast, the same click puts it back). Fixture store `starMessages`, e2e mock `POST /messages/actions`.

## Tests
- Unit: `sub-rows.test.ts` (star carried per message), `message-star.test.ts` (pure helpers, fixture store).
- e2e `message-star.spec.ts`: hover outline + tooltip (desktop) / visible outline (phone), star one message only, row
  star follows, Z zvezdico lists it, unstar takes it out; `s` key on a sub-row; conversation star shows on the latest
  sub-row; no star buttons in Trash.

## Acceptance criteria
Lint, typecheck, unit and e2e green; `ci-ok` green.
