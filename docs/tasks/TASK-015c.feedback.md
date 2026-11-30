# TASK-015c feedback
Status: DONE (stream C19).

## Models used
- Plan, implementation, tests, docs — standard tier — no (lead session).
- Design review (independent reviewer, screenshots + DESIGN.md) — standard tier — yes.

## What I implemented
- `_lib/range-select.ts` (pure): `span`, `toggleOne`, `rangeSelect` (anchor stays; checked target unchecks the range;
  no or vanished anchor → plain toggle), `extendSelect` (Shift+↑/↓: follows focus from the anchor, shrinks toward it).
- `list-keys.ts`: Shift allowed only with ↑/↓ (`extendUp`/`extendDown`); new `toggle` (Space, no repeat); all other
  guards unchanged.
- `ThreadList.tsx`: anchor ref; `Row.onPick`; Shift/Cmd/Ctrl-click on the text never opens the thread; `mousedown`
  with Shift prevented (no text highlight) and the click clears any text selection; plain arrows move the anchor;
  Shift+arrows extend without opening the thread; Space toggles the focused row link.
- Docs: spec, `docs/technical/web.md` §Range selection and §List keys.

## Test results (this session, 2026-11-30)
- `pnpm lint` exit 0; `pnpm typecheck` exit 0; `pnpm test`: 66 files, 850 tests passed (`range-select.test.ts`, `list-keys.test.ts`: 40 passed).
- `pnpm build` exit 0.
- E2E: `range-select`, `list-keys`, `threads`, `quick-actions`, `unread-sticky`, `domain-view`, `open-next` on desktop and mobile: 122 passed, 58 skipped by layout. CI runs the full suite.

## Design review
Independent reviewer, round 1: PASS (visibility 8, consistency 8, composition 8, accessibility 7). No stray text highlight;
bulk bar does not move rows. Notes (no change): the focus ring on the last-clicked checkbox is the app's one focus style;
the hover pill on the pointer row is the existing pattern. Screenshots: `docs/tasks/TASK-015c/`.

## NOT RUN
- `pnpm test:int`, stack E2E: no api/worker/db change.

## Open questions / risks
- Shift-click/Cmd-click on a row's text is always handled, so Ctrl-click no longer opens a new tab from a row.
