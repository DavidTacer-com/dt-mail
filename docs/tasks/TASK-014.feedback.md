# TASK-014 feedback
Status: DONE — Built (shell with a fake API; real endpoints follow from streams A/B).

## Models used (part — tier — subagent yes/no)
- Design research, style tiles, tokens, shell, tests, docs — high — no (lead session, stream C).
- Style-tile reviews (2 rounds) — high — yes (independent reviewer, screenshots + brief only).
- Code review (Review round 1) — high — yes (fresh context, read the diff, ran the suites).
- Design review of the built shell — high — yes (screenshots vs the approved tile).

## Pipeline (CI duration, deploy duration, runs triggered)
- New CI job `e2e` (`needs: verify`): builds web and its packages, installs Chromium, runs `pnpm test:e2e`. Duration:
  see the PR run (filled in by the coordinator at merge if it differs).
- No deploy (a push to `dev` starts no workflow, ADR-019).

## What I implemented
- Design: three directions as style tiles, two independent review rounds, Owner picked **A · Papir**
  (`docs/design/BRIEF.md`, `DESIGN.md`, ADR-026). Logo: the Owner's DT mark rebuilt from the supplied raster, plus a
  block-built "mail" with the green block as the i's dot.
- `@dt-mail/tokens`: light/dark colour tokens, fonts, sizes, radius; `cssVariables`, `cssText`, `sanitizeOverrides`.
- `@dt-mail/i18n`: shell strings sl/en, `{name}` parameters, `tn()` with CLDR plural forms.
- `apps/web`: `/` → `/mail/inbox`; seven prerendered views, others 404; sidebar (lockup, compose, views with counts,
  mailboxes, sync state, theme and language preferences as radio groups); list pane with view title and unread count;
  reading-pane empty state; mobile top bar, drawer (modal, Esc, focus return, background inert) and floating compose;
  load error with retry; theme before first paint; tenant colours; skip link.
- API seam `MailApi` with the endpoint shapes agreed with the coordinator (`/me` theme, `/mailboxes`, `/views`) and a
  fake with synthetic data (`?fake=fail|slow|tenant`).
- `pnpm test:e2e` (Playwright, desktop + mobile, against the standalone server) and CI job `e2e`.

## Files changed (path — why)
- `packages/tokens/src/index.ts`, `index.test.ts` — tokens, overrides, contrast tests.
- `packages/i18n/src/{index.ts,sl.json,en.json,index.test.ts}` — strings, parameters, plurals.
- `apps/web/app/layout.tsx`, `globals.css`, `page.tsx`, `mail/[view]/page.tsx` — fonts, theme CSS, routes.
- `apps/web/app/_components/{MailShell,Sidebar,BrandMark,Icon,Providers}.tsx` — the shell.
- `apps/web/app/_lib/{ui-store,i18n,tenant-theme}.ts`, `api-context.tsx`, `api/{types,fake,index}.ts` (+ tests).
- `apps/web/e2e/{shell,screenshots}.spec.ts`, `playwright.config.ts`, `package.json`, `tsconfig.json`.
- `package.json` (`test:e2e`), `.github/workflows/ci.yml` (job `e2e`), `.gitignore`, `pnpm-lock.yaml`.
- Docs: `docs/design/{BRIEF,DESIGN}.md`, `docs/technical/{web,monorepo,README}.md`, ADR-026, this spec + feedback,
  screenshots in `docs/tasks/TASK-014/`.

## Deviations from the task (and why)
- The shell runs on a fake API: `/me` (from PR #37) has no tenant theme yet, `/mailboxes` and `/views` do not exist.
  Shapes were agreed with the coordinator and routed to streams A/B. Sign-in UI is not part of TASK-014; it comes when
  the shell switches to the real client.
- Labels ("Oznake") from the style tile are not in the sidebar: there is no labels endpoint yet (design review noted it).
- `next-intl` (fixed stack) is not used: `@dt-mail/i18n` with `Intl.PluralRules` covers the need without a dependency
  and stays usable by native clients (ADR-013).
- Diff is ≈ 1700 lines without the lockfile and images, above the ~1500 guideline, mostly docs (design brief, design
  spec, web.md, spec, feedback).

## New dependencies (package@version — why)
- `@fontsource/literata@^5.3.0`, `@fontsource/source-sans-3@^5.3.1` — self-hosted fonts (Owner, ADR-026).
- `@tanstack/react-query@^5.108.4`, `zustand@^5.1.0` — server state and UI state (fixed stack).
- `@playwright/test@1.63.0` (dev) — e2e; pinned to the Playwright preinstalled in cloud sessions (fixed stack).

## How to verify (command — expected result)
- `pnpm build && pnpm test:e2e` — 14 passed, 16 skipped (desktop-only tests on mobile and the reverse, plus the
  opt-in screenshot specs).
- `pnpm build && pnpm --filter @dt-mail/web start`, open `http://localhost:3000` — redirect to `/mail/inbox`, shell
  as in `docs/tasks/TASK-014/*.png`; `?fake=fail` shows the error with retry; `?fake=tenant` turns the green orange.

## Test results (real outputs, counts)
```
pnpm lint            → eslint . --max-warnings=0 (no output, exit 0)
pnpm typecheck       → exit 0
pnpm test            → Tests 210 passed (210)
pnpm test:sh         → server-doc.test: all passed
pnpm build           → exit 0; /mail/[view] prerendered for 7 views
pnpm api:check       → api:check: openapi.json and src/schema.ts are current
pnpm test:int        → Tests 159 passed (159)
pnpm test:e2e        → 16 skipped, 14 passed (10.3s)
```

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. Secondary text `muted` lightened to `#8A8478` → `× light: text pairs meet WCAG AA (4.5:1)` /
   `AssertionError: #8A8478 on #F3EFE6: expected 3.2376084350307752 to be greater than or equal to 4.5` → restored →
   `Tests 5 passed (5)`.
2. Escape handler of the drawer removed → `✘ [mobile] › mobile shell › list first, sidebar in a drawer` /
   `expect(locator).toBeHidden() failed … Received: visible` → restored → `14 passed`.
3. Tenant brand rule back to `:root { … }` (review finding 1) → `✘ tenant colours override the brand in both themes` /
   `Expected: "#FF6600" Received: "#8EF503"` → restored → passed.
4. `ThemeSync` hydration guard removed (review finding 2) → first version of the test did **not** fail (the observer
   read the value after it was restored); rewritten with `attributeOldValue` → `✘ a stored theme never flips during
   load` / `+ "dark"` → restored → `14 passed`.

## Review round 1
Code review (fresh context, high tier), 9 findings — all fixed:
1. High — tenant `brand` override never applied (selector specificity) → same selectors as the base theme; e2e reads
   the computed variable in both themes.
2. Medium — theme flipped during hydration (child effect before `hydrate()`) → `hydrated` flag, `ThemeSync` waits; e2e
   records every `data-theme` value during load.
3. Medium — load errors invisible on mobile (only in the hidden sidebar) → error + retry in the list pane; e2e on both
   layouts clicks Retry.
4. Low — CI artifact empty → `trace: retain-on-failure`, `screenshot: only-on-failure`.
5. Low — e2e ran `next start`, not the shipped standalone server → standalone server with static assets as in the
   Dockerfile.
6. Low — drawer `aria-modal` without trapping → background `inert`; e2e tabs 25 times and never reaches inert content.
7. Low — radio groups without arrow keys → roving tabindex + arrows; e2e.
8. Low — e2e gaps (retry not clicked, skip link focus, console errors in 2 of 9 tests) → retry clicked, focus asserted
   on `#main` (main is now a real grid element with `tabIndex=-1`), console/page errors checked in every test.
9. Low — docs overstated the code → `web.md` updated with the fixes.

Design review of the built shell (screenshots vs the approved tile): **PASS** (fidelity 8/10), 4 Medium notes — fixed:
warm ink scrim and drawer edge (border + shadow), stronger selected state on the segmented controls (surface fill +
ink border), ink mailbox markers (muted in dark).

## NOT RUN (item — reason)
- Real API endpoints — not built yet (streams A/B).
- axe-core accessibility scan — not in the dependency set; landmarks, names and keyboard paths are covered by e2e.

## Docs updated
`docs/design/BRIEF.md`, `docs/design/DESIGN.md`, `docs/technical/web.md` (new), `docs/technical/monorepo.md`,
`docs/technical/README.md`, `docs/03-DECISIONS.md` (ADR-026), `docs/tasks/TASK-014-design-system.md`.

## Open questions / risks
- Owner: the original DT logo as a vector (SVG/AI/PDF); the UI mark is a reconstruction from a 658×432 raster.
- An `en` choice switches after hydration (static HTML is `sl`): a brief Slovenian first paint for English users
  until the locale moves to a cookie read at request time.
- Tenant themes restyle only the light theme beyond `brand`; a full tenant palette needs dark values too (later,
  with tenant admin).

## Suggested commit message
feat: design system and app shell (TASK-014)
