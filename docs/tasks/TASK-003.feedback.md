# TASK-003 feedback
Status: TASK-003a **DONE** (Built; PR pending CI at the time of writing). TASK-003b not started (waits for Owner
actions in the spec). TASK-003 overall: PARTIAL.

## TASK-003a — images and health

### Models used (part — tier — subagent yes/no)
- Spec reading, implementation, local proof, deliberate breaks, docs — high — no subagent.
- Separate review context — see "Review round 1" below once it has run.

### Pipeline (CI duration, deploy duration, runs triggered)
- Before: PR CI ≈ 1 min 50 s (`verify` + `integration`), plus a full `verify` rerun on every push to `dev`.
- After: PR CI = `verify` → `integration` ∥ `images`; push to `dev` runs nothing. PR run ID and durations: filled in
  after the PR run (HANDOFF).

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
   the same volume name `dt-mail_pgdata`. Running the prod compose locally without a separate project name would
   share and, on `down -v`, delete the local database. Documented in `deployment.md` and in the compose header. The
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
- `images` job in CI — runs on the PR (result recorded in HANDOFF after the run).

### Docs updated
`docs/technical/deployment.md` (new), `docs/technical/monorepo.md`, `docs/technical/README.md`,
`docs/02-ARCHITECTURE.md` §12, `docs/CHEATSHEET.md`, `.env.example`, `docs/HANDOFF.md`, `docs/tasks/README.md`.

### Open questions / risks
- The squash merge to `main` will build the images a second time (cache mostly hits); accepted in ADR-017/019.
- No swap on the server: a container over its `mem_limit` is killed; idle usage is far below the limits.
