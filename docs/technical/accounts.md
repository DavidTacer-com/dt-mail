# Accounts with several mailboxes (TASK-007b/c, TASK-036, ADR-004, ADR-005, ADR-012, ADR-035, ADR-037, ADR-052)

Status: **Built**. Code: `apps/api/src/account/mailboxes.service.ts`, `mailboxes.controller.ts`; server rules in
`packages/mail-servers` (`address-guard.ts`, `profiles.ts` `pinProfile`, `smtp-login.ts`); worker side
`apps/worker/src/mailbox/db-directory.ts`, `jobs/send.ts`. Sign-in itself: `api.md` §Sign-in.

## Model
- An account (user) signs in with any of its **sign-in identities** (`mailboxes.sign_in`, ADR-052): its **primary**
  mailbox (`is_primary`, mirrors `users.primary_mailbox_id`: the address shown as the account, default sender, first
  domain group) and every earlier primary (TASK-036, Owner 2026-11-29 option B). Further mailboxes are attached with
  `POST /api/v1/mailboxes`; they are not sign-in identities until made primary. Sign-in **always works** (ADR-037,
  Owner 2026-11-28): an address that no account uses for sign-in (only some other account's further mailbox) gets its
  own new account on its first sign-in; the other account keeps its attachment.
- Server of a further mailbox: the address's **preconfigured** profile (domain list, then MX — exactly like sign-in),
  or, only for an address without one, **manual** settings. Manual settings are a `mail_servers` row of
  `kind = 'manual'` that belongs to that one mailbox; it never matches a domain or MX host and is not listed by
  `dt-servers`.
- Uniqueness (ADR-037, ADR-052): one row per address per user (`mailboxes_user_address`), one **sign-in identity**
  per address per tenant (`mailboxes_tenant_sign_in_address` on `sign_in`; the older `mailboxes_tenant_primary_address`
  is implied), one primary per user (`mailboxes_user_primary`). A primary is always a sign-in identity (check + trigger
  `mailboxes_primary_signs_in`); a sign-in identity is never on a manual server (check). The same
  address may therefore be one account's sign-in address and any number of other accounts' further mailboxes — everyone who
  knows the password may attach it. A hosted address cannot be attached through manual settings (400
  `email`/`known_server` since TASK-077; the web then says to choose the default provider).
- Each row is a mailbox of its own: own credential, own lease and IMAP connection in the worker, own folders,
  messages, threads and drafts (draft copies link only to drafts of the same row). Two accounts on one IMAP login mean
  two connections to that server (fine at beta scale; servers with a low per-login connection limit may answer `LIMIT`,
  which the sync treats as temporary).

## Add (`POST /mailboxes`)
1. Address normalized (400 `email`/`invalid`); the caller's own duplicate → 409 `email`/`already_added`; at most
   30 mailboxes per user (20 until 2026-12-20) (400 `email`/`too_many_mailboxes`).
2. Limiter (`auth/rate-limit.ts`, before any DNS or server work): failed attempts in 15 min, **3 per address and
   10 per client IP — the same rows as sign-in** (both test a mailbox password), plus **10 per user**. For manual
   settings the "address" key is the login name at the IMAP host (`manual|<username>|<host>`), so guesses at one login
   cannot be spread over many typed addresses. 429 + `Retry-After`. A refused password keeps the attempt, and so does
   an unreachable SMTP server after IMAP accepted the password; exits that test no password give it back (unknown
   server, invalid manual settings, DNS or IMAP unreachable, vault missing). A success on a preconfigured server clears
   the address's failures; a manual success clears nothing (any server can accept).
3. Server: profile, or manual settings (only when there is no profile) → SSRF guard (below). Manual settings never
   reach a hosted mailbox: a login name whose domain has a profile → `manual.username`/`known_server`, a host that is a
   preconfigured server's host → `manual`/`known_server`.
4. IMAP login, then SMTP AUTH (the mailbox must be able to send). Either refused → 400 `password`/`invalid_credentials`
   ("Could not sign in to the mailbox"). Server not answering → 503 `imap|smtp`/`unreachable`.
5. In one transaction under the same advisory lock as a first sign-in of that address: manual server row, sealed
   credential (vault, ADR-007/024), mailbox (`is_primary = false`), audit `mailbox.created`, change record
   `mailbox`/`upsert`. Whether another account holds the address plays no part (ADR-037), so there is nothing to
   probe. A unique-index violation under a race maps to 409; its message, which contains the address, never leaves or
   reaches a log.
6. 201 `MailboxDto` with `syncState: syncing`. The worker's lease tick (5 s, ADR-035) takes the new mailbox; its first
   sync starts within seconds (tested: owned ≤ 5.5 s after the insert, inbox synced after). `GET /identities` lists it
   at once.

## Change (`PATCH /mailboxes/:id`)
`displayName` (null clears) and/or `password`. A password goes through the same limiter keys, the mailbox's own server
(manual ones pinned again) with its stored login name, IMAP login + SMTP AUTH, then replaces the credential and sets a
paused (`auth_failed`) mailbox back to `active`, so the worker resumes it. The server and login name are never changed
here. Another user's id → 404. Audit `mailbox.updated` / `mailbox.password_replaced`; change record `mailbox`/`upsert`.

### Sender name (TASK-037, ADR-050)
`displayName` is the name recipients see in `From: "Name" <address>` (the worker passes it to `@dt-mail/mime`, which
RFC 2047-encodes non-ASCII). On add and PATCH it is at most 200 characters and one line: control characters (`\p{Cc}`:
CR, LF, TAB, NUL, DEL, C1) and U+2028/U+2029 → 400 `validation_failed` `{ field: "displayName", issue: "single_line" }`
(`@SingleLine()` in `account.dto.ts`). It is trimmed; empty → null (the bare address). Any `displayName` in a PATCH (also
null) and a non-empty one on add set `display_name_seeded_at`, so the worker's one-time seed from Sent never changes it.

### Signature (TASK-041, ADR-067)
`GET`/`PUT /mailboxes/:id/signature` (`signatures.service.ts`, the one place that reads and writes signatures; TASK-042
reuses it). Only the caller's own mailboxes that are not `removing` (404 otherwise, a foreign id is not told apart from a
missing one). `PUT` cleans the HTML with `sanitizeSignatureHtml` (@dt-mail/mail-html: the mail allow-list first, then
only what the composer's editor holds — paragraphs, line breaks, bold, italic, underline, lists, links `https:`/`mailto:`,
images `https:` with alt and a numeric size; no `style`, `class`, scripts, `data:`/`http:`/`cid:` images), measures the
cleaned HTML (≤ 10 240 UTF-8 bytes, else 400 `html`/`too_large`), stores blank as null, and keeps options that were left
out. Columns `signature_html`, `signature_on_new`, `signature_on_reply` (migration 0040). Audit
`mailbox.signature_updated`; change record `mailbox`/`upsert`. Signature content is never logged.

**HTML signatures (TASK-041b, ADR-070).** `signature_mode` (`simple` | `html`, migration 0043) says which rules apply.
`PUT` takes `mode`; left out, the stored mode stays. `html` is cleaned by `sanitizeHtmlSignature` (tables, divs, spans,
headings, rules, inline styles from an allow-list, links `https:`/`mailto:`/`tel:`, images `https:` only; no scripts,
event handlers, forms, frames, `<style>`, `class`/`id`, `url()`, positioning or hidden elements) and may have up to
32 768 UTF-8 bytes after cleaning (simple: 10 240). Raw input up to 200 000 characters (JSON bodies on the signature
routes up to 512 KB, `setup.ts`). `POST /mailboxes/:id/signature/preview` `{ html, mode }` returns what `PUT` would store
(`html`, `bytes`, `maxBytes`, `removed`: names of removed elements, attributes and CSS properties, counts of dropped
images and links) without storing, auditing or recording a change.

## Switch the primary (`POST /mailboxes/:id/primary`, TASK-036, ADR-052)
`{ password }` → 200 `MailboxDto`. In order: another user's or a removed id → 404; already primary → 409
`id`/`already_primary`; manual server → 409 `id`/`not_sign_in_server` (nothing tested, nothing counted). Then the
limiter (sign-in's address and IP rows plus the user key), the address must still resolve to the mailbox's own server
profile (else 409 `not_sign_in_server`; DNS failure 503), and an IMAP login with the stored login name and the typed
password, like sign-in (refused → 400 `password`/`invalid_credentials`, counted; unreachable → 503). Only then, in one
transaction under sign-in's advisory lock on the address and `users … for update` (two switches of one account run in
turn): another account's sign-in row for the address → 409 `id`/`sign_in_taken` (the unique index answers the same);
the credential is replaced with the confirmed password and a paused mailbox resumes; the old primary loses `is_primary`
and keeps `sign_in`; the target gets both; `users.primary_mailbox_id` follows; audit `user.primary_mailbox_changed`;
change records `mailbox`/`upsert` for both. Sessions and devices are untouched. Afterwards both addresses sign in to the
same account. Another account's further mailbox with the same address is never changed.

## Remove (`DELETE /mailboxes/:id`, TASK-023-2, ADR-046)
Further mailboxes only; the primary → 409 `id`/`primary_mailbox`, explained in the web menu. An earlier primary (a
non-primary sign-in identity, ADR-052) can be removed: the same transaction clears `sign_in`, so its address stops
signing in at once (its next sign-in creates a new account); the web's confirm says so. In one transaction: the row becomes `removing`, its credential row is deleted (`credential_id` null), its
`mailbox_leases` row goes, audit `mailbox.removed`, change record `mailbox`/`delete`; 204. From then on the mailbox is
in no endpoint (`/mailboxes`, `/me`, `/folders`, `/views`, `/threads`, `/identities`, drafts, attachment content:
every query of the caller's mailboxes skips `removing`); `PATCH` and a second `DELETE` → 404; adding the address
again → 409 `email`/`removing` until the purge is done. The worker that owned it stops on its next lease tick (≤ 5 s:
the lease is gone, `removing` is never acquired), closing its IDLE connection. The worker's maintenance loop (every
10 s) then runs `purgeMailboxData` (`@dt-mail/db`): outbox and mail jobs, pending write-backs, messages (locations,
bodies, attachment rows cascade), threads, folders, drafts in batches of 500, each batch its own transaction holding
the mailbox row `for update skip locked`; the change records of those entities go with them (index
`changes_user_entity`); last the row, its manual server (a preconfigured one is shared), and the mailbox's own change
records except the delete record. Nothing changes on the IMAP server. Another account's row for the same address is
another mailbox and is untouched. Data export is a later part (not built).

## Check for new mail now (`POST /mailboxes/sync-now`, TASK-071, ADR-086) — Built
Body `{ mailboxId? }` (JSON; CSRF like every write). `SyncNowService` checks that a given `mailboxId` is the caller's
and not `removing` (else 404 `not_found`, nothing sent), then reads the caller's `active` and `auth_failed` mailboxes
with the database's `now()` and sends `NOTIFY dt_sync_now` with the active ids (`requestSyncNow`). 202 `{ requestedAt,
mailboxIds, paused, coalesced }`, `Cache-Control: no-store`. The worker that owns each mailbox runs its sync cycle now
(`sync-engine.md`); the client waits until `GET /mailboxes` shows `lastSyncedAt ≥ requestedAt`. **Limit:** one notice
per user per 10 s (`SYNC_NOW_WINDOW_MS`, in memory per api process, pruned past 1 000 users); a request inside the window
— also one in flight at the same time — sends nothing and returns the earlier answer with `coalesced: true`. A failed
NOTIFY frees the window. No audit row, no log line, no change record (new mail brings its own).

## Paused attachments (TASK-023-3, ADR-048)
A further mailbox paused by a refused password (`auth_failed`, `paused_at` set by the worker) for 7 days loses its
cached mail: the worker's hourly `purgePausedMailboxes` runs `purgeMailboxData` with `keepMailbox` (row, credential and
server stay; `cache_purged_at` set). `GET /mailboxes` → `cachePurged: true`, `syncState: "error"`; the web shows
"Potrebno je novo geslo" and the new-password dialog says the stored mail was deleted and comes back. A new password
(`PATCH`) or a sign-in clears `paused_at` and `cache_purged_at` and the sync starts again from scratch. Never a
primary or other sign-in mailbox (`sign_in`, ADR-052; `purgeMailboxData` with `keepMailbox` also skips one, and refuses to
delete a row with `is_primary` or `sign_in`); a new password typed during a purge stops it (each batch requires `auth_failed`).

## SSRF guard for manual servers
- Ports: IMAP 993 (`tls`) / 143 (`starttls`), SMTP 465 / 587 / 25 only (DTO and again in `pinProfile`). TLS is always
  required (`tls` or `starttls`; plaintext cannot be chosen).
- Host: a DNS name (IP literals and invalid names → 400 `manual.<imap|smtp>.host`/`invalid`). Every address it
  resolves to must be public (`isPublicAddress`: no private, loopback, link-local/metadata, CGNAT, multicast, reserved,
  documentation, IPv4-mapped/compatible/NAT64/6to4/Teredo) → else `not_allowed`; no answer → `unresolvable`.
- Pinning: the api and the worker connect to the checked address with the host name as TLS `servername` (SNI and
  certificate check), so a second DNS answer between check and connect (rebinding) cannot redirect the connection.
  The worker checks again on every connection (`DbMailboxDirectory.get` for sync and mail jobs, `runSendJob` for SMTP)
  and the api for attachment downloads (`media/attachments.controller.ts`), because DNS may change after the mailbox
  was added; a host that now resolves privately is not connected (sync backs
  off; a send fails `smtp_rejected`, or retries while the name does not resolve).
- The names are stored, never the resolved addresses.

## Idempotency
`Idempotency-Key` works as everywhere (ADR-022), but `password` values are left out of the stored request hash, so the
`idempotency_keys` table holds no unsalted hash over a password.

## Shared addresses (resolved TASK-007b review finding)
TASK-007b let the first account to attach a hosted address block its owner's sign-in. Owner, 2026-11-28: sign-in
always works; the earlier attachment stays (both know the password). Built in TASK-007c (ADR-037).

## Logging
Never the address, login name, password, host a user typed, or a server's response text; errors leave as code +
`details` only.
