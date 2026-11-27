# TASK-007 — Sign-in with mailbox credentials (part 1: web sessions)
Depends on: TASK-004b, TASK-005, TASK-006 (and stream B's 0004_folders, 0006_messages for their FKs)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-006, ADR-007, ADR-012, ADR-013, ADR-023, ADR-024),
docs/02-ARCHITECTURE.md §7.2, §8, docs/technical/{api,vault,mail-servers,database}.md

## Goal
A mailbox on a preconfigured server signs in to DT Mail with its address and mailbox password only: the first sign-in
creates the account and primary mailbox, later ones reuse it and refresh the stored password. The web client keeps a
cookie session; every protected endpoint knows the caller.

Two PRs (ADR-023 size): **007-1** (this spec: web sessions, CSRF, rate limit, tenant by host, `/me`, sign-out, prod
vault mount) and **007-2** (native access + refresh tokens with rotation, device list and per-device revoke).

## Owner decisions (2026-11-27, this session)
- Web session 30 days from the last use, 90 days at most; native: access 15 min, refresh 60 days from the last use
  (007-2).
- Rate limit: 3 failed sign-ins per address, 10 per IP, in 15 minutes.
- TOTP: after the beta (separate task).

## Scope (007-1)
### 1. Migration `0009_accounts` (expand-only)
`mailboxes` (unique per tenant by `lower(address)`, FKs to users, mail_servers, credentials), `devices`,
`auth_attempts` (hashed keys); `sessions.device_id`, `sessions.max_expires_at`; FKs `users.primary_mailbox_id`,
`folders.mailbox_id`, `messages.mailbox_id` → mailboxes (coordinator, for stream B).
### 2. Sign-in
`POST /api/v1/auth/sign-in` (public): tenant by Host → rate limit → `resolveServerProfile` → IMAP login →
transaction (advisory lock per address): find mailbox → `replaceCredential` + status active, or create user,
credential, mailbox, primary mailbox, audit → device (`web`) + session → cookie. Same 401 for every credential
failure; 503 for DNS / IMAP / vault outages; 429 + Retry-After over the limit.
### 3. Sessions
Cookie principal source (session in the request's tenant, not revoked, not expired, device not revoked; sliding
expiry touched at most hourly). CSRF header on mutating cookie requests (403). `POST /auth/sign-out`, `GET /me`.
### 4. Production
`infra/prod/compose.yml`: `/opt/dt-mail/secrets` mounted read-only into api and worker, `DT_VAULT_KEYS_FILE`; api
`trust proxy` for loopback and private peers (`DT_TRUST_PROXY`). Owner block in `vault.md` (key generated on the
server, never printed; off-server copy as a separate step).

## Tests
- Integration (real Postgres, local Dovecot, dev vault key): first sign-in creates everything (credential opens to the
  password, token stored as hash only, lifetimes, audit without the address); `/me`; second sign-in in another case
  reuses the account; password change path; same 401 for wrong password / unknown domain / non-address; 400 on unknown
  properties; real IMAP failure; rate limits (address with right password from another IP, case, window expiry,
  success clears, IP limit, hashes only); CSRF on sign-out; expired / absolute end / revoked device / malformed
  cookie; other tenant's host; suspended tenant; user B sees only B; IMAP down → 503 without counting; vault missing →
  503 and nothing created. Stream B's tests create real mailbox rows (`createTestMailbox`).

## Deliberate breaks
Tenant filter on sessions, CSRF check, rate-limit check, case-insensitive mailbox lookup.

## Must not touch
`apps/web`, deploy hook, backup script, applied migrations, existing ADRs, the real mail server, secrets.

## Allowed dependencies
None new (imapflow, @dt-mail/vault, @dt-mail/mail-servers are in the repo).

## Acceptance criteria
- A fixture mailbox signs in with address + password only; user B cannot read user A; brute force is throttled.
- All checks pass locally and in CI; breaks shown; feedback written; Owner block ready.

## Scope (007-2)
- Migration `0010_session_kinds`: `sessions.kind` (`cookie` | `access` | `refresh`, default `cookie`), `replaced_by`.
- `POST /auth/token` (native sign-in, platform required, same rules and limits), `POST /auth/refresh` (rotation, reuse →
  device revoked), bearer principal (`Authorization` wins over a cookie), `GET /devices`, `DELETE /devices/:id`,
  sign-out revokes the device.
- Tests: pair and lifetimes, bearer without CSRF, kinds not interchangeable, rotation and reuse, expiry of both,
  platforms, rate limit, device list with current, revoke another device (CSRF for cookie), user B cannot see or
  revoke A's devices, current web device clears the cookie, native sign-out spends the refresh token.
- Breaks: reuse detection, rotation, device owner filter, bearer kind filter.
