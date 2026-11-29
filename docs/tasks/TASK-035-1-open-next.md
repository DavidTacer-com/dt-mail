# TASK-035-1 — Open the next conversation after an action
Depends on: TASK-015/015b (actions, server-token undo), TASK-016 (thread view), TASK-020-2 (search UI), TASK-023-1
(delete forever, Empty Trash), TASK-034 (hover actions, Tooltip)
Read first: docs/technical/web.md §Thread list, §Thread view, §Search; `TASK-015b.feedback.md`, `TASK-034.feedback.md`;
ADR-031, ADR-041, ADR-043

## Why (Owner, on prod, 2026-11-29)
After Delete, Archive, Move or Spam the reading pane stays on the removed conversation, and the hover action bar stays
visible on the row that slides under the cursor.

## Scope
1. **Next conversation.** When an action takes the open conversation out of the current list, open the next one as in
   Gmail and Outlook: the one below, or the one above when it was the last; the empty reading state when nothing is
   left. The same rule for the thread toolbar, a row's hover actions, the bulk bar (the first thread below that the
   action does not also remove), Empty Trash and search results. The URL follows (`thread=`, `replace` like closing).
   - An action on a thread that is not open does not change the open thread.
   - Undo (server token) brings the removed thread back into the list; it is not opened, selected or focused.
2. **Focus.** Keyboard focus moves to the next thread's row (its checkbox, as after a hover action today), or to the
   list title when none is left; never to `<body>`. The conversation opened by the advance does not take focus to its
   subject.
3. **Hover bar follows the pointer.** It shows by the browser's `:hover` (which Chromium updates after the rows reflow
   under a still pointer), by focus on the row's link or buttons, and by keyboard focus (`:focus-visible`) on the
   checkbox, never by the focus a script moves to a row after a mouse action. No JS hover state.
4. **Single pane.** Decision: below 1280 px (phones and tablets, where the list and the conversation are not side by
   side) an action from the open conversation goes back to the list, as today, with focus on the row that took its
   place. Opening the next conversation there would hide which one was acted on and give no way to see the list
   (Gmail and Outlook on phones also return to the list by default).

## Decisions (agent)
- The order is the list as shown (loaded pages, the Unread view's kept rows included). An open thread that is the last
  loaded row with more pages on the server opens the one above, not one from an unloaded page.
- "Mark unread" from the toolbar still closes the conversation (it stays in the list; unchanged).
- From search results the toolbar acts like the results' rows (the Inbox's actions; only Trash and Spam remove a
  result, ADR-043); before, it used the page view's rules.
- The hover bar is hidden by opacity and `pointer-events: none` instead of `display: none`, so its buttons stay in the Tab
  order: a `:has(:focus-visible)` rule that hid them while focus moved from the link to the first button dropped focus
  to `<body>` in Chromium (seen in the e2e test). Screen readers now always find the row's actions.
- No ADR: web behaviour only; no API change.

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client`, `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Tests
- Unit (`open-next.test.ts`): below, above when last, bulk skips, nothing left, not removed, not in the list, input not
  mutated; `advancePlan` side by side / single pane / title.
- E2E (`open-next.spec.ts`, desktop + mobile, mocked api): toolbar Archive opens the next one with URL, `aria-current`
  and focus; last row opens the one above, then the empty state with focus on the title; hover action on the open row
  vs another row; bulk bar; undo does not take the open thread, selection or focus; search keeps `q`; Empty Trash;
  hover bar = `:hover` after a reflow and never on a row only focused; keyboard Enter on a quick action; phone and a
  1024 px tablet width go back to the list. `thread-view.spec.ts` and `quick-actions.spec.ts` updated for the advance.
- Screenshots desktop + mobile, light + dark (`docs/tasks/TASK-035/*-archive.png`).

## Acceptance criteria
All of the above; `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm test:e2e` pass; feedback in
`TASK-035.feedback.md`.
