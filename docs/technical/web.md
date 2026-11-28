# Web app — `apps/web` (TASK-014)

Status: **Built** (shell and sign-in, TASK-014/014b; thread list TASK-015; thread view TASK-016; compose TASK-018; send + undo TASK-018b; multiple mailboxes TASK-033). Design: `../design/DESIGN.md`.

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
- `ThreadList.tsx`: `useInfiniteQuery` per `["threads", view, mailboxId | "all"]`, pages of 50 with a keyset
  `nextCursor`; an IntersectionObserver sentinel (400 px ahead) and a "Naloži starejše" button load older pages. A failed
  page keeps the loaded rows and shows an inline retry (the sentinel stops until then); only a list that never loaded
  shows the full error. `?mailbox=<id>` filters to one mailbox (sidebar links; "Vsi nabiralniki" clears it).
- Row: one 40 px leading slot (unread block at rest; checkbox on hover, focus or while a selection exists; the whole
  slot is the touch target), sender + message count, star/attachment marks and date on one line, subject, snippet.
  Quick actions (move out of the view, read/unread) on hover or focus, desktop only. Checkboxes use `.dt-check`.
- Contract types and pure rules in `_lib/api/threads.ts`: `inView` (one membership rule shared with the fake store),
  `staysInView`, `applyAction`, `changes`, `undoAction` (moves go back to the view they came from: delete in Junk →
  undo = `spam`). `GET /threads` goes through the generated client (`ThreadSummaryDto`, TASK-031-1; null subjects show
  "(brez zadeve)"). `POST /threads/actions` (TASK-013-1, ADR-031) answers `{ items, undo: { token, expiresAt } | null }`;
  the live client sends it with plain fetch (CSRF header, fetched via `/me` when unknown; `Idempotency-Key`; non-JSON
  2xx is an error) and `restoreThreads(token)` sends `{ action: "restore", undoToken }`.
- `_lib/thread-actions.ts`: `useThreadAction(view)` updates the current view's lists and its unread count at once, sends
  the action, replaces rows with the server answer, and shows a toast with undo (TASK-015b): the server's token restores
  exactly what that action changed (once, 10 min; 404 → "Razveljavitev ni več mogoča."; success → "Razveljavljeno.").
  No token means the server changed nothing, so no undo is offered (an inverse action could only undo someone else's
  change). Until TASK-013-2 the api refuses moves (400 `not_supported`): the rows come back with "Dejanje ni uspelo.".
  After every action all thread lists and view counts are refetched; a failure refetches instead of restoring a snapshot
  (a snapshot could undo a concurrent action) and shows an error toast. Keyboard focus moves to the next row (quick
  action) or the list title (bulk action). `actionsFor`, `quickMove`, `unreadDelta` are unit-tested.
- `_lib/toast.ts` + `Toaster.tsx`: one toast, bottom left of the content area (never over the sidebar); 8 s with undo,
  5 s without, paused while hovered or focused; `z` runs the undo outside text fields.
- Dates: `listDate` from `@dt-mail/core` (today → time, yesterday by calendar day, day + month, full date).
- `fixtures.ts` `ThreadStore`: 120 synthetic threads with the agreed filtering, keyset paging, actions and undo tokens
  (`perform`, `restore`); backs the fake
  API and the e2e mock (whose view counts follow the store).

## Multiple mailboxes (TASK-033)
- `_lib/use-mailboxes.ts`: `useMailboxes()` (`["mailboxes"]` plus each mailbox's marker colour and short label),
  `useMailboxCounts(ids)` (`["folders", id]` = `GET /folders?mailboxId`, turned into view counts by `mailboxViewCounts`:
  folders summed per role; starred has no folder, so no per-mailbox starred count). `["folders"]` is invalidated
  wherever `["views"]` is (actions, sends, draft saves); counts in a mailbox scope are not updated optimistically.
- `_lib/mailboxes.ts`: `markerIndexes` (FNV-1a of the id over `tokens.marker`, the next free colour on a clash),
  `shortLabels` (local part when unique), `mailboxViewCounts`. `MailboxMarker` / `AllMarker` draw the squares
  (`--dt-marker-<n>`, set per theme by `cssVariables`).
- Sidebar "Nabiralniki" (`nav`): "Vsi nabiralniki" (more than one mailbox) and each mailbox with inbox unread count and
  sync state ("Sinhronizacija …", "Potrebno je novo geslo"); current scope `aria-current="true"`. `scopeHref(view,
  mailboxId)` builds every sidebar link, so the folders keep `?mailbox=`.
- `MailShell`: a `?mailbox=` the user does not have is replaced by All inboxes; the list waits for `/mailboxes` first.
  The new-message buttons pass the scoped mailbox as `init.mailboxId` (the composer falls back to the default identity).
- All inboxes rows (more than one mailbox) show the mailbox square + short label before the snippet, accessible text
  "Nabiralnik <address>"; the thread view shows "V nabiralniku <address>"; the composer's From shows the colour.

## Thread view (TASK-016)
- `?thread=<id>` opens a conversation: ≥ 1280 px in the reading pane next to the list, below that instead of the list
  (`ThreadView` toolbar has "Nazaj na seznam"). Rows link there (`ThreadList` `hrefFor`, keeps `?mailbox=`); the open
  row is marked. Opening an unread conversation sends `markRead` silently (`useThreadAction` option `silent`).
- `ThreadView.tsx`: `["thread", id]` (`GET /threads/:id`); toolbar: move out of the view, delete, mark unread,
  star/unstar (moves and mark unread close the conversation). Thread queries are invalidated after every action.
- `MessageCard.tsx`: the latest and unread messages open, older read ones collapsed to one line; header with initials,
  sender, recipients, date; body `["body", id, images]` (`GET /messages/:id/body`), polled every 4 s while `pending`
  (until the sync feed, TASK-017); failed and truncated states; non-inline attachments as download links (signed `downloadUrl`, 1 h), image
  thumbnails and a "Predogled" link (signed `previewUrl`, new tab, no opener); disabled when the server cannot sign.
- `MailFrame.tsx` + `_lib/mail-frame.ts` (ADR-028, ADR-034): `prepareMailHtml` normalises links, wraps outermost tables
  in their own sideways scroller and detects the mail's own colours; srcdoc iframe, sandbox without scripts or forms,
  CSP meta (images only from `/api/v1/img/` and `/api/v1/attachments/`). No border; 560 px column; the frame is as tall
  as the `#dt-mail` wrapper (ResizeObserver + image loads, wrapper grown to its scroll height, capped at 20 000 px, only
  then inner scroll). Look (`mailLook`): mail without colours in the app's surface/ink, Literata (`appFontFaces` copies
  our `@font-face` rules), 31 em; mail with colours on light paper, wider fixed layouts scaled to fit (`fitScale`, ≥ 0.5). Messages open at opening time
  stay open after mark-read; focus goes to the subject (h2); closing replaces the history entry. "Prikaži slike" asks for
  `images=shown`: remote images then load through the signed same-origin proxy.

## Composer (TASK-018)
- `_lib/compose-store.ts` (Zustand): open windows, at most 3 (`MAX_WINDOWS`; the oldest gives way, its draft is
  saved), each a new message (`init`) or a draft (`draftId`). Opened from the sidebar's "Novo sporočilo", the phone's
  "Novo" button, a message's Odgovori / Odgovori vsem / Posreduj (`ReplyBar` in `MessageCard`, on the latest message
  that is not a draft) and "Nadaljuj z urejanjem" on a draft message that has a `draftId`.
- `Composer.tsx`: ≥ 768 px docked bottom right (560 px, newest on the right), minimise, "Povečaj" (centred, 920 px,
  modal); a reply or forward (`inline: threadId`) is written under its conversation (`InlineComposers` in `ThreadView`,
  send row sticky at the pane's bottom) and docks when that conversation is closed; below 768 px the newest window
  takes the screen and the page behind is inert. Fields: Od (identities, `GET /identities`), Za, Kp/Skp
  (`RecipientField`: chips on `,` `;` Enter Tab or blur, pasted lists split, invalid entries kept as marked chips and never
  sent), Zadeva, body (`RichEditor`, TipTap, ADR-030), attachments (`POST /uploads`, 25 MB in total checked before
  upload). Escape or "Shrani in zapri" saves at once and closes (a window whose save failed stays open).
- `_lib/use-draft.ts` `useDraftSave`: autosave 1.5 s after the last change, one request at a time, `POST /drafts` once
  something is typed (an untouched message is never stored) then `PUT /drafts/:id` with `version`; 409 → "Osnutek je
  bil medtem spremenjen …" with "Naloži novejšo" / "Obdrži mojo" (no save until chosen); 5xx/network → retry after
  5 s; 400 → "Preverite prejemnike in priloge". Unsaved changes ask before leaving the page. Discard deletes the draft.
- `_lib/compose.ts`: the api's address rule (copy of `PLAIN_ADDRESS`), recipient parsing, reply / reply all / forward
  (`replyInit`: Reply-To else From, own addresses left out of reply all, `Re:` / `Fwd:` once, quoted body), `draftInput`,
  `safeLink` (http, https, mailto only). A new message starts with the identity's `signatureHtml` when there is one.

## Send and undo (TASK-018b)
- "Pošlji" (or Ctrl/Cmd+Enter; TipTap's own Mod-Enter line break is switched off, Shift+Enter still breaks the line)
  checks recipients first (none → "Dodajte vsaj enega prejemnika.", an invalid chip blocks), waits for running
  uploads, saves the latest fields, stops autosave and calls `POST /drafts/:id/send { undoSeconds: 10 }`
  (`UNDO_SECONDS` in `_lib/send.ts`; a user setting can replace it). One `Idempotency-Key` per draft version: a retry
  after a lost answer is replayed by the api, never a second send. Scheduled → the window closes.
- Refused → the window stays open, autosave resumes and the reason replaces the save status (`role="alert"`):
  429 → "Dosegli ste omejitev pošiljanja. Znova lahko pošljete čez 30 minut." (`Retry-After`, `ApiError.retryAfter`,
  minutes below two hours, else hours, rounded up), 400 `to` required / too many, 409 sending / sent, 404, network.
- The countdown toast ("Sporočilo bo poslano." + "Razveljavi 9", accessible name "Razveljavi pošiljanje", shortcut
  `z`) ends `UNDO_MARGIN_MS` (750 ms) before the window, counted from when the answer arrived (a wrong device clock
  cannot stretch it); hover does not extend it (the window ends on the server, ADR-032); the duration is read out once (`hint`). The seconds are `aria-hidden`, so the
  live region speaks once. Undo → `DELETE /outbox/:id` → the draft reopens in a composer (under its conversation for
  an inline reply); 409 `expired`/`sending` → "Prepozno za razveljavitev …" and the outcome still follows.
- `SendTracker` (mounted in `MailShell`) follows each send of this tab from `useSends`: after the window it polls
  `GET /outbox/:id` (1.5 s, after 20 s every 5 s with a "takes longer" note, after 2 min every 15 s, gives up after
  15 min) and reports once: sent → "Sporočilo je poslano." and thread lists, views and threads are refetched; failed →
  an error toast that stays (`sticky`), with the reason from `errorCode` (`smtp_rejected`, `smtp_auth`,
  `message_too_large`, `smtp_unknown` = "check Sent before sending again", else generic) and "Odpri osnutek" (the draft
  is editable again). A reload stops following (the send goes on; Sent shows it).
- A draft frozen by a send elsewhere (another tab, a reopened draft): saves answer 409 `sending`/`sent` → status
  `locked` ("To sporočilo se pošilja ali je že poslano …"), nothing more is saved and the window may close.
- While the send request is out the window is `inert` (typing would be lost, discard would race the send); a refused
  send returns focus to "Pošlji". A 409 `sending`/`sent` on the send itself locks the draft too.
- `remainingMs` (live client: `sendAt` minus the response's `Date` header) only ever shortens the countdown: a replayed
  answer whose window is over shows "Pošiljanje …" instead of an undo.
- Toasts (`_lib/toast.ts`) gained `until` (deadline with countdown "Razveljavi (9 s)"), `sticky`, `action` (a second
  button), `title` (bold lead) and `undoLabel`; `show()` returns the toast's id. A queue keeps what matters on screen
  (`waits`): a running countdown is only replaced by another countdown, a sticky failure only by another failure or a
  countdown (and comes back after it); waiting toasts follow when the current one ends. Errors are shown with an
  alert mark and a bold lead and live in a `role="alert"` region; the rest in the polite `role="status"`.
  Below 768 px the toast spans the gutters (a failure: text above the actions); controls are 44 px there.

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
  console or page error. Threads (`threads.spec.ts`): order and unread marks, infinite scroll without duplicates,
  bulk archive + undo with server state, optimistic counts, Junk undo target, `z` undo, read state, rollback on 500,
  failed next page, select all, mailbox filter, quick action with focus, empty view. Mailboxes (`mailboxes.spec.ts`): switcher and counts, scope across views, keyboard, row cues, unknown mailbox, reply/new-message sender, sync badges, one mailbox. Thread view (`thread-view.spec.ts`): open + silent mark-read, images
  blocked → proxy, collapsed messages, archive from the view, attachments, phone Back, unknown thread. Security
  (`mail-security.spec.ts`): hostile HTML neutralised. Message bodies (`mail-body.spec.ts`, fixtures in `e2e/mail-bodies.ts`): frame height = content (no inner scroll) after images load and on resize, no card, theme vs paper, wide table scrolls by itself, no sideways page scroll. Send (`send.spec.ts`, `page.clock` moved together with the mock's
  clock): countdown and sent, undo reopens and edits, too-late undo, failure with "Odpri osnutek", rate limit, required
  and invalid recipients, Ctrl+Enter and a replayed lost answer, locked draft, inline reply undo. Sign-in: redirect with `next`, wrong password, success back to `next`, sign-out with the CSRF
  header, an outside `next` ignored.
  Covers redirect, nav and counts, view switching, theme persistence, system theme, no theme flip during load,
  radio groups with arrow keys, tenant colours in both themes, language switch, error state with retry (both
  layouts), skip link moving focus to `#main`, 404, mobile drawer (Esc, focus return, navigation closes it, content
  behind it inert), no horizontal overflow. Traces and screenshots are kept for failed tests only (CI artifact).
- Proof screenshots: `SCREENSHOTS=1 pnpm --filter @dt-mail/web exec playwright test screenshots` writes
  `docs/tasks/TASK-014/*.png`.
