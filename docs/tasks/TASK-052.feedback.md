# TASK-052 feedback
Status: DONE (pending CI and Owner's judgement of the look)

## Models used
Lead agent only, no subagents.

## What I implemented
Migration 0045 + `/announcements` api (ADR-073), web catalogue/host/dialog/pixel-art tree, i18n sl/en, mock-api support,
unit + integration + e2e tests, docs (ADR-073, technical database/api/web).

## Screenshots (fixture data, clock fixed to 24 Dec 2026)
- Desktop light: `docs/tasks/TASK-052/greeting-desktop-light.png`
- Desktop dark: `docs/tasks/TASK-052/greeting-desktop-dark.png`
- Phone light: `docs/tasks/TASK-052/greeting-phone-light.png`
- Phone dark: `docs/tasks/TASK-052/greeting-phone-dark.png`
Tree: see Review round 2 (the first ink-block tree was replaced). The shots freeze the twinkle.

## Review round 1 (Owner, via coordinator)
Logo moved to the top-left corner (1.5x the logo grid, about 70% of the earlier size, level with the X, 20 px in from the
edge); the tree stays centred. Screenshots refreshed.

## Review round 2 (Owner-approved mockup, via coordinator)
Tree replaced: 9x12 grid of square cells with a gap (22 px / 3 px on desktop, 16 px / 2 px on phone), gold star with a soft
glow, green (dark #2f8f4e, light #2a7d45), red ornaments #e5383b, trunk (dark #8a7d6b, light #6b5d4b). Colours are
`--dt-greet-*` tokens in `globals.css` (light + dark). The star and two ornaments twinkle gently; no animation under
reduced motion. Logo, layout, dates and dismissal unchanged. Screenshots refreshed; the spec still passes (28 runs incl. shots).

## Proof (this session)
- `pnpm vitest run --config vitest.int.config.ts apps/api/src/announcements`: 8 passed (local Postgres 16; Docker Hub was rate-limited).
- `pnpm vitest run packages/i18n apps/web/app/_lib/announcements.test.ts apps/web/app/_lib/api apps/api/src/openapi.test.ts`: 41 passed.
- `playwright test e2e/announcements.spec.ts` (desktop + mobile, production standalone build): 24 passed.
- `pnpm lint`, `pnpm typecheck`, `pnpm api:check`: clean.
- Preview absent from the production bundle: `grep -rlE 'get\("announce"\)' .next/static .next/standalone` found nothing, while
  `holiday-2026` is present; the e2e "preview does nothing in the shipped build" passes.
- Deliberate break NOT RUN for the date window beyond the exact-edge unit tests.

## Deviations / notes
- Preview is dev-only (NODE_ENV), so e2e uses `page.clock.setFixedTime` instead of the parameter.
- Any open composer blocks the dialog (not only one with unsaved text): simpler and never over a composer.
- The api caps dismissals at 200 per user (not in the brief) to bound rows.
- Dev preview screenshots were taken from the production build with a fixed clock, not via `?announce`.
