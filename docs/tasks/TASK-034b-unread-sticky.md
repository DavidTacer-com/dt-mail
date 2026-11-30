# TASK-034b — The Unread view keeps what was read in it (fix)
Depends on: TASK-034 (ADR-041), TASK-017-2 (LiveSync), TASK-035-1 (open the next thread)
Read first: `TASK-034-quick-actions-unread.md` §2, `TASK-017-2.feedback.md`, `docs/technical/web.md` §Thread list

## Why (Owner, on prod, 2026-11-30)
In "Neprebrano", clicking a thread opens it and marks it read, and the row vanishes from the list at once: it can no
longer be selected, starred or acted on there. TASK-034 intended it to stay until the user leaves the view.

## Behaviour (Gmail-like; Owner agreed)
While the user stays in the Unread view (same scope: mailbox, domain or All inboxes):
- Every thread that was listed and became read stays in its position, styled as read (not bold, no unread block),
  whoever read it: this tab (opening, "mark read"), another tab, device or IMAP client (live change).
  Open, select, star, archive, delete and mark unread again all work on it.
- New unread threads arriving live are added at the top.
- A thread moved out of the Inbox (archive, delete, spam, move) or deleted, here or elsewhere, is removed at once.
- The sidebar and header unread counts are always the server's; they may differ from the visible rows.
- Keyset pagination stays correct: a kept row shows only within the loaded range, so loading more neither repeats nor
  drops a row.
- Settled (read rows dropped, the server's unread list shown) when the user leaves the view (another folder, scope or
  search), reloads, presses the small "Osveži" control in the list header (shown only while a row is kept), or comes
  back to a tab hidden for more than 10 minutes. Rule recorded here and in `technical/web.md`.

## Design
Client state only; no API, ADR or migration change. `_lib/unread-view.ts`: `listed` (last server rows) and kept rows;
`vanished` finds listed rows the refetch no longer holds (within its range), `reconcile` makes them kept at once and
`verdict` checks the thread detail (`folderIds` still contain the row's, no unseen message) so a row moved or deleted
elsewhere goes. `withKept` merges. Not run while a mutation is in flight. Fake/mock api: fixture threads carry a
folder id per location so the check is meaningful.

## Tests
- Unit (`unread-view.test.ts`): merge with pagination (page by page, no repeats, server row wins), `vanished`
  range rule, `verdict`, `reconcile` (read elsewhere, moved/deleted, re-check, unread again, offline), settle.
- E2E (`unread-sticky.spec.ts`, desktop + mobile, live stream on): stays after refetch and live change in read style with
  the server count; select, star, mark unread, read again, archive; new live mail on top; read/archived/deleted
  elsewhere; Osveži, leaving, reload; hidden > 10 min (and 5 min does not); more than one page.
- Design review (independent reviewer): read row PASS; "Osveži" required a 44 px hit area and a descriptive accessible name, both done (`list.refreshLabel`). Screenshots in `docs/tasks/TASK-034b/`.

## Must not touch
API, worker, `docs/HANDOFF.md`, `docs/tasks/README.md`.
