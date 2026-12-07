# TASK-051 — Close the open conversation; conversations expand into their messages in the list
Depends on: TASK-015/015c (selection), TASK-021b (list keys), TASK-034c, TASK-045, TASK-050 (layout)
Read first: docs/00-MANIFEST.md, `ThreadList.tsx`, `ThreadView.tsx`, `MailShell.tsx`, `_lib/list-keys.ts`, `docs/technical/web.md`

## Goal
Owner (2026-12-07, DT Mail vs Outlook for Mac): (1) in the three-pane layout the open conversation cannot be closed; (2) long
threads should open message by message from the list, as in Outlook, without scrolling to the end.

## Scope (web only; no API, no migration)
1. Close: a × (tooltip "Zapri pogovor", Esc) in the reading pane toolbar from 1280 px; Escape closes at every width unless focus
   is in an input, composer or dialog. Selection cleared (URL loses `thread`), empty state "Izberite pogovor", list scroll kept,
   focus on the row. Narrow layouts keep "Nazaj na seznam".
2. Expandable conversations in every list (views, groups, All inboxes, search): chevron on rows with > 1 message; sub-rows newest
   first (sender, first line, time, Sent/Draft badge, bold unread); a sub-row opens `?thread&message` (one message, "Prikaži cel
   pogovor"); the parent row opens the whole conversation as before. Keys →/← and ↑/↓. Expanded state per session.

## Decisions already made
- No new endpoint: the sub-rows use `GET /threads/{id}` (already scoped to the caller; same cache as the reading pane).
- Read state is per conversation in the api, so opening a message marks the conversation read only if that message is unread.
- Expanded state in `sessionStorage` (a new tab starts collapsed). Sub-rows are sibling `li`s without `data-thread-id`, so
  selection, bulk actions and advance logic keep working on conversations.

## Tests
- Unit: `sub-rows.test.ts`, `list-keys.test.ts`, `search.test.ts` (`listHref` with `message`).
- E2E `threads-in-list.spec.ts`: close (button, Esc, not while typing/in the composer; scroll and focus kept), chevron and order,
  Sent/Draft/unread, single message and whole, read-state rule, session memory, search results, keyboard, phone.

## Must not touch
api, worker, migrations, HANDOFF, the task index.

## Acceptance criteria
- `pnpm lint`, `pnpm typecheck`, unit tests, the specs above pass; CI full suite green; screenshots in `docs/tasks/TASK-051/`.
