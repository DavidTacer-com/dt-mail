# TASK-004 feedback
Status: DONE — Live on prod since 2026-11-27 (release PR #23, merge 9e66375, *Deploy prod* run 46002728437).

## Models used (part — tier — subagent yes/no)
- Spec, ADR-020/021, implementation, tests, docs — high — no (one lead context; the task was small enough that
  splitting it would have cost more review than it saved).
- Final review — high — yes (fresh-context subagent, read the code, ran all suites); findings in "Review round 1".

## Pipeline (CI duration, deploy duration, runs triggered)
- Before (TASK-003a): PR CI ≈ 2 min 35 s. PR #20, first push (9cf5427): `verify` 61 s, `integration` 54 s, `images`
  92 s, total 2 min 35 s. Review-fix push (6a06124): `verify` 44 s, `integration` 48 s, `images` 2 min 7 s, total
  2 min 53 s (images slower: cache of the changed api layer). Two runs, both green; merged as 36a02f9.
- No deploy: a push to `dev` starts no workflow (ADR-019).

## What I implemented
- `@dt-mail/db`: Kysely + `pg` client from libpq variables only, hand-written table types checked against
  `information_schema`, static migration registry, `migrateToLatest` / `migrateDown` / `migrationStatus`, CLI
  `dt-db latest | down | status` (names and outcomes only; `down` refused under `NODE_ENV=production`).
- Migration `0001_baseline`: `tenants`, `users`, `sessions`, `audit_log` with the constraints of the spec and the
  default tenant (`DEFAULT_TENANT_ID`).
- Root scripts `db:migrate`, `db:down`, `db:status` with local defaults.
- `infra/prod/compose.yml`: one-shot `migrate` service from the api image; `api` and `worker` depend on its success.
- `infra/prod/deploy-hook`: runs `docker compose run --rm -T migrate` before `up` when the compose file has that
  service (ADR-021); tests for failure and for a compose file without the service.
- `apps/api` depends on `@dt-mail/db`, so the api image carries the CLI. The apps do not connect to the database yet.

## Files changed (path — why)
- `packages/db/src/{schema,client,migrate,cli,cli-args,index}.ts`, `src/migrations/{index,0001_baseline}.ts` — the package.
- `packages/db/src/{client.test,migrate.int.test,constraints.int.test,cli.int.test}.ts`, `src/db.test-util.ts` — tests.
- `packages/db/package.json`, `tsconfig.build.json` — dependencies, bin, test helper excluded from `dist`.
- `apps/api/package.json` — `@dt-mail/db` dependency (CLI in the api image).
- `package.json`, `pnpm-lock.yaml` — `db:*` scripts, lockfile.
- `infra/prod/compose.yml` — `migrate` service and start order.
- `infra/prod/deploy-hook`, `infra/prod/deploy-hook.test.sh` — migrations before `up`; 2 new cases (24 total).
- `docs/technical/database.md` (new), `deployment.md`, `README.md`, `monorepo.md`, `docs/02-ARCHITECTURE.md`,
  `docs/SERVER.md` (B.4.2 regenerated, B.5 migration rows), `docs/CHEATSHEET.md`, `.env.example`,
  `docs/03-DECISIONS.md` (ADR-021), `docs/HANDOFF.md`, `docs/tasks/README.md`, this file.

## Deviations from the task (and why)
1. **The deploy hook was changed** (spec §3 and "Must not touch" said it stays unchanged). Deliberate break 3 showed
   that a migration failing inside `up` leaves api, web and worker stopped ("Created"), so nothing serves. The spec's
   fallback was taken: the hook runs `migrate` before `up` (ADR-021, supersedes the ADR-020 bullet). Consequence: the
   Owner reinstalls the hook once (B.4.2). Without the reinstall the old hook still deploys TASK-004 correctly when
   the migration succeeds (phase B below is exactly the old hook's sequence).
2. The spec's stale-comment note in `docs/SERVER.md` is moot: the hook comment now describes the new step.
3. Break 2 (`audit_log` left out of `down`) fails the test through PostgreSQL itself: `drop table users` is refused
   (`2BP01`, the audit FK depends on it) before the "no application table" assertion runs. The test still fails as
   required.
4. Acceptance "migrate container's log on the server shows `0001_baseline`": with the hook running `run --rm`, that
   line is in the *Deploy prod* job log; `docker logs dt-mail-migrate-1` shows the second run (`nothing to do`).
   Documented in `docs/SERVER.md` §B.5.
5. Architecture §2 said the api health check gets a DB check "in TASK-004"; the spec keeps the apps off the database,
   so `deployment.md` now places it with the first database-backed endpoint (TASK-004b).
6. PR size: 912 changed lines without the lockfile before this feedback file (about 330 of them docs, 15 the
   regenerated hook copy in `SERVER.md`). Over the ~800 guideline; not split because code, tests and the hook change
   prove each other.

## New dependencies (package@version — why)
- `kysely@0.29.9` — query builder and migrator (ADR-020, Owner-approved 2026-11-27).
- `pg@8.23.1` — PostgreSQL driver for Kysely.
- `@types/pg@8.23.1` (dev) — types.

## How to verify (command — expected result)
- `pnpm env:up && pnpm db:migrate` — `dt-db: up 0001_baseline: Success`.
- `pnpm db:status` — `dt-db: 0001_baseline: applied <time>`; `pnpm db:down` — `dt-db: down 0001_baseline: Success`.
- `pnpm test:int` — 24 passed (17 of them in `packages/db`).
- `pnpm test:sh` — `deploy-hook.test: all passed` (24 cases), `server-doc.test: all passed`.

## Test results (real outputs, counts)
Run 2026-11-27 12:24 UTC on this branch:
```
pnpm lint            → eslint . --max-warnings=0 (no output)
pnpm typecheck       → apps/web typecheck: Done (all packages)
pnpm test            → Test Files 8 passed (8), Tests 53 passed (53)
pnpm test:sh         → guard.test: all passed · deploy-hook.test: all passed · server-doc.test: all passed
pnpm build           → apps/web build: Done
pnpm test:int        → Test Files 4 passed (4), Tests 24 passed (24), Duration 9.21s
```
Local CLI run against the local Postgres (12:15 UTC):
```
dt-db: up 0001_baseline: Success
dt-db: 0001_baseline: applied 2026-11-27T12:15:44.539Z
dt-db: nothing to do
dt-db: down 0001_baseline: Success
dt-db: 0001_baseline: pending
```
Local production compose (`-p dt-mail-prodtest`, Docker 29.9.3, Compose v5.7.1). Images: `old` = `origin/dev`
(SHA label `…0001`), `new` = this branch (`…0002`), `broken` = this branch + a migration that throws (`…0003`).
`deploy.sh` mirrors the hook: compose file from the api image, `run --rm -T migrate` if present, then
`up -d --wait --remove-orphans`.
```
A  old deployed                        → api health sha …0001
B  new with the OLD hook sequence      → migrate Exited (0) "dt-db: up 0001_baseline: Success"; all healthy, sha …0002;
                                         tables audit_log, sessions, tenants, users + kysely_*; tenant dt, is_default t
C  broken with the NEW hook sequence   → exit=1 "dt-db: migration 0002_broken failed: deliberate break 3",
                                         "MIGRATE FAILED, nothing replaced"; api still local/dt-mail-api:new healthy,
                                         startedAt unchanged (12:21:14.426Z); half_done absent; applied: 0001_baseline
D  rollback to old (no migrate service) → exit=0, migrate container removed, all healthy, sha …0001
E  new again                           → exit=0 "dt-db: nothing to do", all healthy, sha …0002
```

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. Partial unique index `tenants_one_default` removed from the migration →
   `× allows only one default tenant` / `Tests 1 failed | 23 passed (24)` → restored → `Tests 24 passed (24)`.
2. `drop table audit_log` removed from `down` →
   `× down removes every application table; latest again rebuilds the same schema`, `code: '2BP01', detail:
   'constraint audit_log_tenant_id_user_id_fkey on table audit_log depends on table users'` → restored →
   `Tests 24 passed (24)`.
3. Failing migration on deploy, first with the compose-only design (old hook sequence):
   ```
   exit=1
   Container dt-mail-prodtest-api-1 not started: condition "service_completed_successfully" of service "migrate" not met
   api local/dt-mail-api:broken Created      web … Created      worker … Created
   (health endpoint: no answer)
   ```
   → design changed (ADR-021) → the same image with the new sequence: phase C above, the old version keeps serving.
4. `PGHOST` removed from the required list in `createDb` →
   `× refuses without PGHOST before connecting`, `expected 'dt-db: migration run failed: no Postg…' to be
   'dt-db: database connection not config…'` (the CLI connected instead of refusing) → restored → `Tests 24 passed`.

## NOT RUN (item — reason)
- Migration on prod — needs the release (`dev → main`, Owner) and, for the safe failure path, the hook reinstall.
- Server Compose version check — Owner action (HANDOFF). `up --wait` next to an exited one-shot service was proven
  only on Compose v5.7.1; some older v2 releases may report it as a `--wait` failure (hook would then write
  `FAILED_SHA` although the new containers are up). Check the version before the release.
- Rollback and restore drills on the server (TASK-003 open items) — still open.

## Docs updated
`docs/technical/database.md` (new), `docs/technical/deployment.md`, `docs/technical/README.md`,
`docs/technical/monorepo.md`, `docs/02-ARCHITECTURE.md`, `docs/SERVER.md`, `docs/CHEATSHEET.md`, `.env.example`,
`docs/03-DECISIONS.md` (ADR-021), `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Open questions / risks
- Each deploy starts the api image once more for `run --rm migrate` (a few seconds, 128 MB limit).
- The api and worker still have no database connection; TASK-004b adds the first database-backed endpoint and the DB
  health check.
- `audit_log` is append-only by convention, not by trigger (a trigger would also block the `set null` on user delete).

## Review round 1 (fresh-context high-tier review, 8 findings)
| # | Finding | Action |
|---|---|---|
| 1 | bug: `\.` in the `sql` template became `.`, so `audit_log.action` accepted `session-created` (verified in Postgres) | fixed: `[.]`; test asserts `session-created` and `session` → `23514`. Break: back to `\.` → `× rejects an audit action outside the dotted pattern`, `Tests 1 failed \| 25 passed (26)`; restored → 26 passed |
| 2 | risk: rollback to an older release after a newer migration → Kysely "corrupted migrations … is missing" → rollback blocked | fixed: `migrateToLatest` returns `[]` when all known migrations are applied and the rest are unknown; error when known ones are still pending. Two int tests. Break: guard disabled → both fail with `corrupted migrations: previously executed migration 0002_newer is missing`; restored → 26 passed |
| 3 | risk: no timeout; a migration waiting on a lock hangs the deploy | fixed: `PGOPTIONS=-c lock_timeout=30s -c statement_timeout=300s` on `migrate` |
| 4 | risk: `up --wait` with an exited one-shot service proven only on Compose v5.7.1 | Owner check of the server's Compose version before the release (HANDOFF action 4); NOT RUN updated |
| 5 | nit: `run` could recreate postgres | fixed: `run --rm --no-deps`; postgres-not-running case documented (`deployment.md`) |
| 6 | nit: `MigrationError.results` showed rolled-back migrations as `Success` | fixed: mapped to `NotExecuted`; asserted in the atomic-failure test |
| 7 | nit: socket errors printed host and port; AggregateError printed an empty message; password test did not exercise auth | fixed: `describeError` prints `database connection failed (<code>)`; test now runs a wrong password against the real server and a refused `localhost` connection (exact output) |
| 8 | docs: lock is a `pg_advisory_lock`, not a row lock | fixed in `database.md` |

Prod compose re-run with the fixed api image (`…0004`, hook sequence with `--no-deps`), fresh volumes: old → fix
`exit=0`, `dt-db: up 0001_baseline: Success`, health sha `…0004`, constraint `CHECK ((action ~ '^[a-z]+([.][a-z_]+)+$'::text))`;
rollback to old `exit=0`, health sha `…0001`.

Hook test count unchanged (24); `server-doc.test` passes with the regenerated copy. New hook sha256 `b267532f…a405a07b5d4`.

## Prod (release 2026-11-27)
New deploy hook installed by the Owner before the release (checksums equal, Compose v5.1.4). *Deploy prod* run
46002728437: `images` 12:55:47–12:58:00, `deploy` 12:58:04–12:58:39 UTC. Job log:
```
deploy-hook: deploying 9e66375f46f06987e152bb0c32ad5d0c770702e9
dt-db: up 0001_baseline: Success
deploy-hook: 9e66375f46f06987e152bb0c32ad5d0c770702e9 deployed (previous: 1f65221693c9649e4bba59c606d5a02347a84c53)
smoke OK: web, api and / at https://dtmail.davidtacer.com report sha 9e66375f46f06987e152bb0c32ad5d0c770702e9
```

## Suggested commit message
`feat: database baseline with Kysely migrations, run by the deploy hook before up (TASK-004)`
