# TASK-003 — Deploy skeleton to dev
Depends on: TASK-001, TASK-002
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-003, ADR-013, ADR-015, ADR-017), docs/02-ARCHITECTURE.md §12,
docs/DEVELOPMENT-RULES.md §8, §9, §16, docs/technical/monorepo.md, docs/technical/local-environment.md,
docs/tasks/TASK-002.feedback.md, `.github/workflows/ci.yml`, `apps/*/src/main.ts`

## Goal
Every merge to `dev` builds one image per app once, pushes it to GHCR, deploys it to the dev server and proves
it with a smoke check: `https://<dev host>/healthz` (web) and `https://<dev host>/api/v1/health` (API) answer with
the merge SHA, and the worker reports healthy with the same SHA. Empty skeleton, no features (DEVELOPMENT-RULES §4).

The task is split in two PRs so the part without a server can ship while the Owner prepares one:
- **TASK-003a — images and health** (no server needed): §1–§5.
- **TASK-003b — deploy to dev** (needs Owner actions in §8): §6–§7.

## Scope

### 1. Health endpoints (TASK-003a)
One response shape for all three services, defined once in `packages/core` (`HealthReport` type + `healthReport()`
pure function; no Node APIs):
```json
{ "status": "ok", "service": "api", "sha": "<40-hex or \"local\">", "startedAt": "<ISO 8601>" }
```
- **API:** `GET /api/v1/health` in a `HealthModule` (controller + test). No auth, no DB check yet (TASK-004 adds
  `checks.db`, TASK-012 adds Redis). `Cache-Control: no-store`.
- **Web:** `GET /healthz` as `apps/web/app/healthz/route.ts`, `dynamic = "force-dynamic"`. This is the only route
  handler in the web app and carries no feature logic (ADR-017 records the exception to ADR-013's wording).
- **Worker:** `node:http` server on `DT_WORKER_HEALTH_PORT` (default 3002) serving only `GET /healthz`; any other
  path → 404. Started by `startWorker`, closed by `stop()`. Not published outside the container network.
- SHA comes from `DT_GIT_SHA` (set as image `ENV` from build arg `GIT_SHA`); unset → `"local"`. It identifies the
  image, not the environment, so it does not break the runtime-config rule.

### 2. Images — root `Dockerfile` + `.dockerignore` (TASK-003a)
- One multi-stage `Dockerfile` with a shared builder and three final targets `web`, `api`, `worker`, so CI installs
  and builds once and all three images share the same tree.
- Base `node:22.<exact>-alpine<exact>` pinned to an exact tag (and digest in a comment). `corepack enable`; pnpm
  version from `packageManager`.
- Builder: copy lockfile + manifests first (`pnpm fetch` layer cached by lockfile), then sources,
  `pnpm install --frozen-lockfile --offline`, `pnpm build`.
- `api`, `worker`: `pnpm deploy --filter @dt-mail/<app> --prod /out` → final stage has `dist` + prod
  `node_modules` only. `web`: Next.js `output: "standalone"` with `outputFileTracingRoot` at the repo root; final
  stage copies `.next/standalone`, `.next/static`, `public` if present.
- Final stages: run as user `node`, `NODE_ENV=production`, `EXPOSE` the app port, `HEALTHCHECK` with busybox
  `wget -qO- http://127.0.0.1:<port>/<health path>`, `STOPSIGNAL SIGTERM`, OCI labels (`org.opencontainers.image.source`,
  `.revision`).
- `.dockerignore`: `**/node_modules`, `**/dist`, `**/.next`, `**/.env*` (except `.env.example`), `.git`, `docs`,
  `**/*.md` (except what a build reads), coverage, test output.
- Size targets (record actual sizes in feedback): api and worker < 250 MB, web < 300 MB.

### 3. Production-like compose — `infra/dev/compose.yml` (TASK-003a)
Same file runs on the dev server and locally for proof.
- Services `web`, `api`, `worker`, `postgres` (`postgres:17-alpine`, same tag as local), `redis` (`redis:7-alpine`).
- App images from `${DT_IMAGE_REGISTRY:-ghcr.io/davidtacer-com}/dt-mail-<app>:${DT_IMAGE_TAG}`;
  `DT_IMAGE_TAG` required (`${DT_IMAGE_TAG:?}`), never `latest`.
- Only `web` (3000) and `api` (3001) publish ports, and only on `127.0.0.1` (host Nginx in front). Postgres, Redis and
  the worker health port stay on the internal network.
- `env_file: .env` (on the server: `/opt/dt-mail/dev/.env`, mode 600, created by the Owner). Postgres password from
  `DT_PG_PASSWORD` (required, `:?`). `restart: unless-stopped`, healthchecks on every service, named volumes for
  Postgres and Redis, log rotation (`json-file`, `max-size: 10m`, `max-file: 3`).
- `infra/dev/env.example` lists every variable name the server `.env` needs (names only, one comment each).

### 4. Smoke script — `infra/deploy/smoke.sh` (TASK-003a)
`smoke.sh <base-url> <expected-sha> [api-base-url]`: polls up to 90 s (every 3 s) until `/healthz` and `/api/v1/health` both
return 200 with `status: ok` and `sha == expected`, then checks `GET /` returns 200. Exits non-zero with the last
response on timeout. POSIX `sh` + `curl` + `grep`/`sed` only (no `jq` dependency). Used locally in §5 proof and in
CI in §6.

### 5. CI changes — `.github/workflows/ci.yml` (TASK-003a)
DEVELOPMENT-RULES §16.2: the PR run is the validation; the push to `dev` stops re-running it.
- `verify` and `integration`: `pull_request` only (remove them from `push`).
- New job `images` on `pull_request`: `needs: verify`, runs in parallel with `integration`; builds the three
  targets with `docker/build-push-action` and GitHub Actions layer cache (`type=gha`), **no push**. Proves the
  Dockerfile on every PR.
- New workflow `.github/workflows/deploy-dev.yml` on `push` to `dev` (same path filter): job `images` builds
  the three targets (cache hit from the PR run) and pushes `dt-mail-<app>:<sha>` and `:dev` to GHCR with
  `GITHUB_TOKEN` (`packages: write`). In TASK-003a this workflow ends after the push.
- `concurrency`: PRs cancel in progress; the dev workflow never cancels (`cancel-in-progress: false`).
- Every job keeps a `timeout-minutes`. Record PR CI and push durations before/after in feedback (§16.5).

### 6. Deploy job and server scripts (TASK-003b)
- `infra/deploy/guard.sh <ref> <environment>`: allows only `refs/heads/dev → dev` and `refs/heads/main → prod`;
  anything else exits 1 with a message. Tested by `infra/deploy/guard.test.sh` (run in CI `verify`): the two
  allowed pairs pass, `dev → prod`, `main → dev`, a feature branch and empty input fail.
- `deploy-dev.yml` job `deploy` (`needs: images`, GitHub environment `dev`, `timeout-minutes: 10`):
  guard → write `DEV_SSH_PRIVATE_KEY` to a 600 file and `DEV_SSH_KNOWN_HOSTS` to `known_hosts`
  (`StrictHostKeyChecking=yes`, pinned host key) → `scp` `infra/dev/compose.yml` and `infra/dev/remote-deploy.sh`
  to `/opt/dt-mail/dev/` → `ssh deploy@<host> /opt/dt-mail/dev/remote-deploy.sh <sha>` with the job's
  `GITHUB_TOKEN` piped on stdin for a pull-only `docker login ghcr.io` → `smoke.sh $DEV_BASE_URL <sha>`.
- `remote-deploy.sh <sha>` (runs as `deploy`, no sudo): login from stdin → `DT_IMAGE_TAG=<sha> docker compose pull`
  → `docker compose up -d --wait --remove-orphans` → assert the worker container's `/healthz` reports `<sha>`
  (`docker compose exec worker wget -qO- …`) → `docker logout ghcr.io` (always) → write `<sha>` to
  `/opt/dt-mail/dev/DEPLOYED_SHA`, the previous one to `PREVIOUS_SHA`. Migrations: placeholder comment; TASK-004 adds
  the migrate step between `pull` and `up`.
- Rollback: `deploy-dev.yml` also has `workflow_dispatch` with input `sha` (default: none). Dispatch with a previous
  SHA skips `images` and deploys that existing tag. Written in the cheat sheet; practised once on dev and pasted in
  feedback.
- No long-lived registry token on the server: the GHCR login lives only for the duration of one deploy.

### 7. Server bootstrap — `infra/dev/bootstrap.sh` (TASK-003b, **run by the Owner**, never by the agent)
Idempotent, `--dry-run` prints every change without making it, refuses to run if not root or not Ubuntu 24.04.
- Creates user `deploy` (no password, in group `docker`, `authorized_keys` from a file path argument).
- Installs Docker Engine + compose plugin from Docker's apt repo, Nginx, certbot (`python3-certbot-nginx`),
  `unattended-upgrades`.
- Firewall (ufw): 22, 80, 443 only. SSH: `PermitRootLogin no`, `PasswordAuthentication no`.
- Creates `/opt/dt-mail/dev` (owner `deploy`, mode 750). Does **not** create `.env` (Owner does, from `env.example`).
- Installs `infra/dev/nginx/dt-mail-dev.conf` with the host name as an argument: `/api/` → `127.0.0.1:3001`
  (WebSocket upgrade headers ready for TASK-017), `/` → `127.0.0.1:3000`, `client_max_body_size 30m`
  (attachments later), HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `X-Robots-Tag: noindex` (dev is not
  for search engines), request log without query strings. Then `certbot --nginx -d <host>`.

### 8. Docs (both PRs, each its own part)
- `docs/technical/deployment.md` (new): images, tags, compose, health contract, CI/deploy flow diagram, guard,
  rollback, what runs where. Status Built → Live on dev after the first green deploy.
- `docs/technical/README.md` maintenance map (`Dockerfile`, `.dockerignore`, `infra/dev/**`, `infra/deploy/**`,
  `.github/workflows/deploy-dev.yml`), `docs/technical/monorepo.md` (web route-handler exception, CI jobs),
  `docs/CHEATSHEET.md` (dev URL, rollback, where each secret lives), `.env.example` (`DT_GIT_SHA`,
  `DT_WORKER_HEALTH_PORT`), `docs/02-ARCHITECTURE.md` §12 (MinIO wording corrected per ADR-016, dev topology),
  `docs/HANDOFF.md`, `docs/tasks/TASK-003.feedback.md`, `docs/tasks/README.md`, DEVELOPMENT-RULES §13 deploy duration.

## Owner actions (needed for TASK-003b only)
1. **Dev server:** Hetzner Cloud VPS, Ubuntu 24.04, proposal CX22 (2 vCPU, 4 GB) in a German location; enough for
   dev with Postgres and Redis on the same host.
2. **Host name + DNS:** proposal `mail-dev.davidtacer.com`, A (and AAAA) record to the server.
3. **Deploy key:** generate an ed25519 key pair on your own machine; the public half goes to `bootstrap.sh`, the
   private half into GitHub.
4. **Run** `infra/dev/bootstrap.sh --dry-run`, then without it, on the server as root (exact command in
   `deployment.md`).
5. **Server `.env`:** create `/opt/dt-mail/dev/.env` (mode 600, owner `deploy`) from `infra/dev/env.example`;
   the only secret today is `DT_PG_PASSWORD` (choose a long random value, keep your own copy).
6. **GitHub environment `dev`** (Settings → Environments → New environment `dev`, deployment branch `dev` only):
   secrets `DEV_SSH_HOST`, `DEV_SSH_PRIVATE_KEY`, `DEV_SSH_KNOWN_HOSTS` (output of `ssh-keyscan -t ed25519 <host>`,
   checked against the Hetzner console fingerprint); variable `DEV_BASE_URL` (`https://<host>`).
7. **GHCR package visibility:** after the first push, the three `dt-mail-*` packages stay **private** (default) and
   linked to the repository; no action unless they show as unlinked.

## Decisions already made (do not re-decide)
- Registry GHCR, SSH deploy from GitHub Actions, Docker Compose on one Hetzner VPS, host Nginx + certbot (ADR-017).
- Images built once per merge; prod promotion later re-tags the same digest (DEVELOPMENT-RULES §16.2, ADR-015).
  The prod workflow is **not** part of this task.
- Postgres and Redis on dev run in containers on the dev server; managed services are a prod question.
- Agent never runs anything on the server (`.claude/settings.json` denies ssh/scp/rsync); only CI and the Owner do.
- No `jq`, no third-party SSH or deploy actions; `docker/*` and `actions/*` official actions only.

## Tests
- Unit: `healthReport()` shape and SHA fallback; API `HealthModule` via Nest testing (200, body, `no-store`);
  worker health server (200 on `/healthz`, 404 elsewhere, closed after `stop()` — port free again);
  web route handler returns the shape (Vitest, calling `GET()` directly).
- Shell: `guard.test.sh` (§6) in `verify`.
- Local proof (TASK-003a): `docker build` of all three targets; `DT_IMAGE_REGISTRY=local DT_IMAGE_TAG=<sha>
  docker compose -f infra/dev/compose.yml up -d --wait` with locally tagged images;
  `smoke.sh http://127.0.0.1:3000 <sha> http://127.0.0.1:3001` passes (optional third argument = API base URL, because
  locally there is no Nginx joining the two; default = `<base-url>`); outputs pasted.
- Exact boundaries: SHA mismatch fails smoke; unset `DT_IMAGE_TAG` or `DT_PG_PASSWORD` makes compose refuse to start;
  worker health on an unknown path is 404, not 200.

## Deliberate breaks (paste outputs in feedback)
1. Smoke with a wrong expected SHA → fails after timeout with the last response; correct SHA → passes.
2. Worker health server returns 200 for every path → 404 test fails; restore → passes.
3. Guard: change the allow-list to accept `dev → prod` → `guard.test.sh` fails; restore → passes.
4. (TASK-003b) Deploy a tag that does not exist via `workflow_dispatch` → deploy job fails at `pull`, the running
   version keeps serving (smoke against the old SHA still passes); record it.

## Must not touch
Existing ADRs, `docker-compose.yml` (local services) except to share the Postgres/Redis tags, `apps/*` beyond health
endpoints and `next.config.ts` (`output`, `outputFileTracingRoot`), `main`, prod, DNS, the mail server, secrets.

## Allowed dependencies
None new in `package.json`. CI actions: `docker/setup-buildx-action`, `docker/login-action`,
`docker/build-push-action`, `docker/metadata-action` (official, pinned to major + SHA). Images: `node:22-alpine`
(exact tag), `postgres:17-alpine`, `redis:7-alpine` (same tags as `docker-compose.yml`). Anything else: ask first.

## Acceptance criteria
- TASK-003a: PR CI green with `verify`, `integration`, `images`; local compose + smoke output pasted; image sizes
  recorded; push to `dev` runs only the image build + push (run ID and duration recorded); merge-to-dev ≤ 5 min.
- TASK-003b: merge to `dev` deploys and the smoke check passes in CI (run ID); the Owner sees
  `https://<dev host>/api/v1/health` show `"status":"ok"` and the SHA of the latest `dev` commit; rollback practised once.
- Four deliberate breaks shown; every PR ≤ ~800 changed lines; feedback written, docs in §8 updated.
- Status: TASK-003a **Built**; TASK-003 **PARTIAL** until the Owner actions are done, then **Live on dev**.
