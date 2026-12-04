# TASK-050 feedback
Status: DONE locally (pending CI `ci-ok` and review)

## Models used
Lead only (no subagents).

## What I implemented
- `globals.css`: `html, body` are `height: 100%; overflow: hidden; overscroll-behavior: none`.
- `MailShell.tsx`: root grid `relative overflow-hidden`, rows `minmax(0,1fr)`, columns `minmax(0,1fr)`; `main` and `aside` bounded
  and `overflow-hidden`. `ThreadList.tsx`, `ThreadView.tsx`: the scrolling panes get `overscroll-contain`.
- `MessageCard.tsx` `Body`: `images` starts `"shown"` for `meta.isSelf || meta.draft`. ADR-028 amended (no new ADR number).

## What I could not reproduce
Headless Chromium (Playwright, Pixel 7 and desktop) does not move the document in the old build: with 120-paragraph mail the
reading pane scrolled 5790/583 px while `document.scrollingElement` stayed at 640/640 and `scrollTop` 0. The Owner's symptom (app
moves up, black band, jumps back, installed Chrome app on macOS) matches the root's elastic overscroll (rubber band) chained
from a pane: the pane had no `overscroll-behavior` and the root had none either. That is the cause I fixed, with the bounded
grid and `overflow-hidden` as defence in depth. A headless wheel cannot show the bounce, so the e2e asserts the computed
`overscroll-behavior` / `overflow` and the document's size; the visual proof needs the Owner's Mac (please confirm there).

## Screenshots (docs/tasks/TASK-050/, fixture mail only)
`own-images-before.png` (own message: banner, alt box) and `own-images-after.png` (own message: image shown — the mock proxy serves a transparent pixel, so it is a blank 120×40 box — banner only on
the received one). There is no before/after pair for the layout: the old build looks the same in a still frame.

## Test results (this session)
- `layout-scroll.spec.ts` + `own-images.spec.ts` (desktop): 4 passed. `own-images.spec.ts` against the old source: failed
  (`Expected: 1, Received: 0` image loads). `layout-scroll.spec.ts` was not re-run against the old build after I added the
  computed-style assertions; those assertions fail there by construction (old root had `overscroll-behavior: auto`).
- Neighbours (desktop + mobile): `thread-view`, `shell`, `small-fixes`, `threads`, `mail-body`: 112 passed.
- CI runs the full suite.
