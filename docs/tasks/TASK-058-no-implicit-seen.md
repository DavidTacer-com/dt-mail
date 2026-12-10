# TASK-058 — No mail is marked read without the reader
Depends on: TASK-016 (thread view), TASK-035-1 (open next), TASK-051 (one message of a conversation), TASK-013-1 (flag write-back)
Read first: docs/00-MANIFEST.md, ADR-031, ADR-077, `ThreadView.tsx`, `actions.service.ts`

## Goal
Owner (via the coordinator): "I miss mails because something marks them read; I never opened them." Find every path that
can set `\Seen` (locally in `messages.seen` / `message_locations.seen`, or on IMAP) without an explicit user action, and
close it.

## Hypotheses and verdicts
1. **Web auto mark-read re-fires on refetch — real cause.** `ThreadView` ran `markRead` on the whole thread whenever any
   shown message was unread. With the conversation open, a new message arriving through sync/live refetch made `unread`
   true again and it was read at once, silently. Reproduced in `e2e/mark-read.spec.ts` against the old code.
2. **Server `markRead` acts on whole conversations — real (amplifier of 1).** `onThreads` read every message of the
   thread, including ones that arrived after the client loaded it.
3. **Automatic thread opening — real for one path.** Side by side, after an action removed the open conversation the
   shell opened the next one (TASK-035-1) and it was read at once. Not causes: the list's arrows, a click, search (no
   auto-select of a result), a notification tap (the user's choice), a reload (the user's open conversation; now only
   when the page is visible).
4. **IMAP background fetches — not a cause.** imapflow 2.12.2 (`dist/cjs/commands/fetch.js` `setBodyPeek`, used by
   `fetchOne`/`fetch` for `source`, `headers`, `bodyParts`; `download.js` goes through `fetchOne` with `bodyParts`) sends
   `BODY.PEEK`/`BINARY.PEEK`. Every background path also SELECTs read-only (EXAMINE): `bodies/sync.ts`,
   `bodies/resanitize.ts`, `jobs/forward.ts`, `api/media/imap-part.ts`, envelope sync. Proven by integration tests.
5. **MCP read tools, AI summary, push snippet — not a cause.** They only read the database (no `applyLocalFlagChanges`,
   no write-back job); the assistant's `markRead` is a proposal the user confirms (ADR-062).

## Scope
- API: `POST /threads/actions` `markRead` takes optional `messageIds[1..500]`: only those messages; ids outside the threads
  ignored; other actions 400 `messageIds`/`only_mark_read`. OpenAPI client regenerated.
- Web: `_lib/mark-read.ts` (`unreadShown`, `mayMarkRead`, `usePageVisible`); `ThreadView` marks the snapshot of unread
  messages shown at open, once; not while hidden; an auto-opened conversation (`useListOrder.autoOpened`, set by the
  shell's advance) only after a pointer/key/wheel/touch/scroll in its content. "Prikaži cel pogovor" marks what it shows.
- Fixtures/mock: `ThreadStore.readMessages`, `ThreadStore.arrive`.
- ADR-077; docs `api.md`, `web.md`. No migration.

## Tests
- Unit `mark-read.test.ts`.
- E2E `mark-read.spec.ts`: a message arriving while open stays unread; nothing marked while hidden, marked when shown;
  auto-opened conversation unread until the reader acts in it; archiving it does not read it; arrows read at once.
- Integration: `actions.int.test.ts` (messageIds scope, validation, other user 404); `forward.int.test.ts` (envelope sync,
  body fetch, forward download leave `\Seen` unset on Dovecot and `messages.seen` false after the next sync);
  `attachments.int.test.ts` (attachment downloads leave `\Seen` unset); `mcp.int.test.ts` (search/get/list on unread
  mail: seen stays false, no pending flag op, no write-back job).
