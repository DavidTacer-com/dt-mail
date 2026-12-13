# TASK-062 — Swipe a row on the phone
Depends on: TASK-015 (thread list), TASK-034 (quick actions), TASK-018h (Drafts discard), TASK-023-1 (delete forever)
Read first: docs/00-MANIFEST.md, `ThreadList.tsx`, `_lib/swipe.ts`

## Goal
Owner's wish: swiping a row LEFT in the thread list on a phone reveals two buttons, Archive and Delete (trash). No swipe
right. iOS Mail style: the row follows the finger and snaps open.

## Behaviour
- Touch only (`pointerType === "touch"`), no new dependency: pointer events, `touch-action: pan-y` on the row so vertical
  scrolling stays the browser's. Direction locks after 10 px (vertical wins ties); the pointer is captured only once the
  swipe is horizontal. A touch within 24 px of either screen edge never starts a swipe (drawer, system back).
- The row follows the finger left up to the buttons' width and snaps open past half or on a flick (> 0.5 px/ms), else back.
  A swipe right only closes an open row; on a closed row it does nothing.
- One row open at a time. A tap anywhere else, a scroll, a selection, or a tap on the open row closes it (that tap opens
  nothing). No swipe while a selection exists (range select, long-press on the checkbox slot keep working: a touch that
  starts on the checkbox slot, expand chevron or row star is never a swipe).
- Buttons run the existing action with the existing toast (Archive and Delete undo; Delete forever and Discard draft ask first).
- Views offer only what they already do: Inbox/Starred/Sent: Archive + Delete; Archive and Junk: Delete (to Trash);
  Trash: Delete forever; Drafts: Discard draft only.
- Accessibility: the buttons exist only while the row is moved, are labelled "<action>: <subject>", and the hover bar,
  checkbox, keys and the reading pane's actions stay the non-swipe ways. The buttons are not shown on `md` and wider.

## Tests
`_lib/swipe.test.ts` (rules), `e2e/swipe.spec.ts` (mobile project, real touch events via CDP).
