# TASK-016b — Native-looking message body
Depends on: TASK-016 (thread view, ADR-028)
Read first: docs/technical/web.md §Thread view; docs/design/DESIGN.md; ADR-026, ADR-028

## Why (Owner feedback after the first real use, dark theme, desktop)
The HTML body renders as a light card with a border and its own inner scrollbar: it "looks like an embedded iframe
widget, not like a mail UI".

## Scope
1. **Height = content.** The iframe grows to the full height of its content; no inner scrollbar, the thread pane is the
   only scroller. Existing allow-same-origin sizing (ResizeObserver on the frame's document + load/images complete), a
   sane cap (20 000 px) and inner scroll only above it. Re-measure after "Prikaži slike" and on width changes.
2. **No card look.** No border, radius or shadow; the body sits in the message like text. ADR-028's sandbox and CSP
   unchanged.
3. **Theme.** Plain-text mail and HTML mail that sets no colours render in the app's theme colours (dark in dark mode).
   HTML mail that sets its own background/colours renders on a calm light "paper" surface edge-to-edge within the
   message width, never with grey washed-out default text (check contrast). Mail colours are never inverted.
4. **Wide content.** No horizontal page scroll; wide tables scroll horizontally inside the body only.

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client` (generated), `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new.

## Tests
- Unit: colour detection, look per theme (no inversion), only hex colours reach the frame CSS, wrapper/overflow CSS.
- E2E (`mail-body.spec.ts`, desktop + mobile): long mail has no inner vertical scrollbar and no card; height follows
  content after images load and on resize; theme vs paper colours; theme switch repaints; wide table scrolls by itself,
  no sideways page/pane scroll. TASK-016 hostile-HTML tests (`mail-security.spec.ts`) still pass.
- Screenshots before/after: desktop + mobile, light + dark (`docs/tasks/TASK-016b/`).

## Acceptance criteria
- All of the above; all checks pass:
  `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int && pnpm test:e2e`.
