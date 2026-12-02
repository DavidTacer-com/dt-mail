# TASK-045 — Select all and mark all as read
Depends on: TASK-013 (actions, write-back), TASK-015/015c (list, selection), TASK-034 (Unread), TASK-035-2 (domain scope)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-031, ADR-041, ADR-042, ADR-049, ADR-069),
`apps/api/src/mail/actions.service.ts`, `apps/api/src/mail/mail.queries.ts`, `apps/worker/src/jobs/writeback.ts`,
`apps/web/app/_components/ThreadList.tsx`, `apps/web/app/_lib/thread-actions.ts`

## Goal
The Owner has ~3 777 unread conversations in one mailbox (Owner: "manjka mi opcija označi vse, da lahko dam vseh 3000
mailov na prebrano"). He can select every conversation of a view and mark them read (or unread) at once, Gmail-like, and
the IMAP server shows `\Seen` on all of them afterwards.

## Scope (v1)
### 1. List (web)
- A header checkbox above the rows selects all loaded rows; mixed (indeterminate) when some are selected.
- When every loaded row is selected and the view has more: a banner "Izbranih je N pogovorov na tej strani. Izberi vseh M
  pogovorov v »<view>«"; chosen: "Izbranih je vseh M pogovorov v »<view>«. Počisti izbor".
- With the whole view selected only Mark as read / Mark as unread work; every other bulk action is shown disabled with a
  tooltip saying why. With only loaded rows selected every action works as before.
- "Označi vse kot prebrano" in the list's "⋯" menu (views, not search results), with a confirm that shows the count when
  it is more than one page (50).
- Toast after a whole-view action: how many conversations changed and that there is no undo.

### 2. API
- `GET /threads/count` (same filters as `GET /threads`) → `{ threads, unreadThreads, asOf }`.
- `POST /threads/actions/all` `{ action: markRead|markUnread, view, folderId?, mailboxId?|domain?, unread?, before? }` →
  `{ threads, changed }`: the list's filters instead of ids; only the caller's own mailboxes; mail stored after `before`
  (the count's `asOf`, at most now) is not touched; short transactions (500 threads); pending flags, `writeback.flags`
  job and change records as for ids (realtime follows). No undo.
- Works for one mailbox, a domain group, All inboxes, Unread (`view=inbox&unread=true`), Inbox and every other view and
  folder.

### 3. Worker
- The existing flag write-back (`UID STORE +FLAGS (\Seen)` in UID sets per folder): its per-row deletes of written
  pending rows become one statement per STORE chunk (idempotent and resumable as before).

## Decisions already made (do not re-decide)
- ADR-069 (this task): scope not ids; server-side cutoff on `message_locations.created_at`; 500-thread batches; v1 read
  and unread only; no undo. Migration 0043 was reserved but is not needed (no schema change).

## Tests
- Integration: the action × view matrix extended with the whole-view action for every view and scope (inbox, Unread,
  sent, drafts, trash, junk, archive, starred, a folder by id, one mailbox of two, a domain group, All inboxes), each cell
  compared with listing the view and acting on the ids; the cutoff (a reply in an old thread and a new thread stay
  unread); other users, other tenants and foreign scopes (404, nothing changes); pending rows, one job, change records;
  repeat changes nothing; validation; ≥ 5 000 threads with a probe that measures how long another writer waits for the
  mailbox's thread lock.
- Unit: `_lib/select-all.ts`.
- E2E (mocked): header checkbox, mixed state, banner, whole-view mode with disabled actions, confirm, request body, toast;
  leaving the whole view; the menu in a domain group and in Unread; search results. Desktop and phone.
- Stack E2E: 60 new unread messages appended over IMAP, "Označi vse kot prebrano" in All inboxes, a second IMAP client
  sees no message without `\Seen` in either INBOX.

## Must not touch
Prod, servers, migrations of other tasks, HANDOFF, the task index.

## Allowed dependencies
None new.

## Acceptance criteria
- 10 000 threads marked read in a few seconds locally, no long transaction (measured).
- All checks pass: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:int`, `pnpm test:e2e`, the stack E2E case.
- Feedback with real outputs, deliberate breaks and screenshots (desktop + phone, light + dark).
