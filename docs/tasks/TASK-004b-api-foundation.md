# TASK-004b — API foundation
Depends on: TASK-004
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-006, ADR-013, ADR-020, ADR-021, ADR-022),
docs/02-ARCHITECTURE.md §3, §10, docs/DEVELOPMENT-RULES.md §6, §8, §10, §16, docs/technical/database.md,
docs/technical/deployment.md, `apps/api/src/**`, `packages/db/src/**`, `packages/api-client/**`

## Goal
Every later endpoint follows one set of `/api/v1` rules without re-deciding them: an OpenAPI document generated from
the NestJS code, a typed client generated from that document (CI fails when either is stale), validated input, one
error format, cursor pagination, safe retries with `Idempotency-Key`, and the `changes` log behind `GET /api/v1/sync`.
The api connects to the database and its health check reports it.

Two PRs, each ≤ ~800 changed lines: **004b-1** (§1–§4) and **004b-2** (§5–§7). §8 docs go with the part they
describe.

## Scope

### 1. Database in the api (004b-1)
- `apps/api/src/db/db.module.ts`: global provider `DB` = `createDb()` from `@dt-mail/db` (libpq variables, ADR-020),
  pool `max` 10, destroyed on shutdown (`onApplicationShutdown`).
- `infra/prod/compose.yml`: `api` gets `PGHOST=postgres`, `PGUSER=dtmail`, `PGDATABASE=dtmail`,
  `PGPASSWORD=${DT_PG_PASSWORD}` (same as `migrate`; no new secret). Local `pnpm --filter @dt-mail/api dev` uses the
  local defaults through a `dev` script like the root `db:*` scripts.
- Health: `GET /api/v1/health` runs `select 1` with a 2 s timeout. OK → 200, unchanged body plus
  `"checks": { "db": "ok" }`. Failure → **503** with `"status": "degraded"`, `"checks": { "db": "fail" }` (no error
  text). `healthReport` in `packages/core` gets an optional `checks` field; web and worker are unchanged. The smoke
  check needs no change (it requires 200 and `"status":"ok"`).

### 2. OpenAPI document (004b-1)
- Dependency `@nestjs/swagger` (ADR-022). `apps/api/src/openapi.ts`: `buildOpenApiDocument(app)` with title
  `DT Mail API`, version `1`, server `/`, cookie and bearer security schemes declared (used from TASK-007).
- Generated **without a database or network**: `apps/api/src/openapi-cli.ts` creates the app with
  `NestFactory.create(AppModule, { preview: true, logger: false })` (no provider is instantiated) and writes
  `packages/api-client/openapi.json` (sorted keys, 2-space indent, trailing newline, so the file is deterministic).
- Served at `GET /api/v1/openapi.json` (no auth, `Cache-Control: no-store`). No Swagger UI in prod.
- Every controller method declares its response DTO (`@ApiOkResponse` etc.) and its error responses through one
  decorator `@ApiErrors(...codes)`. A method without a declared 2xx response fails a unit test that walks the
  document.

### 3. Typed client — `packages/api-client` (004b-1)
- Dev dependency `openapi-typescript` generates `src/schema.d.ts` from `openapi.json`; runtime dependency
  `openapi-fetch` (ADR-022).
- `createApiClient({ baseUrl, fetch?, headers? })` → typed `openapi-fetch` client; `ApiError` type = the error
  format of §4; `isApiError(body)`. No DOM or Node globals beyond `fetch` (usable from web, desktop, Expo).
- Root script `pnpm api:generate` = OpenAPI CLI → `openapi-typescript`. `pnpm api:check` = generate into a temp dir
  and compare with the committed files; exit 1 with the names of the stale files.
- CI `verify`: `pnpm api:check` after `pnpm build`. Both generated files are committed and excluded from lint.

### 4. Validation and error format (004b-1)
- Dependencies `class-validator`, `class-transformer` (ADR-022). Global `ValidationPipe` with `whitelist`,
  `forbidNonWhitelisted`, `transform`; unknown properties are rejected, not dropped.
- One error body for every non-2xx response, built by one global exception filter:
  `{ "error": { "code": "<snake_case>", "message": "<English, for developers>", "requestId": "<uuid>",
  "details"?: [{ "field": "<path>", "issue": "<snake_case>" }] } }`.
- Codes in this task: `validation_failed` (400), `unauthenticated` (401), `forbidden` (403), `not_found` (404),
  `conflict` (409), `idempotency_key_reuse` (422), `idempotency_in_progress` (409), `rate_limited` (429),
  `internal` (500), `unavailable` (503). Codes live in one exported constant; new codes are added there.
- `internal`: the message is always `Internal error`; the real error is logged as one JSON line with the request id,
  method, route template and error class only (no body, no headers, no query values: DEVELOPMENT-RULES §17).
- Request id: `X-Request-Id` from the client if it is a UUID, otherwise a new UUID; echoed in the response header
  and in every error body.
- Clients read `code`, never `message`; user-facing text comes from `packages/i18n` by code (documented, not built
  here).

### 5. Cursor pagination (004b-2)
- Query DTO `PageQuery`: `limit` integer 1–100, default 50; `cursor` opaque string ≤ 512 chars.
- Response shape `{ "items": [...], "nextCursor": string | null }`, as a generic OpenAPI schema helper
  (`ApiPage(ItemDto)`).
- Cursor codec in `apps/api/src/common/cursor.ts`: base64url of a JSON object `{ "v": 1, ...position }`, decoded
  strictly against a per-endpoint shape. Malformed, wrong version or wrong shape → 400 `validation_failed` with
  `details: [{ field: "cursor", issue: "invalid" }]`. The cursor is **not** a security boundary: it only carries a
  position, and every query filters by tenant and user itself, so an edited cursor can only move within the caller's
  own rows. No signing key (no new secret).
- Keyset only (`where (sort_key, id) < (…)`), never `OFFSET`.

### 6. Idempotency (004b-2)
- Migration `0002_idempotency_keys`: `tenant_id`, `principal` (text: `user:<uuid>` from TASK-007; `anonymous` until
  then), `key` (1–255 printable ASCII), `method`, `route` (template, not the concrete path), `request_hash` (bytea,
  SHA-256 of method + route + canonical JSON body), `state` (`in_progress` | `completed`), `response_status`,
  `response_body` (jsonb), `created_at`, `expires_at` (`created_at + 24 h`). Primary key (`tenant_id`,
  `principal`, `key`). Expand-only.
- Nest interceptor on `POST`, `PUT`, `PATCH`, `DELETE`. Without the header: no effect. With it:
  1. invalid key → 400 `validation_failed` (`field: "Idempotency-Key"`);
  2. insert `in_progress` row (`on conflict do nothing`); row exists:
     same hash + `completed` → replay stored status and body with header `Idempotent-Replayed: true`, handler not run;
     same hash + `in_progress` → 409 `idempotency_in_progress`; different hash → 422 `idempotency_key_reuse`;
     expired row → deleted and treated as new;
  3. handler returns < 500 → row `completed` with status and body; ≥ 500 or thrown → row deleted, so a retry runs.
- Rows are scoped to the tenant and principal: the same key from another principal is a different request.
- `deleteExpiredIdempotencyKeys(db)` in `@dt-mail/db`; scheduling it is TASK-024 (documented as open).
- Response bodies stored here may later contain personal data: 24 h retention, never logged.

### 7. Change log and sync skeleton (004b-2)
- Migration `0003_changes`: `seq` (bigint identity, primary key), `tenant_id`, `user_id`, `entity`
  (`thread` | `message` | `label` | `mailbox`), `entity_id` (uuid), `op` (`upsert` | `delete`), `at`. FK
  (`tenant_id`, `user_id`) → users, cascade; index (`user_id`, `seq`).
- `recordChange(db, change)` in `@dt-mail/db` (later sync tasks call it in the same transaction as the data change).
- `GET /api/v1/sync?cursor=&limit=`: changes of the current user with `seq` greater than the cursor's, ascending,
  limit 1–500 (default 200). Response `{ "changes": [...], "cursor": "<opaque>", "hasMore": boolean }`; no cursor →
  from the start. The cursor uses the codec of §5 and holds only `seq`.
- Auth: a `CurrentPrincipal` abstraction and an `AuthGuard` that, until TASK-007, rejects every request with 401
  `unauthenticated`. Tests replace the guard's principal source with a fixture user. The endpoint is in the OpenAPI
  document with its security requirement.

### 8. Docs
- `docs/technical/api.md` (new): conventions (prefix, DTOs, validation, error format and codes, request id, pagination,
  idempotency, sync), how to add an endpoint (checklist incl. `pnpm api:generate`), generated files.
- `docs/technical/database.md` (new tables), `deployment.md` (api database env, health 503),
  `docs/technical/README.md` map, `monorepo.md` (`api-client`), `docs/02-ARCHITECTURE.md` §3 (`idempotency_keys`,
  `changes` as built), `docs/CHEATSHEET.md`, HANDOFF, task index, feedback. No new env var or server step.

## Decisions already made (do not re-decide)
- `@nestjs/swagger` + `class-validator` + `class-transformer`; `openapi-typescript` + `openapi-fetch` (Owner,
  2026-11-27; ADR-022).
- Generated `openapi.json` and `schema.d.ts` are committed; CI fails when they are stale (ADR-013).
- The web app keeps talking only to `/api/v1` (ADR-013); it does not use the client yet (TASK-014).
- No auth in this task: sign-in, sessions and tokens are TASK-007.

## Tests
- Unit (api): error filter maps each built-in Nest exception and an unknown error to the right code and status;
  `internal` hides the message; request id accepted only as UUID; cursor codec round trip, not base64url, not JSON, wrong
  version, wrong shape, 513-char input; OpenAPI walk (every operation has a 2xx response and the error schema).
- Unit (api-client): `createApiClient` sends to `baseUrl` with headers; `isApiError`.
- Integration (api + real Postgres, Nest testing module, own database per file as in `@dt-mail/db`):
  health 200 with `db: ok`, and 503 `degraded` with an unreachable database (separate app instance pointed at a
  closed port);
  validation: unknown property → 400 with `details`; idempotency on a test-only probe controller that counts calls:
  same key twice → handler runs once, second response identical with `Idempotent-Replayed: true`; same key with
  another body → 422; two concurrent requests with one key → one 2xx and one 409 (or replay), handler runs once;
  handler throws → retry with the same key runs the handler again; other principal, same key → handler runs;
  expired row → handler runs;
  sync: user A's changes only (user B's rows exist and are never returned, checked by ids), order by `seq`, `hasMore`
  and the next cursor at the exact limit (limit = count, count − 1, count + 1), user A's cursor used by user B → only
  B's changes after that `seq`;
  guard without a test principal → 401 `unauthenticated`.
- Drift: `pnpm api:check` fails after adding a field to a DTO without regenerating.
- Exact boundaries: `limit` 0, 1, 100, 101 (pagination) and 500/501 (sync); key length 0, 1, 255, 256.

## Deliberate breaks (paste outputs in feedback)
1. Add a property to the health DTO without `pnpm api:generate` → `pnpm api:check` exits 1 naming the file; regenerate → passes.
2. Remove `forbidNonWhitelisted` → the unknown-property test fails; restore.
3. Skip the hash comparison in the idempotency interceptor → the "same key, other body → 422" test fails; restore.
4. Drop the user filter from the sync query → the "user B's rows never returned" test fails; restore.
5. Stop Postgres of the test app (or point it at a closed port) → health test sees 503; restore.

## Must not touch
`apps/web`, `infra/prod/deploy-hook`, `infra/prod/backup.sh`, applied migrations (`0001_baseline`),
existing ADRs, `main`, servers, DNS, the mail server, secrets.

## Allowed dependencies
`@nestjs/swagger`, `class-validator`, `class-transformer`, `openapi-fetch`, `openapi-typescript` (dev) — ADR-022.
Anything else: ask first.

## Acceptance criteria
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm api:check && pnpm test:int` pass locally and in CI;
  CI durations recorded for both PRs.
- Local prod-compose run: api healthy with `checks.db = ok`; stopping postgres → api health 503.
- Five deliberate breaks shown.
- Feedback written for both parts, every deviation listed; docs in §8 updated.
