# TASK-034c — Star a thread from the list
Depends on: TASK-034 (hover actions, Tooltip), TASK-015c (range select), TASK-021b (list keys), TASK-034b (Unread sticky rows)
Read first: `TASK-034-quick-actions-unread.md` §1, `TASK-015c-range-select.md`, `TASK-021b-list-keys.md`, `TASK-034b-unread-sticky.md`

## Why (Owner, on prod, 2026-11-30)
A mail can be starred only from the open thread or through the checkbox and bulk bar. He wants to star directly in the
list, like Gmail; placement left to us, it must be practical.

## Behaviour (coordinator's decision)
- **Hover bar:** the star toggle is the LAST action: Arhiviraj, Izbriši, (Ne)prebrano, Zvezdica (`quickActions(view, unread,
  flagged)`). Filled in the star colour when starred. Tooltip "Dodaj zvezdico" / "Odstrani zvezdico" with the key hint
  "S" (shared Tooltip), `aria-keyshortcuts="s"`. Not in Trash and Junk (`canStar`), exactly where the bulk bar has no star.
- **Starred rows:** the star next to the date shows without hover (filled, new token `star`) and is a button that unstars in
  one click: 36 px square over the mark, `aria-label` "Odstrani zvezdico: <subject>", outside the row's link, so it
  neither opens the thread nor changes the selection or the range anchor. A 20 px slot at the row's right edge is reserved
  on every row, so the dates stay aligned and nothing shifts when a row is starred. Not a button in Trash and Junk.
  `tabIndex=-1`: the hover bar's star (shown on focus) and the key are the keyboard way, so a list of starred rows adds no tab stops.
- **Apply:** optimistic through the existing `star` / `unstar` thread action (toast with server-token undo); IMAP `\Flagged`
  write-back is the existing TASK-013-1 path. Bulk star/unstar for a selection already exists (`actionsFor`); its unstar
  icon is now filled too.
- **"Z zvezdico" view (recorded choice):** unstarring removes the row at once with the undo toast (the existing
  `staysInView` rule and server-token undo). The Unread "kept row" mechanism is not reused: it is Unread-specific state
  keyed to the view's query, and the undo toast gives the same safety for less code. If the open thread leaves, the shell opens the next one (TASK-035-1).
- **Key "s":** toggles the focused row, else the open thread; same guards as the other list keys (`listKey`: not while typing,
  in a dialog or composer, with a modifier, during IME composition, or held down). No effect in Trash and Junk.
- **Phones:** no hover, so the filled star of a starred row stays tappable; starring an unstarred row is by selection and the bulk
  bar. Long-press menu out of scope.

## Design
Web only. Token `star` (light `#9A6700`, dark `#E3B341`, ≥ 3:1 on paper, surface, hover and selected; unit-tested) in
`@dt-mail/tokens`, `docs/design/DESIGN.md` and `globals.css`. `Icon` gets `filled`. No API, ADR or migration change.

## Tests
- Unit: `quickActions` order and views, hover star offered exactly where the bulk bar offers one; `listKey` for "s"; token contrast.
- E2E (`row-star.spec.ts`, desktop + phone project, mocked api): hover bar star then filled mark, no thread, no selection;
  tooltip text and key; date star unstars, hit area ≥ 32 px, selection and range anchor intact; "s" on a focused row and
  on the open thread, never in the search field; Z zvezdico removal and undo; bulk star; no star in Trash; phone tap.
- IMAP `\Flagged` write-back: covered by the existing integration tests (no change).
- Screenshots light and dark, desktop and phone: `docs/tasks/TASK-034c/` (`TASK_SHOTS=1`).

## Must not touch
API, worker, `docs/HANDOFF.md`, `docs/tasks/README.md`.
