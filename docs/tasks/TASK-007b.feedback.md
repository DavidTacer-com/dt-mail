# TASK-007b feedback
Status: DONE (DELETE left to TASK-023, by the spec's option)

## Models used (part — tier — subagent yes/no)
- Spec, design, implementation, tests, docs — high — no
- Security review (fresh context) — high — yes

## Pipeline (CI duration, deploy duration, runs triggered)
Local runs only so far; CI runs on the PR. No deploy.

## What I implemented
- `POST /api/v1/mailboxes` and `PATCH /api/v1/mailboxes/:id` (`apps/api/src/account/mailboxes.*`): preconfigured profile
  (domain, then MX) or manual settings; IMAP login + SMTP AUTH before storing; vault-sealed credential; audit; change
  record `mailbox`/`upsert`; `MailboxDto.isPrimary`.
- Limiter: sign-in's `auth_attempts` rows shared (address, IP) plus a `user` scope; manual attempts keyed by login name
  at the host.
- SSRF guard: `@dt-mail/mail-servers` `address-guard.ts` (moved from the image proxy), `pinProfile` (ports, TLS, public
  addresses, connect by checked IP with `servername`), used by the api (add, PATCH, attachment download) and the
  worker (sync, mail jobs, SMTP send).
- Migration `0020_added_mailboxes`: `mail_servers.kind`, `mailboxes.manual` with per-tenant uniqueness for hosted
  addresses only and per-user uniqueness always, `auth_attempts` scope `user`. Sign-in ignores manual mailboxes.
- Worker lease tick 20 s → 5 s (ADR-035); measured in a test.
- Idempotency request hash leaves out `password` values.
- Docs: `accounts.md` (new), `api.md`, `database.md`, `mail-servers.md`, `sync-engine.md`, `local-environment.md`,
  technical README map, ADR-035.

## Files changed (path — why)
- `apps/api/src/account/mailboxes.{service,controller}.ts`, `account.dto.ts`, `account.controller.ts`, `account.module.ts` — endpoints.
- `apps/api/src/auth/{rate-limit,sign-in.service,imap-login,smtp-login,auth.module}.ts` — limiter scopes, manual filter, servername, SMTP check token.
- `apps/api/src/media/{ssrf,attachments.controller,imap-part}.ts` — guard moved; pinning for attachments.
- `apps/api/src/idempotency/idempotency.interceptor.ts` — no password in the hash.
- `packages/mail-servers/src/{address-guard,profiles,smtp-login,index,cli}.ts` — guard, pinning, kind, SMTP AUTH check.
- `packages/db/src/{schema.ts,migrations/0020_added_mailboxes.ts,migrations/index.ts}` — migration.
- `apps/worker/src/{mailbox/account,mailbox/db-directory,imap/connect,jobs/send,runner/sync-runner}.ts` — pinning, tick.
- `apps/web/app/_lib/api/fixtures.ts` — `isPrimary` in the fake client fixtures (required field).
- Tests: `apps/api/src/account/mailboxes.int.test.ts` (new), `account.int.test.ts`, `idempotency.test.ts`,
  `apps/worker/src/mailbox/db-directory.int.test.ts` (new), `runner/runner.int.test.ts`, `packages/mail-servers/src/{address-guard.test,servers.int.test}.ts`.

## Deviations from the task (and why)
- Unknown server answers **400** `validation_failed` (not 422): `ERROR_CODES` maps `validation_failed` to 400 (ADR-022);
  clients branch on the code. Told the coordinator in the contract message.
- Bad credentials answer 400 `validation_failed` `password`/`invalid_credentials`, not 401: a 401 means "your DT Mail
  session ended" to clients.
- DELETE not built: TASK-023 (chunked deletion over stream B's tables is a task of its own).
- Address uniqueness changed (ADR-035): hosted addresses per tenant, manual addresses per user — needed against
  squatting through one's own server.
- Worker file changes (stream B's area): lease tick and pinning; small and required by "check, don't assume" and the
  SSRF guard.
- Added a cap of 20 mailboxes per user (400 `email`/`too_many_mailboxes`).

## New dependencies
None.

## How to verify
`pnpm env:up && pnpm env:seed && pnpm test:int` — expected 38 files / 357 tests pass;
`npx vitest run --config vitest.int.config.ts apps/api/src/account/mailboxes.int.test.ts` — 25 pass.

## Test results (real outputs, counts)
- `pnpm lint` clean; `pnpm typecheck` 0 errors; `pnpm test`: Tests 409 passed (409); `pnpm build` ok;
  `pnpm api:check`: openapi.json and src/schema.ts are current.
- `pnpm test:int`: Test Files 38 passed (38), Tests 357 passed (357).
- Pickup: a mailbox inserted while the runner runs is owned within ≤ 5.5 s (asserted) at the default tick, then its
  inbox completes the initial sync.

## Deliberate breaks
1. Public-address check removed from `checkPublicHost` → 7 SSRF tests failed → restored → pass.
2. Pinning removed (`pinProfile` returned the name) → api manual test and worker directory test failed → restored → pass.
3. Per-user key removed → the limit test failed → restored → pass.
4. Other-account check removed and the unique-violation fallback turned into 409 → the no-oracle test failed → restored → pass.
5. Lease tick back to 20 s → pickup test failed (6.3 s timeout) → restored → pass.
6. Manual limiter key back to the typed address → "limited per login name at the host" failed → restored → pass.

## Security review (fresh context, high tier) — findings and outcome
1. HIGH: per-address limit bypass and hosted mailbox reachable through manual `username`/host → fixed (identity key,
   `manual.username`/`manual` `known_server`, no counter clearing on manual success; tests).
2. MEDIUM: attachment download connected to manual hosts unpinned → fixed (`pinProfile`, `servername`).
3. MEDIUM: someone who knows a hosted mailbox's password can attach it as a secondary mailbox first and so block its
   owner's later sign-in → **open**, documented (`accounts.md` §Known risk). Fix needs moving/removing another
   account's mailbox (TASK-023) or a product decision (e.g. a successful owner sign-in reclaims it).
4. LOW: unsalted hash over bodies with passwords in `idempotency_keys` → fixed (passwords left out; unit test).
5. LOW: IMAP-accepted password with unreachable SMTP was not counted → fixed (attempt kept; test).
6. NIT: 20-mailbox cap checked outside the transaction (concurrent adds may exceed it) → accepted, not a security boundary.

## NOT RUN
- Manual servers against a real TLS server: the local Dovecot has a self-signed certificate; manual-server logins are
  fakes that record the pinned endpoint (host = checked IP, `servername` = name). Real IMAP login + SMTP AUTH are run on
  the preconfigured path (local Dovecot, plain).
- CI: runs on the PR.

## Docs updated
`docs/technical/accounts.md` (new), `api.md`, `database.md`, `mail-servers.md`, `sync-engine.md`,
`local-environment.md`, `docs/technical/README.md`, `docs/03-DECISIONS.md` (ADR-035).

## Open questions / risks
- Finding 3 above (owner decision or TASK-023).
- A manual host that later resolves privately stops syncing silently (sync backoff); UI state is future work.
- Migration 0020 / ADR-035 numbers to be re-checked right before merge (streams C4, C5).

## Suggested commit message
feat(api): add further mailboxes with manual servers and SSRF guard (TASK-007b)
