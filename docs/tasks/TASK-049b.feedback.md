# TASK-049b feedback
Status: DONE (pending CI `ci-ok` and review)

## What I implemented
- `ThreadView.tsx`: toolbar is an `@container`; `ActionButton` is `shrink-0 whitespace-nowrap justify-start`, the icon sits in
  `[data-toolbar-icon]` which alone takes `text-star` when starred; labels use `@max-[…]:sr-only` by priority (`low` for
  mark unread + star). Tooltip always on. Summary button and Back button got nowrap/shrink-0 too.
- Cause of the "icon far from label": a flex-shrinking button with centred text; the label wrapped inside a shrunken box.

## Files changed
ThreadView.tsx; e2e: toolbar-polish.spec.ts (new), toolbar-polish-shots.spec.ts (new, needs `SHOTS_DIR`), toolbar-state.spec.ts
(colour of the icon, not the button); docs.

## Screenshots (docs/tasks/TASK-049b/, fixture mail only, starred thread, AI on)
`{before,after}-{wide(1700),medium(1280),narrow(1000),tablet(768),phone(412)}-{light,dark}.png`; `-panel` variants for wide and
medium with the assistant panel open. Before reproduces the Owner's screenshots (wrapped labels, yellow label); after: one line,
neutral labels, icon-only below the thresholds.

## Test results (this session)
- Local e2e: toolbar-state, toolbar-polish, unread-sticky, threads, row-star specs pass (desktop + mobile).
- Full suite left to CI.
