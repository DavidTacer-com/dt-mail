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

## Part 2 — `@dt-mail/push` and the VAPID key (PR 022-2)
Status: Built; the key itself is an Owner step (below). ADR-058. Parts 3–5 add their sections in their PRs.

### What I implemented
`packages/push` with `node:crypto` only (no new dependency): RFC 8291 aes128gcm encrypt/decrypt, VAPID ES256 JWT (RFC 8292),
`sendWebPush` (no redirects, 10 s timeout), outcome classes and backoff, the endpoint guard (only the browsers' push
services), notification text in the user's language (`push.*` keys). Compose/env: `DT_VAPID_KEY_FILE`, `DT_VAPID_SUBJECT`
for api and worker (read by parts 3 and 4; harmless before). Owner key step and egress note in `push.md` and SERVER.md.
No key is committed anywhere, not even for development: tests generate one per run.

### Test results (this session, 2026-11-30)
`packages/push/src/push.test.ts`: 15 pass — the RFC 8291 Appendix A worked example byte for byte (encrypt) and decrypted with
the RFC's receiver key; round trip; tamper and wrong secret refused; record size limit; key validation without echo; VAPID
JWT verified with the public key; subject and key-type checks; key file loading; endpoint guard; outcomes and backoff;
notification text (plurals, hidden content, clipping).

### Owner step (before the release that contains 022-3)
Create the VAPID key on the server: exact block in `docs/technical/push.md` §Owner step (`openssl ecparam -name prime256v1`
into `/opt/dt-mail/secrets/vapid-key.pem`, uid 1000, mode 600; prints only the public key). Without it push stays off.

## Part 3 — migration 0035, queue in the sync, worker sender (PR 022-3)
Status: Built. Sends nothing until 022-4 lets devices subscribe and the Owner's key is installed.

### What I implemented
Migration 0035 (`push_targets`, `push_events`, `push_requests`, `mailboxes.push_new_mail`, `users.push_hide_content`);
`storeEnvelopeBatch` `hooks.created` → `queueNewMailPush` from the incremental pass for the Inbox only; dispatcher every 2 s
(claim with `for update skip locked`, marked sent in the claim, batch per user, settle 3 s / at most 15 s, wait for the
thread, send, outcomes, purge after 7 days); `main.ts` starts it with a lazily loaded key.

### Test results (this session, 2026-11-30)
| Check | Result |
|---|---|
| `apps/worker/src/push/push.int.test.ts` | 10 pass (Dovecot + local fake push service decrypting each payload) |
| `pnpm test:int` (full) | 60 files, 535 pass (combined branch: sync, envelopes and threading unchanged) |
| `packages/db` migrate + constraints | pass (column lists in `schema.ts` match the database) |

### Deliberate breaks
- Hook in every folder instead of the Inbox only → `never Junk, …` fails (`+ "p2-spam@example.test"`); restored → pass.
- 404/410 not treated as gone → `410 deletes the device …` fails; restored → 10 pass.

### Found on the way
An hourly subscribe limit counted on `push_targets` could never trigger (rows over the device limit are deleted), so
`push_requests` logs calls for the api's limits (022-4).

## Part 4 — `/push/*` api and the generated client (PR 022-4)
Status: Built.

### What I implemented
`apps/api/src/push`: `GET/PATCH /push/settings`, `GET/POST /push/targets`, `DELETE /push/targets/:id`, `POST /push/test`;
lazily loaded key (`lazyVapidKey`, null → push off), device label from the User-Agent, limits from `push_requests`
(30 subscribe calls per hour, 5 tests per 10 minutes, under a per-user advisory lock), 20 devices per user; endpoint taken
over by another user = delete + insert for the new owner (a concurrent insert by someone else → 409, never re-owned).
OpenAPI and `packages/api-client` regenerated.

### Test results (this session, 2026-11-30)
`apps/api/src/push/push.int.test.ts`: 12 pass (settings, switches with another user's mailbox → 404 and nothing changed, no
key → null/503, subscribe and refresh in place, endpoint/key validation, user B never lists/removes/tests A's devices,
endpoint moving between users, stale key, 20-device limit, 30/h limit with Retry-After, cross-site 403, test limit 5/10 min,
device labels). `pnpm api:check`: current.

### Found on the way
Kysely does not allow updating `created_at` (insert-only type), which led to the delete + insert for an endpoint changing
owner instead of re-owning a row.

## Part 5 — web: notification settings, worker push handling, badge (PR 022-5)
Status: Built; PARTIAL overall until the Owner's key step and the device test (spec, Owner test plan).

### What I implemented
Settings → Obvestila (`NotificationsSection`): permission asked only on "Vklopi obvestila na tej napravi"; states unsupported,
iOS outside the Home Screen app, no server key, denied, on/off; per-mailbox switches, "Skrij vsebino v obvestilih", test
button and the device list (with "ta naprava", "Odstrani") once a device has notifications. `PushSync`: refreshes a
subscription made with an older key, drops one removed elsewhere, app badge = unread Inbox count. Sign-out removes this
device first. Service worker: `push` (server text, tag, badge; unreadable payload still shows "DT Mail"),
`notificationclick` (focus an open window and open the thread, else open one; same-origin paths only),
`pushsubscriptionchange` (re-register). Web api seam (`MailApi` live + fake) and the e2e mock gained `/push/*`.

### Test results (this session, 2026-11-30)
| Check | Result |
|---|---|
| `pnpm lint`, `pnpm typecheck` | clean |
| `pnpm test` | 71 files, 897 pass (new: `_lib/push.test.ts` 4, worker push handlers in `sw/script.test.ts` 3) |
| `pnpm test:e2e` (desktop + mobile, full) | 546 passed, 234 skipped, 0 failed, 8.7 min; `push.spec.ts` 7 × 2 |

### Design review — Notifications (fresh reviewer, light/dark × desktop/mobile)
Round 1: FAIL, 3 required — off switch contrast, status messages not reliably announced, account switches and a disabled
test button shown before any device was on. Fixed: off track with a `muted` border and thumb, always-present `status` and
`alert` regions, account settings, test and devices only once a device has notifications. Suggestions taken: only the saving
switch is disabled, a divider before the devices, "Odstrani" in the danger colour, the switch aligned to its text.

### NOT RUN
- Real iPhone / Android delivery: Owner test plan in the spec, after the release and the key step.
- Real Apple/Google push services in CI: never (a local fake service decrypts the same bytes a browser would, 022-3).
- `pnpm test:e2e:stack`: push is off there without a key.

