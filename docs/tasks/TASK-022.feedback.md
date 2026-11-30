# TASK-022 feedback — Installable app (PWA) and Web Push

Model tiers: stream A6 lead on the high tier; one light-tier read-only search (worker new-mail path), one standard-tier
design reviewer (fresh context). Synthetic data only (example.test / primer.si mock fixtures).

## Part 1 — PWA shell and install UX (PR 022-1)
Status: DONE (Built). ADR-057.

### What I implemented
- Manifest completed (`id`, scope, standalone, description, lang, categories, icons `any` + `maskable`); Apple web app meta
  (status bar `default`), `viewport-fit=cover`, safe-area padding in the shell grid, drawer, settings dialog, offline page.
- Service worker `/sw.js` (route handler, build-versioned source in `app/_lib/sw/script.ts`): never touches `/api/*`;
  static cache first; navigations network first with offline fallback; versioned caches cleaned on activate.
- `ServiceWorkerSetup` (production only): registration, update offer toast "Na voljo je nova različica DT Mail." → "Osveži",
  update checks; `beforeinstallprompt` and display mode in `usePwa`.
- Settings dialog (gear next to the logo in the sidebar) with section "Aplikacija": install button / iOS steps / installed /
  unsupported. One-time iOS hint in the mail shell. `/offline` page. Both locales.
- e2e specs other than `pwa.spec.ts` run with `serviceWorkers: "block"` (mocks stay in front of the app).

### Test results (this session, 2026-11-30)
| Check | Result |
|---|---|
| `pnpm lint`, `pnpm typecheck` | clean |
| `pnpm test` | 68 files, 872 tests pass (new: `sw/script.test.ts` 7, `pwa.test.ts` 4) |
| `pnpm test:e2e` (desktop + mobile, full) | 521 passed, 229 skipped (screenshots, stack), 0 failed, 8.4 min |
| `pwa.spec.ts` | 6 tests × 2 projects pass: Chrome `Page.getInstallabilityErrors` = `[]`, no `/api` entry in Cache Storage, offline screen, update offer, install prompt, iOS hint |

Lighthouse: not added. Lighthouse 12 removed the PWA category; Chrome's own installability check runs in e2e instead (cheap,
no new CI job).

### Deliberate break
Removed the `/api` rule from the worker's `route()`:
`× leaves every api request, of any method or mode, to the browser and never caches it` (1 failed | 6 passed); restored →
7 passed.

### Found on the way
- A "Nastavitve" row in the sidebar footer made the footer taller; `add-mailbox.spec.ts` (paused mailbox tooltip) then
  failed 4/4 because focusing the row scrolled the sidebar and the tooltip hides on scroll. Moved Settings to a gear next to
  the logo (no height change); the spec passes again.
- Playwright cannot route the service worker script itself (`context.route` saw 0 requests, also with
  `PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS`), so the update-offer e2e uses a stand-in registration; the worker side of
  an update is covered by the `node:vm` unit test.

### Design review (fresh-context reviewer, screenshots light/dark × desktop/mobile)
Round 1: FAIL with 2 required findings — the iOS hint covered the drawer footer, and it covered the last list rows. Fixed:
the hint hides while the menu or Settings is open and sits below the drawer (z-20); the thread list pads by the hint's
height (`--dt-hint-space`). Suggestions taken: one wording with the reason in both places, the iOS steps as a numbered list
("pritisnite"), gear in ink colour, the hint card with the stronger `field` border in dark. Not taken: a bottom-sheet Settings
on mobile (more sections come in 022-3).

### Deviations
- Status bar style `default` instead of `black-translucent`: content never under the status bar, readable in both themes,
  no top inset needed in portrait (ADR-057).
- Dark manifest colours: the manifest has one pair; dark is the per-scheme `theme-color` meta (already in the layout).

### NOT RUN
- Real iPhone / Android install: Owner test plan in the spec (after 022-3 and the release).
- `pnpm test:e2e:stack` (real IMAP/SMTP): not affected by this part.
