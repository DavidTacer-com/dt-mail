# Accounts with several mailboxes (TASK-007b, ADR-004, ADR-005, ADR-012, ADR-035)

Status: **Built**. Code: `apps/api/src/account/mailboxes.service.ts`, `mailboxes.controller.ts`; server rules in
`packages/mail-servers` (`address-guard.ts`, `profiles.ts` `pinProfile`, `smtp-login.ts`); worker side
`apps/worker/src/mailbox/db-directory.ts`, `jobs/send.ts`. Sign-in itself: `api.md` §Sign-in.

## Model
- An account (user) signs in with its **primary** mailbox (ADR-012). Further mailboxes are attached with
  `POST /api/v1/mailboxes`; they are never sign-in identities (sign-in only looks at non-manual mailboxes and requires
  the primary one).
- Server of a further mailbox: the address's **preconfigured** profile (domain list, then MX — exactly like sign-in),
  or, only for an address without one, **manual** settings. Manual settings are a `mail_servers` row of
  `kind = 'manual'` that belongs to that one mailbox; it never matches a domain or MX host and is not listed by
  `dt-servers`.
- Uniqueness: an address on a preconfigured server belongs to one account per tenant (a sign-in identity); an address
  on a manual server is unique per user only (`mailboxes.manual`, partial unique index). So nobody can block the real
  owner of `ana@company.example` by attaching it through a server of their own, and a hosted address cannot be
  attached through manual settings at all (400 `manual`/`known_server`).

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
5. In one transaction under the same advisory lock as a first sign-in of that address: an address on a preconfigured
   server that belongs to **another account → the same 400 `invalid_credentials`** (decided after the same server
   checks, so neither body, status nor timing tells it apart; the attempt keeps counting); manual server row,
   sealed credential (vault, ADR-007/024), mailbox, audit `mailbox.created`, change record `mailbox`/`upsert`.
   Unique-index violations under a race map to 409 (own) or the generic error (another account); their messages,
   which contain the address, never leave or reach a log.
6. 201 `MailboxDto` with `syncState: syncing`. The worker's lease tick (5 s, ADR-035) takes the new mailbox; its first
   sync starts within seconds (tested: owned ≤ 5.5 s after the insert, inbox synced after). `GET /identities` lists it
   at once.

## Change (`PATCH /mailboxes/:id`)
`displayName` (null clears) and/or `password`. A password goes through the same limiter keys, the mailbox's own server
(manual ones pinned again) with its stored login name, IMAP login + SMTP AUTH, then replaces the credential and sets a
paused (`auth_failed`) mailbox back to `active`, so the worker resumes it. The server and login name are never changed
here. Another user's id → 404. Audit `mailbox.updated` / `mailbox.password_replaced`; change record `mailbox`/`upsert`.

## Remove
Not built: `DELETE /mailboxes/:id` (non-primary only: stop sync, delete cache in chunks, credential, change records)
is TASK-023.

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

## Known risk (open)
Someone who knows a hosted mailbox's password (shared, phished) can attach it as a further mailbox of their account
before its owner signs in to DT Mail; the owner's sign-in is then refused (the address belongs to that account) and
only removing the mailbox frees it. Fixing it needs moving or removing another account's mailbox (TASK-023 or a
product decision); see TASK-007b feedback.

## Logging
Never the address, login name, password, host a user typed, or a server's response text; errors leave as code +
`details` only.
