# Web app — `apps/web` (TASK-014)

Status: **Built** (shell and sign-in on the live API, TASK-014/014b; thread list TASK-015 on the agreed contract until
TASK-031 ships the endpoints; thread view TASK-016, compose TASK-018). Design: `../design/DESIGN.md`.

## Layout
| Path | What |
|---|---|
| `app/layout.tsx` | Fonts (Fontsource CSS imports), token variables per theme as one `<style>`, the theme bootstrap script, `Providers` |
| `app/page.tsx` | Redirects to `/mail/inbox` |
| `app/sign-in/page.tsx` | Sign-in with the mailbox address and password (`SignIn.tsx`); `?next=` only accepts `/mail/<view>` |
| `app/mail/[view]/page.tsx` | One prerendered page per view (`inbox`, `starred`, `sent`, `drafts`, `archive`, `junk`, `trash`); any other is 404 (`dynamicParams = false`) |
| `app/_components/` | `MailShell` (panes, mobile top bar, drawer, compose button), `Sidebar` (nav, counts, mailboxes, sync state, preferences), `BrandMark` (DT mark + "mail" lockup), `Icon`, `Providers` |
| `app/_lib/api/` | `types.ts` (generated types, `ApiError`, `MailApi`), `live.ts`, `fake.ts`, `fixtures.ts`, `createApi()` |
| `app/_lib/auth.ts` | `useRequireSession` (401 → `/sign-in?next=…`), `safeNext` |
| `app/_lib/` | `ui-store.ts` (Zustand: theme, locale, drawer), `i18n.ts` (`useT`, `relativeTime`), `tenant-theme.ts`, `api-context.tsx` |
| `e2e/` | Playwright specs; `playwright.config.ts` |

Everything under `app/_*` is client code; Next.js server code holds no feature logic (ADR-013).

## API seam
The shell reads `/me`, `/mailboxes` and `/views` and calls `/auth/sign-in` and `/auth/sign-out` through the `MailApi`
interface; types are the generated `components["schemas"]` (`@dt-mail/api-client`). `createLiveApi` uses the same
origin as the page: in prod Caddy routes `/api/*`, in `next dev` set `DT_API_ORIGIN=http://localhost:3001` and
`next.config.ts` rewrites `/api/v1/*` there. The session is the `__Host-dt_session` cookie; the CSRF token from
sign-in or `/me` is sent as `X-CSRF-Token` on mutations. Errors become `ApiError(status, code)`; a 401 sends the
visitor to `/sign-in?next=<path>` and is never retried. Server state lives in TanStack Query (`["me"]`, `["views"]`,
`["mailboxes"]`); sign-in and sign-out clear the cache. `/sync` changes will invalidate these keys (TASK-017).
- The shell renders nothing until the first `/me` answer (so a signed-out visitor never sees an empty shell); later
  refetches never hide it again.
- Sign-out fetches the CSRF token first when it is not known yet (after a reload); a 401 means already signed out.
  Any other failure is shown ("Odjava ni uspela") and the user stays in the app: the UI never claims a sign-out the
  server did not confirm.
- `/sign-in` sends a signed-in visitor straight to `next`; sign-in errors branch on the error code (`unauthenticated`,
  `rate_limited`, `unavailable`; a network failure reads as unreachable). The form is prerendered with `method="post"`,
  `next` is read at submit time, and `safeNext` only accepts `/mail/<known view>`.
- The `DT_API_ORIGIN` rewrite is applied only in the `next dev` phase, never baked into a build.

A build with `NEXT_PUBLIC_DT_API=fake` uses `createFakeApi` (shared synthetic fixtures, any sign-in accepted) for UI
work without a backend; there `?fake=fail|slow|tenant` exercise error, loading and white-label states.

## Thread list (TASK-015)
- `ThreadList.tsx`: `useInfiniteQuery` per `["threads", view, mailboxId | "all"]`, pages of 50 with `nextCursor`; an
  IntersectionObserver sentinel (400 px ahead) and a "Naloži starejše" button load older pages. `?mailbox=<id>` filters
  to one mailbox (sidebar links; "Vsi nabiralniki" clears it).
- Contract types and pure helpers in `_lib/api/threads.ts` (`inverseAction`, `staysInView`, `applyAction`); the live
  client calls `GET /threads` and `POST /threads/actions` with plain fetch (CSRF header, `ApiError`) until TASK-031 adds
  them to the generated client.
- `_lib/thread-actions.ts`: `useThreadAction(view)` cancels list fetches, snapshots every `["threads"]` cache, removes
  or updates the threads in the current view's lists, sends the action, replaces rows with the server answer, and shows
  a toast with "Razveljavi" (sends the inverse, then refetches lists). On failure every snapshot is restored and an
  error toast shows. View counts are refetched after every action. `actionsFor(view, …)` picks the bulk actions.
- `_lib/toast.ts` + `Toaster.tsx`: one toast at a time (`role=status`, polite), 8 s with undo, 5 s without.
- Dates: `listDate` from `@dt-mail/core` (today → time, yesterday, day + month, full date).
- `fixtures.ts` `ThreadStore`: 120 synthetic threads with the agreed filtering, paging and actions; backs the fake API
  and the e2e mock, so both behave like the contract.

## Theme
- Tokens come from `@dt-mail/tokens`; `globals.css` maps them to Tailwind colours (`bg-paper`, `text-muted`, …),
  fonts (`font-ui`, `font-read`) and `rounded-control`.
- `<html data-theme="light|dark">` is set before first paint by `themeBootstrap` (localStorage `dt.theme`, else
  `prefers-color-scheme`), then kept in step by `ThemeSync`, which waits until the stored preferences are read (`hydrated`), so the
  bootstrap theme is never replaced by a default during hydration. Preference: system / light / dark in the sidebar.
- Tenant colours (white-label) come from `me.tenant.theme.tokens`: validated by `sanitizeOverrides` (known tokens,
  `#rrggbb` only), `brand` applies to both themes, the rest only to the light theme (`tenant-theme.ts`). The rules use
  the same selectors as the base theme and come later in the document, so they win.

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
  projects `desktop` (1440×900) and `mobile` (Pixel 7), against the **standalone** server on port 3100 (static
  assets copied as in the `Dockerfile`), the same server that ships, with the **live** client. `/api/v1` is answered
  in the browser by `e2e/mock-api.ts` (same fixtures as the fake), so no backend is needed. Every test fails on a
  console or page error. Sign-in: redirect with `next`, wrong password, success back to `next`, sign-out with the CSRF
  header, an outside `next` ignored.
  Covers redirect, nav and counts, view switching, theme persistence, system theme, no theme flip during load,
  radio groups with arrow keys, tenant colours in both themes, language switch, error state with retry (both
  layouts), skip link moving focus to `#main`, 404, mobile drawer (Esc, focus return, navigation closes it, content
  behind it inert), no horizontal overflow. Traces and screenshots are kept for failed tests only (CI artifact).
- Proof screenshots: `SCREENSHOTS=1 pnpm --filter @dt-mail/web exec playwright test screenshots` writes
  `docs/tasks/TASK-014/*.png`.
