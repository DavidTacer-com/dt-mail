# TASK-003 — Deploy skeleton to dev
Depends on: TASK-001, TASK-002
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-003, ADR-013, ADR-015, ADR-017, ADR-018), **docs/SERVER.md (whole file)**, docs/02-ARCHITECTURE.md §12,
docs/DEVELOPMENT-RULES.md §8, §9, §16, docs/technical/monorepo.md, docs/technical/local-environment.md,
docs/tasks/TASK-002.feedback.md, `.github/workflows/ci.yml`, `apps/*/src/main.ts`

## Goal
Every merge to `dev` builds one image per app once, pushes it to GHCR, deploys it to the dev server and proves
it with a smoke check: `https://mail-dev.davidtacer.com/healthz` (web, host name proposed) and `https://mail-dev.davidtacer.com/api/v1/health` (API) answer with
the merge SHA, and the worker reports healthy with the same SHA. Empty skeleton, no features (DEVELOPMENT-RULES §4).

The task is split in two PRs so the part without a server can ship while the Owner prepares one:
- **TASK-003a — images and health** (no server needed): §1–§5.
- **TASK-003b — deploy to dev** (needs the Owner actions below): §6–§7.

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
Same file runs on the dev server and locally for proof. It is also copied into the api image at
`/app/deploy/compose.yml` (ADR-018: the deploy hook reads it from there).
- `name: dt-mail-dev` at the top (own compose project on the shared server, `docs/SERVER.md` §A.6).
- Services `web`, `api`, `worker`, `postgres` (`postgres:17-alpine`, same tag as local), `redis` (`redis:7-alpine`).
- App images from `${DT_IMAGE_REGISTRY:-ghcr.io/davidtacer-com}/dt-mail-<app>:${DT_IMAGE_TAG}`;
  `DT_IMAGE_TAG` required (`${DT_IMAGE_TAG:?}`), never `latest`.
- Only `web` and `api` publish ports, only on `127.0.0.1`: `${DT_WEB_PORT:-3200}:3000`, `${DT_API_PORT:-3201}:3001`
  (Caddy in front, `docs/SERVER.md` §B). Postgres, Redis and the worker health port stay on the project network.
- `mem_limit` on every service from `docs/SERVER.md` §B.
- `env_file: .env` (on the server: `/opt/dt-mail-dev/.env`, mode 600, created by the Owner). Postgres password from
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

### 6. Deploy job and deploy hook (TASK-003b)
- `infra/deploy/guard.sh <ref> <environment>`: allows only `refs/heads/dev → dev` and `refs/heads/main → prod`;
  anything else exits 1 with a message. Tested by `infra/deploy/guard.test.sh` (run in CI `verify`): the two
  allowed pairs pass, `dev → prod`, `main → dev`, a feature branch and empty input fail.
- `deploy-dev.yml` job `deploy` (`needs: images`, GitHub environment `dev`, `timeout-minutes: 10`):
  guard → write `DEV_SSH_PRIVATE_KEY` to a 600 file and `DEV_SSH_KNOWN_HOSTS` to `known_hosts`
  (`StrictHostKeyChecking=yes`) → `ssh root@$DEV_SSH_HOST <sha>` with the job's `GITHUB_TOKEN` on stdin
  (the forced command runs the hook whatever is sent) → `smoke.sh $DEV_BASE_URL <sha>`.
- `infra/dev/deploy-hook` (POSIX sh, installed once by the Owner at `/opt/dt-mail-dev/deploy-hook`, mode 700):
  - refuses anything but `SSH_ORIGINAL_COMMAND` = exactly 40 lowercase hex, and refuses if `hostname` is not
    `rendera-crm`; works only inside `/opt/dt-mail-dev`, every docker call has `-p dt-mail-dev` or names our images;
  - `docker login ghcr.io --password-stdin` (token from stdin) → pull the three `dt-mail-*:<sha>` images →
    `docker logout ghcr.io` (always, via `trap`);
  - copies `/app/deploy/compose.yml` out of the api image (`docker create` + `docker cp` + `docker rm` of that one
    temporary container) to `/opt/dt-mail-dev/compose.yml`;
  - `DT_IMAGE_TAG=<sha> docker compose -p dt-mail-dev up -d --wait --remove-orphans` → asserts the worker's
    `/healthz` reports `<sha>` → writes `DEPLOYED_SHA` / `PREVIOUS_SHA`; migrations: placeholder, TASK-004 adds them;
  - removes only `dt-mail-*` images older than the previous two SHAs, by name; never a prune command;
  - tested locally by `infra/dev/deploy-hook.test.sh` with `docker` replaced by a stub on `PATH` (wrong SHA,
    command injection attempt `abc; rm -rf /`, wrong hostname → refused before any docker call; valid SHA → the
    expected docker calls in order, all scoped to `dt-mail-dev`).
- Rollback: `deploy-dev.yml` also has `workflow_dispatch` with input `sha`; it skips `images` and deploys that
  existing tag. Written in the cheat sheet; practised once on dev and pasted in feedback.
- No long-lived registry token on the server: the GHCR login lives only for one deploy.

### 7. Server setup (TASK-003b, **run by the Owner**, never by the agent)
Complete copy-paste blocks in `docs/SERVER.md`, each starting with the wrong-server check, each waiting for the
Owner's "ok", each ending with the Rendera check (§A.7):
1. Step 0 read-only output (§A.5) → confirm ports, memory limits, disk.
2. `mkdir -p /opt/dt-mail-dev && chmod 700 /opt/dt-mail-dev`; create `.env` (600) from `infra/dev/env.example`.
3. Install `deploy-hook` (content shown in full, from the merged `dev` branch) and append **one new line** to
   `/root/.ssh/authorized_keys` with the dt-mail public key and
   `command="/opt/dt-mail-dev/deploy-hook",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding`.
4. Caddyfile: backup, append block §B.1, `caddy validate`, `systemctl reload caddy`.
5. First deploy from CI, then `docs/SERVER.md` §B.2 change log row.

### 8. Docs (both PRs, each its own part)
- `docs/technical/deployment.md` (new): images, tags, compose, health contract, CI/deploy flow diagram, guard,
  rollback, what runs where. Status Built → Live on dev after the first green deploy.
- `docs/technical/README.md` maintenance map (`Dockerfile`, `.dockerignore`, `infra/dev/**`, `infra/deploy/**`,
  `.github/workflows/deploy-dev.yml`), `docs/SERVER.md` §B (ports, change log), `docs/technical/monorepo.md` (web route-handler exception, CI jobs),
  `docs/CHEATSHEET.md` (dev URL, rollback, where each secret lives), `.env.example` (`DT_GIT_SHA`,
  `DT_WORKER_HEALTH_PORT`), `docs/02-ARCHITECTURE.md` §12 (MinIO wording corrected per ADR-016, dev topology),
  `docs/HANDOFF.md`, `docs/tasks/TASK-003.feedback.md`, `docs/tasks/README.md`, DEVELOPMENT-RULES §13 deploy duration.

## Owner actions (needed for TASK-003b only)
Server: the shared Rendera server (`docs/SERVER.md`, ADR-018) — no new VPS.
1. **Step 0:** run the read-only block in `docs/SERVER.md` §A.5 and paste the output (ports, RAM, disk decide §B).
2. **DNS:** confirm the host name (proposal `mail-dev.davidtacer.com`) and create the A record → `178.105.246.70`.
3. **Deploy key:** generate an ed25519 key pair on your own machine (`ssh-keygen -t ed25519 -C dt-mail-dev-deploy
   -f dt-mail-dev-deploy`); the public half goes into step 7.3, the private half into GitHub (5).
4. **Server steps** in §7 above, one block at a time, after you say "ok".
5. **GitHub environment `dev`** (Settings → Environments → New environment `dev`, deployment branch `dev` only):
   secrets `DEV_SSH_HOST` (`178.105.246.70`), `DEV_SSH_PRIVATE_KEY`, `DEV_SSH_KNOWN_HOSTS` (output of
   `ssh-keyscan -t ed25519 178.105.246.70`, checked against the server's own fingerprint); variable `DEV_BASE_URL`.
6. **GHCR packages** stay private and linked to the repository (default); no action unless they show as unlinked.

## Decisions already made (do not re-decide)
- Registry GHCR and SSH deploy from GitHub Actions (ADR-017); dev on the shared Rendera server behind its Caddy,
  forced-command deploy key, no server packages or firewall changes (ADR-018, `docs/SERVER.md`).
- Images built once per merge; prod promotion later re-tags the same digest (DEVELOPMENT-RULES §16.2, ADR-015).
  The prod workflow is **not** part of this task.
- Postgres and Redis on dev run in our own containers in project `dt-mail-dev`; never Rendera's database.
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
  locally there is no Caddy joining the two; default = `<base-url>`); outputs pasted.
- Exact boundaries: SHA mismatch fails smoke; unset `DT_IMAGE_TAG` or `DT_PG_PASSWORD` makes compose refuse to start;
  worker health on an unknown path is 404, not 200.

## Deliberate breaks (paste outputs in feedback)
1. Smoke with a wrong expected SHA → fails after timeout with the last response; correct SHA → passes.
2. Worker health server returns 200 for every path → 404 test fails; restore → passes.
3. Guard: change the allow-list to accept `dev → prod` → `guard.test.sh` fails; restore → passes.
4. `deploy-hook` accepts a non-hex argument → `deploy-hook.test.sh` injection case fails; restore → passes.
5. (TASK-003b) Deploy a tag that does not exist via `workflow_dispatch` → deploy job fails at `pull`, the running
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
  `https://mail-dev.davidtacer.com/api/v1/health` show `"status":"ok"` and the SHA of the latest `dev` commit; rollback practised once.
- Five deliberate breaks shown; every PR ≤ ~800 changed lines; feedback written, docs in §8 updated.
- Status: TASK-003a **Built**; TASK-003 **PARTIAL** until the Owner actions are done, then **Live on dev**.
