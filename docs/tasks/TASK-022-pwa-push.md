# TASK-022 — Installable app (PWA) and Web Push for new mail
Depends on: TASK-017 (realtime, `changes`), TASK-012 (incremental sync, IDLE), TASK-033 (several mailboxes), TASK-005 (vault
key file pattern, ADR-024), favicon/app icons (#75), TASK-040 (CI path filters)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-008, ADR-013, ADR-024, ADR-042, ADR-056, ADR-057, ADR-058),
docs/technical/vault.md §Production, docs/technical/deployment.md, `apps/worker/src/envelopes/incremental.ts`

## Goal
Owner priority 2026-11-30, tested on his iPhone 17 Pro (latest iOS): DT Mail installs to the Home Screen (iOS) or as an app
(Android, desktop), starts fast, shows a friendly screen offline, offers new versions, and notifies about new Inbox mail on the
lock screen, with an app badge. iOS Web Push needs an app added to the Home Screen (iOS 16.4+) and a tap to ask permission.

Five PRs (≤ ~1200 lines each, generated client files aside): **022-1** PWA shell and install UX · **022-2** `@dt-mail/push`
(encryption, VAPID, text) and the Owner's key step · **022-3** migration 0035, queue in the sync, worker sender · **022-4**
`/push/*` api and the generated client · **022-5** web: notification settings, worker push handling, badge. (Planned as three;
the server part alone was ~3,300 lines.)

## Scope
### 1. PWA (022-1, ADR-057)
- Manifest `app/manifest.ts`: `id` "/", name/short_name "DT Mail", description, `start_url` /mail/inbox, `scope` /, `display`
  standalone, light colours (dark: per-scheme `theme-color` meta in the layout), icons 192/512 `any` + `maskable` (the mark is
  inside the safe zone on a paper tile), `apple-touch-icon` (`app/apple-icon.png`).
- iOS: `apple-mobile-web-app-capable`, title, status bar style `default` (content never under the status bar);
  `viewport-fit=cover`, the shell pads `safe-area-inset-*` (top, left, right; bottom was already padded).
- Service worker `/sw.js` (route handler, source `app/_lib/sw/script.ts`, version = build id from `next.config.ts`):
  `/api/*`, non-GET, other origins, `_rsc` and `/sw.js` are never answered or cached by it (privacy: mail content is never in
  Cache Storage); `/_next/static/*`, icons, fonts, manifest cache first; navigations network first, the HTML shell kept by path,
  offline → kept page, else `/offline`. Caches `dt-shell-<v>`, `dt-static-<v>`; activate deletes other `dt-*` caches.
- Update flow: a new worker waits; the app shows a sticky toast "Na voljo je nova različica DT Mail." with "Osveži" → the
  worker takes over (`skip-waiting` message) and the page reloads. Update check every 30 min and on return to the app.
- Install UX: Settings (new dialog from the sidebar footer) → "Aplikacija": `beforeinstallprompt` button "Namesti DT Mail"
  (Chromium), iOS Share-menu steps, "nameščeno" when standalone, a note elsewhere. iOS outside the Home Screen app: a one-time
  hint "Deli → Dodaj na začetni zaslon" (dismissed for good with "V redu", localStorage).
### 2. Push server (022-2 package, 022-3 data + worker, 022-4 api; migration 0035, ADR-058)
- `push_targets` (channel-neutral, ADR-013): tenant, user, `kind` ('webpush'; later 'apns'/'fcm'/'expo'), `endpoint` (unique),
  `p256dh`, `auth`, `vapid_key` (public key it was made with), `label` (device label from the user agent, no full UA),
  `created_at`, `last_success_at`, `failure_count`, `retry_after`. `mailboxes.push_new_mail` (default true),
  `users.push_hide_content` (default false). `push_events` (one per notified message, unique; tests and batches).
- VAPID: P-256 key in a PEM file `DT_VAPID_KEY_FILE` (prod `/opt/dt-mail/secrets/vapid-key.pem`, the vault's directory, mode
  600, uid 1000), created by the Owner with `openssl` on the server (never in the repo, a log or chat); subject
  `DT_VAPID_SUBJECT` (`mailto:` or `https:`). No key → push is off, the api says so. Public key served by the api.
- Encryption RFC 8291 (aes128gcm) and VAPID RFC 8292 JWT with `node:crypto` only (no new dependency), package `@dt-mail/push`.
  Endpoints only on known push-service hosts (Apple, Google FCM, Mozilla, Microsoft WNS) over https, or hosts in
  `DT_PUSH_ALLOW_HOSTS` (tests); never an arbitrary URL (SSRF).
- API (`/api/v1/push/*`, auth, CSRF for cookies, same-origin, `no-store`): `GET settings` (public key or null, hide content,
  per-mailbox on/off), `PATCH settings`, `GET targets` (this user's devices, never endpoints), `POST targets` (subscribe /
  refresh, upsert by endpoint; ≤ 20 per user, ≤ 30 subscribe calls per user per hour), `DELETE targets/:id`, `POST test`
  (≤ 5 per user per 10 min). Another user's target id → 404.
- Worker: new mail only from the incremental pass (`storeNewMail`), never the initial backfill or a UIDVALIDITY resync: rows
  newly created in the Inbox, not \Seen, not from one of the user's own addresses, received within 24 h, mailbox switched on,
  user with a target → `push_events` (unique per message: dedupe). Spam/Trash/Sent never notify. A dispatcher (every 2 s)
  sends per user once the newest event is 3 s old (or the oldest 15 s): one message → sender name + subject; several →
  "5 novih sporočil"; hidden content → "Novo sporočilo v <mailbox>" / count only. Payload (≤ 3 kB, encrypted): title, body,
  url (`/mail/inbox?mailbox=…&thread=…`), thread and mailbox id, tag, badge (unread Inbox count). Never logged.
- Responses: 201/202 → `last_success_at`, failures reset; 404/410 → target deleted; 413/400/403 → logged by status, failure
  count; 429/5xx/network → backoff `retry_after` (1 min × 2^n, max 6 h, honours Retry-After); 20 failures in a row → deleted.
- Egress: the server must reach `web.push.apple.com`, `fcm.googleapis.com`, `updates.push.services.mozilla.com`,
  `*.notify.windows.com` on 443 (documented in SERVER.md).
### 3. Web (022-5)
- Settings → "Obvestila": "Vklopi obvestila na tej napravi" (permission asked on the click only), per-mailbox toggles, "Skrij
  vsebino v obvestilih", "Pošlji testno obvestilo", this user's devices with "Odstrani" ("ta naprava" marked). States: not
  supported, iOS not installed (points to the Home Screen steps), denied (how to allow in system settings), push off on the
  server. Re-subscribes when the server key changed. Both locales.
- Worker: `push` → `showNotification` (icon, badge, tag, data.url) and `setAppBadge(badge)`; `notificationclick` → focus an
  open window and navigate it to the thread, else open one; `pushsubscriptionchange` → re-subscribe. The app sets the badge to
  the unread Inbox count while open.

## Decisions already made (do not re-decide)
ADR-008 (PWA first, iOS needs Home Screen), ADR-013 (`push_targets` channel-neutral, API first), ADR-024 (secrets in a file in
`/opt/dt-mail/secrets`), ADR-042 (realtime is separate; push is for closed apps).

## Tests
- Unit: service-worker routing rules run as shipped in `node:vm` (no api caching, cache names, offline fallback, takeover only
  on request); PWA helpers; RFC 8291 encrypt + decrypt round trip with the RFC's test vector; VAPID JWT verifies; payload
  building, truncation and hide-content; backoff.
- Integration: `push_targets` scoping (user B never lists, deletes or triggers A's), endpoint host guard, limits; dedupe and
  batching; 404/410 cleanup and backoff; initial-sync and resync suppression; Spam/Trash/Sent/own mail/seen/old/switched-off
  never notify; hide-content; a worker test with a local fake push endpoint that decrypts the payload to the right fields.
- E2E: installability (Chrome `Page.getInstallabilityErrors` empty: the cheap stand-in for a Lighthouse PWA audit, which
  Lighthouse 12 removed), no `/api` in Cache Storage, offline screen, update offer, install prompt, iOS hint; notification
  settings with a mocked Push API (022-5).
- Design review of Settings and the iOS hint (light/dark, desktop/mobile).

## Must not touch
Prod, servers, DNS, secrets; other streams' areas beyond the hook points named above.

## Allowed dependencies
None new (`node:crypto`, `fetch`).

## Owner step: VAPID key (once, on the server, before the release with 022-3)
Run on the Rendera server as root (also in `docs/technical/push.md`). The private key is never printed; the last line is
the public key, which is public by design.
```sh
hostname -I | grep -q 178.105.246.70 && echo "OK: Rendera server" || echo "WRONG SERVER — STOP"
install -d -m 700 -o 1000 -g 1000 /opt/dt-mail/secrets
f=/opt/dt-mail/secrets/vapid-key.pem
if [ -e "$f" ]; then echo "vapid-key.pem exists, left as it is"; else
  (umask 077; openssl ecparam -name prime256v1 -genkey -noout -out "$f") && chown 1000:1000 "$f" && chmod 600 "$f" && echo "vapid-key.pem created"
fi
ls -l "$f"
openssl ec -in "$f" -pubout -outform DER 2>/dev/null | tail -c 65 | base64 | tr '/+' '_-' | tr -d '=\n'; echo
```
Expected: `vapid-key.pem created`, `-rw------- 1 1000 1000 … vapid-key.pem`, one line starting with `B` (87 characters).
No restart is needed (api and worker look for the key once a minute). Optional: copy the file's content into the password
manager (losing it only makes devices subscribe again). Egress to the push services needs no change (no outbound firewall).

## Owner test plan (iPhone 17 Pro, after the release with 022-1…3 and the VAPID key step in `docs/technical/push.md`)
1. V Safariju odpri `https://dtmail.davidtacer.com` in se prijavi.
2. Tapni **Deli → Dodaj na začetni zaslon → Dodaj**. Zapri Safari.
3. Odpri **DT Mail** z začetnega zaslona (odpre se brez naslovne vrstice Safarija).
4. **Nastavitve → Obvestila → Vklopi obvestila na tej napravi** → iOS vpraša → **Dovoli**.
5. Tapni **Pošlji testno obvestilo** → v nekaj sekundah pride obvestilo "DT Mail – testno obvestilo".
6. Zakleni telefon. Z drugega naslova pošlji mail na svoj nabiralnik.
7. V ~1 minuti: obvestilo na zaklenjenem zaslonu s pošiljateljem in zadevo; na ikoni DT Mail številka neprebranih.
8. Tapni obvestilo → odpre se DT Mail na tem pogovoru.
9. Vklopi **Skrij vsebino v obvestilih**, pošlji še en mail → obvestilo samo "Novo sporočilo v …", brez pošiljatelja in zadeve.
10. Pošlji 3 maile hkrati → eno obvestilo "3 nova sporočila".
11. Mail v Spam ali poslan s tega nabiralnika → brez obvestila.
12. **Nastavitve → Obvestila → naprave → Odstrani** pri tem iPhonu → ni več obvestil.
Report: which steps worked; for a failed one the step number and what you saw (no mail content, no screenshots of mail).

## Acceptance criteria
- Push received on a real iPhone (and Android) (Owner test above).
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:int`, `pnpm test:e2e`, `pnpm api:check` pass; proof in
  `docs/tasks/TASK-022.feedback.md`; docs updated (`web.md`, `push.md`, `deployment.md`, `SERVER.md`, `CHEATSHEET.md`).
