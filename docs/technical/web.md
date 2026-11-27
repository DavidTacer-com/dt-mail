# Web app — `apps/web` (TASK-014)

Status: **Built** (shell only; thread list TASK-015, thread view TASK-016, compose TASK-018). Design: `../design/DESIGN.md`.

## Layout
| Path | What |
|---|---|
| `app/layout.tsx` | Fonts (Fontsource CSS imports), token variables per theme as one `<style>`, the theme bootstrap script, `Providers` |
| `app/page.tsx` | Redirects to `/mail/inbox` |
| `app/mail/[view]/page.tsx` | One prerendered page per view (`inbox`, `starred`, `sent`, `drafts`, `archive`, `junk`, `trash`); any other is 404 (`dynamicParams = false`) |
| `app/_components/` | `MailShell` (panes, mobile top bar, drawer, compose button), `Sidebar` (nav, counts, mailboxes, sync state, preferences), `BrandMark` (DT mark + "mail" lockup), `Icon`, `Providers` |
| `app/_lib/api/` | `types.ts` (agreed endpoint shapes), `fake.ts` (synthetic data), `createApi()` |
| `app/_lib/` | `ui-store.ts` (Zustand: theme, locale, drawer), `i18n.ts` (`useT`, `relativeTime`), `tenant-theme.ts`, `api-context.tsx` |
| `e2e/` | Playwright specs; `playwright.config.ts` |

Everything under `app/_*` is client code; Next.js server code holds no feature logic (ADR-013).

## API seam
The shell reads `/me`, `/mailboxes` and `/views` through the `MailApi` interface. Those endpoints are being built by
streams A/B (shapes in `app/_lib/api/types.ts`, agreed 2026-11-27), so `createApi()` returns the **fake** for now.
Query `?fake=fail` makes every call fail, `?fake=slow` adds 1.5 s, to exercise error and loading states. When an
endpoint lands: replace its type with the generated `components["schemas"][…]` type and implement the method with
`createApiClient` from `@dt-mail/api-client`. Server state lives in TanStack Query (`["me"]`, `["views"]`,
`["mailboxes"]`); `/sync` changes will invalidate these keys (TASK-017).

## Theme
- Tokens come from `@dt-mail/tokens`; `globals.css` maps them to Tailwind colours (`bg-paper`, `text-muted`, …),
  fonts (`font-ui`, `font-read`) and `rounded-control`.
- `<html data-theme="light|dark">` is set before first paint by `themeBootstrap` (localStorage `dt.theme`, else
  `prefers-color-scheme`), then kept in step by `ThemeSync`. Preference: system / light / dark in the sidebar.
- Tenant colours (white-label) come from `me.tenant.theme.tokens`: validated by `sanitizeOverrides` (known tokens,
  `#rrggbb` only), `brand` applies to both themes, the rest only to the light theme (`tenant-theme.ts`).

## i18n
Strings live in `@dt-mail/i18n` (`sl.json`, `en.json`, same keys enforced by a test). `t(locale, key, params)` fills
`{name}` placeholders; `tn(locale, key, count)` picks the CLDR plural form (Slovenian one/two/few/other: "1 neprebrano",
"2 neprebrani", "3 neprebrana", "5 neprebranih"). Locale = the user's choice (localStorage `dt.locale`) → account
locale (`/me`) → `sl`. The static HTML is rendered in `sl`; an `en` choice switches after hydration.

## Storage
`localStorage` keys `dt.theme`, `dt.locale` only, every access in try/catch: private mode or blocked storage keeps
the defaults.

## Tests
- Unit (Vitest, `pnpm test`): `app/**/*.test.ts` — fake API shapes, relative time, theme resolution, tenant CSS.
- E2E (`pnpm build && pnpm test:e2e`): Playwright 1.63 (pinned to the browser preinstalled in cloud sessions),
  projects `desktop` (1440×900) and `mobile` (Pixel 7), against `next start` on port 3100. Covers redirect, nav and
  counts, view switching, theme persistence and system theme, language switch, error state with retry, skip link,
  404, mobile drawer (Esc, focus return, navigation closes it), no horizontal overflow, no console errors.
- Proof screenshots: `SCREENSHOTS=1 pnpm --filter @dt-mail/web exec playwright test screenshots` writes
  `docs/tasks/TASK-014/*.png`.
