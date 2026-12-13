# TASK-062 feedback
Status: DONE (waiting for CI)

## Product decisions (Owner unavailable; mine)
- Swipe actions are Archive + Delete only. In views where Archive is not the view's move (Archive, Junk, Trash) only
  Delete is shown (Trash: Delete forever, with its existing confirm); Drafts: Discard draft only (with its confirm).
  No Restore / Move to Inbox / Not spam button: the wish named two buttons and the hover bar keeps the rest.
- Touch only, any width (a touch tablet gets it too); the buttons are hidden from `md` up where the hover bar exists.
- Delete uses the danger colour, Archive the ink colour; labels reuse existing `action.*` strings, so no new i18n keys.
- Swipe is off while a selection exists; a touch starting on the checkbox slot, chevron or star never swipes.
- Edge guard of 24 px for the drawer / system back gesture (the shell has no edge-swipe handler of its own today).

## Implementation
`_lib/swipe.ts` (pure rules), `ThreadList.tsx` `Row` (pointer handlers, buttons, `swiped` state in the list). No migration,
no dependency, no API change.

## Test notes
- Playwright's synthetic touch needs a hold before touchEnd: a flick starts a fling and the next tap only stops it (no click).
  The spec holds 150 ms before lifting. Not verified on a real phone.
