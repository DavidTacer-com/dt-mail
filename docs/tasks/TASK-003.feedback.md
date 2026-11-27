# TASK-003 feedback
Status: **DONE — Live on prod** since 2026-11-27 (PR #15, PR #17, first deploy run 45994191598). Two acceptance
items wait for a second release: a practised rollback and a restore on the server.

## TASK-003a — images and health

### Models used (part — tier — subagent yes/no)
- Spec reading, implementation, local proof, deliberate breaks, docs — high — no subagent.
- Separate review context (fresh agent, read the diff and files) — high — yes (one subagent, read-only).

### Pipeline (CI duration, deploy duration, runs triggered)
- Before: PR CI ≈ 1 min 50 s (`verify` + `integration`), plus a full `verify` rerun on every push to `dev`.
- After: PR CI = `verify` → `integration` ∥ `images`; push to `dev` runs nothing.
- PR #15 first run (commit 92621ca → head of first push): `verify` 13:51:29 → 13:52:30 (61 s), `integration`
  13:52:33 → 13:53:21 (48 s), `images` 13:52:32 → 13:54:31 (119 s, cold cache); whole PR CI 3 min 02 s (budget 10 min).
- PR #15 after review fixes: `verify` 13:56:54 → 13:57:33 (39 s), `integration` 13:57:35 → 13:58:30 (55 s),
  `images` 13:57:35 → 13:59:29 (114 s; new per-target cache scopes, so cold again); whole PR CI 2 min 35 s.
- Merge to `dev` (squash 9a1b5f3): no workflow run started, as intended (ADR-019).

### What I implemented
- `HealthReport` + `healthReport()` in `packages/core` (pure, no Node APIs).
- API `GET /api/v1/health` (`HealthModule`, `Cache-Control: no-store`); `API_PREFIX` moved to `src/prefix.ts` so the
  test sets the same prefix as `main.ts`.
- Web `GET /healthz` route handler (`force-dynamic`, `no-store`).
- Worker health server (`node:http`, `GET /healthz` only, 404 otherwise); `startWorker` is now async and returns
  `healthPort`; `stop()` closes the server.
- Root `Dockerfile` (deps → build → runtime → `api` / `worker` / `web`), `.dockerignore`, Next `output: "standalone"`.
- `infra/prod/compose.yml` (project `dt-mail`, ports 3200/3201 on 127.0.0.1, memory limits, healthchecks, log
  rotation, required `DT_IMAGE_TAG` and `DT_PG_PASSWORD`), `infra/prod/env.example`.
- `infra/deploy/smoke.sh`.
- CI: `ci.yml` runs on `pull_request` only; new `images` job.

### Files changed (path — why)
- `packages/core/src/health.ts`, `health.test.ts`, `index.ts`, `package.json` (`files: ["dist"]` for `pnpm deploy`).
- `apps/api/src/health/*`, `app.module.ts`, `main.ts`, `prefix.ts`, `package.json` (`@dt-mail/core`, `files`).
- `apps/worker/src/health.ts`, `worker.ts`, `worker.test.ts`, `main.ts`, `package.json`.
- `apps/web/app/healthz/route.ts`, `route.test.ts`, `next.config.ts`, `package.json`.
- `vitest.config.ts` — web `app/**/*.test.ts` included; SSR resolve conditions (see deviations).
- `Dockerfile`, `.dockerignore`, `infra/prod/*`, `infra/deploy/smoke.sh`, `.github/workflows/ci.yml`, `pnpm-lock.yaml`.
- Docs: `docs/technical/deployment.md` (new), `monorepo.md`, `technical/README.md`, `02-ARCHITECTURE.md` §12,
  `CHEATSHEET.md`, `.env.example`, `HANDOFF.md`, `tasks/README.md`, this file.

### Deviations from the task (and why)
1. **Image sizes over target:** api 266 MB (target < 250), web 293 MB (< 300 ok), worker 239 MB (ok). The Node
   Alpine base is most of it (the worker adds almost nothing); the api app part is ~24 MB `node_modules`. Not worth
   a distroless base now; revisit if pulls get slow.
2. **Local run uses `-p dt-mail-prodtest`:** the local services of TASK-002 are also compose project `dt-mail` with
   services of the same names (`postgres`, `redis`). Running the prod compose locally without a separate project
   name would replace those containers, and `env:down` / `--remove-orphans` would act on the other stack. (The
   volumes differ: local `dt-mail_pg-data`, prod `dt-mail_pgdata`; the first draft of this note claimed they were
   shared — corrected after review.) Documented in `deployment.md` and in the compose header. The
   server is unaffected (only one `dt-mail` project there).
3. **Optional build secret `ca`** in the Dockerfile: this session reaches npm through a TLS-inspecting proxy, so the
   network steps read `NODE_EXTRA_CA_CERTS` from an optional secret. CI does not pass it; nothing changes there.
4. **`pnpm deploy` needs the network:** `--legacy` deploy re-resolves the production subset and fails with
   `--offline` (`ERR_PNPM_NO_OFFLINE_META`), so the build step is online (pnpm store cache first).
5. **Vitest `ssr.resolve.conditions`:** the first test importing a workspace package from an app showed that
   `resolve.conditions` alone does not apply to Node-side tests in Vitest 5; the SSR conditions were added.
6. **Actions pinned to major tags** (`docker/setup-buildx-action@v3`, `docker/build-push-action@v6`) like the existing
   `actions/*@v4`, not to commit SHAs as the spec asked: this session cannot read other repositories to look the
   SHAs up. To do in TASK-003b together with the deploy workflow (or by Dependabot).
7. Deliberate breaks 3–5 (guard, deploy hook, missing tag) belong to TASK-003b.

### New dependencies (package@version — why)
None in `package.json` except the internal `@dt-mail/core` (workspace) in api, worker and web.
Images: `node:22.23.5-alpine3.24`. CI actions: `docker/setup-buildx-action@v3`, `docker/build-push-action@v6`.

### How to verify (command — expected result)
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build` — all pass, 30 tests.
- `docs/technical/deployment.md` §Images and §Production compose — three images build, five containers healthy,
  `smoke OK`.

### Test results (real outputs, counts)
```
pnpm test        → Test Files 7 passed (7) · Tests 30 passed (30) · Start at 13:49:17 · Duration 765ms
pnpm test:int    → Test Files 1 passed (1) · Tests 7 passed (7)
pnpm build       → apps/web: ƒ /healthz (dynamic) · all packages Done
docker build     → web 293MB, worker 239MB, api 266MB (tag = commit 92621ca5a640…)
compose up --wait (13:47) → api, worker, web, postgres, redis all "(healthy)"; ports 127.0.0.1:3200, 127.0.0.1:3201 only
smoke.sh http://127.0.0.1:3200 <sha> http://127.0.0.1:3201
  → smoke OK: web, api and / at http://127.0.0.1:3200 report sha 92621ca5a6404843e1c6d7ecefa52abd450ad893
health bodies: {"status":"ok","service":"api","sha":"92621ca…","startedAt":"2026-11-25T13:47:29.335Z"} (web and
  worker the same shape; worker read inside the network with `docker compose exec worker wget`)
container user: node
memory at idle: web 36.6MiB/384MiB, api 29.3MiB/384MiB, worker 13.7MiB/256MiB, postgres 34.9MiB/512MiB, redis 4.1MiB/128MiB
prod stack under -p dt-mail-prodtest next to the local services: both healthy at once; `down -v` of the test stack
  removed only dt-mail-prodtest_* and left dt-mail-{imap,mailpit,postgres,redis} running.
```
Exact boundaries:
```
smoke.sh with one argument            → usage line, exit 2
compose config without DT_IMAGE_TAG   → "required variable DT_IMAGE_TAG is missing a value", exit 1
compose config without DT_PG_PASSWORD → "required variable DT_PG_PASSWORD is missing a value", exit 1
worker: /, /health, /healthz/extra, /healthz?x=1, POST /healthz → 404 (tests)
```

### Deliberate breaks (what was broken → failing output → restored → passing output)
1. Smoke with a wrong expected SHA (`SMOKE_TIMEOUT=9`), 13:47:52 → 13:48:01:
   `smoke FAILED after 9s: http://127.0.0.1:3200/healthz did not report sha 0000…0000`, last response printed,
   exit 1 → with the correct SHA: `smoke OK …`, exit 0.
2. Worker health server answering 200 on every path (`if (true)`): `Tests 5 failed | 3 passed (8)` (all five 404
   cases) → restored: `Tests 8 passed (8)`.

### NOT RUN (item — reason)
- Push to GHCR, deploy, guard, deploy hook, rollback, backups — TASK-003b.

### Docs updated
`docs/technical/deployment.md` (new), `docs/technical/monorepo.md`, `docs/technical/README.md`,
`docs/02-ARCHITECTURE.md` §12, `docs/CHEATSHEET.md`, `.env.example`, `docs/HANDOFF.md`, `docs/tasks/README.md`.

### Open questions / risks
- The squash merge to `main` will build the images a second time (cache mostly hits); accepted in ADR-017/019.
- No swap on the server: a container over its `mem_limit` is killed; idle usage is far below the limits.

### Review round 1 (fresh-context reviewer, 2026-11-25)
| # | Finding | Verdict | Action |
|---|---|---|---|
| 1 | Docs claimed the deploy build on `main` reuses the PR's Actions cache; GitHub scopes a PR's cache to that PR | correct, must-fix | Comment and `deployment.md` corrected; TASK-003b writes its own cache on `main` and measures the cold build |
| 2 | Feedback/docs said local and prod share volume `dt-mail_pgdata`; local volume is `dt-mail_pg-data` | correct | Reason reworded: same project and service names, not volumes. `-p dt-mail-prodtest` stays |
| 3 | Empty `DT_WORKER_HEALTH_PORT` (as in `.env.example`) became port 0 → random port, HEALTHCHECK fails | correct | `healthPortFromEnv()`: empty → 3002, non-integer or out of 1–65535 throws; 12 boundary tests |
| 4 | App files owned by `node` (writable by the process) | correct | `COPY` without `--chown`; proof: `touch /app/dist/x` → `Permission denied` as `node` |
| 5 | Every service got the whole `.env` (`DT_PG_PASSWORD` in web, worker, redis) | correct | `env_file` only on `api`; postgres takes the password by interpolation; proof: `env` in web and worker has no `DT_PG_PASSWORD` |
| 6 | smoke: SHA used as regex, non-numeric timeout | correct | `grep -F`; timeout/interval validated (`SMOKE_TIMEOUT=abc` → exit 2). `GET /` without redirects kept: the spec requires 200 on `/` |
| 7 | `error` listener stays after `listen` | correct | removed on success |
| 8 | Three builds write `mode=max` to one cache scope | correct | one scope per target |
| 9 | Image label used PR head SHA while CI builds the merge commit | correct | `GIT_SHA=${{ github.sha }}` |

After the fixes: `pnpm test` → Tests 42 passed (42); images rebuilt; production stack healthy; `smoke OK` (tag
`090732…-review`); `pnpm lint`, `pnpm typecheck` clean.

## TASK-003b — deploy to prod (built and tested locally; not live)

### Models used
- Implementation, local tests, deliberate breaks, docs — high — no subagent. Separate review — high — yes (one
  read-only subagent), round 1 below.

### What I implemented
- `infra/deploy/guard.sh` + `guard.test.sh` (9 cases).
- `infra/prod/deploy-hook` (forced-command target) + `deploy-hook.test.sh` (20 cases, stub `docker`/`hostname`).
- `infra/prod/backup.sh` (pg_dump, 14-day retention, `.part` + rename, logs name and size only).
- `.github/workflows/deploy-prod.yml` (push to `main` → images → deploy → smoke; manual rollback with `sha`).
- `pnpm test:sh`, run in CI `verify`.
- `docs/SERVER.md` §B.4 install blocks generated from the scripts (exact copies, checksums printed) and §B.5
  operations (status, logs, rollback, restore).

### Deviations from the task (and why)
1. The deploy key line uses `command="…",restrict` instead of listing `no-pty,no-port-forwarding,…`: `restrict`
   disables all of those plus any future forwarding option.
2. stdin carries two lines (registry user, token) instead of only the token, so `docker login` gets the actor name.
3. Backup reaches Postgres with `docker exec dt-mail-postgres-1` instead of `docker compose exec`: compose would need
   `DT_IMAGE_TAG` for interpolation just to run `pg_dump`.
4. The restore was tested here against a scratch container, not yet on the server (needs the install first).
5. Rollback and the real GHCR pull are NOT RUN (need the server and the GitHub environment).

### Test results (real outputs)
```
pnpm test:sh → guard.test: all passed (9) · deploy-hook.test: all passed (22 after review) · server-doc.test: all passed (2)
  refused before any docker call: empty, short, 41 chars, uppercase, "abc; rm -rf /",
  "<sha>; docker system prune -af", SHA + newline + command, wrong hostname, no credentials, no token, missing .env
  valid SHA: exact docker call sequence; every compose call has -p dt-mail; no prune/system/volume/network;
  token never in arguments; pull failure → nothing started, DEPLOYED_SHA unchanged, logged out;
  worker SHA mismatch → fails, DEPLOYED_SHA unchanged; same SHA twice keeps PREVIOUS_SHA
```
Real Docker run of the hook (14:24:57 → 14:25:22 UTC; GHCR login/pull replaced by a wrapper that checks the image
exists locally, everything else real; images tagged `ghcr.io/davidtacer-com/dt-mail-*:b2970e63…`):
```
deploy-hook: b2970e63bf0da48e0c540cad91e607d768446e72 deployed (previous: none)   exit=0
dt-mail-web-1 (healthy) 127.0.0.1:3200 · dt-mail-api-1 (healthy) 127.0.0.1:3201 · worker, postgres, redis (healthy)
/opt-equivalent: .env 600, DEPLOYED_SHA 600, compose.yml copied from the api image
smoke OK: web, api and / at http://127.0.0.1:3200 report sha b2970e63bf0da48e0c540cad91e607d768446e72
```
Note from that run: the local services of TASK-002 (also project `dt-mail`) were still present after a Docker
daemon restart, so `--remove-orphans` removed `imap`/`mailpit` and replaced `postgres`/`redis` containers (their
data volume `dt-mail_pg-data` stayed). This is the project-name collision documented in TASK-003a deviation 2; it
cannot happen on the server, where no other `dt-mail` project exists (B.0). Local env restored with `pnpm env:up`.

Backup (14:25:35):
```
backup ok dtmail-20261125T142534Z.dump 1327 bytes; kept 2 files   (20-day-old dummy deleted, 10-day-old kept)
restore into a scratch postgres:17-alpine: pg_restore exit 0 → "1|synthetic row for restore test"
postgres stopped → "backup FAILED (pg_dump)", exit 1, no .part left behind
```
Install blocks: B.4.1 and B.4.2 run here with the server check replaced by `true`: folder 700, `.env` 600 with a
64-hex password (`1`), `syntax ok`, checksums equal to the repo files (`cmp` identical), refusal test exit 1. All ten
bash blocks in `docs/SERVER.md` pass `bash -n`.

### Deliberate breaks
3. Guard also accepts `dev → prod` → `FAIL refs/heads/dev -> prod: exit 0, want 1`, `guard.test: 1 failed` →
   restored → `all passed`.
4. Hook without the non-hex check → `FAIL refused: upper (rc=0, docker calls: 15)` → restored → `all passed`.
   (The injection cases stayed refused even then, by the length check: two independent guards.)
5. Deploy of a SHA without images (`fff…f`) on the real-Docker run → `pull of dt-mail-web:fff… failed; running
   version unchanged`, exit 1; `DEPLOYED_SHA` still `b2970e6…`; smoke against the old SHA → `smoke OK`.

6. Extra drift guard `infra/prod/server-doc.test.sh`: `docs/SERVER.md` §B.4.2 must hold byte-identical copies of
   `deploy-hook` and `backup.sh`. Break: one changed line in the hook → `server-doc.test: 1 failed` → restored →
   `all passed`.

### NOT RUN
- Real GHCR push/pull, `deploy-prod.yml` run, rollback dispatch, Caddy block, cron line, restore on the server —
  need the Owner's steps (B.4) and the `main` branch.

### Review round 1 (TASK-003b, fresh-context reviewer)
| # | Finding | Verdict | Action |
|---|---|---|---|
| 1 | `docker login/logout` used root's shared `~/.docker/config.json`; our logout could remove a login Rendera relies on, or race its deploy | correct, must-fix | `DOCKER_CONFIG=/opt/dt-mail/.docker` (700); test asserts it; real-Docker run repeated: deployed, smoke OK, compose plugin still found (`/usr/libexec/docker/cli-plugins`) |
| 2 | Failed `up`/health left new containers running with `DEPLOYED_SHA` naming the old one; no wait timeout | correct | `--wait-timeout 300`; on failure `FAILED_SHA` is written and the error names the rollback SHA; new test |
| 3 | B.4.3 append assumed a final newline in `authorized_keys`; no "before" count | correct | newline added when missing, `lines before/after` printed, exact-line check; tested on a file without final newline, re-run idempotent |
| 4 | A first push to `main` whose newest commit touches only docs starts nothing, and dispatch could not build | correct (path filters apply to the pushed commits) | dispatch `sha` optional: empty = build and deploy current `main`; B.4.6 says so |
| 5 | Login stub ignored stdin; no `up` failure test | correct | stub checks stdin = token and the private `DOCKER_CONFIG`; `up` failure test added |
| 6 | `-mtime +14` kept 15 days | correct | `-mtime +13` (14 days). `backup.log` rotation and failure alerts: TASK-024 |
| 7 | Same-SHA redeploy deleted the real previous images | correct | previous taken from `PREVIOUS_SHA` when equal; test checks its images are kept |
| 8 | Actions on major tags; credentials persisted; ssh could prompt | partly | `persist-credentials: false`, `BatchMode=yes`. SHA pinning still open (TASK-003a deviation 6) |
| 9 | `DT_DEPLOY_DIR` override in a root hook | not exploitable (`restrict`, no user environment) | kept for tests; noted |

## Go-live (2026-11-27)
- Owner ran `docs/SERVER.md` §B.4.1–B.4.7 (outputs recorded in §B.2): files and checksums as in the repo, deploy key
  refuses everything but a SHA, Caddy valid and reloaded, Rendera checks green after every step.
- Branch `main` created from `dev`; the push started no run (new branch equal to the default branch), so the
  documented fallback was used: *Deploy prod* by hand on `main`, SHA empty.
- Run 45994191598: `images` 11:53:59 → 11:55:42 (1 m 43 s, cold `main` cache), `deploy` 11:55:47 → 11:56:33
  (46 s). Log:
  ```
  guard: refs/heads/main -> prod allowed
  deploy-hook: 1f65221693c9649e4bba59c606d5a02347a84c53 deployed (previous: none)
  smoke OK: web, api and / at https://dtmail.davidtacer.com report sha 1f65221693c9649e4bba59c606d5a02347a84c53
  ```
- Owner checked `https://dtmail.davidtacer.com/api/v1/health` and the start page in the browser: working.
- Backups: cron line at 03:15 added; first manual run `backup ok dtmail-20261127T120234Z.dump 831 bytes`.
- Server after go-live: five `dt-mail-*` containers healthy; rendera and twenty containers unchanged and up.

### Still open (acceptance items)
- Rollback drill: needs a second deployed SHA; run *Deploy prod* with the `PREVIOUS_SHA` after the next release.
- Restore drill on the server: restore the newest dump into a scratch Postgres container on the server (block to be
  written with the first real data, TASK-004).
- Deploy-duration budget (≤ 5 min) met on the first, cold run.
