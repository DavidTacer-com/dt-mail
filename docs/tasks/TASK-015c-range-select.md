# TASK-015c — Range selection in the thread list
Depends on: TASK-015 (selection, bulk bar), TASK-021b (list keys), TASK-034b (Unread sticky rows), TASK-035-2 (domain scope)
Read first: `TASK-015-thread-list.md`, `TASK-021b-list-keys.md`, `TASK-034b-unread-sticky.md`, `docs/technical/web.md` §Thread list,
§List keys

## Why (Owner, 2026-11-30)
Tick the first message, go further down, Shift-click another, and everything in between is selected, as in Gmail and
Outlook.

## Scope (web only; no API, ADR or migration change)
1. **Shift-click** on a row's checkbox, or on the row's text, selects every loaded row between the anchor and the clicked
   row, inclusive, in the order shown (either direction).
   - The anchor is the last row clicked, ticked, toggled with Space or moved to with a plain arrow, without Shift. It
     stays after a Shift-click, so the next Shift-click measures from the same row.
   - Shift-click on a checked target unchecks the range (Gmail). Rows outside the range keep their state.
   - Without an anchor, or when its row left the list, a Shift-click is a plain toggle and the target becomes the anchor.
   - Only loaded rows are used; nothing is fetched. Sticky read rows in Neprebrano, group and All inboxes scopes work
     because the range is over the rows as shown.
   - It never opens the thread and never highlights text: `mousedown` with Shift is prevented on the row (the clicked
     checkbox or link is still focused by hand) and an existing text selection is cleared.
2. **Keyboard.** Shift+↑/↓ extend the selection from the focused row along the rows (moving back toward the anchor
   unchecks; past it flips the side); the reading pane does not follow. Space toggles the focused row (its link; a
   checkbox keeps its native toggle). Needs one exception in TASK-021b's modifier guard: Shift with ↑/↓ alone. Every
   other guard stays: never while typing, in a dialog or composer, with a modal open, during IME, after `preventDefault`;
   Space does not auto-repeat.
3. **Cmd/Ctrl-click** on a row's text toggles that row without opening it.
4. The bulk bar ("N izbranih") and all its actions, and Backspace/Delete, act on the selection, so on the whole range.
5. Selection and anchor clear when the view or scope changes (the list remounts, as today).
6. Desktop only in practice: touch has no modifiers; taps behave as before. No new strings.

## Decisions (agent)
- Rules are pure (`_lib/range-select.ts`: `span`, `toggleOne`, `rangeSelect`, `extendSelect`); `ThreadList` keeps the
  anchor in a ref and wires clicks (`Row.onPick`) and keys.
- Plain arrows move the anchor to the row they land on (Outlook); Shift+arrows from a row with no usable anchor start
  at that row.
- Shift+arrows do not open the thread (no `router.replace`), so extending never marks threads read.
- Shift-click and Cmd/Ctrl-click on a row's text are always handled (also with no selection yet), so the browser never
  opens a new window or tab from a row; a plain click still opens the thread.

## Must not touch
`apps/api`, `apps/worker`, `packages/*`, `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None.

## Tests
- Unit: `range-select.test.ts` (anchor, reverse, uncheck range, anchor or target vanished, unloaded target, rows outside
  kept, input not mutated, extend/shrink/cross the anchor); `list-keys.test.ts` (Shift exception only for ↑/↓, still
  none while typing, in modals, IME; Space; other modifiers).
- E2E (`range-select.spec.ts`, mocked api): tick row 2 + Shift-click row 6 → 5 selected, bulk delete trashes those 5, no
  thread opened, no text highlight; reverse and uncheck; Shift-click on text; no earlier click; Cmd/Ctrl-click; Shift+↓
  ×3 and back; Space; typing guard; across loaded pages with no extra request; folder change clears; domain group;
  Neprebrano with a kept row; phone taps unchanged.
- Screenshots `docs/tasks/TASK-015c/` (light, dark) and a design review.

## Acceptance criteria
All of the above; `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm test:e2e` pass; feedback in
`TASK-015c.feedback.md`.
