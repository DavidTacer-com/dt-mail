# TASK-002 — Local environment
Depends on: TASK-001
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-002, ADR-003, ADR-016), docs/02-ARCHITECTURE.md §4, §12,
docs/DEVELOPMENT-RULES.md §6, §16, §17, docs/technical/monorepo.md, docs/tasks/TASK-001.feedback.md

## Goal
`pnpm env:up && pnpm env:seed` gives every developer and CI the same local services: PostgreSQL, Redis, a
disposable Dovecot IMAP server with synthetic fixture mail, and Mailpit catching every message sent through
SMTP submission. `pnpm test:int` proves the IMAP server behaves like the real one the sync engine will meet.

## Scope

### 1. `docker-compose.yml` (repo root)
Project name `dt-mail`. Images pinned to exact tags. Host ports bound to `127.0.0.1` only.

| Service | Image | Host port → container | Healthcheck |
|---|---|---|---|
| `postgres` | `postgres:17-alpine` | 5432 → 5432 | `pg_isready` |
| `redis` | `redis:7-alpine` | 6379 → 6379 | `redis-cli ping` |
| `imap` | `dovecot/dovecot:2.4.2` | 1143 → 31143 (IMAP + STARTTLS), 1993 → 31993 (IMAPS), 1587 → 31587 (submission) | IMAP greeting on 31143 |
| `mailpit` | `axllent/mailpit:<exact>` | 8025 → 8025 (UI + API); SMTP 1025 internal only | `/livez` |

- Named volumes for Postgres and Dovecot mail; `pnpm env:reset` removes them.
- Postgres: database `dtmail`, user `dtmail`, password from `DT_LOCAL_PG_PASSWORD` with the default `dtmail-local`.
- Dovecot: all users share one password from `DT_TEST_MAIL_PASSWORD` (default `dtmail-local`), through the image's
  static passdb. These two are **local disposable test values, not secrets**; real credentials never go here.

### 2. Dovecot configuration — `infra/local/dovecot/dt-mail.conf`
Mounted into `/etc/dovecot/conf.d/`. Must give:
- Special-use folders `Drafts`, `Sent`, `Trash`, `Junk`, `Archive` (auto-created, with `\Drafts`, `\Sent`, `\Trash`,
  `\Junk`, `\Archive`).
- Capabilities: `IDLE`, `CONDSTORE`, `QRESYNC`, `MOVE`, `UIDPLUS`, `SPECIAL-USE`, `LIST-STATUS`, `ESEARCH`
  (Dovecot defaults cover most; the config must not disable any).
- Cleartext login allowed on the local plain port (`auth_allow_cleartext = yes`) — local only.
- Submission relays every message to `mailpit:1025` (no real delivery is possible).
- A second user-visible folder tree for tests: `Projects/Alpha` (created by the seed, not the config).

### 3. Fixture mail — `packages/test-mail` (`@dt-mail/test-mail`, private)
- Synthetic messages only (DEVELOPMENT-RULES §17): addresses on `dt-mail.test`, invented names, no copied content.
- `fixtures.ts`: a deterministic generator (`buildFixtureMailbox(user)`) returning RFC 5322 messages with fixed
  `Message-ID`s and dates: plain text, HTML with inline image, an attachment, a 3-message thread
  (`In-Reply-To`/`References`), UTF-8 subject in Slovenian (`Čestitke ob šestici`), one flagged and one unread.
- `seed.ts` CLI (`pnpm env:seed`): for users `alice@dt-mail.test` and `bob@dt-mail.test`, empty INBOX, Sent and
  `Projects/Alpha` and APPEND the fixtures (idempotent: running it twice gives the same state, not duplicates).
- `list-inbox.ts` CLI (`pnpm env:list -- alice@dt-mail.test`): prints message count, then UID, flags and subject
  per message (synthetic data, safe to print).

### 4. Scripts (root `package.json`)
- `env:up` → `docker compose up -d --wait`; `env:down` → `docker compose down`; `env:reset` → `down -v`.
- `env:seed`, `env:list` → the CLIs above (run with `tsx`).
- `test:int` → Vitest with `vitest.int.config.ts`, files `**/*.int.test.ts`; `pnpm test` keeps excluding them.

### 5. Integration tests — `packages/test-mail/src/*.int.test.ts`
- Server: capabilities after login contain every capability listed in §2.
- Folders: LIST returns the special-use folders with the right flags, and `Projects/Alpha`.
- Seed: INBOX of alice has exactly the fixture count; second seed run leaves the same count and UIDs re-assigned
  only once (no duplicates).
- Auth: wrong password is rejected (`AUTHENTICATIONFAILED`), not silently accepted.
- Submission: a message sent with nodemailer through port 1587 (auth as alice) appears in Mailpit's API with the
  expected `Message-ID`.
- Postgres and Redis reachable (healthchecks of `env:up` are the proof; no DB client is added before TASK-004).
- A missing environment (services down) fails the suite with a clear message; it never skips.

### 6. CI — new job `integration` in `.github/workflows/ci.yml`
- Runs after `verify` passes (`needs: verify`), same triggers and path filter, `timeout-minutes: 10`.
- Steps: checkout → pnpm + node (cached) → `pnpm install --frozen-lockfile` → `pnpm env:up` → `pnpm env:seed` →
  `pnpm test:int` → on failure, `docker compose logs` (synthetic data only) → `pnpm env:down`.

### 7. Docs
- `docs/technical/local-environment.md` (new): services, ports, credentials model, fixtures, how to add a fixture,
  known differences between Dovecot here and `mail.datavallis.com` (filled where known).
- `docs/technical/README.md` maintenance map, `docs/CHEATSHEET.md` (commands, local URLs: Mailpit UI),
  `.env.example` (`DT_LOCAL_PG_PASSWORD`, `DT_TEST_MAIL_PASSWORD`, both with "local test value" note),
  `docs/HANDOFF.md` bootstrap, `docs/tasks/TASK-002.feedback.md`, `docs/tasks/README.md` status.

## Decisions already made (do not re-decide)
- Dovecot (real IMAP server, IMAP + submission) + Mailpit (SMTP capture) — Owner, 2026-11-25 (ADR-016).
- No S3 stand-in in this task (ADR-016); it arrives with the first task that stores blobs.
- Seeding goes over IMAP APPEND, not by writing Maildir files, so it exercises the same path as a client.
- No Postgres or Redis client library yet (TASK-004 picks the DB layer).

## Tests
Listed in §5. Exact boundaries: second seed run (idempotency), wrong password, empty `Projects/Alpha` after reset.

## Deliberate breaks (paste outputs in feedback)
1. Disable `QRESYNC` in the Dovecot config (`imap_capability` without it) → capability test fails; restore → passes.
2. Seed without the "empty first" step and run it twice → count test fails; restore → passes.
3. Stop the `imap` service → `pnpm test:int` fails (connection error), does not skip; start → passes.

## Must not touch
`apps/*` code, existing ADRs, `main`, any server, DNS, the real mail server, secrets.

## Allowed dependencies
`imapflow`, `nodemailer`, `@types/nodemailer` (fixed stack, ADR-003). Docker images listed in §1.
Anything else: ask first.

## Acceptance criteria
- `pnpm env:up && pnpm env:seed && pnpm env:list -- alice@dt-mail.test` prints the seeded inbox (output pasted).
- `pnpm test:int` passes locally and in the CI `integration` job; CI durations of both jobs recorded.
- Three deliberate breaks shown.
- PR ≤ ~800 changed lines (excluding lockfile), feedback written, docs in §7 updated.
