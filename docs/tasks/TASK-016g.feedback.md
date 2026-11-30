# TASK-016g feedback — act on any message

Spec: `TASK-016g-message-actions.md`. Web only; no api, ADR or migration change.

## Proof (this session)
- `pnpm lint`, `pnpm typecheck`: clean. `pnpm test`: all unit tests pass (new `format.test.ts`).
- `pnpm test:e2e` (full, desktop + phone): 520 passed, 0 failed, before the last two small changes below; after them
  `message-actions`, `thread-view`, `shell`, `compose`, `forward` re-run: 102 passed.
- Not run locally: stack E2E (`e2e-stack`, needs the Docker stack); no change to it, CI runs it.

## Found while building
- Escape in the "⋮" panel also closed the conversation on a phone (the list's Escape handler); the panel now calls
  `preventDefault`, which that handler respects.
- On a phone a long Cc line widened the whole page (the reading pane is a grid item without `min-w-0`; a truncated line
  still counts for intrinsic width). Fixed in `MailShell`; the phone test asserts no horizontal overflow.
- Relative time with `numeric: "auto"` says "včeraj"; the Owner asked for "pred 1 dnevom", so `numeric: "always"`.

## Design review (own pass over the screenshots in `TASK-016g/`)
Desktop: the date reads as Gmail's, muted, one line; reply arrow and "⋮" are quiet 36 px icon buttons aligned right of it,
"⋮" gets the selected background while open; the panel hangs under it with the app's control radius and shadow, rows
40 px. Phone: short date, 44 px icon buttons, sheet at the bottom with backdrop, 44 px rows, safe-area padding; nothing
overlaps the dock (the composer replaces the screen when it opens). Dark: panel and hover tokens as elsewhere.
Left as is: the header row of a message with a very long sender name truncates the name, never the date or buttons.
