# TASK-016f — Reading pane width and the contrast of blocked-image alt text
Depends on: TASK-016b (ADR-034), TASK-016c (ADR-036), TASK-016d (ADR-039)
Read first: ADR-028, ADR-034, ADR-036, ADR-039, docs/technical/web.md §Thread view, docs/design/DESIGN.md,
`apps/web/app/_components/{ThreadView,MessageCard,MailFrame}.tsx`, `apps/web/app/_lib/{mail-frame,mail-adapt,mail-colours}.ts`

## Why (Owner feedback on prod, 2026-11-29, a commercial newsletter, light and dark)
1. The thread content (subject, header, message) stops at a 560 px column and leaves a large empty band on the right of
   the reading pane, while the toolbar spans the full pane. "Why not the whole width, like Outlook?"
2. In the light theme a blocked logo's alt-text box on the mail's black header band is nearly invisible: dark grey on
   black (the TASK-016d placeholder takes its colours from the frame's ink, not from what is behind it).
The real mail is never asked for or stored: a synthetic newsletter with the same structure only.

## Scope
1. **Width.** HTML mail uses the reading pane's full width minus the normal gutters; fixed-width newsletters (600–700 px)
   are centred or left-aligned as their own CSS says. Subject, sender header, image notice (and draft row, attachments,
   reply buttons) align with the body's edges. Plain-text mail and our own quoted text keep a comfortable line length,
   left-aligned in the full-width pane. Mobile, tablet, desktop and 2560 px checked; the wide-screen cap is decided with
   the design reviewer and recorded (ADR-047: no cap; text measure 29 em, ≤ 72 characters).
2. **Alt-text contrast.** The placeholder's text and outline colours are computed against the actual ground behind it
   (nearest ancestor with a background colour, composited, else the mail's/frame's background), with the OKLab logic of
   ADR-036: text WCAG AA for its 12 px size in both themes whatever the mail's background; the outline visible.
3. Security unchanged: ADR-028 sandbox and CSP, sanitiser untouched.

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client` (generated), the sanitiser, `docs/HANDOFF.md`,
`docs/tasks/README.md`. No migration.

## Allowed dependencies
None new.

## Tests
- Unit (`mail-colours.test.ts`): `placeholderInk` on black, white, brand colours (mid-tones included), a gradient's
  fallback colour, our surfaces and every grey step: text ≥ 4.5:1 on the rounded RGB value, outline ≥ 1.5:1, light on
  dark and dark on light, muted rather than pure. `mail-frame.test.ts`: the text measure.
- E2E (`reading-width.spec.ts`, desktop at 1280/1920/2560 + mobile, light + dark): subject, header, notice and frame share
  the pane's edges; the 640 px layout centred and unscaled when it fits; no sideways scroll; plain text left-aligned,
  ≤ 29 em, longest rendered line ≤ 72 characters (counted); every blocked logo's alt text ≥ 4.5:1 and outline ≥ 1.5:1
  against its ground, the light theme's grounds exactly as the sender painted them (ancestor's black, gradient fallback),
  12 px on screen when the layout is scaled; scroll covers in the mail's own ground.
- Existing `mail-fidelity`, `mail-body`, `mail-dark`, `mail-security` specs and the worker sanitiser corpus stay green.
- Screenshots before/after (`docs/tasks/TASK-016f/`, 834/1280/1920/2560 + mobile, light + dark); design review.

## Acceptance criteria
All of the above; `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:e2e`;
`pnpm test:int` in CI.
