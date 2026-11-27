# TASK-007 feedback
Status: PARTIAL — 007-1 (web sessions) built on `feat/TASK-007-sign-in`; 007-2 (native tokens, devices) next.

## Part 007-1 — sign-in, cookie sessions, CSRF, rate limit, tenant by host

### Models used (part — tier — subagent yes/no)
- Spec, implementation, tests, docs — high — no (stream A lead). Final review — high — fresh-context subagent.

### Pipeline (CI duration, deploy duration, runs triggered)
- Filled in after the PR run.

### What I implemented
Migration `0008_accounts`; `apps/api`: `tenant/tenant.ts` (tenant by Host, cached 60 s), `auth/` (tokens and cookie,
CSRF derivation, rate limit, IMAP login, lazy vault, sign-in service, cookie principal source, controller with
sign-in / sign-out / me), `trust proxy`; prod compose vault directory mount; `createTestMailbox` test helper and
stream B's tests moved onto real mailbox rows; generated client updated.

### Files changed (path — why)
- `packages/db/src/{migrations/0008_accounts.ts,migrations/index.ts,schema.ts,db.test-util.ts}` — tables, FKs, helper.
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

### Owner actions
Before (or right after) the release that contains this PR: the server block in `docs/technical/vault.md` §Production
(creates `/opt/dt-mail/secrets/vault-keys`, never prints it), then the separate off-server copy step.

### Open questions / risks
- Dovecot (and likely the real server) delays failed logins ~2 s; sign-in latency on a wrong password follows.
- Migration number 0008 is re-checked against `origin/dev` right before merge.
