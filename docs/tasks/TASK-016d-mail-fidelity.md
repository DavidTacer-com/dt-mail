# TASK-016d — HTML mail fidelity
Depends on: TASK-016b (ADR-034), TASK-016c (ADR-036)
Read first: ADR-025, ADR-028, ADR-034, ADR-036, docs/technical/web.md §Thread view, docs/design/DESIGN.md,
`packages/mail-html`, `apps/web/app/_lib/mail-frame.ts`, `apps/web/app/_lib/mail-adapt.ts`

## Why (Owner feedback on prod, 2026-11-29, dark theme, a social-network notification in DT Mail vs Outlook)
1. A hidden preheader shows as a narrow column with one letter per line left of the content; Outlook hides it.
2. Bordered cards lose their borders; image boxes with width/height lose their size while remote images are blocked.
3. The body renders in our serif; Outlook uses the mail's own font stack (a system sans stack).
4. A blocked logo shown as alt text in a thin box is acceptable: match Outlook's look.
The real mail is never asked for or stored: synthetic fixtures with the same structure only.

## Scope
1. Hidden content stays hidden (every technique: `display: none`, `visibility: hidden`, `opacity: 0`, `mso-hide: all`,
   `max-height: 0` / `height: 0` with `overflow: hidden`, `font-size: 0` with hidden text, `width: 0`, `max-width: 0`,
   on td/div/span): reduced to `display: none` by the sanitiser (`packages/mail-html`; the text stays for the snippet
   builder, ADR-038) and removed by the client before rendering, also for bodies stored before. No
   zero-width or one-character-wide box ever renders text vertically (client guard after layout).
2. Borders (shorthands, side longhands, per-corner radii, table `border`) stay; in the dark theme their colours are
   remapped, card frames included (supersedes that part of ADR-036). Blocked images keep their box (width/height or
   inline pixel sizes, aspect ratio) as an empty box with a subtle outline and the alt text, Outlook-like; trackers and
   images with neither size nor alt take no room.
3. Font: keep the mail's own font-family when it is a safe stack (family names only; no `@font-face` or remote fonts
   can survive), add a generic family to a stack without one, keep `<body>` styles as a `<div>`. Plain text and HTML
   without a font: the app's sans (Source Sans 3) — decided with the design reviewer, recorded in ADR-039.
4. Security unchanged: ADR-028 sandbox and CSP, sanitiser allow-list for everything else.

## Must not touch
`apps/api`, `packages/db`, `packages/api-client` (generated), `docs/HANDOFF.md`, `docs/tasks/README.md`. No migration.

## Allowed dependencies
None new (`@dt-mail/mail-html` becomes a workspace dependency of `apps/web` for `./hidden`; `./fixtures` for tests).

## Tests
- Unit (`packages/mail-html/src/fidelity.test.ts`): each hiding technique on div/span/p/td, the `hidden` attribute, look-
  alikes that must stay (font-size:0 column wrapper, height:0 alone, opacity 0.5); stored-body remnants; borders and
  radii; blocked image attributes; long font stack on body, generic family, no remote fonts.
- E2E (`apps/web/e2e/mail-fidelity.spec.ts`, desktop + mobile, light + dark): notification and newsletter fixtures through
  the sanitiser — no preheader, no stacked text, card borders (remapped in dark), placeholder boxes with the right ratio,
  no broken-image icon, mail font; stored-body remnants; squeezed columns; our sans for fontless mail.
- Existing security tests (worker `bodies.test.ts` corpus, `mail-security.spec.ts`, ADR-028) stay green.
- Screenshots before/after, desktop + mobile, light + dark (`docs/tasks/TASK-016d/`); design review against Outlook.

## Acceptance criteria
All of the above; `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int && pnpm test:e2e`.
