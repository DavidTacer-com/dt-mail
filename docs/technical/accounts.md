# Accounts with several mailboxes (TASK-007b/c, ADR-004, ADR-005, ADR-012, ADR-035, ADR-037)

Status: **Built**. Code: `apps/api/src/account/mailboxes.service.ts`, `mailboxes.controller.ts`; server rules in
`packages/mail-servers` (`address-guard.ts`, `profiles.ts` `pinProfile`, `smtp-login.ts`); worker side
`apps/worker/src/mailbox/db-directory.ts`, `jobs/send.ts`. Sign-in itself: `api.md` §Sign-in.

## Model
- An account (user) signs in with its **primary** mailbox (ADR-012). Further mailboxes are attached with
  `POST /api/v1/mailboxes`; they are never sign-in identities: sign-in looks only at primary mailboxes
  (`users.primary_mailbox_id`), and **always works** (ADR-037, Owner 2026-11-28): an address that is only some other
  account's further mailbox gets its own new account on its first sign-in; the other account keeps its attachment.
- Server of a further mailbox: the address's **preconfigured** profile (domain list, then MX — exactly like sign-in),
  or, only for an address without one, **manual** settings. Manual settings are a `mail_servers` row of
  `kind = 'manual'` that belongs to that one mailbox; it never matches a domain or MX host and is not listed by
  `dt-servers`.
- Uniqueness (ADR-037): one row per address per user (`mailboxes_user_address`), and one **primary** per address
  per tenant (`mailboxes_tenant_primary_address` on `is_primary`, which mirrors `users.primary_mailbox_id`). The same
  address may therefore be one account's primary and any number of other accounts' further mailboxes — everyone who
  knows the password may attach it. A hosted address cannot be attached through manual settings (400
  `manual`/`known_server`).
- Each row is a mailbox of its own: own credential, own lease and IMAP connection in the worker, own folders,
  messages, threads and drafts (draft copies link only to drafts of the same row). Two accounts on one IMAP login mean
  two connections to that server (fine at beta scale; servers with a low per-login connection limit may answer `LIMIT`,
  which the sync treats as temporary).

## Add (`POST /mailboxes`)
1. Address normalized (400 `email`/`invalid`); the caller's own duplicate → 409 `email`/`already_added`; at most
   20 mailboxes per user (400 `email`/`too_many_mailboxes`).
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

## Remove (`DELETE /mailboxes/:id`, TASK-023-2, ADR-046)
Further mailboxes only; the primary (sign-in identity, ADR-037) → 409 `id`/`primary_mailbox`, explained in the web
menu. In one transaction: the row becomes `removing`, its credential row is deleted (`credential_id` null), its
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

## Paused attachments (TASK-023-3, ADR-048)
A further mailbox paused by a refused password (`auth_failed`, `paused_at` set by the worker) for 7 days loses its
cached mail: the worker's hourly `purgePausedMailboxes` runs `purgeMailboxData` with `keepMailbox` (row, credential and
server stay; `cache_purged_at` set). `GET /mailboxes` → `cachePurged: true`, `syncState: "error"`; the web shows
"Potrebno je novo geslo" and the new-password dialog says the stored mail was deleted and comes back. A new password
(`PATCH`) or a sign-in clears `paused_at` and `cache_purged_at` and the sync starts again from scratch. Never a
primary mailbox; a new password typed during a purge stops it (each batch requires `auth_failed`).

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
