# TASK-007 feedback
Status: DONE — 007-1 merged (PR #37); 007-2 (native tokens, devices) built on `feat/TASK-007-2-native-tokens`.

## Part 007-1 — sign-in, cookie sessions, CSRF, rate limit, tenant by host

### Models used (part — tier — subagent yes/no)
- Spec, implementation, tests, docs — high — no (stream A lead). Final review — high — fresh-context subagent.

### Pipeline (CI duration, deploy duration, runs triggered)
- Filled in after the PR run.

### What I implemented
Migration `0009_accounts`; `apps/api`: `tenant/tenant.ts` (tenant by Host, cached 60 s), `auth/` (tokens and cookie,
CSRF derivation, rate limit, IMAP login, lazy vault, sign-in service, cookie principal source, controller with
sign-in / sign-out / me), `trust proxy`; prod compose vault directory mount; `createTestMailbox` test helper and
stream B's tests moved onto real mailbox rows; generated client updated.

### Files changed (path — why)
- `packages/db/src/{migrations/0009_accounts.ts,migrations/index.ts,schema.ts,db.test-util.ts}` — tables, FKs, helper.
- `packages/db/src/{folders,messages}.int.test.ts`, `apps/worker/src/{folders,envelopes}/sync.int.test.ts` — stream B's
  tests insert real mailboxes now (the new FKs reject random ids); one new FK test in `folders.int.test.ts`.
- `apps/api/src/auth/*`, `tenant/tenant.ts`, `setup.ts`, `test-app.test-util.ts` (overrides, no real DNS in tests),
  `int.test-util.ts` (`realAuth`), `openapi.test.ts` (sign-in is public), `package.json` (vault, imapflow, test-mail;
  `dev` uses the dev key).
- `infra/prod/compose.yml`, `packages/api-client/{openapi.json,src/schema.ts}`, `pnpm-lock.yaml`.
- Docs: `api.md`, `vault.md`, `deployment.md`, `database.md`, this spec and feedback.

### Deviations from the task (and why)
1. Split into 007-1 / 007-2 (ADR-023 size). Native tokens, device list and revoke are 007-2.
2. Vault keys through a **directory mount**, not a compose secret: a missing secret file fails `up` for the api
   (`bind source path does not exist`, reproduced locally), which would be an outage if a release came before the
   Owner step. With the directory, a missing key only makes sign-in 503.
3. CSRF token is derived from the session token (no column, no cookie); `GET /me` returns it after a reload.
4. Rate limit counts in Postgres (`auth_attempts`, hashed keys) instead of Redis: no new dependency, one write per
   failure. Concurrent bursts can exceed the limit by the number of parallel requests (documented).
5. Mailbox uniqueness by `lower(address)` (case-insensitive) instead of the exact address.
6. Stream B's integration tests changed (FKs requested by the coordinator); behaviour unchanged.

### New dependencies (package@version — why)
None new to the repo (api now lists `imapflow@^2.12.2`, `@dt-mail/vault`, `@dt-mail/test-mail` dev).

### How to verify (command — expected result)
- `pnpm test:int` — `apps/api/src/auth/sign-in.int.test.ts` 15 tests pass against the local Dovecot.
- `pnpm --filter @dt-mail/api dev`, then `curl -i -X POST localhost:3001/api/v1/auth/sign-in -H 'Content-Type:
  application/json' -d '{"email":"alice@dt-mail.test","password":"dtmail-local"}'` — 401 until a profile for
  `dt-mail.test` exists locally (insert one as in the test); with it, 200 and `Set-Cookie: dt_session=…`.

### Test results (real outputs, counts)
2026-11-27 ~15:27 UTC, this branch:
```
pnpm lint       → eslint . --max-warnings=0 (no findings)
pnpm typecheck  → no errors
pnpm test       → Tests 163 passed (163)
pnpm build      → Done
pnpm api:check  → api:check: openapi.json and src/schema.ts are current
pnpm test:int   → Tests 145 passed (145)
docker compose config (prod compose) → valid; pnpm test:sh → server-doc.test: all passed
```

### Deliberate breaks (what was broken → failing output → restored → passing output)
1. Tenant filter removed from the cookie source → `× a session of one tenant is not valid on another tenant's host …`,
   `Tests 1 failed | 14 passed (15)`.
2. CSRF check off → `× sign-out needs the CSRF header; afterwards the session is revoked`, `Tests 1 failed | 14 passed (15)`.
3. Rate-limit check off → `× the 4th attempt for an address is 429 …`, `× 10 failures from one IP …`,
   `Tests 2 failed | 13 passed (15)`.
4. Exact-case mailbox lookup → first undetected (the test signed in lower case first); test changed to sign in with
   mixed case first → `× GET /me with the cookie; the next sign-in of the same address (any case) reuses the account`,
   `Tests 1 failed | 14 passed (15)`.
Restored → `Tests 15 passed (15)`.

### NOT RUN (item — reason)
- Sign-in against `mail.datavallis.com` — never automated; the Owner's first real sign-in after the release (needs the
  vault key on the server).
- Local prod-compose run with images — compose validated, the mount behaviour reproduced with a minimal compose file.

### Review round 1 (fresh-context high-tier security review: 2 bugs, 6 risks, 5 nits)
| # | Finding | Action |
|---|---|---|
| 1 | bug: parallel requests beat the rate limit (30 parallel → 30 IMAP logins) | check + reserve in one transaction under advisory locks before the IMAP login; given back on 503; test: 8 parallel → exactly 3 logins, 5 × 429. Break: no reservation → 3 tests fail |
| 2 | bug: login CSRF through a form (urlencoded accepted, cookie set cross-site) | JSON only (400), cross-site `Origin`/`null`/`Sec-Fetch-Site` → 403; tested. Break: check removed → `× login CSRF …` |
| 3 | risk: existing account entered through another configured server (forged MX) or a case-different login | existing mailbox signs in only via its own profile, with its stored username, as primary mailbox; tested (credential unchanged). Break: rule off → `× an existing account cannot be entered …` |
| 4 | risk: suspended users not refused | sign-in 401, sessions join `users.status = active`; tested |
| 5 | risk: trailing-dot Host fell back to the default tenant; cache cleared wholesale | dot stripped (tested), oldest entry dropped. Unknown hosts still use the default tenant (architecture §8) |
| 6 | risk: cookie tossing from a sibling subdomain | `__Host-dt_session`, `Path=/`; every value tried (tested: planted first value) |
| 7 | risk: IPv6 rotation inside a /64 | IP key per /64, IPv4-mapped unwrapped (unit tests) |
| 8 | risk: `trust proxy` uniquelocal broad | kept with reasoning in `deployment.md` (port bound to 127.0.0.1; Caddy replaces XFF); `DT_TRUST_PROXY` to narrow |
| 9 | nit: Dovecot penalty per api IP | documented in `deployment.md` |
| 10 | nit: DNS/DB work before the limit check | limit checked first (canonical key computed without DNS); DNS failure 503 not counted (test: 11 from one IP, then 200) |
| 11 | nit: sign-out audit row without a revoked session | only when a row changed |
| 12 | nit: prod-test creates `infra/prod/secrets` | `.gitignore` |
| 13 | nit: test gaps | parallel, DNS error, form, cross-site, suspended, trailing dot, other server, secondary mailbox, planted cookie added |

After the fixes (2026-11-27 ~15:42 UTC): lint clean, typecheck no errors, `pnpm test` `Tests 166 passed (166)`, build
Done, `api:check` current, `pnpm test:int` `Tests 149 passed (149)`, `pnpm test:sh` passed.

Merged `origin/dev` (stream B's TASK-010, `0008_message_bodies`): migration renamed `0008_accounts` → `0009_accounts`;
B's new `bodies` tests moved onto real mailbox rows like the others; local stack reset. Then (2026-11-27 ~15:55 UTC):
lint clean, typecheck no errors, `pnpm test` `Tests 195 passed (195)`, build Done, `api:check` current, `pnpm test:int`
`Tests 159 passed (159)`.

### Owner actions
Before (or right after) the release that contains this PR: the server block in `docs/technical/vault.md` §Production
(creates `/opt/dt-mail/secrets/vault-keys`, never prints it), then the separate off-server copy step.

### Open questions / risks
- Dovecot (and likely the real server) delays failed logins ~2 s; sign-in latency on a wrong password follows.
- Migration number 0008 is re-checked against `origin/dev` right before merge.

## Part 007-2 — native access + refresh tokens, devices

### Models used (part — tier — subagent yes/no)
- Implementation, tests, docs — high — no. Final review — high — fresh-context subagent.

### What I implemented
Migration `0010_session_kinds`; `SignInService` issues a cookie (web) or an access + refresh pair (native), `refresh`
with rotation and reuse detection, `revokeDevice`; bearer principal source; `POST /auth/token`, `POST /auth/refresh`,
`GET /devices`, `DELETE /devices/:id`; sign-out revokes the device; DTOs and generated client.

### Deviations from the task (and why)
1. Tokens live in `sessions` (a `kind` column) instead of a separate table: one lookup path, one revoke path per device.
2. No absolute end for refresh chains (the Owner set "60 days from the last use"); revoke by device or reuse.
3. Rotation does not revoke the previous access token: it expires within 15 minutes; device revoke kills it at once.

### Test results (real outputs, counts)
2026-11-27 ~16:05 UTC: lint clean, typecheck no errors, `pnpm test` `Tests 195 passed (195)`, build Done, `api:check`
current, `pnpm test:int` `Tests 167 passed (167)` (auth: 27). After review round 1 (~16:14 UTC): `pnpm test` 195, `pnpm test:int`
`Tests 173 passed (173)` (auth: 33), lint, typecheck, build, `api:check` green.

### Deliberate breaks (what was broken → failing output → restored → passing output)
1. Reuse detection off → `× refresh rotates: … reusing it revokes the whole device`, `Tests 1 failed | 7 passed (8)`.
2. Old refresh token not revoked on rotation → same test fails, `Tests 1 failed | 7 passed (8)`.
3. Device owner filter removed from revoke → `× user B cannot see or revoke user A's devices …`, `Tests 1 failed | 7 passed (8)`.
4. Bearer kind filter removed → `× tokens are not interchangeable …`, `Tests 1 failed | 7 passed (8)`.
Restored → `Tests 8 passed (8)`.

### Review round 1 (007-2, fresh-context high-tier security review: 2 bugs, 2 risks, 3 nits)
| # | Finding | Action |
|---|---|---|
| 1 | bug: two parallel refreshes with one token revoked a legitimate device (5/5 runs) | grace: within 30 s of the rotation and while the replacement is unused, 401 without revoke; test (3 races: one 200, one 401, device alive) and the "replacement already used → revoke" case. Break: grace off → race test fails |
| 2 | bug: refresh vs sign-out deadlocked (6/6 → 500), device survived | one lock order: device row `for update` first, then the session; `last_seen_at` before issuing. Test: 3 races, no 500, device revoked when sign-out returned 204. Break: old order → test fails |
| 3 | risk: after a rollback, native rows would pass as cookies (no kind filter in the old code; refresh without an end) | native tokens hashed with their kind as domain (no plain-SHA-256 match), every native row has `max_expires_at`, `down()` deletes native rows first; tested |
| 4 | risk: missing tests | added: concurrent refresh, refresh vs sign-out, other tenant's host (bearer and refresh), suspended user (bearer and refresh), garbage bearer + valid cookie + CSRF on a mutation |
| 5 | nits: replacement looked up by hash; JS clock for expiry; no index on `replaced_by` | id from the insert; `expires_at > now()` in SQL; index `sessions_replaced_by` |

### Open questions / risks
- Refresh requests are not rate-limited (tokens are 256-bit random; guessing is not feasible).
- Migration number 0010 is re-checked against `origin/dev` right before merge.
