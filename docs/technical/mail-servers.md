# Mail servers — `packages/mail-servers` (TASK-006, ADR-012)

Status: **Built**. Used by sign-in from TASK-007 (the api depends on the package already, so the CLI is in the api
image).

## What it does
An address finds its preconfigured server (ADR-012): the domain's explicit match first, then the domain's MX hosts in
priority order. A profile holds IMAP and SMTP host, port and TLS mode, never a secret. The probe checks that a
profile's servers answer, TLS completes with certificate and host-name checks, and lists capabilities — without
logging in.

## Layout (`@dt-mail/mail-servers`)
| File | What |
|---|---|
| `src/domain.ts` | `normalizeAddress(address)` → `{ local, domain, address }` (local part as typed, ≤ 64 bytes, whole ≤ 254), `domainOfAddress`, `normalizeHost(host)`: lower case, IDN → punycode, trailing dot dropped, ≥ 2 labels, ≤ 253 chars; rejects (never rewrites) zero-width/soft-hyphen/full-width input and IP literals |
| `src/profiles.ts` | `ServerProfile` (`kind` `preconfigured`/`manual`), `getServerProfile(db, { id, tenantId })`, `profilesMatching(...)` (active preconfigured profiles of the tenant only), `pinProfile(profile, { lookup?, allowed? })`: a manual profile checked (ports, TLS, public addresses) and returned with the checked address as `host` and the name as `servername`; throws `ServerNotAllowedError` (TASK-007b) |
| `src/address-guard.ts` | `isPublicAddress`, `mappedIpv4` (moved from the image proxy, which re-exports them), `MANUAL_PORTS`, `checkPublicHost(host, lookup?, allowed?)` |
| `src/smtp-login.ts` | `smtpLogin(endpoint, user, password)` → `ok` / `invalid_credentials` / `unavailable`: EHLO, STARTTLS, AUTH, no mail; a server without AUTH is `unavailable` |
| `src/resolve.ts` | `resolveServerProfile(db, { tenantId, address }, lookupMx?)` → `found` (`via: domain \| mx`, canonical `address`) / `none` (`invalid_address \| no_profile`) / `dns_error` (`code`); `systemMxLookup` (3 s, 2 tries; NODATA/NXDOMAIN = no MX); `orderedMxHosts` |
| `src/probe.ts` | `probeImap`, `probeSmtp`, `probeServerProfile` → `{ ok, tls, capabilities, error?: { kind: network \| tls \| protocol \| refused_plaintext, code } }` |
| `src/cli.ts` | `dt-servers list \| resolve <domain> \| probe <profile name>` (default tenant, preconfigured profiles only) |

## Resolution rules
- `none/invalid_address`: not an address with a valid domain; no DNS query is made.
- Explicit `domain` match → that profile, no DNS query.
- Otherwise MX: records sorted by priority (ties by name), the null MX (`.`) and invalid names dropped; the first host
  with an `mx` match wins. No MX / no matching host → `none/no_profile` (TASK-007b: manual settings).
- DNS timeout or server failure → `dns_error`: the caller says "try again", it does not offer manual settings. Only
  NODATA/NXDOMAIN mean "no MX" (tested). No implicit MX: a domain with only an A record matches nothing.
- Only `active` profiles of the caller's tenant count. One profile per domain and per MX host per tenant (primary key).
- The address and domain are never logged.

## Probe
- IMAP through imapflow without credentials: it stops right before LOGIN (`authenticationFailed`, "Please configure the
  login"), after greeting, STARTTLS and CAPABILITY — that point counts as success.
- SMTP through nodemailer's `SMTPConnection`: greeting, EHLO, STARTTLS (`requireTLS` for `starttls`); no AUTH.
  Capabilities = the EHLO keywords nodemailer parses (SIZE, 8BITMIME, PIPELINING, SMTPUTF8, DSN, REQUIRETLS) plus
  `AUTH=<mechanism>`, read from its private fields. A server that closes before its greeting fails (`network`).
- A `starttls` profile on a server without STARTTLS fails as `tls` (`STARTTLS_UNAVAILABLE` for IMAP, `ETLS` for SMTP):
  no downgrade. `tls` in the result is what the connection reports (imapflow `secureConnection`, nodemailer `secure`).
- TLS: Node's default checks (trusted chain, host name in the certificate). `tls: none` is refused under
  `NODE_ENV=production` without connecting (`refused_plaintext`).
- Tests run only against the local Dovecot (self-signed `localhost` certificate, trusted through the test-only `ca`
  option); they prove both an untrusted chain and a wrong host name fail as `tls`.

## Commands
| What | Command |
|---|---|
| Local | `PGHOST=127.0.0.1 PGUSER=dtmail PGDATABASE=dtmail PGPASSWORD=dtmail-local pnpm --filter @dt-mail/mail-servers run servers list` |
| On prod (Owner, optional, after the next release) | `cd /opt/dt-mail && docker compose run --rm --no-deps api node node_modules/@dt-mail/mail-servers/dist/cli.js probe mail.datavallis.com` |

The prod probe answers the open item about the 993 certificate (CN `gateone.datavallis.com`; `mail.datavallis.com`
must be among its names): `imap … ok, tls yes` means Node accepts it; `FAILED (tls, ERR_TLS_CERT_ALTNAME_INVALID)`
means sign-in would fail and the profile's host must change. It connects to the mail server without logging in, so it
is the Owner's step, never an automated one.

## For TASK-007 (sign-in)
- Anyone can point their own domain's MX at a configured host and get that profile. Harmless for the profile itself
  (the password only goes to a server we configured), but the account identity must be the mailbox the IMAP server
  authenticates, never only the typed address; sign in with `found.address` (one canonical string).
- MX answers are not authenticated (no DNSSEC check): a forged answer can only give `none` or another configured
  profile. `none/no_profile` alone must not lead to free-form server entry without a warning (TASK-007b).

## Changing profiles
No admin endpoint yet (later task). A change is a new forward migration (or, on prod, an Owner-approved SQL block).
