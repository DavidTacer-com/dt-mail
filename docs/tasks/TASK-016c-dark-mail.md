# TASK-016c — Outlook-like dark rendering of HTML mail
Depends on: TASK-016b (ADR-034)
Read first: ADR-028, ADR-034, docs/technical/web.md §Thread view, docs/design/DESIGN.md

## Why (Owner feedback on prod after TASK-016b, dark theme, desktop)
HTML mail with its own colours renders as a light "paper" block inside the dark app — it still "looks like an iframe";
one sender's text sits flush against the left edge. In Outlook for Mac (dark mode) the same mail blends in: light
backgrounds dark, dark text light, coloured links/buttons keep their hue with readable contrast, images untouched, and a
per-message sun icon shows the original colours. The light theme looks fine and stays.

## Scope
1. Dark theme: adapt HTML mail colours instead of the paper block. Walk the sanitised frame document from the parent
   (allow-same-origin, no scripts — ADR-028 unchanged), read computed `background-color`, `color`, `border-color`
   (covers `bgcolor`/inline colours), remap perceptually (OKLCH): light backgrounds → dark surfaces near the app's
   tokens, dark text → light text, saturated colours keep hue with lightness adjusted to WCAG AA against their new
   background; transparent stays transparent; images untouched (backing for a transparent logo that would vanish).
   Re-run after "show images" and on theme change; no flash of the light version.
2. Per-message toggle in the header (sun/moon, "Prikaži v izvirnih barvah" / "Show original colours"): adapted ⇄
   original (light paper as now); remembered per sender in localStorage (best effort).
3. No card look in either theme; inner padding for mails whose content touches the edge.
4. Plain-text and colourless HTML keep the TASK-016b theme rendering.
5. New ADR superseding ADR-034's colour rule (ADR-036).
6. Proof: before/after screenshots (desktop + mobile, dark + light) on synthetic transactional fixtures; contrast check
   in tests (≥ 4.5 for body text after adaptation); toggle e2e; hostile-HTML tests pass; design review PASS.

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client` (generated), `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
None new (OKLab conversion written in `apps/web/app/_lib/mail-colours.ts`).

## Acceptance criteria
All of the above; `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int && pnpm test:e2e`.
