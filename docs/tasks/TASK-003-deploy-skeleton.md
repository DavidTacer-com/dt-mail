# TASK-003 — Deploy skeleton to prod
Depends on: TASK-001, TASK-002
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-003, ADR-013, ADR-015, ADR-017, ADR-018, ADR-019),
**docs/SERVER.md (whole file)**, docs/02-ARCHITECTURE.md §12, docs/DEVELOPMENT-RULES.md §8, §9, §16,
docs/technical/monorepo.md, docs/technical/local-environment.md, docs/tasks/TASK-002.feedback.md,
`.github/workflows/ci.yml`, `apps/*/src/main.ts`

## Goal
There is no deployed dev environment (ADR-019): `dev` is the integration branch, checked by PR CI and run locally.
When the Owner merges `dev → main`, CI builds one image per app, pushes it to GHCR, deploys it to
`https://dtmail.davidtacer.com` on the shared Rendera server and proves it with a smoke check: `/healthz` (web) and
`/api/v1/health` (API) answer with the deployed SHA, and the worker reports healthy with the same SHA.
Empty skeleton, no features (DEVELOPMENT-RULES §4).

Split in two PRs, so the part without a server ships first:
- **TASK-003a — images and health** (no server needed): §1–§5.
- **TASK-003b — deploy to prod** (needs the Owner actions below): §6–§8.

## Scope

### 1. Health endpoints (TASK-003a)
One response shape for all three services, defined once in `packages/core` (`HealthReport` type + `healthReport()`
pure function; no Node APIs):
```json
{ "status": "ok", "service": "api", "sha": "<40-hex or \"local\">", "startedAt": "<ISO 8601>" }
```
- **API:** `GET /api/v1/health` in a `HealthModule` (controller + test). No auth, no DB check yet (TASK-004 adds
  `checks.db`, TASK-012 adds Redis). `Cache-Control: no-store`.
- **Web:** `GET /healthz` as `apps/web/app/healthz/route.ts`, `dynamic = "force-dynamic"`. The only route handler in
  the web app; no feature logic (ADR-017 records the exception to ADR-013's wording).
- **Worker:** `node:http` server on `DT_WORKER_HEALTH_PORT` (default 3002) serving only `GET /healthz`; any other
  path → 404. Started by `startWorker`, closed by `stop()`. Not published outside the container network.
- SHA from `DT_GIT_SHA` (image `ENV` from build arg `GIT_SHA`); unset → `"local"`. It identifies the image, not the
  environment, so it does not break the runtime-config rule.

### 2. Images — root `Dockerfile` + `.dockerignore` (TASK-003a)
- One multi-stage `Dockerfile` with a shared builder and three final targets `web`, `api`, `worker`: install and
  build once, all three images from the same tree.
- Base `node:22.<exact>-alpine<exact>` pinned to an exact tag (digest in a comment). `corepack enable`; pnpm version
  from `packageManager`.
- Builder: lockfile + manifests first (`pnpm fetch` layer cached by lockfile), then sources,
  `pnpm install --frozen-lockfile --offline`, `pnpm build`.
- `api`, `worker`: `pnpm deploy --filter @dt-mail/<app> --prod /out` → final stage has `dist` + prod `node_modules`
  only. `web`: Next.js `output: "standalone"`, `outputFileTracingRoot` at the repo root; final stage copies
  `.next/standalone`, `.next/static`, `public` if present.
- Final stages: user `node`, `NODE_ENV=production`, `EXPOSE` the app port, `HEALTHCHECK` with busybox
  `wget -qO- http://127.0.0.1:<port>/<health path>`, `STOPSIGNAL SIGTERM`, OCI labels (`source`, `revision`).
- The api image also contains `infra/prod/compose.yml` at `/app/deploy/compose.yml` (ADR-018: the deploy hook reads it).
- `.dockerignore`: `**/node_modules`, `**/dist`, `**/.next`, `**/.env*` (except `.env.example`), `.git`, `docs`,
  `**/*.md` (except what a build reads), coverage, test output.
- Size targets (record actual sizes): api and worker < 250 MB, web < 300 MB.

### 3. Production compose — `infra/prod/compose.yml` (TASK-003a)
Runs on the server and locally for proof (the "local prod-like run").
- `name: dt-mail` at the top (own compose project on the shared server, `docs/SERVER.md` §A.6).
- Services `web`, `api`, `worker`, `postgres` (`postgres:17-alpine`, same tag as local), `redis` (`redis:7-alpine`).
- App images `${DT_IMAGE_REGISTRY:-ghcr.io/davidtacer-com}/dt-mail-<app>:${DT_IMAGE_TAG:?}`; never `latest`.
- Only `web` and `api` publish ports, only on `127.0.0.1`: `${DT_WEB_PORT:-3200}:3000`, `${DT_API_PORT:-3201}:3001`
  (Caddy in front, `docs/SERVER.md` §B). Postgres, Redis and the worker health port stay on the project network.
- `mem_limit` per service from `docs/SERVER.md` §B; `restart: unless-stopped`; healthchecks on every service; named
  volumes for Postgres and Redis; logging `json-file`, `max-size: 10m`, `max-file: 3`.
- `env_file: .env` (server: `/opt/dt-mail/.env`, mode 600, created by the Owner). `DT_PG_PASSWORD` required (`:?`).
- `infra/prod/env.example`: every variable name the server `.env` needs (names only, one comment each).

### 4. Smoke script — `infra/deploy/smoke.sh` (TASK-003a)
`smoke.sh <base-url> <expected-sha> [api-base-url]`: polls up to 90 s (every 3 s) until `/healthz` and
`/api/v1/health` both return 200 with `status: ok` and `sha == expected`, then checks `GET /` returns 200. Exits
non-zero with the last response on timeout. POSIX `sh` + `curl` + `grep`/`sed` only.

### 5. CI changes — `.github/workflows/ci.yml` (TASK-003a)
- `verify`, `integration` and a new `images` job run on `pull_request` to `dev` and `main` only. The `push` trigger is
  removed from `ci.yml`: a merge never re-runs tests (DEVELOPMENT-RULES §16.2). The `dev → main` release PR is
  validated like any other PR.
- `images`: `needs: verify`, parallel to `integration`; builds the three targets with `docker/build-push-action` and
  GitHub Actions layer cache (`type=gha`), **no push**.
- Every job keeps `timeout-minutes`. Record PR CI duration before/after in feedback (§16.5).

### 6. Deploy workflow and hook (TASK-003b)
- `infra/deploy/guard.sh <ref> <environment>`: allows only `refs/heads/main → prod`; anything else exits 1.
  `infra/deploy/guard.test.sh` (in CI `verify`): `main → prod` passes; `dev → prod`, a feature branch, `main → dev`
  and empty input fail.
- `.github/workflows/deploy-prod.yml` on `push` to `main` (same path filter as CI) and `workflow_dispatch` with
  input `sha` (rollback). Concurrency group `deploy-prod`, never cancelled.
  - job `images` (push only, skipped on dispatch): build the three targets (cache from the release PR) and push
    `dt-mail-<app>:<sha>` to GHCR with `GITHUB_TOKEN` (`packages: write`).
  - job `deploy` (GitHub environment `prod`, `timeout-minutes: 10`): guard → write `PROD_SSH_PRIVATE_KEY` (600) and
    `PROD_SSH_KNOWN_HOSTS` (`StrictHostKeyChecking=yes`) → `ssh root@$PROD_SSH_HOST <sha>` with the job's
    `GITHUB_TOKEN` on stdin (forced command, ADR-018) → `smoke.sh https://dtmail.davidtacer.com <sha>`.
- `infra/prod/deploy-hook` (POSIX sh, installed by the Owner at `/opt/dt-mail/deploy-hook`, mode 700):
  - refuses anything but `SSH_ORIGINAL_COMMAND` = exactly 40 lowercase hex, and refuses if `hostname` is not
    `rendera-crm`; works only in `/opt/dt-mail`; every docker call has `-p dt-mail` or names `dt-mail-*` images;
  - `docker login ghcr.io --password-stdin` → pull the three images → `docker logout ghcr.io` (always, `trap`);
  - copies `/app/deploy/compose.yml` out of the api image (`docker create` / `cp` / `rm` of that one temporary
    container) to `/opt/dt-mail/compose.yml`;
  - `DT_IMAGE_TAG=<sha> docker compose -p dt-mail up -d --wait --remove-orphans` → asserts the worker's `/healthz`
    reports `<sha>` → writes `DEPLOYED_SHA` / `PREVIOUS_SHA`; migrations: placeholder, TASK-004 adds them before `up`;
  - removes only `dt-mail-*` images older than the previous two SHAs, by name; never a prune command;
  - `infra/prod/deploy-hook.test.sh` runs it with a stub `docker` and `hostname` on `PATH`: wrong SHA, injection
    attempt `abc; rm -rf /`, wrong hostname → refused before any docker call; valid SHA → expected calls in order,
    all scoped to `dt-mail`. Runs in CI `verify`.
- Rollback: dispatch `deploy-prod.yml` with a previous SHA (restricted to `main` by the environment); no rebuild.
  Practised once and pasted in feedback.

### 7. Backups (TASK-003b)
Prod holds real accounts from TASK-007 on, so backups exist before the first real sign-in (`docs/SERVER.md` §A.6.5).
- `infra/prod/backup.sh` (installed at `/opt/dt-mail/backup.sh`): `docker compose -p dt-mail exec -T postgres
  pg_dump -Fc` → `/opt/dt-mail/backups/dtmail-<UTC timestamp>.dump` (mode 600), keeps 14 days, logs only file name and
  size. Restore command written in `docs/SERVER.md` and tried once against a scratch container on the server.
- One new root crontab line at **03:15** (not 02:30): `15 3 * * * /opt/dt-mail/backup.sh >> /opt/dt-mail/backups/backup.log 2>&1`.
- Off-server copy is TASK-024.

### 8. Server setup (TASK-003b, **run by the Owner**, never by the agent)
Copy-paste blocks in `docs/SERVER.md`, each starting with the wrong-server check, each waiting for "ok", each ending
with the Rendera check (§A.7):
1. Step 0 read-only output (§A.5) → confirm ports, memory limits, disk.
2. `mkdir -p /opt/dt-mail/backups && chmod 700 /opt/dt-mail`; `.env` (600) from `infra/prod/env.example`.
3. Install `deploy-hook` and `backup.sh` (content shown in full from merged `dev`), append **one new line** to
   `/root/.ssh/authorized_keys`: `command="/opt/dt-mail/deploy-hook",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding <public key>`.
4. Caddyfile: backup, append block §B.1, `caddy validate`, `systemctl reload caddy`.
5. First deploy from CI (Owner merges `dev → main`), then the crontab line, then `docs/SERVER.md` §B.2 change log row.

### 9. Docs (both PRs, each its own part)
- `docs/technical/deployment.md` (new): images, tags, compose, health contract, flow diagram, guard, rollback,
  backups, what runs where. Status Built → Live on prod after the first green deploy.
- `docs/technical/README.md` maintenance map (`Dockerfile`, `.dockerignore`, `infra/prod/**`, `infra/deploy/**`,
  `.github/workflows/deploy-prod.yml`), `docs/SERVER.md` §B, `docs/technical/monorepo.md` (web route-handler
  exception, CI jobs), `docs/CHEATSHEET.md` (prod URL, rollback, restore, where each secret lives), `.env.example`
  (`DT_GIT_SHA`, `DT_WORKER_HEALTH_PORT`), `docs/02-ARCHITECTURE.md` §12, `docs/HANDOFF.md`,
  `docs/tasks/TASK-003.feedback.md`, `docs/tasks/README.md`, DEVELOPMENT-RULES §13 deploy duration.

## Owner actions (needed for TASK-003b only)
Server: the shared Rendera server (`docs/SERVER.md`, ADR-018). Domain `dtmail.davidtacer.com` (A record done
2026-11-25, Cloudflare proxy off).
1. **Step 0:** log in to the server first, then run the read-only block in `docs/SERVER.md` §A.5 and paste the output.
2. **Deploy key:** on your own machine `ssh-keygen -t ed25519 -C dt-mail-prod-deploy -f dt-mail-prod-deploy`; the
   public half goes into step 8.3, the private half into GitHub (4).
3. **Server steps** in §8, one block at a time, after you say "ok".
4. **GitHub environment `prod`** (Settings → Environments → New environment `prod`, deployment branch `main` only):
   secrets `PROD_SSH_HOST` (`178.105.246.70`), `PROD_SSH_PRIVATE_KEY`, `PROD_SSH_KNOWN_HOSTS` (output of
   `ssh-keyscan -t ed25519 178.105.246.70`, checked against the server's own fingerprint).
5. **Branch `main`:** create it from `dev` when the first release should go out (HANDOFF: the Owner creates `main`).
6. **GHCR packages** stay private and linked to the repository (default).

## Decisions already made (do not re-decide)
- No deployed dev; merge to `main` deploys prod at `dtmail.davidtacer.com` (ADR-019, Owner 2026-11-25).
- GHCR + SSH deploy (ADR-017); shared Rendera server behind its Caddy, forced-command key, no server package or
  firewall changes (ADR-018, `docs/SERVER.md`).
- Postgres and Redis in our own containers in project `dt-mail`; never Rendera's database.
- Agent never runs anything on the server (`.claude/settings.json` denies ssh/scp/rsync); only CI and the Owner do.
- No `jq`, no third-party SSH or deploy actions; `docker/*` and `actions/*` official actions only.

## Tests
- Unit: `healthReport()` shape and SHA fallback; API `HealthModule` via Nest testing (200, body, `no-store`);
  worker health server (200 on `/healthz`, 404 elsewhere, port free after `stop()`); web `GET()` returns the shape.
- Shell: `guard.test.sh`, `deploy-hook.test.sh` in `verify`.
- Local proof (TASK-003a): `docker build` of all three targets; `DT_IMAGE_REGISTRY=local DT_IMAGE_TAG=<sha>
  docker compose -f infra/prod/compose.yml up -d --wait` with locally tagged images;
  `smoke.sh http://127.0.0.1:3200 <sha> http://127.0.0.1:3201` passes; outputs pasted.
- Exact boundaries: SHA mismatch fails smoke; unset `DT_IMAGE_TAG` or `DT_PG_PASSWORD` makes compose refuse to
  start; worker health on an unknown path is 404.

## Deliberate breaks (paste outputs in feedback)
1. Smoke with a wrong expected SHA → fails after timeout with the last response; correct SHA → passes.
2. Worker health server returns 200 for every path → 404 test fails; restore → passes.
3. Guard accepts `dev → prod` → `guard.test.sh` fails; restore → passes.
4. `deploy-hook` accepts a non-hex argument → injection case fails; restore → passes.
5. (TASK-003b) Dispatch a SHA with no image → deploy fails at `pull`, the running version keeps serving (smoke
   against the old SHA still passes).

## Must not touch
Existing ADRs, `docker-compose.yml` (local services) except to share image tags, `apps/*` beyond health endpoints
and `next.config.ts` (`output`, `outputFileTracingRoot`), anything on the server not listed in `docs/SERVER.md` §B,
DNS, the mail server, secrets.

## Allowed dependencies
None new in `package.json`. CI actions: `docker/setup-buildx-action`, `docker/login-action`,
`docker/build-push-action`, `docker/metadata-action` (official, pinned to major + SHA). Images: `node:22-alpine`
(exact tag), `postgres:17-alpine`, `redis:7-alpine`. Anything else: ask first.

## Acceptance criteria
- TASK-003a: PR CI green with `verify`, `integration`, `images`; a merge to `dev` starts no workflow; local compose +
  smoke output pasted; image sizes recorded.
- TASK-003b: merge to `main` deploys and the smoke check passes in CI (run ID, duration ≤ 5 min); the Owner sees
  `https://dtmail.davidtacer.com/api/v1/health` show `"status":"ok"` and the SHA of `main`; rollback practised once;
  first backup file exists and a restore was tried; Rendera check (§A.7) green after every server step.
- Five deliberate breaks shown; every PR ≤ ~800 changed lines; feedback written, docs in §9 updated.
- Status: TASK-003a **Built**; TASK-003 **PARTIAL** until the Owner actions are done, then **Live on prod**.
