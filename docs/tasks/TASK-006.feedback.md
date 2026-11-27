# TASK-006 feedback
Status: DONE (built on `feat/TASK-006-server-profiles`, stream A)

## Models used (part — tier — subagent yes/no)
- Spec, implementation, tests, docs — high — no (stream A lead).
- Final review — high — fresh-context subagent; see "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Filled in after the PR run.

## What I implemented
Migration `0007_mail_servers` (profiles, matches, datavallis seed), package `@dt-mail/mail-servers` (normalization,
resolution by domain then MX, IMAP/SMTP probe, `dt-servers` CLI), api dependency on it, `mail-servers.md`.

## Files changed (path — why)
- `packages/db/src/{schema.ts,migrations/0007_mail_servers.ts,migrations/index.ts}` — tables, types, seed id.
- `packages/mail-servers/**` — new package with unit and integration tests.
- `apps/api/package.json`, `pnpm-lock.yaml` — dependency (CLI in the api image).
- Docs: `docs/technical/mail-servers.md` (new), `database.md`, `monorepo.md`, `README.md`, this spec and feedback.

## Deviations from the task (and why)
1. Architecture §3 sketches `domains text[]` and `match_mx bool` on `mail_servers`; built as a separate
   `mail_server_matches` table so the database guarantees one profile per domain and per MX host, and a domain whose
   MX is not the IMAP host still matches (MX host listed explicitly).
2. Seed values come from the Owner (asked in this session, 2026-11-27): SMTP 465 TLS, match by MX
   `mail.datavallis.com` only. They were not verified against the server (never touched by the agent); the optional
   prod probe in `mail-servers.md` checks them and the 993 certificate.
3. No admin endpoint for profiles (not in the task index scope); changes are migrations for now.

## New dependencies (package@version — why)
None new to the repo: `imapflow@2.12.2`, `nodemailer@10.6.1`, `@types/nodemailer@8.0.2` (dev) — same versions as
`packages/test-mail` and `apps/worker`, fixed stack.

## How to verify (command — expected result)
- `pnpm db:migrate`, then `… run servers list` → `dt-servers: mail.datavallis.com [active] imap mail.datavallis.com:993
  (implicit) smtp mail.datavallis.com:465 (implicit) matches mx:mail.datavallis.com`.
- `pnpm test:int` — includes `packages/mail-servers/src/servers.int.test.ts` (15 tests).

## Test results (real outputs, counts)
2026-11-27 ~14:50 UTC, this branch:
```
pnpm lint       → eslint . --max-warnings=0 (no findings)
pnpm typecheck  → no errors
pnpm test       → Tests 132 passed (132)
pnpm build      → Done
pnpm api:check  → api:check: openapi.json and src/schema.ts are current
pnpm test:int   → Tests 108 passed (108)
pnpm --filter @dt-mail/api deploy --prod → node_modules/@dt-mail/{core,db,mail-servers}; dist CLI list prints the seed
```
Local probe (Dovecot): IMAP 1993 implicit and 1143 STARTTLS with the trusted local CA → ok, tls yes; without the CA →
`tls, DEPTH_ZERO_SELF_SIGNED_CERT`; host `127.0.0.1` (certificate names `localhost`) → `tls,
ERR_TLS_CERT_ALTNAME_INVALID`; closed port → `network, ECONNREFUSED`; SMTP client on the IMAP port → `protocol, EPROTOCOL`.

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. Tenant filter removed from `profilesMatching` → `× only the tenant's own active profiles count`,
   `Tests 1 failed | 14 passed (15)`.
2. MX priority sort removed → `× with two matching MX hosts the lower priority wins`, `Tests 1 failed | 14 passed (15)`.
3. Certificate checks off (`rejectUnauthorized: false`) → `× fails as tls on an untrusted certificate and on a host name
   the certificate does not name`, `Tests 1 failed | 14 passed (15)`.
4. Status filter removed → `× only the tenant's own active profiles count`, `Tests 1 failed | 14 passed (15)`.
Restored → `Tests 15 passed (15)`.

## NOT RUN (item — reason)
- Probe against `mail.datavallis.com` — the agent never touches the real mail server; Owner's optional step after the
  release (`mail-servers.md`). It closes the HANDOFF open item about the 993 certificate.
- Real DNS MX lookup — no DNS in this environment and none in tests (fake lookup injected); `systemMxLookup` is a thin
  wrapper over `node:dns`.

## Docs updated
`mail-servers.md`, `database.md`, `monorepo.md`, technical `README.md`.

## Review round 1 (fresh-context high-tier review: 1 bug, 4 risks, 5 nits)
| # | Finding | Action |
|---|---|---|
| 1 | bug: SMTP server closing before its greeting reported `ok: true` (also for `starttls`) | fixed: connect callback error rejects; fake-server test. Break: old callback → `× an SMTP server that closes before its greeting fails …`, `Tests 1 failed \| 17 passed (18)` |
| 2 | risk: IMAP without STARTTLS reported `protocol/UNKNOWN` | fixed: `tlsFailed` → `tls/STARTTLS_UNAVAILABLE`; fake IMAP and SMTP servers without STARTTLS tested (SMTP `tls/ETLS`). Break: mapping removed → `× a server without STARTTLS fails a starttls profile as tls …`, `Tests 1 failed \| 17 passed (18)` |
| 3 | risk: `systemMxLookup` error mapping untested | injectable `resolveMx`; unit test NODATA/NXDOMAIN → `[]`, SERVFAIL/timeout/refused throw |
| 4 | risk: UTS-46 silently rewrote zero-width, soft hyphen, full-width dots; IP literals accepted; 320-char cap | rejected instead (round-trip check, all-digit last label); RFC 5321 limits 64/254 with boundary tests; `normalizeAddress` and `found.address` (canonical string for TASK-007) |
| 5 | risk (TASK-007): MX matching and identity, unauthenticated DNS | documented in `mail-servers.md` §For TASK-007 |
| 6 | nit: SMTP capabilities a parsed subset, no AUTH | `AUTH=<mechanism>` added (tested); doc says what the list holds |
| 7 | nit: IMAP `tls` inferred from config | reads imapflow `secureConnection` |
| 8 | nit: DB value regex allowed single-label/IP values that can never match | `mail_server_matches.value` needs a dot and a non-numeric last label (tested: `localhost`, `10.0.0.1` → 23514) |
| 9 | nit: CLI comment | corrected |
| 10 | nit: missing tests | IMAP client on the SMTP port; implicit MX documented as not supported |

After the fixes (2026-11-27 ~15:00 UTC, local stack reset because `0006` changed before merge): lint clean,
typecheck no errors, `pnpm test` `Tests 135 passed (135)`, build Done, `api:check` current, `pnpm test:int`
`Tests 111 passed (111)`.

Merged `origin/dev` (stream B's `0006_messages`): migration renamed `0006_mail_servers` → `0007_mail_servers`, local
stack reset. Then (2026-11-27 ~15:05 UTC): lint clean, typecheck no errors, `pnpm test` `Tests 163 passed (163)`,
build Done, `api:check` current, `pnpm test:int` `Tests 129 passed (129)` (counts include TASK-009).

## Open questions / risks
- If the 993 certificate does not name `mail.datavallis.com`, sign-in will fail TLS; fix by changing the profile host
  to a name in the certificate (Owner's probe tells).
- Migration number 0007 is re-checked against `origin/dev` right before merge.
