# TASK-004 — Database baseline
Depends on: TASK-001, TASK-002, TASK-003
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-002, ADR-006, ADR-012, ADR-013, ADR-019, ADR-020),
docs/02-ARCHITECTURE.md §2, §3, §7.2, §8, docs/DEVELOPMENT-RULES.md §6, §9, §16, §17, docs/technical/deployment.md,
docs/technical/local-environment.md, `infra/prod/compose.yml`, `infra/prod/deploy-hook`, `Dockerfile`

## Goal
`@dt-mail/db` owns the schema: typed queries with Kysely, versioned migrations that run up and down on a clean
database, and the first four tables (`tenants`, `users`, `sessions`, `audit_log`) with the default tenant. Every
deploy to prod applies pending migrations before the new api and worker start; a failed migration leaves the
running version serving.

## Scope

### 1. Package `packages/db` (`@dt-mail/db`)
- Dependencies: `kysely`, `pg`; dev: `@types/pg` (ADR-020).
- `src/schema.ts`: the Kysely `Database` interface (one interface per table, `Generated<>` / `ColumnType<>` where
  the database sets the value) and `expectedColumns`, a runtime map `table → column names` that the schema test
  compares with `information_schema` (§4), so the TypeScript types cannot drift from the real schema unnoticed.
- `src/client.ts`: `createDb(options?)` → `Kysely<Database>` on a `pg.Pool`. Connection settings come only from the
  standard libpq variables `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` (no URL: a random password
  with `@`, `/` or `:` would break one). `PGHOST` or `PGDATABASE` unset → throws `DbConfigError` before any
  connection attempt; no silent `localhost` default in package code. Pool size from `options.max` (default 5).
- `src/migrations/NNNN_name.ts`: one file per migration with `up` and `down`, registered in
  `src/migrations/index.ts` by a static import map (no file-system scanning, so the built image needs no source
  paths). Names sort by their four-digit prefix. Never edit a migration after it is merged; add a new one.
- `src/migrate.ts`: `migrateToLatest(db)`, `migrateDown(db)` (one step), `migrationStatus(db)`, on Kysely's
  `Migrator` (one transaction per run, Kysely's lock table against concurrent runs). Each returns the list of
  migration names and results; errors are rethrown, never swallowed.
- `src/cli.ts` (bin `dt-db`): `latest | down | status`. Prints migration names and outcomes only, never the
  connection settings or the password; exit code 1 on any error with the error message (no stack with
  connection details). `down` refuses when `NODE_ENV=production` (rollback on prod is a new forward migration,
  §Decisions).
- `src/index.ts` exports `createDb`, `Database` and table types, `migrateToLatest`, `migrateDown`,
  `migrationStatus`, `expectedColumns`, `DbConfigError`.

### 2. Migration `0001_baseline`
Conventions for this and later migrations: `uuid` keys with `default gen_random_uuid()` (built into
PostgreSQL 17), `timestamptz` with `default now()`, `text` plus `check` constraints instead of enum types (easier
expand → contract), every tenant-owned row carries `tenant_id` (ADR-006).

| Table | Columns | Constraints and indexes |
|---|---|---|
| `tenants` | `id`, `name`, `slug`, `primary_domain` (null), `is_default` (bool, false), `theme` (jsonb, `{}`), `status` (`active` \| `suspended`, `active`), `created_at`, `updated_at` | `slug` unique, matches `^[a-z0-9][a-z0-9-]{0,62}$`; `primary_domain` unique, lower-case (`= lower(primary_domain)`); partial unique index on `is_default` where `is_default` (at most one default tenant) |
| `users` | `id`, `tenant_id`, `primary_mailbox_id` (uuid, null), `locale` (`sl` \| `en`, `sl`), `status` (`active` \| `suspended`, `active`), `created_at`, `updated_at` | FK `tenant_id → tenants` (`restrict`); unique (`tenant_id`, `id`) as the target of composite FKs; `primary_mailbox_id` gets its FK in TASK-007 when `mailboxes` exists |
| `sessions` | `id`, `tenant_id`, `user_id`, `token_hash` (bytea), `user_agent` (null), `created_at`, `last_seen_at`, `expires_at`, `revoked_at` (null) | FK (`tenant_id`, `user_id`) → `users` (`tenant_id`, `id`) `on delete cascade`, so a session can never point at a user of another tenant; `token_hash` unique, exactly 32 bytes (SHA-256 of the cookie token; the token itself is never stored); `user_agent` ≤ 512 chars; `expires_at > created_at`; index on `user_id` |
| `audit_log` | `id` (bigint identity), `tenant_id`, `user_id` (null), `action`, `target` (null), `at` | FK `tenant_id → tenants`; FK (`tenant_id`, `user_id`) → `users` `on delete set null (user_id)` (the entry outlives the user); `action` matches `^[a-z]+(\.[a-z_]+)+$` (e.g. `session.created`); `target` ≤ 200 chars; index (`tenant_id`, `at` desc) |

- Privacy (DEVELOPMENT-RULES §17): no column holds mail content, subjects, mail addresses or passwords.
  `audit_log.target` holds an entity reference (`user:<uuid>`), never an address; the column comment says so.
- Columns the architecture lists for later tasks are not created here (`users.totp_secret_enc` → TASK-007 with
  the vault of TASK-005; the `devices` link of `sessions` → TASK-007). Each arrives as an expand migration.
- The default tenant is inserted by the same migration: `name` `DT Mail`, `slug` `dt`, `is_default` true,
  `primary_domain` `dtmail.davidtacer.com`. Its `id` is a fixed UUID constant exported as `DEFAULT_TENANT_ID`.
  `down` drops the four tables (the seed goes with them).

### 3. Running migrations
- Local: root scripts `db:migrate`, `db:down`, `db:status` run the CLI with the local defaults
  (`PGHOST=127.0.0.1 PGPORT=5432 PGUSER=dtmail PGDATABASE=dtmail`, `PGPASSWORD` = `DT_LOCAL_PG_PASSWORD` or
  `dtmail-local`), each overridable from the environment.
- Prod (`infra/prod/compose.yml`): new one-shot service `migrate` from the **api image of the same SHA**, command
  `dt-db latest` (exact path set in implementation), env `PGHOST=postgres`, `PGUSER=dtmail`, `PGDATABASE=dtmail`,
  `PGPASSWORD=${DT_PG_PASSWORD}`, `restart: "no"`, `mem_limit: 128m`, `depends_on: postgres healthy`. `api` and
  `worker` get `depends_on: migrate: { condition: service_completed_successfully }`. No new secret or `.env` entry.
- The deploy hook is **not changed**: `docker compose up -d --wait` brings up postgres → migrate → api/worker/web
  in order. A failing migration makes `up` fail before api, worker and web are recreated, so the running version
  keeps serving and the hook's existing failure path (`FAILED_SHA`, rollback hint) applies. Must be proven in the
  local prod-compose run (§4, break 3). If `up --wait` cannot handle the exited one-shot service, stop and report:
  the fallback (a migrate step in the hook) needs a reinstall of the hook by the Owner (`docs/SERVER.md`).
- A rollback to a SHA from before this task (compose without `migrate`) must still work: `--remove-orphans` removes
  the exited `migrate` container and the old code ignores the new tables.
- `apps/api` lists `@dt-mail/db` as a dependency so `pnpm deploy` puts the package and the CLI into the api image.
  The api and worker do not connect to the database at runtime yet (TASK-004b and later).

### 4. Tests
Integration (`packages/db/src/*.int.test.ts`, local Postgres from `pnpm env:up`). Each test file creates its own
database `dtmail_t_<random>` and drops it afterwards, so tests never see each other's or the developer's data.
- Clean database → `latest` applies `0001_baseline`; `information_schema` columns of each table equal
  `expectedColumns` exactly; exactly one tenant, `is_default`, slug `dt`, id `DEFAULT_TENANT_ID`.
- `latest` a second time → no migration runs, data unchanged (idempotent).
- `down` → no application table remains (only Kysely's own two tables); `latest` again → same schema as the first
  run (columns compared again).
- Constraints, each asserting the exact PostgreSQL error code: second default tenant → `23505`; session whose
  `tenant_id` differs from its user's tenant → `23503`; `locale` `de` → `23514`; `token_hash` of 31 and 33 bytes →
  `23514`, 32 bytes → accepted; `expires_at = created_at` → `23514`; upper-case `primary_domain` → `23514`; slug
  `-dt` and a 64-character slug → `23514`, 63 characters → accepted.
- Cascade: deleting a user deletes its sessions and keeps its audit entries with `user_id` null; rows of a second
  user are untouched (checked by reading them back).
- Concurrency: two `migrateToLatest` calls started together on a clean database → both finish without error,
  `0001_baseline` recorded once.
- Atomic failure: a test-only migration list (`0001_baseline` + a migration that creates a table and then fails)
  → `migrateToLatest` rejects, the half-created table does not exist, `0001_baseline` stays applied.
- CLI (spawned as a child process): `PGHOST` unset → exit 1, message names the missing variable, no connection
  attempt; a run with a distinctive `PGPASSWORD` and a wrong port → exit 1 and neither stdout nor stderr contains
  the password; `down` with `NODE_ENV=production` → exit 1, nothing reverted.
Unit (`pnpm test`): `createDb` throws `DbConfigError` for missing `PGHOST` / `PGDATABASE`; migration names in the
import map are unique and sorted.

### 5. CI
- `integration` job: no new step; `pnpm test:int` picks up the new files (Postgres is already started by
  `pnpm env:up`). Record the duration before and after.
- `images` job unchanged; the api image now contains the CLI.

### 6. Docs
- `docs/technical/database.md` (new): package layout, connection variables, how to write a migration
  (expand → migrate → contract, never edit a merged one, no `down` on prod), table reference, how prod runs them,
  how to check migration status on the server (copy-paste block for the Owner).
- `docs/technical/deployment.md` (migrate service, failure behaviour, rollback note), `docs/technical/README.md`
  map, `docs/technical/monorepo.md` (package row), `docs/02-ARCHITECTURE.md` §3 (columns as built, `is_default`,
  `token_hash`), `docs/CHEATSHEET.md` (commands), `.env.example` (`PG*` names), `docs/SERVER.md` (status check
  command; the hook comment "Migrations run here … from TASK-004 on" is stale but the installed hook stays
  byte-identical, recorded as a known comment drift), `docs/HANDOFF.md`, `docs/tasks/README.md`,
  `docs/tasks/TASK-004.feedback.md`.

## Decisions already made (do not re-decide)
- Kysely + `pg` (Owner, 2026-11-27; ADR-020). No ORM, no code generator.
- Migrations run from the api image as compose service `migrate` before api and worker start (ADR-020).
- Prod migrations are expand-only and backward compatible with the previous release (DEVELOPMENT-RULES §9). A
  bad migration is fixed by a new forward migration, never by `down` on prod. A contract (destructive) migration
  needs the Owner and a fresh manual backup (`docs/SERVER.md` §B.5) before the release.
- Default tenant comes from the migration, so every environment, including prod, has it without a manual seed.
- Sessions store only a SHA-256 hash of the token.

## Deliberate breaks (paste outputs in feedback)
1. Drop the partial unique index on `tenants.is_default` from the migration → the second-default-tenant test fails;
   restore → passes.
2. Leave `audit_log` out of `down` → the "no application table after down" test fails; restore → passes.
3. Local prod-compose run (`-p dt-mail-prodtest`) on images of this branch → `migrate` exits 0, api healthy, tables
   present. Then images with a migration that throws → `up` fails, the previously started api container is still
   running and healthy (output of `docker compose ps` and its health endpoint); restore.
4. Remove the `PGHOST` check from `createDb` → the CLI test sees a connection attempt instead of the config error;
   restore → passes.

## Must not touch
`infra/prod/deploy-hook` (installed copy on the server must stay identical), `infra/prod/backup.sh`, existing ADRs,
`main`, the server, DNS, the real mail server, secrets, `apps/web`.

## Allowed dependencies
`kysely`, `pg`, `@types/pg` (ADR-020). Anything else: ask first.

## Acceptance criteria
- `pnpm env:up && pnpm db:migrate && pnpm db:status` shows `0001_baseline` applied; `pnpm db:down` reverts it
  (outputs pasted).
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm test:int` pass locally and in CI; CI durations
  recorded.
- Local prod-compose run and the four deliberate breaks shown.
- PR ≤ ~800 changed lines (excluding lockfile), feedback written, docs in §6 updated.
- After the next release (Owner merges `dev → main`): the *Deploy prod* run is green and the migrate container's
  log on the server shows `0001_baseline` (Owner pastes it; status flips to Live only then).
