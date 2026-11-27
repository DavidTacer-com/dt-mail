# TASK-004b feedback
Status: DONE — 004b-1 merged to dev (PR #26, live on prod); 004b-2 (§5–§7) built on
`feat/TASK-004b-2-pagination-idempotency-sync` (stream A, ADR-023).

## Part 004b-1 — database in the api, OpenAPI, client, validation, errors

### Models used (part — tier — subagent yes/no)
- Spec, ADR-022, implementation, tests, docs — high — no.
- Final review — high — fresh-context subagent before merge; result in "Review round 1".

### Pipeline (CI duration, deploy duration, runs triggered)
- Before: PR CI 2 min 53 s (TASK-004). PR #26: run 1 (9911f7a) `integration` failed (SSR conditions, fixed);
  final run (f317e75): `verify` 1 min 13 s (now with `api:check`), `integration` 49 s, `images` 2 min 10 s, total
  3 min 25 s. Three runs; merged as 36adf9f.

### What I implemented
- `DbModule` (global `DB`, `DB_PING`), api compose env (`PG*`, same values as `migrate`), local `dev` script defaults.
- Health with a database check: 200 `checks.db: ok` or 503 `degraded` without error text; `healthReport` in
  `packages/core` takes optional `checks`.
- `configureApp` shared by `main.ts`, tests and the OpenAPI CLI: prefix, request id, validation pipe, error filter,
  `GET /api/v1/openapi.json`.
- Error format and codes (`common/errors.ts`, `error.filter.ts`), `@ApiErrors`, validation details.
- OpenAPI CLI in Nest preview mode, deterministic JSON; `packages/api-client` with committed `openapi.json`, generated
  `src/schema.ts`, `createApiClient`, `isApiError`; `pnpm api:generate` / `pnpm api:check`; `api:check` in CI `verify`.
- `@dt-mail/db`: pool `error` listener (`onIdleError`), re-export of `sql` and `Kysely`.

### Files changed (path — why)
- `apps/api/src/{setup,openapi,openapi-cli,main,app.module,test-app.test-util}.ts`, `src/db/db.module.ts`,
  `src/common/{errors,error.filter,validation,request-id,http}.ts`, `src/health/{health.controller,health.dto}.ts` — the api.
- `apps/api/src/{openapi.test,common/errors.test,health/health.controller.test,health/health.int.test}.ts` — tests;
  `apps/api/src/app.module.test.ts` removed (its "module compiles" check is covered by every app test now).
- `apps/api/package.json`, `tsconfig.build.json` — dependencies, `dev` defaults, test util excluded from `dist`.
- `packages/api-client/{package.json,openapi.json,scripts/generate.sh,src/index.ts,src/schema.ts,src/index.test.ts}`.
- `packages/core/src/{health,health.test,index}.ts` — `checks`, `degraded`.
- `packages/db/src/{client,index}.ts`, `src/client.int.test.ts` — idle error listener, re-exports.
- `infra/prod/compose.yml` (api `PG*`), `.github/workflows/ci.yml` (`api:check`), `eslint.config.js` (ignore
  `schema.ts`), `package.json` (scripts), `pnpm-lock.yaml`.
- Docs: `docs/technical/api.md` (new), `deployment.md`, `database.md`, `monorepo.md`, `README.md`,
  `docs/CHEATSHEET.md`, `docs/HANDOFF.md`, `docs/tasks/README.md`, this file.

### Deviations from the task (and why)
1. **Explicit types in DTOs; OpenAPI and `dev` from the tsc build.** The first OpenAPI run under `tsx` failed
   (`A circular dependency has been detected (property key: "sha")`): tsx emits no decorator metadata. Every
   `@ApiProperty` names its type and DI uses `@Inject(TOKEN)`. Review round 1 showed that parameter DTOs still need
   metadata, so the CLI and the `dev` script now run `dist/` (see Review round 1).
2. **`createDb` gained `onIdleError`** (not in the spec). The local prod-compose run showed the api crashing and
   restarting when Postgres stopped (`startedAt` changed, health `HTTP 000`): pg's pool emits an unhandled `error`
   event for a dead idle connection. Fixed with a listener; integration test with `pg_terminate_backend`; re-run below.
3. Paths outside `/api/v1` keep Express's HTML 404 (Nest 12 registers its not-found handler under the global prefix
   only). Under the prefix, unknown paths get the error format (tested). Documented in `api.md`.
4. `@dt-mail/db` re-exports `sql` / `Kysely` so the api does not add `kysely` itself (one version in the tree).
5. Found, not fixed (hook unchanged on purpose): `run --no-deps migrate` cannot start on a stack whose Postgres is not
   running (fresh install, after "Stop dt-mail only"); the manual step is documented in `deployment.md`, and HANDOFF
   records the one-line hook improvement for the next hook change. Prod is not affected (Postgres runs).
6. 4xx statuses without a code of their own map to the code's canonical status (e.g. 405 → 404 `not_found`, 418 → 400
   `validation_failed`), so a code always comes with one status.

### New dependencies (package@version — why)
`@nestjs/swagger@12.1.3`, `class-validator@0.15.1`, `class-transformer@0.5.1` (api); `openapi-fetch@0.17.0`,
`openapi-typescript@7.13.0` (dev) (api-client) — ADR-022, Owner-approved 2026-11-27.

### How to verify (command — expected result)
- `pnpm api:check` — `api:check: openapi.json and src/schema.ts are current`.
- `pnpm env:up && pnpm --filter @dt-mail/api dev`, then `curl localhost:3001/api/v1/health` — `"checks":{"db":"ok"}`.
- `pnpm test` — 74 passed; `pnpm test:int` — 29 passed.

### Test results (real outputs, counts)
2026-11-27 ~13:20–13:27 UTC, this branch:
```
pnpm lint       → eslint . --max-warnings=0 (no findings)
pnpm typecheck  → no errors
pnpm test       → Test Files 10 passed (10), Tests 74 passed (74)
pnpm build      → apps/web build: Done
pnpm api:check  → api:check: openapi.json and src/schema.ts are current
node dist/openapi-cli.js … && cmp … openapi.json → dist generation identical
pnpm test:int   → Tests 29 passed (29)
```
Local prod compose (`-p dt-mail-prodtest`, images of this branch; postgres started first, see deviation 5):
```
deploy exit=0 · dt-db: up 0001_baseline: Success
health → {"status":"ok",…,"checks":{"db":"ok"}} HTTP 200 · smoke OK
GET /api/v1/openapi.json → {"openapi":"3.0.0","paths":{"/api/v1/health":…
GET /api/v1/nope → {"error":{"code":"not_found","message":"Cannot GET /api/v1/nope","requestId":"140663c2-…"}} HTTP 404
before the pool fix, postgres stopped → HTTP 000, api restarted (startedAt 13:24:00 → 13:24:11)
after the fix (image …0006):
  running  → {"status":"ok",…,"startedAt":"2026-11-27T13:25:53.868Z","checks":{"db":"ok"}} HTTP 200
  stopped  → {"status":"degraded",…,"startedAt":"2026-11-27T13:25:53.868Z","checks":{"db":"fail"}} HTTP 503
  started  → {"status":"ok",…,"startedAt":"2026-11-27T13:25:53.868Z","checks":{"db":"ok"}} HTTP 200
  api log  → {"msg":"db idle connection error","code":"57P01"}
```

### Deliberate breaks (what was broken → failing output → restored → passing output)
1. Property `extra` added to `HealthDto` without regenerating → `api:check: stale generated files:
   packages/api-client/openapi.json packages/api-client/src/schema.ts — run pnpm api:generate and commit them`, exit 1
   → restored → `api:check: openapi.json and src/schema.ts are current`.
2. `forbidNonWhitelisted` removed → `× rejects unknown properties with details and the request id`,
   `Tests 1 failed | 73 passed (74)` → restored → 74 passed.
5. Health ignores a failed ping (`fail` → `ok`) → unit `× answers 503 degraded without error text when the database
   ping fails` and integration `× reports 503 degraded when the database is unreachable` → restored → 74 / 28 passed.
Extra: pool `error` listener commented out → `× survives a server-side termination of an idle connection`,
`Unhandled Errors … terminating connection due to administrator command` → restored → 29 passed.
(Breaks 3 and 4 belong to 004b-2.)

### NOT RUN (item — reason)
- Deploy to prod — release is the Owner's (`dev → main`); no server step is needed for 004b-1.
- 004b-2 — next PR.

### Open questions / risks
- `pnpm` keeps two peer-variant directories of `@nestjs/core` 12.6.1 (one resolved with class-validator peers);
  `pnpm why` reports one version and all tests pass. Watch for DI oddities in tests.

### Review round 1 (fresh-context high-tier review, 4 findings)
| # | Finding | Action |
|---|---|---|
| 1 | bug (latent): under tsx `@Body()`/`@Query()` DTOs vanish from the document and `pnpm dev` skips validation (Vitest does emit metadata, so tests passed) | fixed: `generate.sh` builds `@dt-mail/api...` and runs `dist/openapi-cli.js`; `dev` = `tsc --watch` + `node --watch dist/main.js`. Proof with a temporary probe controller: `requestBody` present from `dist` → `True`, from tsx → `False`. `dev` smoke: health `db: ok`, malformed JSON → `Malformed request`. `api.md` corrected |
| 2 | risk: non-`ApiException` 4xx messages echoed the request (`Unexpected token … is not valid JSON` with a body fragment, `Cannot GET /api/v1/nope?…`) | fixed: fixed message per code; tests send `secretMarker` in a malformed body and in a query and assert it is absent. Break: original message restored → `× answers malformed JSON …`, `× is only under the /api/v1 prefix`, `Tests 2 failed \| 72 passed (74)` → restored → 74 passed |
| 3 | risk: a timed-out health ping kept its pooled connection | fixed: server-side `statement_timeout` (api 10 s, default 30 s, migration CLI none) and TCP keepalive. A client `query_timeout` was tried first and did not free the connection (next query on it also timed out: `Error: Query read timeout`). Int test: `pg_sleep(5)` with 300 ms → `57014`, next query works. Break: timeout not set → `× cancels a slow statement …` after 5023 ms → restored → 30 passed |
| 4 | nit: openapi-typescript banner despite `--silent` | its stderr is discarded |

Integration fix after the first CI run: `vitest.int.config.ts` lacked the SSR `@dt-mail/source` conditions, so
`@dt-mail/db` resolved to `dist/`, which the CI integration job does not build (`Failed to resolve entry for package
"@dt-mail/db"`). Fixed; locally proven with every `dist/` moved away: `Tests 29 passed (29)`.
After the review fixes: `pnpm test` 74 passed, `pnpm test:int` 30 passed, `pnpm api:check` current.


## Part 004b-2 — pagination, idempotency, changes log and sync

### Models used (part — tier — subagent yes/no)
- Implementation, tests, docs — high — no (stream A lead).
- Final review — high — fresh-context subagent; result in "Review round 1 (004b-2)".

### Pipeline (CI duration, deploy duration, runs triggered)
- Filled in after the PR run (see below).

### What I implemented
- Cursor codec (`common/cursor.ts`): base64url JSON `{ v: 1, ...position }`, strict per-endpoint shape with
  `cursorField.bigint | uuid | timestamp`, ≤ 512 chars; any defect → 400 `validation_failed` `cursor`/`invalid`.
- `PageQueryDto` (limit 1–100, default 50; cursor ≤ 512), `toPage` (limit + 1 rows), `@ApiPage(ItemDto)`.
- Migrations `0002_idempotency_keys`, `0003_changes` (expand-only), table types + `expectedColumns`,
  `recordChange` (per-user advisory xact lock), `deleteExpiredIdempotencyKeys`, `@dt-mail/db/test-util` export.
- Auth skeleton: `Principal`, `PRINCIPAL_SOURCE` (nobody until TASK-007), global default-deny `AuthGuard`,
  `@Public()` (health), `@CurrentPrincipal()`, `@ApiAuth()` (cookie or bearer in the document).
- Global `IdempotencyInterceptor` and its OpenAPI post-processing (header + 409/422 on every mutating operation).
- `GET /api/v1/sync` with `SyncQueryDto` (limit 1–500, default 200) and `SyncResponseDto`; generated client updated.

### Files changed (path — why)
- `apps/api/src/common/{cursor,page}.ts` (+ tests), `auth/{principal,auth.guard,auth.module}.ts` (+ test),
  `idempotency/{idempotency.interceptor,idempotency.module}.ts` (+ unit and int tests), `sync/{sync.controller,
  sync.dto,sync.module}.ts` (+ int test), `app.module.ts`, `openapi.ts` (+ test), `health/health.controller.ts`
  (`@Public()`), `common/errors.test.ts` (probe is `@Public()`), `test-app.test-util.ts` (principal option),
  `int.test-util.ts` (new).
- `packages/db/src/{schema,index,changes,idempotency}.ts`, `migrations/{index,0002_idempotency_keys,0003_changes}.ts`,
  `changes.int.test.ts` (new), `migrate.int.test.ts`, `cli.int.test.ts` (three migrations), `package.json`
  (`./test-util` export, source condition only).
- `packages/api-client/{openapi.json,src/schema.ts}` (generated).
- Docs: `docs/technical/api.md`, `database.md`, `docs/02-ARCHITECTURE.md` §3, this file.

### Deviations from the task (and why)
1. **`response_body` is `json`, not `jsonb`.** The replay test failed with jsonb: the stored body came back as
   `{"n":7,"at":…,"call":1}` instead of `{"call":1,"n":7,"at":…}` (jsonb reorders keys). `json` keeps the text.
2. **Idempotency only on authenticated routes; the header is ignored on `@Public()` routes.** The spec has
   `anonymous` until TASK-007. A shared anonymous scope lets any caller who sends the same key get another caller's
   stored response — for sign-in (TASK-007) that is a session token. The `principal` check constraint still allows
   `anonymous` for a later, safer anonymous scope (e.g. per device). Tested ("is ignored on public routes").
3. **`recordChange` takes `pg_advisory_xact_lock(0x0dc4, hashtext(user_id))`** (not in the spec). With a plain identity
   column two concurrent writers can commit seq 8 before 7; a client that read 8 would skip 7 forever. The lock makes
   one user's commit order equal `seq` order; it opens a transaction when called outside one. Tested and broken (below).
4. **Global default-deny guard** instead of a guard per controller: a new controller is protected unless marked
   `@Public()`; `openapi.test.ts` requires declared security on every non-public operation.
5. A **thrown 4xx** (e.g. validation) deletes the row like a 5xx, so a corrected retry with the same key runs; the spec
   says "handler returns < 500 → completed", which this follows for returned responses.
6. `seq` is returned as a decimal string (pg bigint); the cursor holds it as a string too.
7. The hash also covers the concrete path and query (review round 1, #3); `route` still stores the template as the
   spec says. Without it the same key on `/x/a` and `/x/b` replayed A's response and B was never changed.
8. `in_progress` lease of 120 s (review round 1, #2; was an open risk): an abandoned claim no longer blocks the key
   for 24 h.

### New dependencies (package@version — why)
None.

### How to verify (command — expected result)
- `pnpm test` — 89 passed; `pnpm test:int` — 54 passed; `pnpm api:check` — current.
- `pnpm --filter @dt-mail/api dev`, `curl -i localhost:3001/api/v1/sync` — 401 `unauthenticated`.

### Test results (real outputs, counts)
2026-11-27 ~14:03 UTC, this branch (before review fixes):
```
pnpm lint       → eslint . --max-warnings=0 (no findings)
pnpm typecheck  → no errors
pnpm test       → Test Files 14 passed (14), Tests 89 passed (89)
pnpm build      → apps/web build: Done
pnpm api:check  → api:check: openapi.json and src/schema.ts are current
pnpm test:int   → Test Files 9 passed (9), Tests 54 passed (54)
```

After the review fixes (2026-11-27 ~14:11 UTC): `pnpm lint` clean, `pnpm typecheck` no errors, `pnpm test`
`Tests 89 passed (89)`, `pnpm build` Done, `pnpm api:check` current, `pnpm test:int` `Tests 56 passed (56)`.

### Deliberate breaks (what was broken → failing output → restored → passing output)
1. (drift, again for this part) optional `extra` added to `SyncResponseDto` without regenerating → `api:check: stale
   generated files: packages/api-client/openapi.json packages/api-client/src/schema.ts — run pnpm api:generate and
   commit them`, exit 1 → restored → `api:check: openapi.json and src/schema.ts are current`.
3. Hash comparison skipped in the interceptor → `× the same key with another body is a reuse (422) and the handler
   does not run`, `× the same key on another route template is a reuse (422) …`, `Tests 2 failed | 9 passed (11)` →
   restored → `Tests 11 passed (11)`.
4. User filter dropped from the sync query → `× returns only the caller's changes …`, `× hasMore and the next cursor
   are exact at the limit …`, `× another user's cursor only moves within the caller's own changes`, `× a user of
   another tenant sees only its own change …`, `Tests 4 failed | 3 passed (7)` → restored → `Tests 7 passed (7)`.
Extra: advisory lock removed from `recordChange` → `× commit in seq order per user: a second writer waits for the open
transaction of the first`, `Tests 1 failed | 5 passed (6)` → restored → `Tests 6 passed (6)`.
After review: concrete path left out of the hash → `× the same key on another route, another target or another query
is a reuse (422)`, `Tests 1 failed | 12 passed (13)`; lease check removed → `× an in_progress row older than the lease
is abandoned: the retry runs`, `Tests 1 failed | 12 passed (13)` → restored → `Tests 13 passed (13)`.
(Breaks 2 and 5 were shown in 004b-1.)

### NOT RUN (item — reason)
- Local prod-compose run — nothing in the compose or images changes; the two migrations run in `pnpm test:int` from
  zero, up/down and through the CLI. The deploy runs them before `up` (ADR-021).
- Scheduling `deleteExpiredIdempotencyKeys` — TASK-024.

### Open questions / risks
- The 120 s lease means a handler slower than 120 s can run twice on a retry. No such handler exists; revisit if the
  send pipeline (TASK-019) does long work inside the request (it should enqueue instead).
- Migration numbers 0002/0003 are taken now; per ADR-023 they are re-checked against `origin/dev` right before merge
  (stream B may add migrations).
- `recordChange` serialises writes per user for the length of the caller's transaction; sync writers (stream B) must
  keep those transactions short.

### Review round 1 (004b-2, fresh-context high-tier review, 8 findings)
| # | Finding | Action |
|---|---|---|
| 1 | bug: cursor `seq` up to 19 digits passed the codec; above int8 max Postgres failed → 500 instead of 400 | fixed: `cursorField.bigint` also checks ≤ 9223372036854775807; unit (max accepted, max + 1 rejected) and sync int test (`9999999999999999999` → 400) |
| 2 | risk: an `in_progress` row (process died, or storing the outcome threw) blocked the key for 24 h | fixed: 120 s lease, abandoned rows are claimed again; a failing completion update deletes the row. Int test + break |
| 3 | risk: hash without concrete path/query → same key on `/x/a` then `/x/b` replayed A, B silently unchanged | fixed: path + query in the hash, `route` keeps the template; test flipped to 422 (+ query case). Break shown |
| 4 | risk: document promised `Idempotency-Key` on public operations, where it is ignored; 400 missing | fixed: only operations with security get the header; 400 added; test with a public mutation probe |
| 5 | nit: `limit` typed `number` in OpenAPI | fixed: `integer` |
| 6 | nit: upper-case user id would break the principal check (500) | fixed: principal lower-cased in the interceptor |
| 7 | nit: no cross-user lock order rule; raw inserts skip the lock | documented in `changes.ts` and `database.md` |
| 8 | test gap: handler *returning* ≥ 500 untested | fixed: `@HttpCode(503)` probe — retry runs again, no row left |
