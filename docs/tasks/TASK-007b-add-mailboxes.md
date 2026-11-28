# TASK-007b — Add further mailboxes
Depends on: TASK-005, TASK-006, TASK-007, TASK-012-2
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-004, ADR-005, ADR-007, ADR-012, ADR-013, ADR-022, ADR-024,
ADR-029), docs/02-ARCHITECTURE.md §7.2, docs/technical/api.md, vault.md, sync-engine.md, mail-servers.md,
TASK-006 and TASK-007 feedback.

## Goal
Owner (prod): "add a new mailbox easily and switch between them like Gmail, plus All inboxes where I see all mail and
can reply." Stream C5 builds the UI; this task gives it the API: a signed-in user adds a mailbox with email + password
(preconfigured servers) or manual settings (other servers), fixes a refused password, and the new mailbox syncs within
seconds and is a sender identity at once.

## Scope
### 1. `POST /api/v1/mailboxes`
- Body `{ email, password, displayName?, manual?: { imap: { host, port, tls: "tls"|"starttls" }, smtp: { host, port,
  tls }, username? } }` → 201 `MailboxDto` (GET /mailboxes item; gains `isPrimary`).
- Known domains resolve through `@dt-mail/mail-servers` (domain list, then MX) like sign-in; none → 400
  `validation_failed` `server`/`unknown_server` unless `manual` is given (ADR-005). `manual` for a domain that has a
  profile → `manual`/`known_server`.
- IMAP login and SMTP AUTH before storing; password sealed in the vault (ADR-007/024); audit + change record.
- The worker takes the mailbox through its lease runner; initial sync starts within seconds (measure).
### 2. Security
- SSRF guard on manual hosts: resolve, reject private/loopback/link-local/multicast/reserved/IPv4-mapped; ports IMAP
  993/143, SMTP 465/587/25 only; TLS required; no DNS rebinding between check and connect (api and worker).
- Rate limit per user and per address (and IP), reusing the sign-in limiter design and rows.
- Generic error for bad credentials and for an address attached to another user (no oracle); same address twice for
  one user → 409 `conflict`. No address squatting through manual servers.
- Never log addresses or passwords; CSRF + Idempotency-Key.
### 3. `PATCH /api/v1/mailboxes/:id { displayName?, password? }`
Password re-checked by IMAP login + SMTP AUTH, stored, resumes an `auth_failed` mailbox. `DELETE` → TASK-023
(chunked deletion is a task of its own).
### 4. Identities and replies
`GET /identities` includes the new mailbox at once; drafts accept any of the caller's mailboxes; authz tests user B vs
A on every new endpoint.
### 5. Tests, docs
Local Dovecot with two domains (domain match and MX match), deliberate breaks, `api.md`, new `accounts.md`,
`pnpm api:generate`.

## Decisions already made (do not re-decide)
ADR-005 (password auth, SSRF and guessing guards), ADR-012 (profiles, sign-in identity = primary mailbox), ADR-022
(errors: `validation_failed` is HTTP 400 in `ERROR_CODES`), ADR-029 (leases).

## Tests
- Integration (api, real Dovecot for right passwords, fakes for wrong ones and for manual servers): add by domain and
  by MX; sealed credential; audit, change record; /mailboxes, /identities, drafts; 409; other account = wrong password
  (byte-equal error); SMTP refused; limits per address (shared with sign-in) and per user; unknown server and DNS/IMAP
  failures give the attempt back; manual pinning (IPv4 and IPv6); SSRF table; ports/TLS; CSRF, 401, idempotent replay;
  PATCH rename/password/resume/wrong password/empty; user B vs A on PATCH, drafts, GET lists.
- Integration (worker): manual mailbox pinned by `DbMailboxDirectory`; rebinding to a private address and a bad port
  refused; a mailbox inserted while the runner runs is owned within the default tick and its inbox synced.
- Unit: address guard table (moved with the code).

## Must not touch
`docs/HANDOFF.md`, `docs/tasks/README.md`, prod, servers, secrets.

## Allowed dependencies
None new (nodemailer and imapflow are in the stack; the SMTP check lives in `@dt-mail/mail-servers`, which has both).

## Acceptance criteria
- A second mailbox added through the API syncs (worker picks it up ≤ ~5 s) and appears in /mailboxes and /identities.
- Private and loopback manual hosts rejected; no account oracle; limits enforced.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int` green.
- Fresh-context security review done, findings fixed or listed; feedback written.
