# Deployment

Status: **Live on prod** since 2026-11-27 (`https://dtmail.davidtacer.com`, first deploy `1f65221`, run
45994191598: images 1 m 43 s + deploy and smoke 46 s = 2 m 39 s). Nightly backups live (03:15). Not yet exercised on
prod: a rollback run and a restore on the server (open items in HANDOFF). Decisions: ADR-017 (GHCR, SSH deploy), ADR-018 (shared Rendera server, Caddy, forced
command), ADR-019 (no deployed dev; `main` → prod at `https://dtmail.davidtacer.com`). Server rules: `docs/SERVER.md`.

## Flow

```mermaid
flowchart LR
  PR[PR to dev or main] -->|ci.yml| C[changes: which jobs does the diff need]
  C --> V[verify: lint, typecheck, test, build]
  C --> I[integration ×2: IMAP, SMTP, Postgres, Redis]
  C --> E[e2e ×3: Playwright]
  C --> IM[images: build web, api, worker, no push; release PR keeps them as an artifact]
  M[Owner merges dev → main] -->|deploy-prod.yml| R{CI already built this tree?}
  R -->|yes: stamp with the merge SHA| B[push to GHCR by SHA]
  R -->|no: build from source| B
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
| api | `GET /api/v1/health` | `apps/api/src/health/` | No auth; `select 1` (2 s timeout): 200 with `checks.db: ok`, or **503** `status: degraded`, `checks.db: fail` (TASK-004b) |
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

Project `dt-mail`: `web`, `api`, `worker`, `migrate` (one-shot, api image, TASK-004), `postgres` (17-alpine), `redis`
(7-alpine, AOF on, `noeviction`).

| Item | Value |
|---|---|
| Images | `${DT_IMAGE_REGISTRY:-ghcr.io/davidtacer-com}/dt-mail-<app>:${DT_IMAGE_TAG}`; `DT_IMAGE_TAG` required |
| Published ports | web `127.0.0.1:${DT_WEB_PORT:-3200}`, api `127.0.0.1:${DT_API_PORT:-3201}`; nothing else |
| Memory limits | web 384m, api 384m, worker 256m, migrate 128m, postgres 512m, redis 128m (`docs/SERVER.md` §B) |
| Secrets | `.env` next to the compose file (server: `/opt/dt-mail/.env`); `DT_PG_PASSWORD` required; names in `infra/prod/env.example`. Only `api` and `postgres` receive the file (web, worker and redis get no `env_file`); `migrate`, `api` and `worker` (TASK-012-2: sync and mail job runners) get it as `PGPASSWORD` with `PGHOST=postgres`, `PGUSER`/`PGDATABASE` `dtmail` (TASK-004b); `api` and `worker` mount `./secrets` read-only for `DT_VAULT_KEYS_FILE` |
| Start order | postgres healthy → `migrate` exits 0 → api + worker (also need redis healthy) → web after api is healthy |
| Logs | `json-file`, 10 MB × 3 per container |

Run the production stack locally with the images built above. Always pass `-p dt-mail-prodtest`: the local
services (`docker-compose.yml`, TASK-002) are also compose project `dt-mail` with services of the same names
(`postgres`, `redis`), so without it `up` would replace the local Postgres and Redis containers, and
`pnpm env:down` or `--remove-orphans` would act on the other stack.

```bash
export DT_IMAGE_REGISTRY=local DT_IMAGE_TAG=$(git rev-parse HEAD) DT_PG_PASSWORD=local-only
docker compose -p dt-mail-prodtest -f infra/prod/compose.yml up -d --wait postgres
docker compose -p dt-mail-prodtest -f infra/prod/compose.yml run --rm --no-deps -T migrate   # as the deploy hook does
docker compose -p dt-mail-prodtest -f infra/prod/compose.yml up -d --wait
infra/deploy/smoke.sh http://127.0.0.1:3200 $DT_IMAGE_TAG http://127.0.0.1:3201
docker compose -p dt-mail-prodtest -f infra/prod/compose.yml down -v
```

### Vault key directory (TASK-007)
`api` and `worker` mount `/opt/dt-mail/secrets` read-only at `/run/dt-secrets`; `DT_VAULT_KEYS_FILE` points at
`vault-keys` in it. Missing file → the api runs, sign-in answers 503. Owner steps and the off-server copy:
`vault.md` §Production. `DT_TRUST_PROXY` (optional, Express "trust proxy" syntax, default `loopback, uniquelocal`)
decides from which peers `X-Forwarded-For` is believed for the sign-in rate limit; Caddy reaches the api over the
Docker bridge (a private address) and replaces a client-sent `X-Forwarded-For` with the real client address (Caddy's
default for `reverse_proxy`; keep it). The api port is published on `127.0.0.1` only, so the trusted peers are processes
on the server itself (Caddy, host-network containers); other containers on other Docker networks cannot reach it.
Narrow it to the bridge gateway with `DT_TRUST_PROXY=<gateway ip>` in `.env` if the server's set-up changes.
Dovecot delays failed logins per remote IP, and every sign-in comes from the api's IP, so a burst of wrong passwords
slows sign-in for everyone briefly; the per-address and per-IP limits keep that burst small.

## Migrations on deploy (TASK-004, ADR-020, ADR-021)

`migrate` runs `node node_modules/@dt-mail/db/dist/cli.js latest` from the api image of the deployed SHA with
`PGHOST=postgres`, `PGUSER`/`PGDATABASE` `dtmail`, `PGPASSWORD=${DT_PG_PASSWORD}` and
`PGOPTIONS=-c lock_timeout=30s -c statement_timeout=300s` (a migration stuck on a lock fails instead of hanging the
deploy). The deploy hook runs it on its own (`run --rm --no-deps`, postgres is not touched) **before** `up`, because `up` stops the old app containers before it evaluates `depends_on`: a migration
failing inside `up` left api, web and worker only "Created" and nothing serving (measured locally, TASK-004 feedback).

| Case | Result |
|---|---|
| Pending migrations succeed | applied in one transaction → `up` (its own `migrate` run prints `nothing to do`) → health → smoke |
| A migration fails | `FAILED_SHA` written, hook exits 1 before `up`; nothing replaced, the running version keeps serving; the failed migration is rolled back completely |
| Rollback to a SHA before TASK-004 | no `migrate` service: step skipped; `--remove-orphans` removes the old `migrate` container; old code ignores the new tables |
| postgres not running (e.g. after "Stop dt-mail only") | `run --no-deps` cannot connect → hook fails before `up`; start postgres first: `DT_IMAGE_TAG=$(cat DEPLOYED_SHA) docker compose -p dt-mail up -d --wait postgres`, then deploy again |
| Rollback to an older SHA after a newer migration | its `migrate` sees applied migrations it does not know, all its own applied → `nothing to do` (`database.md` §Writing a migration) |

Migrations must stay backward compatible with the previous release (`database.md` §Writing a migration).

## Smoke check — `infra/deploy/smoke.sh`

`smoke.sh <base-url> <expected-sha> [api-base-url]` polls (default 90 s, every 3 s; `SMOKE_TIMEOUT`,
`SMOKE_INTERVAL`) until web `/healthz` and API `/api/v1/health` answer 200, `"status":"ok"` and the expected SHA,
then requires `GET /` to end on 200 after at most 3 redirects on the same origin (`/` redirects to `/mail/inbox` since
TASK-014b; found in the release check before the beta release, where the old strict 200 check failed with 307). On timeout it prints the URL that failed and its last response and exits 1; wrong
usage exits 2. POSIX `sh` + `curl` + `grep` only. In prod the API base URL is the same as the web one (Caddy routes
`/api/*`); locally pass the API port as the third argument.

## Deploy — `.github/workflows/deploy-prod.yml` (TASK-003b)

| Trigger | Jobs |
|---|---|
| push to `main` (code paths) | `images`: reuse the release PR's images when its CI built this exact tree (§CI), else build; push `ghcr.io/davidtacer-com/dt-mail-<app>:<sha>` → `deploy` |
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
- Migrations (TASK-004): when the compose file has a `migrate` service, `docker compose run --rm --no-deps -T migrate` runs
  before `up` (see below). A compose file without it (rollback to a SHA before TASK-004) skips the step.
- Tested by `infra/prod/deploy-hook.test.sh` (stub `docker`/`hostname`, 24 cases) in CI `verify` (`pnpm test:sh`).

### Backups — `infra/prod/backup.sh` (installed at `/opt/dt-mail/backup.sh`, cron 03:15)
`pg_dump -Fc` through `docker exec dt-mail-postgres-1` to `/opt/dt-mail/backups/dtmail-<UTC>.dump` (mode 600,
written as `.part` and renamed only when non-empty), deletes dumps older than 14 days, logs file name and size only.
Restore and other operations: `docs/SERVER.md` §B.5. Off-server copies: TASK-024.

## CI

`ci.yml` (pull requests to `dev` and `main`): a `changes` job picks the jobs, `verify`, `integration` (2 shards), `e2e` (3
shards) and `images` run in parallel, `ci-ok` is the single check to require. Details, triggers and the job table:
`monorepo.md` §CI; reasons: ADR-056; measurements: `docs/tasks/TASK-040-ci-speed.md`. `images` builds the three targets
with `docker/build-push-action` without pushing and **without the GitHub layer cache** (it held only the dependency layer, which
took as long to download as to fetch). `verify` also runs `pnpm test:sh` (guard, deploy-hook, find-prebuilt and
reuse-images tests, `infra/ci` tests). A release PR whose merge tree an earlier green PR run already tested skips `verify`,
`integration` and `e2e` and only builds the images (+ `rehearse-reuse`); its run still ends `success`, so the reuse below is
unchanged (TASK-040b, ADR-072, `monorepo.md` §CI).

### Reusing the release PR's images (TASK-040)
On a PR to `main`, `images` builds from the PR **head** commit, labels the images `dev.dt-mail.source-tree=<tree>` and uploads them
as artifact `dt-mail-images-<tree>` (7 days). On the push to `main`, `deploy-prod.yml` job `images` computes the tree of the merge
commit and runs `infra/deploy/find-prebuilt.sh`: the artifact's run must be this repository's `.github/workflows/ci.yml` on
`pull_request` (not a fork), `completed` with `success` (all jobs), and its head commit must have exactly this tree. Then
`infra/deploy/reuse-images.sh` downloads it, checks the label, stamps each image with the merge SHA through
`infra/deploy/relabel.Dockerfile` (ENV `DT_GIT_SHA` + label; no new layer) and pushes `…:<merge sha>`. Any failure (no artifact, a
squash or a different tree, expired, wrong label, push error) falls through to the normal build. So the health endpoints, the hook's
worker check and `smoke.sh` keep seeing the merge SHA. A merge commit of `dev` into `main` has the tree of the `dev` head whenever
`main` holds nothing that `dev` lacks; a squash merge has it too.
