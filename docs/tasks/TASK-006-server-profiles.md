# TASK-006 — Server profiles
Depends on: TASK-004
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-005, ADR-006, ADR-012, ADR-023), docs/02-ARCHITECTURE.md §3, §7.2,
docs/technical/database.md, docs/technical/local-environment.md

## Goal
An e-mail address finds its preconfigured server profile — by an explicit domain, else by the domain's MX host — so
sign-in (TASK-007) needs no settings typed by anyone. `mail.datavallis.com` is the first profile. A connection probe
checks that a profile's IMAP and SMTP servers answer with valid TLS.

## Scope
### 1. Migration `0007_mail_servers` (expand-only)
- `mail_servers`: id, tenant, name (unique per tenant), IMAP and SMTP host/port/TLS (`implicit|starttls|none`),
  status (`active|disabled`), timestamps; `unique (tenant_id, id)`.
- `mail_server_matches`: (tenant, kind `domain|mx`, value) primary key → one profile per domain and per MX host.
- Seed (Owner 2026-11-27): `mail.datavallis.com`, IMAP 993 implicit TLS, SMTP 465 implicit TLS, match
  `mx:mail.datavallis.com`, no domain list; fixed id `DATAVALLIS_SERVER_ID`.
### 2. Package `@dt-mail/mail-servers`
- `domainOfAddress` / `normalizeHost` (IDN → punycode, lower case, trailing dot).
- `resolveServerProfile(db, { tenantId, address }, lookupMx?)`: domain match, then MX by priority; results `found` /
  `none` / `dns_error`; only active profiles of the tenant; injectable MX lookup (tests never use real DNS).
- `probeImap` / `probeSmtp` / `probeServerProfile`: no login; TLS with full checks; `none` refused in production.
- CLI `dt-servers list | resolve <domain> | probe <name>`.
- `apps/api` depends on the package (CLI in the api image; sign-in uses it in TASK-007).

## Decisions already made (do not re-decide)
- Explicit domain first, then MX (ADR-012). imapflow and nodemailer are in the fixed stack (ADR-003).

## Tests
- Unit: address/host normalization and bounds (63-char label, 253/254 chars), MX ordering, error classes, CLI args.
- Integration: seed values; fixture domain resolves by list and by MX; priority; domain beats MX; unknown → none
  (no MX, foreign MX, null MX); invalid address without lookup; DNS failure; other tenant's and disabled profiles
  ignored; constraints; probe against the local Dovecot (TLS ok with trusted CA and right name; untrusted chain and
  wrong name → tls; plain text outside production only; closed port; wrong protocol); CLI.

## Deliberate breaks
Tenant filter, MX priority, certificate checks, status filter.

## Must not touch
`apps/web`, `infra/prod/**`, applied migrations, the real mail server (no automated probe against it), secrets.

## Allowed dependencies
imapflow, nodemailer (already in the lockfile, fixed stack). Nothing else.

## Acceptance criteria
- Fixture domain resolves to its profile by list and by MX; unknown domain resolves to none.
- All checks pass locally and in CI; deliberate breaks shown; feedback written.
