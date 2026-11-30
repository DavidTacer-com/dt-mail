# TASK-021b — A few list keys: ↑/↓, Backspace/Delete, Escape
Depends on: TASK-015/015b (list, actions, undo), TASK-016 (thread view), TASK-034 (hover actions, Tooltip), TASK-035-1
(open next), TASK-020-2 (search)
Read first: docs/technical/web.md §Thread list; `TASK-034-quick-actions-unread.md`, `TASK-035-1-open-next.md`,
`TASK-035.feedback.md`; ADR-031, ADR-041

## Why (Owner, 2026-11-30)
A small keyboard set for the list, as in Outlook. The full Gmail shortcut map (TASK-021) stays dropped.

## Scope
1. **↑/↓** move one row through the thread list; **Home/End** go to the first/last loaded row.
   - Side by side (≥ 1280 px, `SIDE_BY_SIDE`) the reading pane follows and opens the focused thread (marks it read, as
     any opening). Below 1280 px only the focus moves; Enter (the row's link) opens.
   - The row is scrolled into view (`block: "nearest"`); within 5 rows of the end of the loaded list the next page is
     asked for until it arrives.
   - The keys work with focus in the list pane (rows, list title, bulk bar), the reading pane, or nowhere (`<body>`).
2. **Backspace and Delete** move to Trash, the same action as "Izbriši": the undo toast, and the next thread opens
   (TASK-035-1). What moves: the checked rows when there is a selection (as the bulk bar), else the focused row, else
   the open thread. In Trash the keys do nothing ("Trajno izbriši" stays behind its button and confirmation).
3. **Never** while typing or in a dialog: inputs (except checkboxes), textareas, selects, contenteditable (the TipTap
   composer), the search field, any composer (`data-composer`, also its buttons), `<dialog>`, `role=dialog/alertdialog`,
   or while a modal is open (an open `<dialog>`, `aria-modal=true`); never with Ctrl, ⌘, Alt or Shift; never during IME
   composition (`isComposing`, key code 229); never when another handler already called `preventDefault`. Backspace and
   Delete never auto-repeat (a held key moves one thread).
4. **Escape** below 1280 px closes the open conversation back to the list, focus on its row. Side by side it does
   nothing (no handler existed before).
5. **Accessibility:** roving tabindex over the rows' links (the focused row's link, else the open one's, else the
   first, has `tabindex=0`; the others `-1`); the arrows move real focus, so screen readers announce the row. The
   focused row shows an inset 2px ink ring around the whole row (the app's one focus style). "Izbriši" (toolbar, row
   hover, bulk bar) shows "⌫" in its Tooltip and has `aria-keyshortcuts="Backspace Delete"`.
6. No new strings.

## Decisions (agent)
- One document `keydown` listener in `ThreadList`; the guards are pure (`_lib/list-keys.ts`: `whereIs`, `listKey`,
  `moveTo`, `nearEnd`). `data-list-keys` on `<main>` marks where the keys apply; the sidebar and the mobile header are
  outside it.
- The arrows open with `router.replace`, so Back leaves the list instead of stepping through every thread passed.
- In the reading pane ↑/↓ now step through threads instead of scrolling the conversation (as asked); wheel, Space and
  Page Up/Down still scroll it. Keys pressed inside a message body (its sandboxed iframe) stay there.
- A view opened by the arrows does not take focus (`useListOrder.advanced`, as an advance); a view that finishes
  loading while the shell already moves on to another thread does not take focus either (a race seen in e2e).
- Delete forever, the bulk bar's other actions and any other key (Gmail `#`, `e`, `j/k`) are out of scope.
- No ADR, no migration, no API change.

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client`, `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Tests
- Unit (`list-keys.test.ts`): `whereIs` (page, scope, typing, shielded, elsewhere), `listKey` (the seven keys, other
  keys, typing/dialog/modal, every modifier incl. Shift, IME, `defaultPrevented`, no repeat for Backspace/Delete),
  `moveTo` (step, ends hold, none focused, Home/End, empty), `nearEnd`.
- E2E (`list-keys.spec.ts`, mocked api): arrows from `<body>` open and keep focus on the row, roving tabindex, read on
  open; from the reading pane; Home/End; End loads the next page; Backspace trashes the open thread, undo, next opens;
  Delete on a focused row with another open, held key moves one; selection; never in the TipTap reply, the search
  field, the composer subject, the sender-name dialog (with a row checked); never with modifiers or in Trash; ⌫ in the
  three tooltips; 1024 px and phone: arrows only focus, Enter opens, Escape returns to the row, Backspace from an open
  conversation goes back to the list.
- Screenshots `docs/tasks/TASK-021b/` (desktop, 1024 px, phone; light and dark; tooltip); design review.

## Acceptance criteria
All of the above; `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm test:e2e` pass; feedback in
`TASK-021b.feedback.md`.
