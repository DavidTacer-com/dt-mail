# TASK-035 feedback
Status: part 1 DONE in a PR to `dev` (stream C11); part 2 follows in its own PR.

## Models used (part — tier — subagent yes/no)
- Part 1: plan, implementation, tests, docs — high — no (lead session).

## Pipeline
PR run: see the PR. No deploy (ADR-019).

## Part 1 — open the next conversation (`TASK-035-1-open-next.md`)

### What I implemented
- `_lib/open-next.ts`: `nextOpen` (below, else above, skipping the action's other threads; null when none is left;
  undefined when the open thread is not removed), `advancePlan` (side by side opens it, single pane closes), and the
  `useListOrder` store (the list's order as shown, a pending focus target, the advanced-to id).
- `MailShell` `useAdvance`: called by the thread toolbar, the row hover actions, the bulk bar and Empty Trash before the
  action runs; `router.replace` with or without `thread=`; side by side from 1280 px (`xl`, the layout's own breakpoint).
- `ThreadList` publishes its order, takes the pending focus once the row is shown (the list is hidden below 1280 px until
  the conversation closes), and passes `onRemove` to rows, the bulk bar and the Empty Trash bar.
- `ThreadView` hands a removing action to the shell, skips its subject focus when it was opened by an advance, and in
  search results uses the results' action rules (it used the page view's before).
- Hover bar: `:hover`, focus on the row's link or buttons, or `:focus-visible` on the checkbox (was `focus-within`, so a
  script's focus after a mouse action showed the bar on a row the pointer was not on). Hidden by opacity +
  `pointer-events: none` instead of `display`. The checkbox shows on `:focus-visible` (was `:focus`).

### Deviations
- The first try showed the bar with `group-has-[:focus-visible]` and `display: none`: Tab from a row's link then went
  to `<body>` in Chromium (the rule turned off while focus moved). Switched to opacity, so the buttons stay focusable;
  screen readers now always reach a row's actions.
- `quick-actions.spec.ts` (Unread view): on desktop the bulk archive of the open kept row now opens the next unread
  thread, which marks it read (as opening always does); the test follows that.
- `thread-view.spec.ts`: "archive from the conversation closes it" became "opens the next one".

### Test results (this session, 2026-11-29)
- `pnpm lint && pnpm typecheck && pnpm test`: exit 0 (web: 60 files, 720 tests passed; `open-next.test.ts` 11 passed).
- `pnpm build` (web) done; full `playwright test`: 353 passed, 153 skipped, 0 failed (5.4 min).
  `open-next.spec.ts`: 12 passed, 12 skipped (desktop-only and phone-only cases).

### Deliberate breaks
1. `nextOpen` no longer looked below (`&& false` in the first loop) → `open-next.test.ts`: 5 failed (below, bulk skip,
   not in the list, both `advancePlan` cases); restored → 11 passed.
2. The bar back on `group-focus-within` → `open-next.spec.ts` desktop: 3 failed ("toolbar Archive …", "never on a row
   only focused", "slides under a still pointer": `Expected: false, Received: true`); restored → 11 passed.

### NOT RUN
- `pnpm test:int`, stack E2E: no api/worker/db change.
- Design review: asked for part 2 only.

### Docs updated
`docs/technical/web.md` §Thread list, spec `TASK-035-1-open-next.md`, screenshots `docs/tasks/TASK-035/*-archive.png`.

### Open questions / risks
- The next thread opened by an advance is marked read on open (as any opened thread). Gmail does the same with
  auto-advance.
- A failed action brings the row back but the reading pane stays on the thread it advanced to.
