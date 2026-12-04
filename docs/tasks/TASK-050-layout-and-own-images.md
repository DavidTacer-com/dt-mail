# TASK-050 — The app shell never scrolls; own sent mail shows its images
Depends on: TASK-016 (reading), TASK-030c (image proxy), TASK-046 (sticky "Novo sporočilo"), TASK-018e (docked composer)
Read first: docs/00-MANIFEST.md, ADR-028 (and its TASK-050 amendment), `MailShell.tsx`, `MessageCard.tsx` (`Body`)

## Goal
Owner (2026-12-04, screen recording, desktop, DT Mail installed from Chrome on macOS, three panes):
1. Scrolling the open thread, or reaching the end of a long thread or of the list, moves the whole app up inside the window:
   the sidebar logo and "Novo sporočilo" scroll away and a black band shows under the app, until it jumps back.
2. In a conversation the user's own message (the Sent copy) says "Zunanje slike so skrite …" and the signature logo shows only
   an alt box.

## Scope (web only; no API, no migration)
1. Shell: `html, body { height: 100%; overflow: hidden; overscroll-behavior: none }`. The root grid keeps rows
   `minmax(0, 1fr)` (was `1fr`/`auto`, whose automatic minimum lets a pane's content stretch the row), columns
   `minmax(0, 1fr)`, is `relative overflow-hidden` (absolute descendants cannot extend the document) and stays `h-dvh`
   (dvh follows iOS Safari's address bar, the installed app and standalone mode; the safe-area paddings are unchanged).
   `main` and the sidebar `aside` get the same bounded rows and `overflow-hidden`. The thread list and the reading pane get
   `overscroll-behavior: contain` (the sidebar already had it), so momentum scrolling past a pane's end changes nothing else.
2. Own mail: the API adds `ownCopy` to the message meta (a location in the mailbox's Sent or Drafts folder; by location, not by
   the forgeable From header). `Body` starts with `images = "shown"` when `ownCopy`; everything else, a received message with a
   forged own From included, starts `"blocked"`. ADR-028 amended.

## Decisions already made
- Small API change (additive field, OpenAPI regenerated); `images=shown` is already honoured per message.
- Phone: list and thread stay full screen in the same bounded grid; the floating compose button (fixed) and TASK-046's sticky
  "Novo sporočilo" (inside the sidebar's non-scrolling top block) are untouched.

## Tests
- `layout-scroll.spec.ts` (desktop project; 1440, 820 and 390 wide, short windows): scrolls the list, an open thread and the
  sidebar to their end and wheels past it; the document's `scrollTop` stays 0, its scroll height equals the window, the shell
  is exactly the window height, the compose button stays in the viewport; root `overscroll-behavior: none` /
  `overflow: hidden`, each pane `overscroll-behavior: contain`.
- `own-images.spec.ts`: an own copy and a received message with a forged own From, both with remote images: the forged one keeps
  the banner and loads nothing; opening the own copy loads its image through the proxy at once, no extra banner.
- `mail.int.test.ts`: `ownCopy` is true for the Sent and Drafts copies, false for received ones.

## Must not touch
worker, migrations, HANDOFF, the task index.

## Acceptance criteria
- The document never scrolls at any width; only the sidebar list, thread list and reading pane scroll, and not past their end.
- Own and draft messages show remote images; received ones stay blocked until "Prikaži slike".
- `pnpm lint`, `pnpm typecheck`, the full e2e suite pass (CI).
