# Deployment

Status: **Built** (TASK-003a: images, health endpoints, production compose, smoke check, image build on PRs;
TASK-003b: `deploy-prod.yml`, deploy hook, guard, rollback, backups). Nothing is deployed yet: the server steps in
`docs/SERVER.md` §B.4 and the GitHub environment `prod` are Owner actions. Decisions: ADR-017 (GHCR, SSH deploy), ADR-018 (shared Rendera server, Caddy, forced
command), ADR-019 (no deployed dev; `main` → prod at `https://dtmail.davidtacer.com`). Server rules: `docs/SERVER.md`.

## Flow

```mermaid
flowchart LR
  PR[PR to dev or main] -->|ci.yml| V[verify: lint, typecheck, test, build]
  V --> I[integration: IMAP, SMTP, Postgres, Redis]
  V --> IM[images: build web, api, worker, no push]
  M[Owner merges dev → main] -->|deploy-prod.yml, TASK-003b| B[build + push to GHCR by SHA]
  B --> D[SSH forced command → deploy-hook on server]
  D --> S[smoke.sh against https://dtmail.davidtacer.com]
```

A push to `dev` starts no workflow (ADR-019).

## Health contract

All three services answer with the same JSON, built by `healthReport()` in `packages/core/src/health.ts`:

```json
{ "status": "ok", "service": "web | api | worker", "sha": "<commit SHA or local>", "startedAt": "<ISO 8601>" }
```

| Service | Endpoint | Where | Notes |
|---|---|---|---|
| web | `GET /healthz` | `apps/web/app/healthz/route.ts` | Only route handler in the web app (ADR-017); `force-dynamic`, `no-store` |
| api | `GET /api/v1/health` | `apps/api/src/health/` | No auth; TASK-004 adds a DB check |
| worker | `GET /healthz` on `DT_WORKER_HEALTH_PORT` (3002) | `apps/worker/src/health.ts` | `node:http`; every other path or method → 404; not published |

`sha` is `DT_GIT_SHA`, set in the image from the build arg `GIT_SHA`; outside an image it is `local`.

## Images

One `Dockerfile` at the repo root, base `node:22.23.5-alpine3.24` (digest in the file).

| Stage | What it does |
|---|---|
| `deps` | `pnpm fetch` from the lockfile only (cached until `pnpm-lock.yaml` changes) |
| `build` | `pnpm install --offline`, `pnpm build`, `pnpm deploy --prod --legacy` for api and worker |
| `runtime` | shared: `NODE_ENV=production`, `DT_GIT_SHA`, OCI labels, user `node` |
| `api` | `dist` + prod `node_modules`; `infra/prod/compose.yml` copied to `/app/deploy/compose.yml` (read by the deploy hook) |
| `worker` | `dist` + prod `node_modules` |
| `web` | Next.js `output: "standalone"` (traced from the repo root) + `.next/static`; `node apps/web/server.js` |

Each runtime image has a `HEALTHCHECK` (busybox `wget` against its health endpoint). App files are owned by root
and read-only for the `node` user the process runs as.
`api` and `worker` (and `packages/core`) declare `"files": ["dist"]`, because `pnpm deploy` copies only packed files
and `dist` is git-ignored.

Sizes (uncompressed, TASK-003a, 2026-11-25): web 293 MB, api 266 MB, worker 239 MB. Most of it is the Node base
image; the app part of api is ~24 MB of `node_modules` plus `dist`.

Build locally (behind a TLS-inspecting proxy add `--secret id=ca,src=<ca-bundle>`; the secret is optional and
CI does not use it):

```bash
SHA=$(git rev-parse HEAD)
for t in api worker web; do docker build --target $t --build-arg GIT_SHA=$SHA -t local/dt-mail-$t:$SHA .; done
```

## Production compose — `infra/prod/compose.yml`

Project `dt-mail`: `web`, `api`, `worker`, `postgres` (17-alpine), `redis` (7-alpine, AOF on, `noeviction`).

| Item | Value |
|---|---|
| Images | `${DT_IMAGE_REGISTRY:-ghcr.io/davidtacer-com}/dt-mail-<app>:${DT_IMAGE_TAG}`; `DT_IMAGE_TAG` required |
| Published ports | web `127.0.0.1:${DT_WEB_PORT:-3200}`, api `127.0.0.1:${DT_API_PORT:-3201}`; nothing else |
| Memory limits | web 384m, api 384m, worker 256m, postgres 512m, redis 128m (`docs/SERVER.md` §B) |
| Secrets | `.env` next to the compose file (server: `/opt/dt-mail/.env`); `DT_PG_PASSWORD` required; names in `infra/prod/env.example`. Only `api` and `postgres` receive it (web, worker and redis get no `env_file`) |
| Start order | postgres + redis healthy → api + worker → web after api is healthy |
| Logs | `json-file`, 10 MB × 3 per container |

Run the production stack locally with the images built above. Always pass `-p dt-mail-prodtest`: the local
services (`docker-compose.yml`, TASK-002) are also compose project `dt-mail` with services of the same names
(`postgres`, `redis`), so without it `up` would replace the local Postgres and Redis containers, and
`pnpm env:down` or `--remove-orphans` would act on the other stack.

```bash
export DT_IMAGE_REGISTRY=local DT_IMAGE_TAG=$(git rev-parse HEAD) DT_PG_PASSWORD=local-only
docker compose -p dt-mail-prodtest -f infra/prod/compose.yml up -d --wait
infra/deploy/smoke.sh http://127.0.0.1:3200 $DT_IMAGE_TAG http://127.0.0.1:3201
docker compose -p dt-mail-prodtest -f infra/prod/compose.yml down -v
```

## Smoke check — `infra/deploy/smoke.sh`

`smoke.sh <base-url> <expected-sha> [api-base-url]` polls (default 90 s, every 3 s; `SMOKE_TIMEOUT`,
`SMOKE_INTERVAL`) until web `/healthz` and API `/api/v1/health` answer 200, `"status":"ok"` and the expected SHA,
then requires `GET /` = 200. On timeout it prints the URL that failed and its last response and exits 1; wrong
usage exits 2. POSIX `sh` + `curl` + `grep` only. In prod the API base URL is the same as the web one (Caddy routes
`/api/*`); locally pass the API port as the third argument.

## Deploy — `.github/workflows/deploy-prod.yml` (TASK-003b)

| Trigger | Jobs |
|---|---|
| push to `main` (code paths) | `images`: build + push `ghcr.io/davidtacer-com/dt-mail-<app>:<sha>` (own cache scopes `main-<app>`) → `deploy` |
| manual run on `main` with input `sha` (rollback) | `images` skipped → `deploy` of the existing tag |

`deploy` runs in GitHub environment `prod` (deployment branch `main` only), `concurrency: deploy-prod` (never
cancelled), 10 min timeout:
1. `infra/deploy/guard.sh "$GITHUB_REF" prod` — only `refs/heads/main → prod` passes.
2. SHA check (40 lowercase hex), the input is passed through `env`, never interpolated into the script.
3. `ssh root@$PROD_SSH_HOST <sha>` with the key from `PROD_SSH_PRIVATE_KEY`, host key pinned by
   `PROD_SSH_KNOWN_HOSTS` (`StrictHostKeyChecking=yes`); stdin carries the actor and the job's `GITHUB_TOKEN`
   (`packages: read`). The key's forced command runs `/opt/dt-mail/deploy-hook` whatever is sent.
4. `smoke.sh https://dtmail.davidtacer.com <sha>`. The key file is removed in an `always()` step.

### Deploy hook — `infra/prod/deploy-hook` (installed at `/opt/dt-mail/deploy-hook`)
- Refuses (before any Docker call): a SHA that is not exactly 40 lowercase hex characters, a host other than
  `rendera-crm`, a missing `/opt/dt-mail` or `.env`, missing registry credentials on stdin.
- `docker login` with the token from stdin → pull the three images (a failed pull stops here; the running version
  keeps serving) → `docker logout` (also on any exit).
- Copies `compose.yml` out of the api image of the same SHA, so a rollback also restores the matching compose file.
- `docker compose -p dt-mail up -d --wait --remove-orphans` → the worker's `/healthz` must report the SHA →
  writes `DEPLOYED_SHA` and `PREVIOUS_SHA`.
- Removes `dt-mail-*` images other than the deployed and previous SHA, by name. No prune, no other project.
- Migrations will run before `up` from TASK-004 on.
- Tested by `infra/prod/deploy-hook.test.sh` (stub `docker`/`hostname`, 20 cases) in CI `verify` (`pnpm test:sh`).

### Backups — `infra/prod/backup.sh` (installed at `/opt/dt-mail/backup.sh`, cron 03:15)
`pg_dump -Fc` through `docker exec dt-mail-postgres-1` to `/opt/dt-mail/backups/dtmail-<UTC>.dump` (mode 600,
written as `.part` and renamed only when non-empty), deletes dumps older than 14 days, logs file name and size only.
Restore and other operations: `docs/SERVER.md` §B.5. Off-server copies: TASK-024.

## CI

`ci.yml` (pull requests to `dev` and `main` only): `verify` → `integration` and `images` in parallel. `images` builds
the three targets with `docker/build-push-action` and the GitHub Actions cache (one scope per target,
`dt-mail-<target>`), without pushing. GitHub keeps a PR's cache to that PR's ref: later PRs can read caches written
on `dev`/`main`, but the deploy build on `main` cannot read a PR's cache, so TASK-003b writes its own cache on `main`
and measures the cold build.
`verify` also runs `pnpm test:sh` (guard and deploy-hook tests). Details: `monorepo.md` §CI.
