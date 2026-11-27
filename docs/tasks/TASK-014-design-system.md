# TASK-014 — Design system and app shell
Depends on: TASK-001 (monorepo), ADR-009, ADR-013, ADR-023
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-009, ADR-013, ADR-023, ADR-026), docs/02-ARCHITECTURE.md §7.3,
docs/design/BRIEF.md, docs/design/DESIGN.md, docs/technical/web.md

## Goal
The web app has its own visual identity (direction A · Papir, chosen by the Owner) and an app shell: sidebar with
views, counts and mailboxes, list and reading panes that adapt from phone to desktop, light/dark and tenant theme,
Slovenian and English. TASK-015/016/018 fill the panes.

## Scope
### 1. Design (before code)
- Style tiles for 2–3 directions, independent design review, Owner's pick → `docs/design/BRIEF.md`, `DESIGN.md`.
### 2. Tokens (`packages/tokens`)
- Colour tokens for light and dark (`paper`, `surface`, `hover`, `line`, `ink`, `muted`, `selected`, `chip`, `chipInk`,
  `notice`, `inverse`, `brand`, `danger`), fonts, sizes, radius; `cssVariables(theme, overrides?)`, `cssText`,
  `sanitizeOverrides` (tenant colours: known tokens, `#rrggbb` only).
### 3. i18n (`packages/i18n`)
- Shell strings in `sl` and `en`; `{name}` parameters; `tn()` with CLDR plural forms (Slovenian one/two/few/other).
### 4. Shell (`apps/web`)
- `/` → `/mail/inbox`; `/mail/[view]` prerendered for the seven views, others 404.
- Sidebar: DT Mail lockup, compose button (wired in TASK-018), views with counts, mailboxes, sync state, theme
  (system/light/dark) and language (SL/EN) preferences.
- Panes: ≥ 1280 px three panes; 768–1279 sidebar + list; < 768 top bar, list, drawer, floating compose.
- Theme before first paint (no flash), persisted preferences, tenant colours from `/me`.
- API seam: `MailApi` with the endpoint shapes agreed with the coordinator; a fake with synthetic data until streams
  A/B ship `/me` (theme), `/mailboxes`, `/views`.
### 5. E2E
- `pnpm test:e2e` (Playwright, desktop + mobile), CI job `e2e`; proof screenshots.

## Decisions already made (do not re-decide)
- Gmail interaction patterns, own look (ADR-009); direction A · Papir and fonts (ADR-026).
- Web talks to `/api/v1` only through the typed client / `MailApi` (ADR-013); no feature logic in Next.js server code.
- Stack: Next.js, Tailwind, TanStack Query, Zustand, Playwright (fixed stack); `@fontsource/*` (ADR-026).

## Tests
- Unit: token contrast pairs ≥ 4.5:1 in both themes; override validation; plural forms; fake API shapes and failure;
  relative time; theme resolution; tenant CSS.
- E2E: redirect, nav + counts, view switch, theme persistence and system theme, language switch, error state, skip
  link, 404, mobile drawer (Esc, focus return, navigate closes), no horizontal overflow, no console errors.

## Must not touch
`apps/api`, `apps/worker`, `packages/db`, `packages/api-client` (generated), `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Allowed dependencies
`@tanstack/react-query`, `zustand`, `@playwright/test` (fixed stack); `@fontsource/literata`, `@fontsource/source-sans-3`
(Owner, ADR-026). Anything else: ask first.

## Acceptance criteria
- Shell renders on desktop and mobile in light and dark (screenshots in `docs/tasks/TASK-014/`).
- All checks pass: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int && pnpm test:e2e`.
- Feedback written (`TASK-014.feedback.md`), every deviation listed; docs updated (`web.md`, `monorepo.md`, `DESIGN.md`).
