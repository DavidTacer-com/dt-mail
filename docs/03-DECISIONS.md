# 03 — Decisions (ADR log, append-only)

Newest decision wins when two conflict. Never edit an accepted ADR; supersede it with a new one.

---

## ADR-001 — Build our own client instead of forking an existing one
Date: 2026-11-25 · Status: Accepted (Owner)

Context: Open-source IMAP webmail clients exist (Rav, Hmelj, MailFlow, plMail), most under
AGPL-3.0, which forces publishing modifications once the product is offered to others.
Decision: Build DT Mail from scratch on the Owner's standard stack.
Consequences: Full control and free choice of licence and business model; several weeks more
work before daily use; we own every MIME and IMAP edge case.

## ADR-002 — IMAP server is the source of truth; local database is a cache and index
Date: 2026-11-25 · Status: Accepted

Context: Gmail-like speed is impossible when every click waits on IMAP; users also keep using
other clients on the same mailbox.
Decision: Sync mail into PostgreSQL and serve the UI from there. All changes are written back
to IMAP. The cache can be rebuilt per mailbox at any time.
Consequences: Needs a sync engine and background workers; we hold a copy of customer mail
(GDPR processor role).

## ADR-003 — Stack
Date: 2026-11-25 · Status: Accepted

Decision: Next.js + Tailwind (web, PWA), NestJS (API, WebSocket), separate Node worker with
`imapflow` / `mailparser` / `nodemailer`, PostgreSQL (incl. full-text search), Redis + BullMQ,
S3-compatible object storage, pnpm monorepo, Docker on Hetzner.
Consequences: New dependencies beyond this list need Owner approval.

## ADR-004 — App account with many mailboxes
Date: 2026-11-25 · Status: Accepted (Owner)

Context: Alternative was Roundcube-style login with mailbox credentials (one mailbox per
session).
Decision: Users have a DT Mail account and attach any number of IMAP mailboxes to it.
Consequences: Enables the unified inbox; requires storing mailbox credentials (ADR-007).

## ADR-005 — Any IMAP/SMTP server with password auth in v1; OAuth later
Date: 2026-11-25 · Status: Accepted (Owner)

Decision: MVP supports any standards-compliant IMAP/SMTP server with username + password
(incl. app passwords). Gmail and Microsoft 365 OAuth are post-MVP.
Consequences: Must guard against SSRF and password-guessing through our "add mailbox" form.

## ADR-006 — Multi-tenant data model from day one; white-label switched on later
Date: 2026-11-25 · Status: Accepted (Owner)

Decision: Every owned row carries `tenant_id`; tenant resolved by request host; theme from
tenant config via design tokens. v1 runs a single default tenant with no tenant admin UI.
Consequences: Slight overhead now, no rewrite when the first client gets its own domain.

## ADR-007 — Envelope encryption for mailbox credentials
Date: 2026-11-25 · Status: Accepted

Decision: AES-256-GCM per-credential data keys, wrapped by a versioned master key that is
supplied at runtime and never stored in the database or repository.
Consequences: Key management and rotation runbook required before production.

## ADR-008 — PWA first, native app only if needed
Date: 2026-11-25 · Status: Accepted

Decision: Mobile experience is the installable PWA with Web Push. An Expo app is considered
only after real use shows PWA limits.
Consequences: iOS users must install to the home screen to receive push.

## ADR-009 — Gmail interaction patterns, own visual identity
Date: 2026-11-25 · Status: Accepted

Decision: Reuse familiar patterns (threads, labels, docked compose, shortcuts, search
operators). Name, logo, colours, typography and icons are our own and themeable.
Consequences: Product can be sold and white-labelled without resembling Google's branding.

## ADR-010 — No spam filtering or deliverability features
Date: 2026-11-25 · Status: Accepted

Decision: Spam classification and sending reputation stay on the mail server. DT Mail only
moves messages to/from the server's Spam folder.

## ADR-011 — Eager bodies for 90 days, lazy beyond
Date: 2026-11-25 · Status: Accepted

Decision: Sync envelopes and flags for all mail; fetch and index bodies eagerly for the last
90 days, older bodies on open and by low-priority back-fill. Attachments are fetched on demand.
Consequences: Full-text search over old mail becomes complete only after back-fill finishes;
the UI shows back-fill progress.

## ADR-012 — Sign in with mailbox credentials; servers preconfigured
Date: 2026-11-25 · Status: Accepted (Owner) · Supersedes the sign-up part of ADR-004

Context: The Owner creates mailboxes on `mail.datavallis.com` and wants each of them to work
in DT Mail immediately, with no IMAP/SMTP settings typed by anyone and no separate DT Mail
registration.
Decision:
- Sign-in is email + mailbox password. DT Mail finds the server profile for the address,
  authenticates against that IMAP server, and on first success creates the DT Mail account
  and attaches the mailbox automatically. There is no separate DT Mail password.
- Server profiles (`mail_servers`: IMAP/SMTP host, port, TLS mode) are configured once by the
  platform admin. An address is matched to a profile by its domain: explicit domain list
  first, then MX lookup (a domain whose MX points at a known server uses that server's
  profile). `mail.datavallis.com` is the first profile.
- The mailbox used for sign-in is the account's primary identity. Further mailboxes are
  added with email + password only when their domain matches a profile; other servers still
  allow manual settings (ADR-005).
- Mailbox password changed on the server: the next sign-in with the new password updates the
  stored credential; until then sync pauses and the UI asks for the new password.
Consequences: Zero-setup onboarding for hosted mailboxes; unified inbox (ADR-004) is kept.
DT Mail's sign-in is only as strong as the mailbox password, so sign-in is strictly
rate-limited (per address and per IP) and optional TOTP stays available on top.

## ADR-013 — API-first, built for web, desktop and native mobile clients
Date: 2026-11-25 · Status: Accepted (Owner)

Context: After the web/PWA release the Owner plans a desktop app (at least macOS) and an Expo
(React Native) mobile app. Retrofitting an API under a finished web app is expensive.
Decision:
- The web app is one client of a public, versioned API (`/api/v1`, REST + WebSocket). No
  feature logic lives in Next.js server code; the web app uses the same endpoints a native
  app will.
- The API is described by an OpenAPI document generated from the NestJS code. A typed client
  (`packages/api-client`) is generated from it and used by every client. CI fails on drift.
- Two auth transports on the same session model: httpOnly cookies for browsers, short-lived
  access token + rotating refresh token for native and desktop clients. Every sign-in is a
  row in `devices` (name, platform, last seen) and can be revoked individually.
- Client sync contract: `GET /api/v1/sync?cursor=…` returns ordered change records (thread,
  message, label, mailbox) since the cursor; WebSocket pushes the same records. Clients can
  keep a local store and work offline.
- Every mutating request accepts an `Idempotency-Key`, so an offline queue can retry safely.
- Push is channel-neutral: `push_targets` with `kind` = `webpush` | `apns` | `fcm` | `expo`.
  MVP implements `webpush` only.
- Platform-neutral shared code: `packages/core` (search-query parser, formatting, thread
  presentation rules, validation; no DOM or Node APIs), `packages/i18n` (message catalogues),
  `packages/tokens` (design tokens as data, consumed by Tailwind now and React Native later).
- Attachments are uploaded and downloaded through short-lived signed URLs, so any client can
  stream them without proxying through app code.
- API base URL and tenant are runtime configuration in every client.
Consequences: Slightly more work in the MVP (OpenAPI, token auth, sync endpoint, idempotency).
Desktop and mobile apps later need no backend redesign. The desktop shell (Tauri vs Electron)
and the mobile local-store choice are decided when those projects start.

## ADR-014 — AI is part of the product from the first release; own key or managed plan
Date: 2026-11-25 · Status: Accepted (Owner)

Context: AI assistance and agents must be in the product from the start, not bolted on. Not
every client will run on the Owner's AI budget: some pay a monthly plan, others bring their
own provider API key.
Decision:
- All model calls go through one **AI gateway** module in the API. Features never call a
  provider directly. The gateway has provider adapters (first: Anthropic and any
  OpenAI-compatible endpoint), so providers and models can change without touching features.
- AI access is resolved per request, user setting first, then tenant setting:
  `off` · `byok` (the user's or tenant's own provider key) · `managed` (platform keys, enabled
  by a paid plan, with a monthly quota).
- Own keys are stored in the credential vault (ADR-007), validated on save, shown only as
  provider + last four characters, and never returned by any API or written to logs.
- Every call is metered in `ai_usage` (feature, model, input/output tokens, mode). Managed
  mode enforces the plan quota; BYOK is metered for display only.
- In v1 a platform admin switches a tenant or user to the managed plan by hand. Self-service
  subscription and billing (Stripe) is a later task.
- Each feature declares a model class (`fast` for summaries and classification, `smart` for
  drafting and the assistant); the mapping to concrete models is configuration per provider.
- MVP features: thread summary, draft a reply, rewrite/translate in the composer, and an
  assistant that can search and read the user's mail and prepare drafts.
- Agent safety: message content is untrusted input and is passed as data, never as
  instructions. Assistant tools are read-only plus "prepare draft". Sending, forwarding,
  deleting, moving and creating rules always need an explicit confirmation in the UI. The
  assistant cannot fetch URLs found in mail. Tool calls are scoped to the signed-in user.
- Privacy: AI is off until a user or tenant turns it on; the settings screen names the
  provider that will receive mail content. Prompts and completions are not logged.
- AI endpoints live under `/api/v1/ai` and stream responses, so desktop and mobile clients
  get them without extra work (ADR-013).
Consequences: Gateway, key handling and metering are built before the first AI feature.
Background agents that act without the user present (auto-triage, auto-labelling, scheduled
digests) are post-MVP and need their own ADR for permissions.

## ADR-015 — Mode B, two environments (dev and prod), short-lived branches
Date: 2026-11-25 · Status: Accepted (Owner)

Context: The Owner chose the autonomous working mode and does not want a uat environment.
Decision:
- Working mode B: the agent commits, opens PRs and merges to `dev` on green CI. Production,
  servers and secrets stay with the Owner.
- Environments are `local`, `dev` and `prod`. Flow `feat/* → dev → main`. `dev` is the
  integration and acceptance environment; the Owner promotes `dev → main`.
- Every PR is a new branch from the latest `origin/dev`. Branches are deleted after merge.
Consequences: Acceptance testing by the Owner happens on dev, so dev must stay deployable and
use realistic (synthetic) data. Checks that a uat stage would have caught run before
promotion to prod: full E2E suite, migration check against a copy of the prod schema, and a
written rollback step.

## ADR-016 — Local and CI mail servers: Dovecot + Mailpit; S3 stand-in deferred
Date: 2026-11-25 · Status: Accepted (Owner: Dovecot + Mailpit; agent: S3 deferral)

Context: TASK-002 needs a disposable IMAP/SMTP server for local work and CI. The sync engine depends on
IDLE, CONDSTORE/QRESYNC, MOVE and SPECIAL-USE, so a test-only server without them would hide real behaviour.
The task index also named MinIO as the S3 stand-in, but MinIO no longer publishes community Docker images
(`minio/minio` pull fails as of 2026-11-25).
Decision:
- IMAP and SMTP submission: official `dovecot/dovecot` image (2.4.x), configured from the repo, seeded with
  synthetic fixture mail over IMAP APPEND.
- Outgoing mail: Dovecot submission relays to Mailpit (`axllent/mailpit`), which captures every message and
  exposes an API for tests. Nothing can reach a real recipient.
- S3-compatible storage is not part of TASK-002. The first task that stores blobs (attachments, TASK-010/016)
  picks the local stand-in (candidates: Garage, RustFS, SeaweedFS) by ADR; production stays Hetzner Object
  Storage (ADR-003).
Consequences: Tests meet a real IMAP implementation close to the production server. Two extra images in CI.
TASK-002 scope changes from "Postgres, Redis, MinIO, IMAP/SMTP" to "Postgres, Redis, IMAP, SMTP capture".

## ADR-017 — Dev deployment: GHCR images, SSH deploy from CI, Compose on one Hetzner VPS
Date: 2026-11-25 · Status: Accepted (agent, within ADR-003; Owner may override before TASK-003b)

Context: TASK-003 needs a way to get the three app images onto the dev server and prove them. ADR-003 fixes Docker,
Nginx and Hetzner but not the registry or deploy mechanism. The agent may not touch servers or secrets.
Decision:
- Images: one multi-stage `Dockerfile`, targets `web`, `api`, `worker`; pushed to GitHub Container Registry
  (`ghcr.io/davidtacer-com/dt-mail-<app>`) with the job's `GITHUB_TOKEN`, tagged with the commit SHA (and a moving
  `dev` tag for humans; deploys always use the SHA). No extra account or registry secret.
- Deploy: GitHub Actions job in environment `dev` connects over SSH (pinned host key, dedicated `deploy` user, key in
  the environment's secrets) and runs a script that pulls by SHA and runs `docker compose up -d --wait`. The registry
  login on the server uses the job's short-lived `GITHUB_TOKEN` and is removed after the pull.
- Dev host: one Hetzner VPS with Docker Compose (web, api, worker, Postgres, Redis); host Nginx with certbot in
  front; only 22/80/443 open; Postgres and Redis not published.
- Health contract: `GET /healthz` (web, worker) and `GET /api/v1/health` (API) return `status`, `service`, `sha`,
  `startedAt`; the smoke check compares `sha` with the deployed commit. The web `/healthz` route handler is the one
  allowed route handler in `apps/web`: it is operational, not feature logic, so ADR-013 is not weakened.
- Rollback: re-run the deploy workflow with a previous SHA (`workflow_dispatch`); images are never rebuilt for it.
- Push to `dev` builds and deploys only; tests run once on the PR (DEVELOPMENT-RULES §16.2).
Consequences: No third-party deploy service or long-lived registry token. Deploys need the server reachable over
SSH from GitHub runners. A squash merge changes the SHA, so the merge build is a second build of the same tree
(served mostly from the layer cache); promotion to prod later re-tags the dev digest instead of rebuilding.

## ADR-018 — Dev runs on the shared Rendera server behind its Caddy
Date: 2026-11-25 · Status: Accepted (Owner provided the server and its rules; agent: layout) · Supersedes: ADR-017
"Dev host" bullet and the SSH-user part of the "Deploy" bullet; ADR-003 "Nginx" for dev

Context: The Owner gave a shared server (`178.105.246.70`, `rendera-crm`) that already runs Rendera's production
CRM, a legacy Twenty CRM and a push server, with Caddy as the system reverse proxy. Its rules (`docs/SERVER.md` §A)
forbid firewall, package, SSH-config and Docker-daemon changes and any change to other apps' resources.
Decision:
- dev runs in its own compose project `dt-mail-dev` in `/opt/dt-mail-dev`, with its own Postgres and Redis, memory
  limits on every service, host ports on `127.0.0.1` only (proposed web 3200, api 3201).
- TLS and routing: one block appended to the existing Caddyfile (`/api/*` → api, rest → web). No Nginx or certbot
  on this server; the Nginx in ADR-003 remains the default for a server we own.
- Deploy: GitHub Actions connects as `root` with a dt-mail-only key restricted by a forced command
  (`/opt/dt-mail-dev/deploy-hook`, `no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding`). The hook
  accepts only a 40-hex SHA (from `SSH_ORIGINAL_COMMAND`) and a registry token on stdin; it cannot run anything else.
  scp is impossible with that key, so the hook takes `compose.yml` out of the api image of the same SHA
  (`/app/deploy/compose.yml`): a rollback brings back the matching compose file.
- No `deploy` user, no `bootstrap.sh`, no firewall or package changes. Every server step is a copy-paste block in
  `docs/SERVER.md` that the Owner runs after an explicit "ok"; every change ends with the Rendera check (§A.7).
- Where prod runs is not decided by this ADR.
Consequences: No server cost for dev. A dt-mail bug is contained by memory limits and its own project namespace, but
shares CPU and disk with a production system, so heavy load tests (TASK-025) do not run on this host. The deploy key
is a root key with a forced command; its safety rests on the hook validating its input.

## ADR-019 — No deployed dev; merge to `main` deploys prod at `dtmail.davidtacer.com`
Date: 2026-11-25 · Status: Accepted (Owner) · Supersedes: ADR-015 "dev is the integration and acceptance
environment"; ADR-017 and ADR-018 where they say dev (now prod, same mechanism)

Context: The Owner: "nič dev domene, ko se merga na main gre kar na prod domeno … dev poganjamo lokalno", and the
domain `dtmail.davidtacer.com` (not a `mail.` host name, which mail servers usually use).
Decision:
- Environments: `local` and `prod`. Branch `dev` stays the integration branch (PRs, CI) but is not deployed.
  Acceptance testing runs locally (`pnpm env:up` + the production compose file run with locally built images).
- A merge to `main` (done by the Owner, as the promotion step) builds the images, pushes them to GHCR and deploys
  them to the shared Rendera server (`/opt/dt-mail`, compose project `dt-mail`), behind Caddy at
  `https://dtmail.davidtacer.com`. The GitHub environment is `prod`, deployment branch `main` only.
- A push to `dev` starts no workflow; PRs to `dev` and to `main` run the full CI once.
- Because prod is the only server, the release checks ADR-015 placed before prod still apply on the `dev → main`
  PR, and backups exist from the first prod deploy.
Consequences: No server cost or upkeep for dev. Nothing is exercised on a real server before prod, so the local
production-compose run and the smoke check are mandatory for every release. Images are built on the merge to
`main` (not re-tagged from a dev build).

## ADR-020 — Database layer: Kysely + pg; migrations run as a compose one-shot service
Date: 2026-11-27 · Status: Accepted (Owner: library choice; agent: how migrations run)

Context: TASK-004 needs migration tooling and a typed query layer for `packages/db` ("SQL migrations + typed query
layer", architecture §2). ADR-003 fixes PostgreSQL but no library. Options shown to the Owner: Kysely + `pg`,
Drizzle ORM + drizzle-kit (no down migrations), node-pg-migrate + raw `pg` (no typed queries). The deploy hook is
installed by hand on the shared server, so a change to it costs an Owner server step.
Decision:
- `kysely` (typed SQL query builder and its `Migrator`) with the `pg` driver. No ORM, no code generator; table types
  are written by hand and checked against `information_schema` by an integration test.
- Migrations are TypeScript files with `up` and `down`, registered by a static import map. Kysely runs pending
  migrations in one transaction and holds a lock against concurrent runs.
- Connection settings are the standard libpq variables (`PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`);
  no connection URL.
- Prod: compose service `migrate` from the api image of the deployed SHA runs `latest`; `api` and `worker` depend on
  it with `service_completed_successfully`. The deploy hook stays unchanged. `down` is for local and CI only and
  refuses under `NODE_ENV=production`; a bad migration on prod is fixed forward.
Consequences: Two runtime dependencies. Schema and types are kept in step by a test, not by generation. A failed
migration stops `up` before the app containers are replaced. Migrations must stay backward compatible with the
previous release, because a rollback runs old code on the new schema.

## ADR-021 — The deploy hook runs migrations before `up`
Date: 2026-11-27 · Status: Accepted (agent, from a measured failure) · Supersedes: ADR-020 "The deploy hook stays
unchanged"

Context: ADR-020 relied on `depends_on: migrate: service_completed_successfully` inside `docker compose up` to keep
the running version serving when a migration fails. The local prod-compose run of TASK-004 showed otherwise: `up`
stopped and replaced api, web and worker first; with the failed `migrate` they stayed "Created" and nothing served.
Decision:
- `infra/prod/deploy-hook` runs `docker compose run --rm --no-deps -T migrate` after pulling and before `up`, when the compose
  file of the deployed SHA has a `migrate` service. A failure writes `FAILED_SHA` and exits before anything is
  replaced. Compose files without the service (rollback to a SHA before TASK-004) skip the step.
- The `migrate` service and the `depends_on` conditions stay in `compose.yml` as a second guard: inside `up` the
  second run prints `nothing to do`.
- The Owner installs the new hook once (`docs/SERVER.md` §B.4.2 again). Until then the old hook still deploys
  TASK-004 correctly when the migration succeeds; only a failing migration would cause an outage.
Consequences: One Owner server step per hook change. Every deploy starts the api image one extra time (a few
seconds).

## ADR-022 — API contract tooling and conventions
Date: 2026-11-27 · Status: Accepted (Owner: libraries; agent: conventions)

Context: ADR-013 requires an OpenAPI document generated from the NestJS code, a typed client generated from it, one
error format, cursor pagination and `Idempotency-Key` on mutations, but names no libraries. The client must run in the
browser now and in desktop and Expo apps later.
Decision:
- `@nestjs/swagger` builds the document from controllers and DTOs; `class-validator` + `class-transformer` validate
  input through a global `ValidationPipe` that rejects unknown properties.
- `openapi-typescript` (dev) generates the client types; `openapi-fetch` is the only runtime dependency of
  `packages/api-client`. `openapi.json` and the generated types are committed; CI regenerates them and fails on a
  difference.
- The document is generated with the app in Nest preview mode (no providers, no database, no network).
- Errors: `{ error: { code, message, requestId, details? } }` from one global filter; clients branch on `code` only;
  5xx bodies never carry the real error.
- Pagination: keyset only, opaque base64url cursor carrying a position; the cursor is not a security boundary,
  every query filters by tenant and user.
- Idempotency: keys scoped to tenant + principal, 24 h, request hash over method, route template and canonical body;
  replays return the stored response with `Idempotent-Replayed: true`; 5xx outcomes are not stored.
Consequences: Five dependencies. DTO classes carry decorators (Nest style) and are the single source of the contract.
Generated files make some PR diffs larger.

## ADR-023 — Parallel streams to the beta; spec in the feature PR; PRs up to ~1500 lines
Date: 2026-11-27 · Status: Accepted (Owner: streams, spec in PR, size, beta scope; agent: coordination rules) ·
Supersedes: DEVELOPMENT-RULES §4 step 1 "spec first" as a separate PR, §5 / §13 PR size ~800

Context: The Owner wants a first usable version sooner ("predolgo traja, niti bete še ni … daj več agentov hkrati").
Beta scope (Owner): sign-in with the mailbox password, folder and mail sync, thread list, reading, compose and send.
No search, AI or Web Push in the beta.
Decision:
- Three cloud sessions work in parallel, each a lead agent for one stream, in mode B (HANDOFF):
  - **A — API and accounts:** TASK-004b-2 → 005 → 006 → 007, then 019 (send pipeline).
  - **B — sync engine (worker):** 008 → 009 → 010 → 011 → 012 → 013.
  - **C — web:** 014 → 015 → 016 → 018 (UI against the API contract, fake client until the endpoints exist).
  The coordinating session reviews each PR in a fresh context, merges green PRs to `dev`, keeps HANDOFF and the task
  index, and opens the release PR `dev → main` for the Owner.
- The task spec goes into the same PR as the code (`docs/tasks/TASK-XXX-name.md` + feedback). PRs may be up to ~1500
  changed lines (tests count; lockfile and generated files do not).
- Shared-file rules: streams do not edit `docs/HANDOFF.md` or `docs/tasks/README.md` (the coordinator does). A new
  migration or ADR takes the next free number on `origin/dev` **right before merge**; a stream renames its file if
  another stream merged first, and resets its local database (`pnpm env:reset`). `apps/api/src/app.module.ts`,
  `package.json` and the lockfile are merged from `dev`, never overwritten. Every PR is a new branch from the latest
  `origin/dev`.
- Cross-stream contracts: API shapes live in DTOs + the generated client (stream A owns endpoints; C uses the
  generated types and asks A for missing ones through the coordinator); tables of mail data are owned by B, account
  tables by A.
Consequences: Faster to the beta; more merge conflicts in shared files and more review load on the coordinator. A
stream that is blocked on another reports it to the coordinator instead of building a workaround.

## ADR-024 — Vault key file, sealed-value format and rotation by re-wrapping
Date: 2026-11-27 · Status: Accepted (agent, within ADR-007) · Refines: ADR-007

Context: ADR-007 fixes AES-256-GCM data keys wrapped by a versioned master key supplied at runtime, and asks for a
rotation runbook before production. TASK-005 has to fix how keys reach the processes, what a row holds and how
rotation works, without a new dependency or a secret manager on the shared server.
Decision:
- Master keys come from a file named by `DT_VAULT_KEYS_FILE`: one `v<version>:<base64 of 32 bytes>` per line, the
  highest version wraps new data keys. On prod the file is mounted read-only into api and worker (from TASK-007, with
  the Owner's server step); it is never in the database, the repository, an image or an env var value.
- A committed, public development key (`infra/local/vault/vault-keys`) serves local and CI; `NODE_ENV=production`
  refuses it by SHA-256 fingerprint.
- Row = `key_version`, `wrapped_dek` (nonce ‖ sealed DEK ‖ tag), `nonce`, `ciphertext` (sealed secret ‖ tag). The
  secret's AAD binds it to credential id, tenant and purpose; the DEK's AAD adds the key version. Swapped or
  relabelled rows fail to open.
- Rotation re-wraps only the data keys (`dt-vault rotate`), one row per short transaction with `for update`; secret
  ciphertexts are untouched. An old key line is removed only after `dt-vault status` shows no row at its version.
- Library: `node:crypto` only (no new dependency); package `@dt-mail/vault`.
Consequences: One file to protect and back up off-server (losing every key version loses every stored password —
users would sign in again). Rotation is cheap and online. A compromised master key needs rotation plus replacing the
secrets themselves (users re-enter passwords), because re-wrapping keeps the old data keys.


## ADR-025 — Server-side HTML sanitising with sanitize-html; bodies in Postgres for the beta
Date: 2026-11-27 · Status: Accepted (Owner: library, "sanitize-html"; agent: rules and storage) · Refines: ADR-003,
ADR-011, ADR-016

Context: TASK-010 stores message bodies. HTML mail must be cleaned before any client sees it (scripts, event handlers,
forms, frames, tracking images). No sanitiser is in the fixed stack (ADR-003). Options shown to the Owner:
sanitize-html, DOMPurify + jsdom, js-xss. ADR-016 deferred the local S3 stand-in to the first task that stores blobs
(production object storage is Hetzner, ADR-003).
Decision:
- `sanitize-html` (allow-list) in the worker, at fetch time; only the sanitised HTML is stored. Remote images keep their
  URL in `data-dt-src` instead of `src`; `cid:` and small `data:image` stay; links get `rel="noopener noreferrer
  nofollow"` and `target="_blank"`, and only absolute `http`/`https`/`mailto`/`tel` URLs or `#` anchors are kept (a
  relative URL would resolve against the app inside the iframe); `<style>` blocks are dropped (inline styles are kept
  for a safe property list, never with `url()`). The client still renders in a sandboxed iframe (TASK-016): two layers.
- Bodies (text and sanitised HTML) live in Postgres (`message_bodies`) for the beta. Bodies are not blobs in the sense
  of ADR-016, so the local S3 stand-in decision moves to the task that caches attachment contents (TASK-016). Text parts
  are capped at 1 MB encoded each and 2 MB encoded per message (`truncated`). Attachments are metadata only
  (`attachments`, part id for on-demand IMAP fetch, `storage_key` null).
- Only text parts are downloaded (chosen from BODYSTRUCTURE), never attachment parts (ADR-011).
Consequences: One dependency (plus htmlparser2/postcss transitively). Email layouts relying on `<style>` blocks render
plainer. Postgres grows with mail volume; moving bodies to object storage later is a migration of `message_bodies`.

## ADR-026 — Visual identity "A · Papir" and self-hosted fonts
Date: 2026-11-27 · Status: Accepted (Owner: direction, logo, fonts) · Refines: ADR-009

Context: DT Mail had no visual identity (ADR-009). davidtacer.com could not be read from the cloud session; the Owner
then asked for an identity of our own, "lepo berljivo, očem prijazno", keeping his DT block logo with "mail" added.
Three directions were built as style tiles and reviewed twice by an independent reviewer (`docs/design/BRIEF.md`).
Decision:
- Direction **A · Papir** (`docs/design/DESIGN.md`): warm paper surfaces, Literata for reading, Source Sans 3 for the
  UI, ink for actions and links, the DT green `#8EF503` only as the unread block and in the logo. Light and dark themes.
- The DT mark stays as supplied; "mail" is built from the same blocks; on light surfaces the mark is drawn in ink.
- Fonts are self-hosted from Fontsource npm packages (`@fontsource/literata`, `@fontsource/source-sans-3`, OFL): no
  request to Google Fonts, works with a strict CSP and in the offline shell later.
- Tenant themes override colour tokens only with validated `#rrggbb` values; only `brand` applies to the dark theme.
- E2E with `@playwright/test`, pinned to the Playwright version preinstalled in cloud sessions.
Consequences: Two font packages (≈ 0.3 MB of woff2 per weight across subsets, the browser loads only the subsets it
needs). The logo is a reconstruction from a raster until the Owner supplies the vector. A tenant cannot fully restyle
dark mode yet.

## ADR-027 — Thread views by folder membership
Date: 2026-11-27 · Status: Accepted (agent, within ADR-002 and ADR-013; endpoint shapes agreed with stream C)

Context: TASK-031 serves the thread list over IMAP folders. A thread can span folders (a reply in Sent, an older message
in Trash), IMAP has no "starred" or "drafts" view, and the shapes from stream C leave open which threads a view holds
and what the summary counts.
Decision:
- A thread is in a view when one of its messages has a location there: inbox, sent, archive, trash, junk = the
  mailbox's folder with that role (none → empty view), `folder` = the given folder. starred = a location with
  `\Flagged` outside Trash and Junk; drafts = a location in Drafts, or with `\Draft` outside Trash and Junk. Missing
  folders (`missing_since`) never count. Unified = the same over all the user's mailboxes.
- The summary describes the whole thread in every view (counts, unread, flagged, snippet of the latest message),
  subject = the first message's subject, participants = senders in order of first appearance, deduplicated by address
  (any case), the first four; `isSelf` = one of the user's mailbox addresses.
- Order and cursor: `last_message_at` desc, `id` desc (index of the same columns); a unified list merges one keyset
  query per mailbox.
- A pending body requested by a client sets `messages.body_requested_at`; the worker's body run takes requested
  messages of any age first. No queue until TASK-012.
Consequences: Gmail-like behaviour for the beta without labels; a thread with one message in Trash shows in Trash and
in Inbox. Sparse views (Trash, Junk) scan the thread index until a page is full; fine for the beta, a per-folder thread
table is the option if it is slow.

## ADR-028 — Message HTML in a sandboxed srcdoc iframe with allow-same-origin and a CSP
Date: 2026-11-27 · Status: Accepted (agent; coordinator agreed 2026-11-27) · Refines: ADR-025 · Supersedes: docs/02-ARCHITECTURE.md §7.3 "no `allow-same-origin`"

Context: TASK-016 renders the server-sanitised HTML (ADR-025) in the browser. The client is the second layer: it must
hold even if the sanitiser lets something through. The frame must also grow to its content (no inner scrollbars), which
the parent can only measure when the frame shares its origin.
Decision: three layers:
1. Server: sanitise-html allow-list at fetch time (ADR-025).
2. Sandbox: no `allow-scripts`, so nothing in the frame executes (including event handlers), even with
   `allow-same-origin`; no forms, no top navigation.
3. CSP inside the frame: images only from our image proxy and attachment URLs (or `data:`), fonts from our origin,
   nothing else loads or connects.
Plus, in the browser before the document is built (`normalizeLinks`, an inert DOMParser pass): every link gets
`target="_blank"` and `rel="noopener noreferrer nofollow"`, `referrerpolicy` and `ping` are removed. Without it a link's
own `target="_self"` would load a third-party page inside the frame (outside our CSP) and its own `referrerpolicy`
would send the app URL (both found in review and covered by `mail-security.spec.ts`).
Details:
- The HTML goes into an iframe `srcdoc` with `sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"`:
  no `allow-scripts` (nothing in the frame runs, so same-origin access cannot be used from inside), no `allow-forms`, no
  top navigation. `allow-same-origin` lets the parent read the document height; popups let links open in a new tab.
- The CSP meta: `default-src 'none'; img-src <origin>/api/v1/img/ <origin>/api/v1/attachments/ data:; font-src <origin>;
  style-src 'unsafe-inline'; media-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'`, plus
  `x-dns-prefetch-control: off`, `<base target="_blank">` and `referrer: no-referrer`. Remote images therefore load
  only through the signed same-origin proxy (`images=shown`).
- ~~Mail is shown on a light page in both themes~~ (superseded by ADR-034: app theme for mail without colours, light paper for mail with its own); text-only mail uses our reading type.
- E2E (`mail-security.spec.ts`) feeds hostile HTML through the mock and asserts nothing runs, loads from elsewhere,
  submits or navigates; removing the CSP or adding `allow-scripts` makes it fail.
Consequences: Our web fonts are not available inside the frame (HTML mail without its own fonts shows Georgia). A future
need for scripts in mail (none planned) would require a separate origin instead.

**Amendment (TASK-050, 2026-12-04): the user's own copy shows its remote images.** The remote-image block exists so a
third party cannot learn that, when and where a message was read. A message the user wrote is their own content, so it
loads its remote images without asking (a signature logo shows). "Own" is decided by location, never by header: the From
address is whatever the sender wrote, so a received message that forges one of the user's addresses must stay blocked
(found in review). The API sets `ownCopy` on the message meta when the message has a location in a folder of its mailbox whose
`special_use` is `sent` or `drafts`; a delivery lands in the Inbox, so a forged From cannot reach it. `isSelf` (the From
address matches one of the caller's addresses) stays what it was: a display flag (participants, reply all), not a trust flag.
The client asks `GET /messages/:id/body?images=shown` at once for `ownCopy` messages (the existing per-message choice; same
proxy, CSP and layers of this ADR; no new setting). Everything else keeps today's block and "Prikaži slike", in the same
conversation too.

## ADR-029 — Mailbox ownership by a Postgres lease, not a Redis lock
Date: 2026-11-27 · Status: Accepted (agent) · Refines: architecture §4.1 ("Redis lock with heartbeat")

Context: TASK-012-2 makes one worker own a mailbox at a time (sync loop, IDLE connection, mail jobs). Architecture §4.1
names a Redis lock; the worker has no Redis client yet (a new dependency), while stream A's `mail_jobs` already
coordinate workers through Postgres, and every sync writer already relies on Postgres locks.
Decision:
- Table `mailbox_leases` (`mailbox_id` PK, `owner` = random id per worker process, `expires_at`). A worker renews its
  leases every 20 s for 60 s and takes unowned or expired leases of active mailboxes (one upsert; the row lock lets one
  racer win). Stop releases them; a crashed worker's mailboxes are taken over after the expiry.
- In the owning process, sync and mail jobs of one mailbox run one at a time (`withMailbox`); the job runner claims
  jobs only of owned mailboxes.
- Writers stay idempotent and take the database locks of `sync-engine.md`: a stalled process that misses a renewal
  and resumes does double work for a moment, never damage.
Consequences: No Redis dependency for ownership; one small table and a few statements per worker every 20 s. Takeover
takes up to 60 s. Redis stays for pub/sub (TASK-017).

## ADR-030 — Composer body editor: TipTap (ProseMirror)
Date: 2026-11-27 · Status: Accepted (Owner approved the dependency 2026-11-27) · Relates: ADR-025, ADR-013

Context: TASK-018's composer needs rich text (bold, italic, underline, lists, quotes, links) that survives paste from
Word and the web, Slovenian input, undo and keyboard use, and produces clean HTML for the draft. The browser's own
`contenteditable` + `execCommand` is deprecated and differs between browsers.
Decision: TipTap 3 (`@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/core`, MIT, exact versions ≥ 2
weeks old) in `apps/web` only. Schema limited to mail formatting: paragraphs, hard breaks, bold, italic, underline,
bullet and ordered lists, blockquote, links (http, https, mailto; `isAllowedUri` via `safeLink`, no click-through while
editing). No headings, code, rules, images or tables; no paid TipTap extensions or cloud. The HTML it produces is
only a proposal: the api sanitises it again before storing (ADR-025).
Details: TipTap's `autofocus` and `focus()` command are not used: on Android they focus the DOM before dispatching a
transaction built earlier, which fails ("Applying a mismatched transaction"); the editor focuses with a selection
command followed by `view.focus()`.
Consequences: About 100 kB more JavaScript, loaded with the mail shell. Quoted HTML mail loses what the schema does not
know (tables, images, colours) when replying or forwarding; a richer quote (kept as HTML outside the editor) can follow
with TASK-019. Native clients need their own editor producing the same subset.

## ADR-031 — User actions: local first, IMAP write-back by mail jobs, pending changes protected from the sync, undo snapshots
Date: 2026-11-27 · Status: Accepted (agent; undo shape agreed with stream C through the coordinator) · Refines:
architecture §4.4

Context: TASK-013 lets users mark read/unread, star and (TASK-013-2) move threads. The UI must show the change at once
(Gmail-like), IMAP stays the source of truth (ADR-002), the sync must not undo a change the worker has not written yet,
a refused change must not stay in the cache, and stream C needs an exact undo from any view.
Decision:
- `POST /threads/actions` and `POST /messages/actions` change the cache in one transaction (locations, derived message
  flags, thread aggregates, change records — the same helpers as the sync, moved to `@dt-mail/db`), record each changed
  flag in `pending_flag_ops` (wanted value + the server's previous one) and queue one `writeback.flags` mail job per
  mailbox (stream A's `mail_jobs`, debounced). The response shows the new state.
- The worker's job writes every pending flag of the mailbox (`UID STORE ±FLAGS`, grouped) under the mailbox lock and
  removes a pending row only if it did not change meanwhile. While a row exists, the sync (incremental flag updates and
  envelope upserts) keeps the local value of that flag.
- Revert: when the job is given up (last attempt, lease expired at the last attempt), every pending change of the
  mailbox goes back to its previous value and the folders do one full flag diff on their next pass
  (`folders.full_diff_requested_at`, cleared only by a pass that read that request). Changes in a folder that cannot
  be written (missing, not selectable, another UIDVALIDITY) are reverted the same way at once, for that folder only.
- A job that would be queued again while a queued twin (same dedupe key) exists ends `done` / `superseded`.
- Undo: the response carries `undo: { token, expiresAt }` — an `undo_snapshots` row (10 minutes, single use, the
  caller's only) with the previous value and the folder's UIDVALIDITY of every flag the action changed; `restore`
  applies it as a new local change, skipping folders that are not the caller's or were reset.
- Gmail rules for threads: mark unread and star act on the latest message, mark read and unstar on all.
Consequences: Two small tables. The user is not yet notified when a write-back is reverted (the change records update
the UI; a message is a follow-up). Changes made while a job is running stay pending for the next job; a revert also
undoes changes queued after the failed job's last attempt started (rare; the user sees the server's state). A twin job
starts with fresh attempts, so a server that keeps refusing is retried for as long as the user keeps acting (accepted:
each run is one STORE per flag and value and folder).

## ADR-032 — The undo-send window is fixed; the composer's countdown does not pause
Date: 2026-11-27 · Status: Accepted (agent; default delay agreed with the coordinator) · Relates: TASK-018b, TASK-019

Context: TASK-018b shows "Razveljavi" for 10 s after "Pošlji". Toasts in the web app pause while hovered or focused
(WCAG 2.2.1), and the design review asked the same of the send countdown. The window is the api's `sendAt`: the
worker starts the send then, whatever the browser shows; a paused toast would offer an undo the server then refuses.
Decision:
- The send countdown ends at a fixed time: 750 ms before the window, counted from the arrival of the send answer (the
  server's `Date` header can only shorten it). Hover or focus do not extend it; the seconds are shown, and the duration
  is read out once ("Razveljavite lahko še 9 sekund.").
- The delay is the user's to lengthen, not the toast's: `UNDO_SECONDS` (10 s, api range 0–30) becomes a user setting
  later (WCAG 2.2.1 "adjust"). Sending stays reversible after the window only as a new message.
Consequences: Screen-reader and keyboard users get the duration up front and a `z` shortcut; someone who needs more
time needs the setting, which is not built yet.

## ADR-033 — Moves: local placeholder location, UID MOVE or COPY + UID EXPUNGE, cancel and revert
Date: 2026-11-27 · Status: Accepted (agent; within ADR-002 and ADR-031) · Refines: architecture §4.4

Context: TASK-013-2 moves threads (archive, trash, spam, move). The view must change at once, but the message's UID in
the target is known only after the server has moved it (COPYUID), the sync must neither undo the local move nor read
the message twice, a retry must never duplicate or lose mail, and the user can move again or undo before the
write-back ran.
Decision:
- The location row moves: (target folder, placeholder UID ≥ 2³²). It keeps its flags and its pending flag changes
  (`on update cascade`). `pending_moves` holds the source (folder, UID, UIDVALIDITY). Every sync query is bounded by
  the server's UIDNEXT, so placeholders are invisible to it without new conditions; IMAP readers skip them.
- A move of a placeholder changes the pending move's target; back to the source, the worker cancels it (no command)
  and the location gets its old UID. Undo of a move = a move back from where the action put the message.
- Worker job `writeback.moves`: `UID MOVE` and the UID from COPYUID; without MOVE `UID COPY` → the placeholder becomes
  the copy → `\Deleted` + `UID EXPUNGE` (UIDPLUS required; without MOVE and UIDPLUS a move is refused for good). No
  COPYUID: the placeholder goes and the sync reads the message as new mail of the target. A retry first finds messages
  already in their target by Message-ID (a lost answer) and does not move or copy them again.
- Revert (given up, or a source/target that cannot be used): the location returns to its source UID when that is
  still valid, else the placeholder goes; both folders do a full diff. Folder purges and resets restore moves first.
- Which locations an action takes, by folder role: see `api.md` §Thread and message actions (Gmail-like: Sent and
  Drafts stay, except Sent for trash).
Consequences: One table and one sequence; no change to the sync's queries. The retry search by Message-ID takes the
newest target UID not stored locally: a copy of the same message someone else put there at the same time would be
taken for ours (the source removal then leaves one copy, not two). Messages without a Message-ID are not searched. A message whose move had no COPYUID is
deleted and re-created by the sync (new id) when it had no other location — rare, servers with UIDPLUS send COPYUID.
Without COPYUID a move changed during the command is lost (the message stays in the first target). A message already
in the target folder gets a second copy there on the server (as any IMAP client would). Attachments of a message whose
move is not on the server yet answer 404 for those seconds.

## ADR-034 — Message bodies render as part of the message: content height, app theme for uncoloured mail, paper for coloured mail
Date: 2026-11-28 · Status: Accepted (agent; Owner feedback after first real use) · Refines: ADR-028

Context: After the first real use (dark theme, desktop) the Owner said the HTML body "looks like an embedded iframe
widget, not like a mail UI": a light bordered card with its own inner scrollbar. Cause of the scrollbar: the frame was
at most 560 px wide, so a usual 600 px newsletter table overflowed sideways, and the horizontal scrollbar then forced a
vertical one. ADR-028's rule "mail is shown on a light page in both themes" also put plain mail on a light card in dark
mode.
Decision (sandbox, CSP and link handling of ADR-028 unchanged):
- The frame has no border, radius or shadow and sits in the message's 560 px column. Its content is in one wrapper
  (`#dt-mail`; mail cannot style it: the sanitiser keeps no `<style>`, `class` or `id`, ADR-025). The parent sizes the
  frame to the wrapper (ResizeObserver on it plus a capturing image `load` listener), so it grows and shrinks with
  content, images and width; a mail's own fixed `height` or negative margins cannot cut text off (the wrapper is grown
  to its scroll height). The thread pane is the only scroller. Above 20 000 px the frame is capped and only then
  scrolls inside.
- Mail that sets no colours (no `bgcolor`/`color` attribute, no inline `color`/`background` style; read from the parsed
  elements) renders in the app's live `surface` and `ink` (dark in dark mode), in Literata 17 px / 1.65 at most 31 em,
  like plain-text mail. Our self-hosted Literata `@font-face` rules are copied into the frame with absolute same-origin
  URLs (the CSP already allows fonts from our origin). In dark mode images get a light backing, so a transparent dark
  logo stays visible.
- Mail that sets any colour keeps all of them on light paper (`surface`/`ink` of the light theme, 14.8:1) in the same
  column, with no extra band. A fixed layout wider than the column (newsletters: 600 px tables) is scaled to fit with
  CSS `zoom`, not below 50 %; below that it scrolls sideways. ~~Mail colours are never inverted or rewritten.~~
  (Superseded by ADR-036 for the dark theme: colours are adapted there, light paper stays for the light theme and for
  "original colours".)
- Every outermost table that does not float is wrapped in its own sideways scroller (`prepareMailHtml`) with an edge
  shadow and a thin scrollbar as the cue; the page and the pane never scroll sideways.
- Only plain hex colours from the parent reach the frame's CSS; font rules only with same-origin URLs and no `<`.
Consequences: Mixed mail (a sender colours one word) shows on paper in dark mode, the safe side: dark text never lands
on a dark surface. Newsletters on phones read smaller (scaled, as in mail apps; pinch-zoom works). A theme switch
rebuilds the frame (rare). Viewport and container units (`vh`, `dvh`, `vmax`, `cqh` …) would grow with the frame up
to the cap, so the sanitiser drops declarations that use them (fix/mail-html-viewport-units); bodies stored before keep
them until they are fetched again. Supersedes ADR-028's "mail is shown on a light page in both themes".

## ADR-035 — Further mailboxes: manual servers per mailbox, hosted addresses unique per tenant, pinned connections, 5 s lease tick
Date: 2026-11-28 · Status: Accepted (agent, within ADR-004/005/012) · Refines: ADR-029 (tick interval)

Context: TASK-007b lets a signed-in user attach further mailboxes, on preconfigured servers or, for other domains, with
settings the user types (ADR-005). `mailboxes.address` was unique per tenant, so manual settings would let anyone
"own" another person's address (their own IMAP server accepts any password) and block the real owner's sign-in or add.
A user-typed host is an SSRF vector for the api and for the worker, which connects to it for as long as the mailbox
exists. The worker took new mailboxes on its 20 s lease tick.
Decision:
- Manual settings are a `mail_servers` row of `kind = 'manual'` for one mailbox; it never matches a domain or MX host.
  An address with a preconfigured profile can only be added through that profile.
- Addresses on preconfigured servers stay unique per tenant (sign-in identities); addresses on manual servers are
  unique per user only (`mailboxes.manual`). Sign-in ignores manual mailboxes. Another account's hosted address
  answers like a wrong password, after the same IMAP and SMTP checks.
- Manual servers: ports IMAP 993/143, SMTP 465/587/25, TLS required, every resolved address public. The api and the
  worker check on every connection and connect to the checked address with the host name as TLS server name
  (`pinProfile`), so DNS rebinding cannot redirect a connection. Names are stored, never addresses.
- Adding a mailbox shares sign-in's failure counters per address and per IP and adds 10 per user per 15 minutes.
- The worker's lease tick is 5 s (renewal + acquisition, two short statements), so a new or resumed mailbox starts
  syncing within seconds.
Consequences: The same address can exist in several accounts when it is on manual servers (each sees only its own
server's mail). A manual host that later resolves to a private address stops syncing without notice to the user
(sync backoff; a UI state for it is future work). Four times more lease statements per worker (negligible). Removing a
mailbox (and its manual server row) is TASK-023.

## ADR-036 — Dark theme adapts the colours of HTML mail (perceptual remap), with a per-message "original colours" toggle
Date: 2026-11-28 · Status: Accepted (agent; Owner feedback after TASK-016b) · Supersedes: ADR-034's "mail colours are
never inverted or rewritten" for the dark theme · Refines: ADR-028, ADR-034

Context: After TASK-016b the Owner, in the dark theme on desktop, still saw HTML mail with its own colours as a light
"paper" block that "looks like an iframe", and one sender's text flush against the block's left edge. He compared it
with Outlook for Mac in dark mode, where the same mail blends in: light grounds dark, dark text light, coloured links and
buttons keep their hue with readable contrast, images untouched, and a per-message sun icon shows the original colours.
The light theme already looked right.

Decision (sandbox, CSP and link handling of ADR-028 unchanged; no new dependency):
- Looks: mail without colours → app theme (ADR-034); mail with colours → light paper in the light theme, **adapted** in
  the dark theme, light paper again when the reader asks for the original colours.
- The adaptation runs in the parent on the frame's live document (`allow-same-origin`, no scripts in the frame):
  `adaptMailDocument` reads every element's computed `background-color`, `color` and border colours first (which also
  covers `bgcolor`, `<font color>`, inherited and named colours), works out new colours in document order and writes
  them as inline `!important` declarations (one style recalculation). The frame stays `visibility: hidden` from the
  moment its srcdoc changes until its document is prepared, so the light version never flashes; it is re-run for every
  new document (show images, theme switch, toggle). A walk that throws falls back to the original on paper.
- Model (`mail-colours.ts`, OKLab/OKLCH, about 250 lines, no library): backgrounds above lightness 0.5 turn dark —
  near-white greys (chroma < 0.015, lightness ≥ 0.85: the mail's page and card) become exactly the app's `surface`, so
  the mail merges with the reading pane; other neutral and pastel grounds are inverted and compressed just above the
  surface, keeping their tint (info boxes stay visible); strongly coloured fills (buttons, bands) and dark or
  transparent backgrounds stay as they are. Text below lightness 0.5 turns light (black and near-black land on the
  app's `ink`, dark greys a little below), light text stays, near-neutral text takes the ink's tint; then lightness
  moves with the hue kept until the text reaches 6:1 against the new background actually behind it, or WCAG AA (4.5:1,
  checked on the rounded RGB value) where 6:1 cannot be reached — away from the background first, else the other way,
  else white or black. Light grey borders become the app's `line`; a light grey outline around a box whose ground merged
  with what is behind it takes the ground's colour (the card frame disappears, nothing moves); dark borders turn light.
  Gamut mapping lowers chroma only.
- Images are never recoloured. An image with transparent pixels whose visible pixels are too close to the new ground
  (contrast < 3, read from a 64 px canvas copy; images are same-origin or `data:`) sits on a soft tile in the app's
  `ink` colour (6 px padding, 4 px radius). Background images cannot occur (the sanitiser keeps `background` only as a
  colour); an element with one would keep its ground and its text would be fixed against it.
- Padding: a wide block (≥ 50 % of the body) whose background is visibly different from what is behind it (contrast ≥
  1.02) and whose first text starts within 6 px of its edge gets 12/16 px inner padding; light paper inside the dark app
  counts as such a box, padded only when the mail's own boxes did not already move the text in (no second band).
  Adapted mail whose ground became the app's surface needs none and stays aligned with the header.
- Toggle: a sun/moon button in the message header, only in the dark theme and only for mail with its own colours,
  `aria-pressed`, label "Prikaži v izvirnih barvah" / "Show original colours". The choice is remembered per sender in
  localStorage `dt.mailColours` as a list of 32-bit FNV-1a hashes of the lower-cased address (not the address in plain
  text; someone with the device and a list of candidate addresses could still test them), at most 500, best effort
  (try/catch).
- Robustness: every srcdoc carries a generation number (`<html data-dt-gen>`); only the document of the current
  generation is prepared, whatever order React's effect and the srcdoc navigation run in. An adapted body that is not
  ready within 3 s falls back to the original on paper (never raw sender colours on the dark surface); after a failed
  adaptation the toggle is hidden.
Consequences: Dark mode reads like the rest of the app for most mail, with AA text everywhere we can compute. Limits:
colours inside images (text baked into a banner) are untouched; a designer's exact brand shades change in the dark (the
toggle shows them); `box-shadow`, `outline` and `text-decoration` colours are not remapped; the ground behind a text is taken from its
DOM ancestors, so text moved over another box by negative margins or fixed heights is checked against its own ancestors'
ground; a mail that relies on light
text over a light background image (not possible after sanitising today) would be fixed toward dark text. The walk costs
one computed-style read per element (a few ms for usual mail) per document.

## ADR-037 — Sign-in always works: one primary per address, any number of further attachments
Date: 2026-11-28 · Status: Accepted (Owner: "sign-in always works", relayed by the coordinator; agent: schema) ·
Supersedes: ADR-035 "addresses on preconfigured servers stay unique per tenant" and "another account's hosted address
answers like a wrong password"

Context: With ADR-035 the first account to attach a hosted address (anyone who knew its password) blocked its owner's
later sign-in for good (TASK-007b security review). The Owner decided that a user who signs in with an address and its
password must always get in, to their own account with that address as primary, and that another user who attached the
same address keeps it (both know the password).
Decision:
- Uniqueness per tenant only for primaries: `mailboxes.is_primary` (mirrors `users.primary_mailbox_id`, set when
  sign-in creates the account) with a partial unique index; one row per address per user stays. The same address can be
  one account's primary and several accounts' further mailbox, on preconfigured or manual servers.
- Sign-in looks only at the primary mailbox of the address; without one it creates the account, whatever further
  attachments exist. `POST /mailboxes` no longer looks at other accounts at all (no oracle, nothing to refuse).
- Each row is its own mailbox: own credential, lease, IMAP connection and cached data; nothing links rows across accounts.
Consequences: Two accounts on one IMAP login sync it twice (two leases, two connections, the cache twice); many
attachments of one login could reach a server's per-login connection limit (Dovecot default 10 per user and IP) and
slow the owner's own sync — a cap per server login is future work. Anyone who knows (or once knew) a mailbox's
password can attach it without the owner being told; after a password change that attachment only pauses and keeps
its cached copy. Telling the owner and purging paused attachments are open product questions (TASK-007c feedback). A
user who attached an address and later signs in with it gets a second, separate account (no account merge).
`is_primary` and `users.primary_mailbox_id` must change together; sign-in requires both.

## ADR-038 — Snippets: one shared builder, preheader first, a rules version per row and a rebuild in the worker
Date: 2026-11-29 · Status: Accepted (agent; Owner feedback on prod 2026-11-29 relayed by the coordinator) ·
Refines: ADR-025 (what is stored per message)

Context: The Owner saw raw HTML (a text/plain part that carried HTML), long tracking URLs, separator lines and the
sender's brand in list previews, where Outlook shows the human text or the hidden preheader. Snippets are stored on
`messages` and `threads` (TASK-010/011), so new rules alone would leave every existing row as it is.
Decision:
- `buildSnippet({ text, html, fromName })` in `@dt-mail/mail-html` is the only snippet builder: the hidden preheader at
  the top of the HTML first, else the visible HTML text (read with the sanitiser's parser), else the text/plain part,
  read as HTML when it looks like HTML. Quotes, signatures, URLs, URL-only parentheses, separator lines and a leading
  copy of the sender's name are dropped; ≤ 200 characters; never a tag. At fetch time it reads the received HTML (before
  sanitising), so every hiding style counts.
- `messages.snippet_version` (migration 0022, default 0) holds the rules version a snippet was built with
  (`SNIPPET_VERSION`, now 1). The worker's sync cycle rebuilds fetched rows below the current version from
  `message_bodies`, 200 per transaction, up to 10 batches per cycle, under the mailbox's thread lock. Progress lives in
  the rows, so the rebuild is resumable and needs no job table or BullMQ queue; a row whose snippet does not change gets
  only the new version (no change record). Logs carry counts, never snippet text.
- A later rules change bumps `SNIPPET_VERSION`; the index (`mailbox_id`, `snippet_version`) where fetched serves any
  version.
Consequences: Existing rows are rebuilt from the sanitised HTML, which keeps `display` but not `max-height`, `opacity`
or `visibility`: an old row whose preheader was hidden only by those gets the preheader followed by the first visible
text (still human text). Messages whose body was never fetched get the new rules when it is. The first cycle after the
release parses every stored body once per mailbox (database and CPU only, no IMAP).

## ADR-039 — HTML mail fidelity: hidden stays hidden, borders and image boxes stay, the mail's own font, our sans otherwise
Date: 2026-11-29 · Status: Accepted (agent with the design reviewer; Owner feedback on prod) · Refines: ADR-025, ADR-034
· Supersedes: ADR-036 "a light grey outline around a box whose ground merged … takes the ground's colour"; DESIGN.md
"Message body: Literata"

Context: On prod (2026-11-29, dark theme) the Owner compared a social-network notification in DT Mail and in Outlook.
DT Mail showed the hidden preheader as a narrow column with one letter per line, lost the cards' borders and the boxes
of blocked images, and set the body in our serif where Outlook used the mail's own system sans. Causes: the sanitiser
dropped `overflow`, `opacity`, `visibility`, `mso-hide` and `max-height`, so a preheader kept only `width: 0`, which
with `overflow-wrap: break-word` wraps letter by letter; it kept no border longhands or per-corner radii; any value over
200 characters was dropped, which removed the usual system font stack; `<body>` (with its font and background) was
discarded; blocked images were `display: none`; in the dark theme ADR-036 painted a card's light grey frame in the
card's ground on purpose; the frame's default font was Literata.
Decision:
- Hidden on purpose = `display: none`, `visibility: hidden|collapse`, `opacity: 0`, `mso-hide: all`, the `hidden`
  attribute, a zero `width`/`max-width`, a zero `height`/`max-height` with `overflow: hidden` or hidden text
  (`font-size: 0`, `line-height: 0`, transparent colour), or `font-size: 0` with hidden text (`isHiddenStyle`,
  `@dt-mail/mail-html/hidden`; the snippet builder of ADR-038 uses the same rule, so text in a `font-size: 0`
  column wrapper now counts as visible there too). The sanitiser reduces such an element's style to exactly `display: none` (its content stays,
  so the snippet builder still finds a preheader in stored HTML, ADR-038), deciding on the raw style before unsafe
  properties go; the web client removes it before rendering. `font-size: 0` alone stays (layouts set it on cells that hold inline-block columns). The web
  client applies the same rule to bodies stored before (what the old allow-list left: zero sizes, transparent text),
  and after layout any box narrower than about one character whose text stacks into a tall column is hidden (≤ 2 px)
  or given the width its words need.
- Shape: border side longhands (`border-top-color` …) and per-corner radii are kept. In the dark theme every border keeps
  its width and style and only its colour is remapped (light grey → `line`), card frames included.
- Blocked remote images: replaced in the client by a `<span>` placeholder with the image's inline style, its width and
  aspect ratio (from width/height attributes or inline pixel sizes), a 1 px outline (ink at 15 % over the ground, or the colour of the card border it lies on, so the two make
  one line) and the alt text in
  12 px muted sans: Outlook's look, without Chrome's broken-image icon. Trackers (≤ 2 px) and images with neither a size
  nor alt text take no room. Showing images still replaces the body (proxy, ADR-028).
- Font: the mail's own `font-family` is kept whenever it is a list of family names (≤ 600 characters, no `url()`;
  `@font-face` and remote fonts cannot survive: `<style>` is dropped and the frame's CSP loads fonts only from our
  origin). A stack without a generic family gets one (`serif` for known serifs, `monospace` for known monospaced fonts,
  else `sans-serif`), so it never falls back to the browser's default serif. `<body>` becomes a `<div>`, so its font
  and background apply. Plain-text mail and HTML without a font read in Source Sans 3, 17 px / 1.6 (then the system
  sans stack), not Literata: mail clients set mail in sans, and our sans keeps it calm next to the UI (design review).
  Literata stays for titles and subjects.
Consequences: Mail looks as its sender (and Outlook) shows it in more cases. A designed layout that hid desktop or mobile
alternates with classes in `<style>` was already shown in full and still is. Hidden text stays in the stored HTML only under
`display: none`, which also lets a snippet rebuild from stored bodies (ADR-038) recognise preheaders hidden by any
technique. Bodies stored before keep what the old sanitiser removed (long
font stacks, border longhands, `<body>` styles) until they are fetched again; their hidden remnants are removed in the
client. Plain-text mail changes face from serif to sans.

## ADR-040 — Stored bodies follow the sanitiser: a rules version per row, re-fetched over IMAP in throttled batches
Date: 2026-11-29 · Status: Accepted (agent; coordinator brief after TASK-016d, Owner judges the fix on mail he has) ·
Refines: ADR-025 (bodies stored sanitised), ADR-038 (snippet versions), ADR-039

Context: ADR-025 stores only the sanitised HTML. TASK-016d (ADR-039) changed the sanitiser (hidden preheaders, borders,
fonts, `<body>`), but bodies already stored keep what the old rules produced, and the raw HTML is not kept, so they
cannot be re-sanitised from the database. The Owner's existing mail on prod would keep its broken font and borders.
Decision:
- `BODY_VERSION` in `@dt-mail/mail-html` is the sanitiser's rules version (1 = TASK-016d); `messages.body_version`
  (migration 0023, default 0) records the version a stored body was made with; every new store writes the current one.
  A later rules change bumps the constant and the same machinery runs again.
- The worker (`resanitizeBodies`, one batch per sync cycle, at most every 60 s per mailbox, until none are left)
  re-fetches HTML bodies below the version over IMAP and stores them re-sanitised. Rate: 25 messages per batch over one
  connection, newest mail first, folders read-only, text parts only (as the body sync, ADR-011): at most 1 500
  messages an hour per mailbox, a few seconds of IMAP work a minute; a 20 000-message mailbox catches up in about a
  day, the mail a reader opens first within minutes. Normal sync always runs first in the cycle.
- Rows that need no IMAP are settled in the database (current version, body unchanged): no stored HTML (text-only mail
  does not depend on the sanitiser), no copy left on the server (no location, or only a pending-move placeholder), or
  three transient failures (`body_attempts`, reset when settled).
- A message gone from the server (no message under its UID), without structure or undecodable keeps its stored body
  and is settled; a transient error counts an attempt; a lost connection ends the batch (next cycle continues).
- Replacement (`replaceSanitizedBody`): text, HTML, remote-image count, truncation and snippet (with the current
  `SNIPPET_VERSION`), in one transaction under the thread lock, only for a row still `fetched` and below the version, so
  a newer store (lazy fetch, reset) wins. **Attachments are left alone**: their rows and ids are in clients' signed
  links and the re-fetch does not need them. Only rows whose body or snippet changed get change records (message, and
  thread when the snippet changed); clients load the new body the next time they open the message (30 s stale time),
  the sync feed (TASK-017) will refresh open ones.
- `SNIPPET_VERSION` is not bumped: the re-fetch rebuilds the snippet of every HTML row it replaces from the received
  HTML, which is better than a rebuild from stored HTML; text-only rows do not depend on the sanitiser.
- Logs carry counts and error kinds only, never body text, subjects or addresses.
Consequences: Each existing HTML body is downloaded once more (bandwidth and IMAP load spread over hours per mailbox).
Mail deleted on the server meanwhile keeps the old rendering. Mail that a transient server problem blocks three times
keeps it too. A bump of `BODY_VERSION` costs a full re-fetch of every mailbox, so it is reserved for changes a reader
sees.

## ADR-041 — Unread is a client view over `unread=true` that keeps what was read in it; one shared Tooltip replaces `title`
Date: 2026-11-29 · Status: Accepted (agent; Owner feedback on prod 2026-11-29 relayed by the coordinator) ·
Refines: ADR-027 (thread views), ADR-031 (actions)

Context: The Owner asked for Delete among a row's hover actions, an "Neprebrano" (Unread) entry under Prejeto that lists
the Inbox's unread threads (one mailbox or All inboxes, with a count; a thread read while open must not vanish under the
cursor, as in Gmail), and tooltips that appear at once instead of the browser's `title` after about a second.
`GET /threads` already took `unread=true|false`, but walked `threads_mailbox_list` and filtered, which steps over every
read thread of a mailbox to find a few unread ones.
Decision:
- Unread is not an IMAP folder and not an api view: the web page `/mail/unread` asks `GET /threads?view=inbox&unread=true`
  (with `mailboxId` in a mailbox scope). Its count is the Inbox's unread count (`GET /views`, `GET /folders`); no new
  endpoint, no new count. A native client gets the same list from the same query.
- Migration 0024 adds the partial index `threads_mailbox_unread (mailbox_id, last_message_at desc, id desc) where
  unread_count > 0`, the list's keyset order over unread threads only. The api query is unchanged (its `unread_count > 0`
  predicate matches the index).
- Read in the view, kept until leaving: the client keeps the summaries of threads marked read in the Unread view (opening
  them or "mark read") and shows them, read, in their place after the server stops returning them; a move out of the
  Inbox removes them at once; leaving the view (another view or scope) clears them. This is client state on purpose:
  the server has no notion of "the user's current visit", and a refresh is a new visit.
- Hover actions: the view's move, Delete (to Trash, the existing server-token undo, ADR-031), mark read/unread. Rows in
  Trash get no Delete: there is no "delete forever" yet. No keyboard thread actions exist, so none are added.
- One `Tooltip` component for icon controls: at once on mouse/pen hover and on keyboard focus, never on touch, Escape
  and leave close it, kept inside the viewport, `aria-describedby` while shown, the control keeps its `aria-label`, text
  from `@dt-mail/i18n`, the shortcut where the action has one; the native `title` is removed where it is used.
Consequences: An index on `threads` costs a little on every thread aggregate update that changes `unread_count` (one
more index entry when a thread becomes unread or read). The kept rows are only as fresh as the last action's answer;
a change made elsewhere to a kept thread shows when the view is opened again. The Unread count counts unread messages
(as the Inbox does), not threads, so it can be higher than the number of rows.

## ADR-042 — Realtime: Postgres NOTIFY from `recordChange`, server-sent events from the api, the client replays `GET /sync`
Date: 2026-11-29 · Status: Accepted (agent; TASK-017 priority set by the Owner 2026-11-29, brief from the coordinator) ·
Refines: architecture §9 ("Redis pub/sub → WebSocket gateway"), architecture §10 ("the WebSocket stream")

Context: An open tab learned about new mail, flag changes and moves made elsewhere (the worker's IMAP sync, another tab
or device) only on a reload, a refocus or after `staleTime`. The data is already there: every change is a row in
`changes`, written by `recordChange`/`recordChanges` in the transaction of the data change, and `GET /sync` replays them
from a cursor. Missing is a signal "user X has changes up to seq N", sent at the right moment and to the right user only.
The architecture named Redis pub/sub and a WebSocket gateway; no Redis client and no WebSocket server exist in the repo.
Decision:
- **The signal is Postgres NOTIFY, sent by `recordChange`/`recordChanges` themselves** (channel `dt_changes`, payload
  `<tenant>:<user>:<seq>`, one per user and transaction with that user's highest seq). Never mail content, subjects or
  addresses. Postgres delivers a notification only when its transaction commits, in commit order, and never for a
  rollback, so a client that reacts can always read what it was told about; the per-user advisory lock already makes a
  user's seqs commit in order. Every writer, api and worker, goes through these two functions, so no call site changes.
  Redis pub/sub was the brief's default; it is not used because a publish from application code cannot be tied to the
  commit without an after-commit hook at each of the 17 call sites in api and worker that record changes (a publish before
  commit tells a client to read data it cannot see yet; one after can be lost on a crash between the two), and because
  it would add the first Redis client dependency. Redis stays for queues and rate limits later. Cost: NOTIFY takes a
  short global lock at commit, which serialises the commit step of transactions that record changes (fine at this
  scale; revisit with many api writers).
- **Each api process holds one LISTEN connection** (`listenChanges` in `@dt-mail/db`: outside the pool, reconnect with
  1 s → 30 s backoff) and fans notices out in memory to the open streams of that tenant + user only (`RealtimeHub`).
  After every (re)connect the hub sends `resync` to all open streams (notices may have been lost meanwhile).
- **Transport: server-sent events, `GET /api/v1/sync/events`**, not a WebSocket. The traffic is one-way and tiny; SSE is
  a plain GET, so: it passes the existing Caddy block unchanged (tested with Caddy 2.10.2 and the prod block, `encode
  zstd gzip` included: events arrive at once and uncompressed), it needs no new dependency (`ws`/`@nestjs/websockets`)
  and no upgrade handling, the session cookie, tenant-by-host and the global `AuthGuard` apply as to any route, a native
  client can read it with any HTTP library (bearer token), and the browser's `EventSource` reconnects by itself. Over
  HTTP/2 (Caddy) the browser's per-host connection limit does not apply.
- **Rules of the stream:** auth by the `AuthGuard` (cookie or bearer; no CSRF token, it changes nothing); same-origin
  only: `Sec-Fetch-Site: cross-site`, an `Origin: null` or an `Origin` of another host → 403, so another site cannot open
  streams in a user's browser to use up the user's slots (the browser would not let it read them anyway: no CORS).
  At most **8 open streams per user per api process**; one more → 429 `rate_limited`. `retry: 3000`, first event
  `ready` with the user's head cursor, then `changes` `{seq}` or `resync`; a `: ping` comment every 25 s (proxies and
  browsers keep it open); `Cache-Control: no-store, no-transform`, `X-Accel-Buffering: no`. Every 60 s the stream's
  session is checked again (revoked, expired, device revoked, user inactive → the stream ends) without moving the
  session's idle expiry: an open tab is not activity. A client that stops reading is cut at 64 KB buffered. On api
  shutdown all streams end, so a deploy is not held up by open tabs.
- **The web client** (`_lib/live-sync.ts`, mounted in the mail shell once `/me` answered): on the first `ready` it takes
  the cursor and refetches the mail queries once (they were read before that cursor); on `changes`/`resync` it replays
  `GET /sync` from its cursor (coalesced; up to 20 pages, more → refetch everything) and invalidates by entity: thread,
  message, label → thread lists, view and folder counts, the open thread; mailbox → mailboxes, identities, counts.
  Invalidations wait while a mutation is in flight, so a refetch never overwrites an optimistic update. While the stream
  is down: the existing polling (replay every 30 s; before any cursor a refetch every 30 s), reconnect with backoff
  2 s → 60 s after an HTTP error, a replay from the old cursor on reconnect; a 401 from the replay stops live sync.
  Invalidate, not patch: the change records hold ids only, and the list and counts are server truths.
Consequences: The api keeps one more Postgres connection per process. A notice lost while the listener is down is
covered by `resync`; a stream that dies is covered by the client's polling and replay. The per-user cap is per api
process (there is one on prod); several api processes would need a shared counter. Web Push for closed tabs (VAPID,
architecture §9) is not part of this and stays planned. Drafts are not yet in `changes`, so a draft saved on another
device does not appear live.

## ADR-043 — Search: a weighted tsvector per message in `message_search`, 'simple' + unaccent, indexed by the worker
Date: 2026-11-29 · Status: Accepted (agent; Owner chose TASK-020 on 2026-11-29, brief by the coordinator) ·
Refines: ADR-002 (the cache is also the search index), ADR-011 (bodies older than 90 days are lazy)

Context: TASK-020 asks for full-text search over subject, sender and recipient names and addresses and body text, with
Gmail-style operators, p95 < 300 ms on 50k messages, for mail that is mostly Slovenian and English. Bodies live in
`message_bodies` (text part and sanitised HTML, ADR-025/040), envelopes in `messages`; mail keeps arriving and bodies
are fetched after their envelopes, some never (lazy beyond 90 days).
Decision:
- **Configuration**: `dt_search` = a copy of `simple` with `unaccent` before `simple` on every token type (migration
  0025, extension `unaccent`, trusted since PostgreSQL 13). No stemming and no stop words: PostgreSQL has no Slovenian
  stemmer, and an English one would mangle Slovenian words; "pošta" and "posta" are one lexeme, "Pošta" too. The last
  bare word of a query matches as a prefix (`:*`), which also covers most inflected endings ("pošt" finds "pošta",
  "pošti", "pošto").
- **Where**: a separate table `message_search (message_id pk, tenant_id, mailbox_id, tsv, indexed_at)` with one GIN
  index on (`mailbox_id`, `tsv`) (extension `btree_gin`, trusted too), so a search reads only the given mailboxes'
  entries however many tenants share the table, and no other index on `mailbox_id`; not a column on `messages`: `messages` rows are read by every list and thread query and rewritten by every
  flag change, and a tsvector (often over 2 KB) would widen them; the body text is in another table, so a generated
  column cannot see it. The FK to `messages` cascades, so deleted mail leaves no search row.
- **Document**: weights A subject, B From (names, addresses, local part, domain, address split at punctuation), C
  To/Cc/Bcc (the same), D body text (the text part, else the visible text of the HTML without quoted replies, the
  snippet builder's parser), body capped at 64 000 characters, address lists at 8 000 characters each.
  `subject:`/`from:`/`to:` are weight-labelled tsquery terms (`'x':A`, `'x':*B`), so every text operator uses the one
  GIN index. Built by `writeSearchDocuments` in `@dt-mail/db` (also used by tests and the load test).
- **Maintenance**: `messages.search_version` (smallint, default 0: a metadata-only column, no table rewrite) holds the
  rules version of the row's document (`SEARCH_VERSION`, now 1); storing a body (`storeBody`, a changed
  `replaceSanitizedBody`) sets it to 0. The worker's sync cycle indexes rows below the current version, newest first,
  250 per transaction, up to 20 batches per cycle, rows locked `for update skip locked` (a body being stored is taken by
  a later batch, never marked indexed without its body). The same step is the backfill of existing mail after the
  release and the re-index after a rules bump: resumable by construction, no job table. Envelope-only mail is indexed
  at once and again when its body arrives. Logs carry counts only.
- **Query** (`GET /api/v1/search`): every term applies to one message; a thread matches when one of its messages
  matches all terms; results are threads newest first in the thread list's keyset order (no relevance ranking: mail is
  read by date, and keyset paging over a rank would not be stable). Trash and Spam are left out unless `in:trash` or
  `in:spam` asks for them (Gmail). The statement runs with a transaction-local `enable_seqscan = off`: the planner does
  not count detoasting a vector, and for a common word chose to evaluate `@@` on every stored vector (TASK-020 load test:
  p95 355 ms → 52 ms with the GIN path). `before:`/`after:` are days in the client's time zone (`tz`, default UTC); `after:`
  includes the day. Values go into `to_tsquery` only as quoted literals, so no input changes the query syntax. The query
  string is never logged (the api logs only route and status on 5xx; Caddy keeps no access log).
Consequences: Search finds new mail one sync cycle after it arrives (a body fetched outside the cycle, by a lazy
request, one cycle later). The first cycles after the release index existing mail from the database (no IMAP), 5 000
messages per cycle per mailbox. Words past the first 64 000 characters of a body are not found. Without stemming, an
English plural needs the prefix or the word as written ("report" finds "reports" only as the last, prefix word). The
index costs about the size of the bodies' text again in Postgres (measured in TASK-020 feedback).

## ADR-044 — A missing Trash, Archive or Junk is created on first use: locally at once, on the server before the MOVE
Date: 2026-11-29 · Status: Accepted (agent; Owner bug report on prod 2026-11-29 relayed by the coordinator) ·
Refines: ADR-031, ADR-033 (moves) · Fix: TASK-013c

Context: In a mailbox added through "Dodaj nabiralnik" on the hosted server, Delete from the hover action failed with
"Dejanje ni uspelo. Poskusite znova."; it worked in older mailboxes. A freshly created mailbox there has only INBOX:
the server creates role folders on demand (as Outlook does), so the cache had no folder with role `trash` and
`applyMove` answered 409 `no_trash_folder` (reproduced against the local Dovecot with an INBOX-only user). Archive and
Spam failed the same way. Gmail and Outlook create a missing standard folder on first use.
Decision:
- `trash`, `archive` and `spam` in a mailbox without that role: the api creates the `folders` row in the action's
  transaction (`server_create = 'pending'`, role set, `special_use_source = name`) and the move proceeds locally, so the
  answer is as instant as before. Serialised by the mailbox's `folders:` advisory lock (the one folder discovery takes,
  wider than mailbox+role, so discovery cannot insert the same path meanwhile): concurrent actions find the first one's
  row. Change records are written after the thread locks (lock order).
- Name: the most common name for the role among the top-level role folders of other mailboxes on the same server
  profile, taken only from a fixed list of known names (Trash / Deleted Items / Deleted Messages / Deleted, Archive /
  Archives, Junk / Junk Email / Junk E-mail / Spam — all mapped to the role by imapflow's LIST, so the role survives on
  a server without SPECIAL-USE, and no name a user chose leaks to another mailbox); else Trash, Archive, Junk. A
  role-less selectable folder of that name takes the role instead of a new row.
- Worker: each `writeback.moves` run first creates the pending folders: under the personal namespace prefix, with
  `USE (\Trash|\Archive|\Junk)` when the server has CREATE-SPECIAL-USE (fallback to a plain CREATE on `USEATTR`),
  ALREADYEXISTS = success (that folder is ours), STATUS for its UIDVALIDITY, then the row takes the server's path.
- A CREATE the server refuses (NO/BAD) marks the row `refused`; the moves into it are unwritable and go back at once.
  The messages never left their folder on the server; locally they return with the full diff of the next pass. For
  10 minutes the same action answers 409 `<role>_folder_not_created` (nothing changes), then the next action tries
  again. Refused rows are hidden from `GET /folders`; folder discovery treats them as any unlisted folder.
- The web maps every error code the api explains to its own toast (`actionErrorKey`, sl and en); the generic
  "Dejanje ni uspelo." stays for network errors, 5xx and unknown codes.
- `untrash`, `moveToInbox` and `notSpam` need only the Inbox (always present: folder discovery refuses a list without
  it) and are unchanged; `no_<role>_folder` remains for a name taken by a folder that cannot hold the role.
Consequences: Migration 0026 (two nullable columns, expand-only). The first action whose CREATE is refused shows as
done; the thread returns to its folder seconds later (the live change stream of TASK-017 shows it) without a message
(as ADR-031's reverted write-backs). Only the next action within 10 minutes gets the specific error. A server that later lists a
role folder elsewhere takes the role over from a still pending row (rare: the row is pending for seconds). The
local Dovecot has no CREATE-SPECIAL-USE, so that branch is unit-tested with a fake client only.

## ADR-047 — The thread uses the reading pane's full width; blocked-image alt text takes its colours from its ground
Date: 2026-11-29 · Status: Accepted (agent with the design reviewer; Owner feedback on prod) · Supersedes: ADR-034 /
TASK-016b "the 560 px message column"; ADR-039 "a 1 px outline (ink at 15 % over the ground …) and the alt text in 12 px
muted sans" (the colours only)

Context: On prod (2026-11-29) the Owner saw a commercial newsletter stop at a 560 px column with a wide empty band on the
right of the reading pane, while the toolbar spans the pane ("why not the whole width, like Outlook?"). In the light
theme the alt text of a blocked logo on the mail's black header band was dark grey on black: the placeholder's colours
came from the frame's ink, not from the ground actually behind it.
Decision:
- The thread (subject, sender header, image notice, draft row, body, attachments, reply buttons) uses the reading
  pane's full width inside its gutters. **No wide-screen cap** (decided with the design reviewer, round 1: Outlook has
  none, the toolbar spans the pane, and any cap brings the band back, about 600 px of it at 2560 px). A fixed-width
  layout is centred or left as its own CSS says; one wider than the pane is still scaled (`fitScale`).
- Running text is capped, not the column: plain-text mail and HTML mail without its own colours at 29 em (17 px Source
  Sans 3: at most 72 characters per line, counted in the e2e test; design review rounds 2–3), left-aligned with the
  header. The image notice's action follows its sentence.
- A blocked image's placeholder computes its alt text and outline colours from the opaque ground behind it (nearest
  ancestor with a background colour, composited, else the frame's background), after the dark-theme walk, in every look:
  muted neutrals with a trace of the ground's hue, on the side away from the ground, found by an OKLab lightness search
  (the method of ADR-036) — text aimed at 5.2:1, never below WCAG AA 4.5:1 (saturated mid-tones such as red or teal allow
  no more than about 4.5:1), outline 1.5:1; plain white or black as the last resort. An outline lying on a card border
  still takes the border's colour (ADR-039). The alt text keeps 12 px on screen when the layout is scaled
  (`--dt-unzoom`). A gradient never reaches the frame (the sanitiser keeps `background` only as a colour), so its
  fallback colour is the ground. A side-scroller's edge covers take the same ground, so a mail's own white page shows
  no pale bands at the pane's edges.
Consequences: On wide screens a 600–700 px newsletter sits in a wide pane with space on both sides (as in Outlook);
plain text keeps a narrow column at the left. In the light theme a mail's own white page shows across the pane on our
paper, as sent. The composer keeps its own 560 px width.

## ADR-045 — Delete forever: local at once, `pending_expunges` + `writeback.expunge`, plain EXPUNGE only for Trash without UIDPLUS
Date: 2026-11-29 · Status: Accepted (agent; Owner chose the task 2026-11-29, relayed by the coordinator) · Refines:
ADR-031, ADR-033, ADR-041 ("no delete forever yet")

Context: TASK-023-1 adds "Trajno izbriši" for Trash rows (hover and bulk) and "Izprazni smetnjak". As every user action
(ADR-031), the list must change at once while IMAP stays the source of truth; but nothing can be undone, the message
copy is gone locally before the server has expunged it, and the sync must not read it back meanwhile.
Decision:
- `POST /threads/actions` action `deleteForever` takes only the threads' locations in Trash (copies in other folders stay,
  Gmail's rule in Trash); `POST /views/trash/empty` (`mailboxId` optional) takes every location that is in Trash when the
  request starts, in transactions of 2000. Both call `expungeLocally` (`@dt-mail/db`) under the mailbox's exclusive
  envelope lock and thread lock: the locations go, messages left without a location go (body and attachment rows
  cascade), threads refresh, change records; no undo snapshot, `undo: null`.
- Every server copy becomes a `pending_expunges` row (folder, UID, the folder's UIDVALIDITY); one `writeback.expunge` job
  per mailbox (dedupe `expunge:<mailbox>`). A location that is a move not yet written (placeholder) queues its source and
  the pending move goes; a COPY-fallback move whose source removal is left queues the copy and the source.
- The sync does not bring a deleted copy back: its UID is below the folder's stored UIDNEXT, and the sync only removes
  or updates stored locations below it (ADR-033's bound). A UIDVALIDITY reset re-reads the folder; the job then drops
  rows of the old UIDVALIDITY unwritten (the UID names another message).
- The job: per folder `UID STORE +FLAGS (\Deleted)` + `UID EXPUNGE <uids>` (UIDPLUS), 1000 UIDs per command. Without
  UIDPLUS it sends a plain `EXPUNGE`, which also removes other messages of that folder that some client flagged
  `\Deleted` and did not expunge. Accepted for Trash only (a flagged message in Trash is one somebody wanted gone);
  counted as `plain` in the job's log line. Moves keep refusing a plain EXPUNGE (ADR-033).
- Given up (last attempt): the rows stay and go with the next `writeback.expunge` job of the mailbox. There is no revert:
  the local rows are gone; the user sees the message gone, the server keeps it until a later job succeeds.
Consequences: One small table; no new sync condition. A move job that is already sending its MOVE when the user deletes
the moved message forever puts it into Trash on the server under a new UID, and the sync reads it there as new mail
(rare; the user deletes it again). Without UIDPLUS another client's pending deletions in Trash are completed early.
Mail that reaches Trash after "empty" started stays. A refused expunge is only retried with the next delete in that
mailbox (the message is hidden locally meanwhile).

## ADR-046 — Removing a mailbox: hidden and stopped at once, credential deleted at once, cache purged by the worker in batches
Date: 2026-11-29 · Status: Accepted (agent; Owner chose the task 2026-11-29, relayed by the coordinator) · Refines:
ADR-029 (leases), ADR-035, ADR-037

Context: TASK-023-2 lets a user remove a further mailbox. Its cache can hold tens of thousands of messages: one
cascading delete would hold row locks and pass the statement timeout (TASK-012-1 flake), and an api request that
deletes for a minute can die halfway (deploy, timeout). The worker must stop syncing it at once; the IMAP server must
not change. The primary mailbox is the account's sign-in identity (ADR-037).
Decision:
- `DELETE /mailboxes/:id` (further mailboxes only; primary → 409 `primary_mailbox`) in one transaction: status
  `removing`, the credential row deleted (`credential_id` becomes nullable; a check keeps it set for every other status),
  the lease row deleted, audit `mailbox.removed`, change `mailbox`/`delete`; 204. Every endpoint skips `removing` rows.
- The owning worker stops on its next lease tick (≤ 5 s): renewal no longer finds the lease, the loop stops and closes
  IDLE; `removing` is never acquired and has no credential to log in with.
- Every worker runs a maintenance loop (10 s) that calls `purgeMailboxData`: jobs and sends, pending write-backs,
  messages (cascades: locations, bodies, attachment rows), threads, folders, drafts, in batches of 500, each its own
  transaction holding the mailbox row `for update skip locked` (crash-safe, two workers never wait on each other). The
  change records of the removed entities are deleted with them (new index `changes_user_entity`); the row goes last
  with its manual server (a preconfigured server is shared), and one `mailbox`/`delete` record stays for the clients.
- The same function with `keepMailbox` purges a paused attachment (TASK-023-3).
- Data export is a later part of TASK-023 (not built).
Consequences: Rows stay in the database for seconds to minutes after the 204 (invisible to the user); adding the same
address again answers 409 `removing` meanwhile. A sync step already running when the removal commits may write one more
batch; the final delete cascades it. Clients that replay `GET /sync` from before the removal no longer see the removed
entities' records, only the `mailbox` delete (they drop that mailbox's data). An index on `changes` costs a little on
every change insert. The caller's stored idempotency answers of `/api/v1/mailboxes*` are deleted with the removal (they name the address);
undo snapshots (10 min) may still name removed folder ids until they expire (no content; restore skips them).

## ADR-048 — Paused attachments lose their cached mail after 7 days; the row stays for a new password
Date: 2026-11-29 · Status: Accepted (Owner decision 2026-11-28, recorded in HANDOFF; agent: mechanism) · Refines:
ADR-037 ("after a password change that attachment only pauses and keeps its cached copy")

Context: With ADR-037 anyone who once knew a mailbox's password keeps its cached copy after the owner changes the
password (the attachment pauses, `auth_failed`). The Owner decided (2026-11-28) to purge that cache after 7 days.
Decision:
- `mailboxes.paused_at` is set when a refused password pauses an active mailbox (sync runner and mail job runner) and
  cleared, with `cache_purged_at`, when the mailbox is active again (`PATCH` with a new password, sign-in). Rows paused
  before migration 0027 count from the migration.
- The worker's maintenance loop (hourly, `purgePausedMailboxes`) purges every non-primary mailbox paused for 7 days
  with `purgeMailboxData(…, { keepMailbox: true })` (ADR-046's batches): messages, threads, folders, drafts, jobs, pending
  write-backs and their change records go; the row, credential and server stay; `cache_purged_at` is set; the log line
  has ids and counts only. Primary mailboxes (sign-in identities, either marker) are never purged.
- Each batch requires the row to be still `auth_failed` (the `PATCH` locks the same row): a new password typed during a
  purge stops it. The purge resets the folders' sync state before its first batch, so a purge stopped halfway leaves
  folders the sync reads again from the start.
- `GET /mailboxes` shows `cachePurged`; the web keeps "Potrebno je novo geslo" and the new-password dialog adds that
  the stored mail was deleted from DT Mail and downloads again after the password.
Consequences: A delete-forever not yet written to the server (ADR-045) is dropped with the purge; after a resync the
message is back on the next sync if the server still has it. A mailbox paused just under 7 days ago is purged up to an
hour late. The owner of the address is still not told about attachments (ADR-037, open).

## ADR-049 — A domain group is a list scope: `domain=` on threads, search and Empty Trash, resolved from the caller's own mailboxes
Date: 2026-11-29 · Status: Accepted (agent; Owner feedback on prod 2026-11-29, relayed by the coordinator) · Refines:
ADR-027 (thread views), ADR-043 (search), ADR-045 (Empty Trash); TASK-033-3 ("the header is only a toggle")

Context: The Owner groups 5–6 domains of mailboxes in the sidebar (TASK-033-3) and wants a group's header to show the
mail of all its mailboxes together, like All inboxes but limited to the group, with folders, search and counts. The
api knew two scopes: one mailbox (`mailboxId`) and all of them.
Decision:
- The api takes `domain=<domain>` (query on `GET /threads` and `GET /search`, body on `POST /views/trash/empty`), not a
  list of mailbox ids. The group is defined by the domain, so the client sends what the user chose; the URL stays short
  and readable (`/mail/inbox?domain=example.com`) and needs no rule for "some ids foreign". The server applies the web's
  grouping rule (after the last `@`, trimmed, lower case) to the caller's own mailboxes only (`scopeOf`): another
  user's mailbox in the same domain is never in scope.
- A domain the caller has no mailbox in is 404 `not_found`, like a foreign `mailboxId` (not an empty list: a typo or a
  removed mailbox should not look like "no mail"). Whether someone else has mailboxes there makes no difference.
  `domain` with `mailboxId` is 400. Format: 1–253 characters without space, `@` or `/`.
- Pagination is All inboxes' per-mailbox keyset merge over the group's mailboxes; the cursor is unchanged.
- Counts need no endpoint: the client sums the group's `GET /folders?mailboxId` counts (it already loads them for the
  sidebar). As for one mailbox, there is no starred count.
- The web keeps the scope in the URL (`?domain=`; a mailbox wins when both are given; an unknown domain falls back to
  All inboxes). The group header gets two controls: the chevron toggles, the name selects the group view.
Consequences: Any group of mailboxes that is not a domain (custom groups) would need another parameter. A mailbox
whose address changes domain moves to another group by itself. No migration: the per-mailbox list index serves it.


## ADR-050 — Sender name: one line per mailbox, set from the "⋯" menu; an empty one is seeded once from Sent
Date: 2026-11-29 · Status: Accepted (agent; Owner feedback 2026-11-29, relayed by the coordinator) · Refines: TASK-007
(`mailboxes.display_name`), TASK-019-2 (From header)

Context: Recipients saw only "david": `display_name` was empty and nothing in the app set it. The Owner wants a name per
mailbox ("David Tacer", "PetPrep"), and a sensible default for new mailboxes.
Decision:
- The name stays `mailboxes.display_name` (≤ 200), set with the existing `PATCH /mailboxes/:id` from a dialog in the
  mailbox row's "⋯" menu. Trimmed; empty = no name (the From is the bare address).
- It must be one line: control characters (`\p{Cc}`) and U+2028/U+2029 are refused with 400 `single_line` on add and
  PATCH, and dropped by the seed. `@dt-mail/mime` already refuses multi-line header values, so this turns a send-time
  failure into an input error. Non-ASCII is RFC 2047-encoded by nodemailer's MailComposer.
- Default: once per mailbox, the worker copies the From name of the newest message in Sent that was sent from the
  mailbox's own address, after Sent's first newest-first batch is stored (not after the whole initial pass, which can
  take hours). A foreign From (alias, delegate) is never used. `display_name_seeded_at` (migration 0030) records that
  the seed ran or that the user set or cleared the name; the update is conditional on both being null, so the user's
  choice always wins, also against a concurrent seed. Existing mailboxes without a name get the seed once after release.
Consequences: Clearing the name is final (no refill). A mailbox whose newest Sent message was nameless stays nameless
until the user sets one. Signatures and per-identity names (aliases) remain future work.

## ADR-051 — A send counts only once the api accepted it; failures on the way are retried with the same key
Date: 2026-11-29 · Status: Accepted (agent; Owner bug report 2026-11-29, relayed by the coordinator) · Refines: ADR-032,
TASK-018b, TASK-004b-2 (Idempotency-Key lease)

Context: On prod a first send looked sent but no outbox row existed. A request cut off inside the api during a deploy
leaves its key `in_progress` for 120 s; the retry with the same key got 409 `idempotency_in_progress`, which the web read
as "already sending", locked the draft and let the window close.
Decision:
- The composer closes, and the countdown and undo appear, only after `POST /drafts/:id/send` answered 201 (the outbox
  row exists). No optimistic close: rolling back a closed window would race autosave and inline replies for no gain
  over a "Pošiljanje …" state.
- No answer, 408, 5xx and 409 `idempotency_in_progress` are transient: retried with the same Idempotency-Key after
  1, 2, 4, 8 s, then every 15 s, for up to 150 s (a deploy plus the in-progress lease). The api replays a request that
  did run, and keeps one active outbox row per draft, so no retry sends twice. Other answers are final.
- Only 409 `conflict` with issue `sending`/`sent` locks the draft. A final failure keeps the window and its content and
  shows a sticky error toast with "Poskusi znova".
- Autosave treats 409 `idempotency_in_progress` as transient too.
Consequences: During an outage the window stays busy for up to 150 s before it gives up (the user's text is safe in
it). The api is unchanged; a shorter lease or releasing keys on shutdown would shorten the wait and can come later.


## ADR-052 — Sign-in identities: `mailboxes.sign_in` on several rows of an account, `is_primary` the one shown; switching the primary
Date: 2026-11-30 · Status: Accepted (Owner decision 2026-11-29, option B, relayed by the coordinator; agent: model and
mechanism) · Amends: ADR-037 ("uniqueness per tenant only for primaries", "sign-in looks only at the primary mailbox of
the address"); refines ADR-046 (removal) and ADR-048 (paused purge)

Context: TASK-036 lets the Owner make a further mailbox the account's primary address. Under ADR-037 only the primary
signs in, so after a switch the old primary address would create a new, empty account on its next sign-in. The Owner
decided (2026-11-29, option B) that the old primary keeps signing in to the same account. "Signs in" and "is shown as
the account's address" therefore become two properties.
Decision:
- `mailboxes.sign_in` marks a sign-in identity; an account can have several. `is_primary` stays one per account (new
  unique index on `user_id`), mirrors `users.primary_mailbox_id` and is the display/default mailbox. A primary is always
  a sign-in identity: a check, and a trigger that sets `sign_in` whenever a row becomes primary, so rows written by code
  that does not know the column (a rollback to the previous image) keep it. Sign-in identities are never on manual
  servers (check). Migration 0032 is expand-only and backfills `sign_in = is_primary`.
- Uniqueness per tenant moves from primaries to sign-in identities (`(tenant_id, lower(address)) where sign_in`). A
  further mailbox in another account with the same address stays allowed and is never changed by a switch.
- Sign-in enters the account of the address's sign-in row (same server profile, active user), whichever of the
  account's identities it is, and refreshes that mailbox's credential as before.
- `POST /mailboxes/:id/primary { password }`: refusals that test no password come first (gone 404, already primary,
  manual server); then sign-in's limiter (address, IP, plus the user), the address must still resolve to the mailbox's
  server profile, and an IMAP login with the typed password, like sign-in. Only then, in one transaction under sign-in's
  advisory lock on the address and the user row lock: another account's sign-in row for the address → 409
  `sign_in_taken`; else credential replaced (the password is proven current), mailbox resumed, `is_primary` moves,
  `sign_in` set, `users.primary_mailbox_id` follows, audit `user.primary_mailbox_changed`, `mailbox` changes for both
  rows. Sessions are not touched.
- Removing a non-primary sign-in identity is allowed (the Owner should be able to drop an old address); the same
  transaction clears `sign_in`, so the address stops signing in at once and its next sign-in creates a new account
  (ADR-037). The confirm dialog says so. The primary still cannot be removed.
- The paused purge and the removal's last guard treat every sign-in identity like a primary: never purged, never
  deleted while `sign_in`.
Consequences: An account can be entered through any of its sign-in addresses with that mailbox's current password, so
the account is as safe as its weakest sign-in mailbox (the Owner's choice; removing an old address ends it). Whoever
switched learns whether another account signs in with that address, but only after proving its password. A rollback
to an image before this ADR, after a switch, refuses sign-in with an old primary address (unique index, 500) instead of
creating an empty account; the new primary signs in as before. `mailboxes_tenant_primary_address` is now redundant and
can be dropped in a later contract migration. Stopping an address from signing in without removing the mailbox is
future work.

## ADR-053 — Draft saves and deletes are change records (entity `draft`), ids only
Date: 2026-11-30 · Status: Accepted (agent; Owner feedback 2026-11-30, relayed by the coordinator) · Refines: ADR-042
(realtime), TASK-018 (drafts)

Context: A draft saved on one device did not appear in Osnutki on another until a manual refresh: drafts live in their
own table and wrote nothing to `changes`, so LiveSync had nothing to replay (the IMAP copy only shows up after the
`draft.append` job and a later sync).
Decision:
- `changes.entity` gains `draft` (migration 0031, a check-constraint swap). The api records `upsert` on draft create and
  update, and `delete` on DELETE; the worker records `delete` when a send completes and the draft row is marked deleted.
  Same transaction as the data change, for the draft's owner only, through `recordChange` (lock, notice).
- The record holds the draft id and the op, never subject, recipients or text. A client that gets one only invalidates
  its thread lists, view counts and folder counts (`invalidationKeys`); it fetches nothing about the draft itself.
- Autosave writes one change per save (a burst is already debounced to one request); no further collapsing.
Consequences: Every device refreshes Osnutki within the usual live-sync delay. A save also makes the saving device
refetch its own lists once. Old clients ignore the unknown entity (they invalidate nothing for it).

## ADR-054 — Forward is made by the api: `POST /messages/:id/forward`, attachments copied by a worker job
Date: 2026-11-30 · Status: Accepted (agent; Owner feedback 2026-11-30, relayed by the coordinator) · Refines: TASK-018
§Reply and forward, ADR-011 (attachments fetched on demand)

Context: On prod "Posreduj" opened a small reply box under the conversation with an empty body, and the original's
attachments were not included; the Owner had to upload them again. He wants them included by default, removable.
Decision:
- Endpoint `POST /messages/:id/forward` (body `{ timeZone? }`), not `POST /drafts { forwardOf }`: it names the resource
  acted on, gets the message ownership check (404) the message routes already use, and keeps `POST /drafts` one shape.
  Idempotency-Key as everywhere: a repeat replays the same draft.
- The api builds the draft, so every client gets the same forward (ADR-013): `Fwd:` once, empty To, the header block
  ("---------- Posredovano sporočilo ----------", Od, Datum, Zadeva, Za, Kp; English labels for English users) and the
  original. The forwarded part is stored apart from the editable body (`drafts.forwarded_html`/`forwarded_text`) and
  appended by the worker when it builds the MIME: the editor (TipTap) would rewrite mail HTML (tables, styles), so the
  original stays as received and the composer shows it read-only in the same sandboxed frame as the reader.
- Attachments are copied server-side, never through the browser: the api adds `pending` uploads that point at the
  original parts (`source_attachment_id`), and a `forward.fetch` mail job on the original's mailbox downloads each part
  over IMAP into the copy. Attachment content is never cached (ADR-011, `storage_key` always null), so this is the only
  path; it reuses the job runner (lease, retries, per-mailbox lock, paused-mailbox deferral) instead of IMAP in the
  request. The composer shows "pripravljam …" and polls the draft until the copies are `ready` or `failed`
  (`too_large`, `unavailable`); a job that ends for good fails what is still pending, never leaves it waiting.
- Inline images carried only when the HTML refers to them (`cid:`), sent as inline parts with their Content-ID. Copies
  are removable like uploads (they are uploads).
- Limits: nothing is dropped. The forward keeps every file; the composer and the api refuse the send while a copy is
  pending, failed or the total is over 25 MB (a draft may keep an oversized set it got from a forward, not grow it).
- No In-Reply-To/References on a forward, and no `X-Forwarded-Message-Id`: the original's Message-ID would tell new
  recipients about a message they never got and no client we target uses it; the draft's `forward_of_message_id`
  links it locally.
Consequences: forwarding needs the worker to own the original's mailbox (a paused one keeps copies pending until the
next sign-in). Copies count toward the 250 MB upload quota until uploads are cleaned up (TASK-024). Signatures do not
exist yet; a forward starts with an empty line and will start with the signature once identities have one.

## ADR-055 — Recipient suggestions: a derived `contacts` table filled by the worker, matched and ranked by the api
Date: 2026-11-30 · Status: Accepted (agent; Owner feedback on prod 2026-11-30: dt-mail suggests nothing while typing a
recipient, coordinator brief TASK-039) · Refines: ADR-002 (the cache is also the index), ADR-043 (same version-column pattern)

Context: Za/Kp/Skp must suggest addresses the user sent to or received from, across all their mailboxes, p95 < 50 ms on
50k messages, case- and accent-insensitive on the start of the address and of any word of the name. Addresses live in
`messages.from_addrs/to_addrs/cc_addrs/bcc_addrs` (jsonb), and "sent" depends on the message's folder.
Decision: **a derived table**, not a query on demand.
- `contacts (tenant_id, user_id, mailbox_id, address, name, name_key, name_at, sent_count, received_count, last_sent_at,
  last_seen_at)`, primary key (`mailbox_id`, `address`), FK to `mailboxes` on delete cascade (migration 0034). Per
  mailbox, not per user: a mailbox's worker never touches another's rows (no lock contention), counts are exact, a
  removed mailbox's contacts go with it (and are not suggested from the moment it is `removing`), and the api merges
  the user's mailboxes with `group by address`.
- Counting: `messages.contacts_version` (0 = not counted; `CONTACTS_VERSION` 1). `indexContacts` in the sync cycle takes
  rows below the version newest first, 500 per transaction, `for update skip locked`, up to 20 batches per cycle. New
  mail, Sent copies and the backfill of existing mail are this one step: resumable, database only, no job table, never
  twice. A message in a Sent folder counts its To/Cc/Bcc as sent (a reply is a send, so "people replied to" are in
  the first tier without reading `\Answered`); any other message counts its From as received; drafts and mail only in
  Drafts/Trash/Junk count nothing. Counts are history and are not reduced when mail is deleted or moved later.
- A completed send counts its recipients in the transaction that marks the outbox row `sent` (`recordSendContacts`),
  so they are suggested at once. The Sent copy is matched by Message-ID: `indexContacts` skips a copy whose outbox row
  is `sent`, and the send marks an already stored copy counted (or adds nothing when it was counted first).
- Names: the newest non-empty name seen with the address wins (`name_at`); `name_key` is `contactKey(name)` of
  `@dt-mail/core` (NFD without marks, a fold table for đ ł ø æ œ ß ð þ ħ ı, punctuation to one space), computed in code
  on both sides, so matching needs no `unaccent()` (STABLE, not indexable) and cannot differ between worker and api.
- Matching (api): `address like 'q%'` or `(' ' || name_key) like '% q%'` over the user's own rows (a few thousand, one
  scan); LIKE characters escaped; at most 2 000 most recent matches ranked.
- Ranking (`rankContact`, core): tier 0 = the user sent to the address, tier 1 = only received; inside a tier count ×
  `0.5^(days since the last send or mail / 90)`, floor 0.02; ties by address. Own addresses (the caller's mailboxes) and
  automated senders are filtered; an automated address stays when the user sent to it. The list of automated local
  parts (`noreply`, `no-reply`, `donotreply`, `mailer-daemon`, `postmaster`, `bounce(s)`, `notification(s)`, `notify`,
  `alert(s)`, `newsletter(s)`, `news`, `marketing`, `mailer`, `autoreply`, `automated`, `daemon`, `unsubscribe`, with an
  optional `+tag`/`-x` suffix, and 20+ hex-digit tokens) is `AUTOMATED_LOCAL_PARTS` in core, the one place. It is
  applied in code to the matches: as a PostgreSQL regex it cost 210 ms per query on 8 000 addresses.
- Why not on demand: unnesting three jsonb arrays of 50k messages, joining locations and folders per keystroke is a
  scan of the whole mailbox (hundreds of ms) and has no index; the table is the index.
- Privacy: the query and the result are never logged; `Cache-Control: no-store`; every query is scoped by tenant, user and
  the caller's own mailbox ids.
Consequences: Suggestions lag a received contact by one sync cycle, and a recipient's contact row appears at once on
send. A race of milliseconds (a Sent copy stored and counted between the send's check and its commit) can count one
send twice; counts are ranking hints. Mail restored from Trash after being counted as skipped is not counted. Bulk
senders without a telltale address are not detected (no `List-Unsubscribe` is stored); they rank below people the
user sent to, and above no one. A contact cannot be removed from the suggestions by the user yet.

## ADR-056 — CI runs what the diff can break; the deploy reuses the images CI built for the identical tree
Date: 2026-11-30 · Status: Accepted (agent, stream B8; Owner request after the 2,000 included Actions minutes ran out) ·
Refines: ADR-017, ADR-019 (a push to `dev` starts no build or test), DEVELOPMENT-RULES §16

Context: A PR ran verify, integration, images and e2e in full whatever it changed (~28 billed minutes, 15 min wall,
e2e alone 13 min), and *Deploy prod* built the three images again (3.4 min) although the release PR had just built them.
The GitHub layer cache held only the dependency layer (downloading it took as long as `pnpm fetch`) and its export added
15–30 s.
Decision:
- **Which jobs run** is decided by `infra/ci/changes.mjs` (plain Node, tested, no third-party action) from the diff and the
  workspace dependency graph: docs-only → nothing heavy; web closure → e2e; api/worker closure → integration; Dockerfile,
  manifests, lockfile, compose → images; lockfile, workflow, root config → everything; release PR (base `main`) → everything.
  Unknown paths run `verify` only; an empty or failed diff runs everything. Skipped jobs report as skipped (green) and
  `ci-ok` is the single check to require in branch protection.
- **Parallel**: integration (2 shards) and e2e (3 shards) start with `verify` instead of after it; superseded runs are cancelled.
- **E2E matrix**: release PRs run desktop and mobile in full; a feature PR runs desktop in full and mobile for the
  layout-critical specs plus the specs it changes. A mobile-only regression in another spec is caught on the release PR,
  before production, not on the feature PR.
- **No layer cache** in CI or deploy builds. pnpm store and Next/tsc state are cached by `actions/cache`; Playwright
  browsers by Playwright version, written on `dev` by `cache-warm.yml` (only workflow that runs on a push to `dev`: it
  builds and deploys nothing) so that PRs can read them.
- **Deploy reuse**: a release PR keeps its three images as an artifact `dt-mail-images-<tree>`, built from its head commit. On a
  push to `main` the deploy takes them only if `find-prebuilt.sh` confirms through the API that the artifact's run is this
  repository's `ci.yml` on `pull_request`, finished with every job green, and its head commit has exactly the merged tree.
  The images are stamped with the merge SHA by `relabel.Dockerfile` (ENV and label only: the layers, i.e. the code, are the
  ones CI tested) and pushed. Anything else builds from source as before. Deploy hook, `migrate`-before-`up` (ADR-021) and
  `smoke.sh` are unchanged; the smoke check still requires the merge SHA from all three services.
- All actions are pinned to commit SHAs. CI has no secrets and no write permission; the artifact is not trusted for its own
  claims (tree and provenance come from the API).
Consequences: Fewer minutes and a shorter wall time; the cost is that `changes.mjs` must stay correct (its tests read the real
workspace graph, so a new package is covered). A squash or a changed `main` makes the trees differ: the deploy then builds
as before, a few minutes slower, never wrong. The merge-to-live gain needs the Owner to merge a release PR whose CI was
green on its final head.

## ADR-057 — Installable app: a versioned service worker that never touches the api, an update offered not forced
Date: 2026-11-30 · Status: Accepted (agent, stream A6; TASK-022 chosen by the Owner 2026-11-30) · Refines: ADR-008

Context: The Owner wants DT Mail on his iPhone's Home Screen with new-mail notifications. Web Push on iOS needs an app added to
the Home Screen, which needs a manifest and, for a good start and an offline screen, a service worker. A worker sits between the
page and the network, so what it may keep decides whether mail content could end up on a device's disk.
Decision:
- **The worker is served by a route handler (`/sw.js`) from one source string** (`app/_lib/sw/script.ts`) with the build id
  (`next.config.ts`, `DT_BUILD_ID` or random per build) in its first line, so every deploy is a new worker and old caches go.
  The unit test runs that exact text in `node:vm`. No workbox or other dependency.
- **Never the api**: `/api/*` (any method), non-GET, other origins, Next data requests (`_rsc`) and `/sw.js` get no
  `respondWith` and are never put in Cache Storage. Mail content, which only the api serves, therefore never lands in a cache;
  the HTTP cache rules of the api (`no-store`) stay in force. Kept: content-hashed `/_next/static/*`, icons, fonts, manifest
  (cache first) and the prerendered HTML shells by path (network first; offline → kept shell, else `/offline`). Only 200,
  same-origin, not-redirected answers without `no-store`/`private` are kept.
- **Updates are offered, not forced**: a new worker waits; the app shows "Na voljo je nova različica DT Mail. Osveži"; only that
  click sends `skip-waiting` and reloads. The first install takes control at once (`clients.claim`) without a reload.
- **iOS**: `apple-mobile-web-app-capable`, status bar style `default` (content never under the status bar, readable in both
  themes) and `viewport-fit=cover` with the shell padding the safe-area insets. Install: Chromium's `beforeinstallprompt` is
  kept and offered in Settings; iOS gets the Share-menu steps there and a one-time hint in the shell.
- **Installability is checked in CI by Chrome itself** (`Page.getInstallabilityErrors` empty in e2e), not Lighthouse (version 12
  removed the PWA category); e2e specs other than `pwa.spec.ts` run with service workers blocked, so mocks stay in front.
Consequences: A deploy shows the update toast to open apps; ignoring it keeps the old version until all its windows close. An
offline start shows the shell and the app's own load errors (no mail is stored for offline reading; a later offline mode would
need an explicit, encrypted store and its own ADR). Cache Storage holds only public build files.

## ADR-058 — Web Push: own RFC 8291/8292 code, a VAPID key file like the vault's, events queued by the incremental sync, one notification per burst
Date: 2026-11-30 · Status: Accepted (agent, stream A6; TASK-022 chosen by the Owner 2026-11-30) · Refines: ADR-013 (push is
channel-neutral), ADR-024 (secret files), ADR-042 (realtime is for open apps; push for closed ones)

Context: New Inbox mail must reach a locked iPhone (Home Screen app, iOS 16.4+) and other devices through the browsers' push
services. Web Push needs a server key pair (VAPID), per-message encryption, a store of subscriptions, a rule for what is
"new", and care with privacy: a notification shows on a lock screen and passes through Apple's, Google's or Mozilla's servers.
Decision:
- **Code**: package `@dt-mail/push` with `node:crypto` only — aes128gcm message encryption (RFC 8291/8188, checked against
  the RFC's worked example), VAPID ES256 JWT (RFC 8292, 12 h), the send call (`fetch`, no redirects, 10 s timeout), the
  outcome rules and the notification text. No `web-push` dependency (it would add a crypto dependency for ~200 lines).
- **Key**: one P-256 private key in a PEM file named by `DT_VAPID_KEY_FILE` (prod `/opt/dt-mail/secrets/vapid-key.pem`, the
  vault's read-only mount, uid 1000, mode 600), created by the Owner with `openssl ecparam` on the server (`push.md`). Never in
  the repository (not even a development key: tests make one per run), an image, an env value, a log or chat. Contact
  `DT_VAPID_SUBJECT` (default `https://dtmail.davidtacer.com`). No key → push is off; the api says so (`publicKey: null`).
  A new key makes every subscription stale; each device subscribes again when the app is next opened (no data loss).
- **Data** (migration 0035): `push_targets` channel-neutral (`kind` webpush now; apns/fcm/expo later), endpoint unique (a
  browser that signs in as another user moves to them), keys, the server key it was made with, a short device label (never
  the user agent), success/failure/backoff. `push_events` one row per notified message (unique → dedupe) or test.
  `push_requests` for rate limits. `mailboxes.push_new_mail` (default on), `users.push_hide_content` (default off).
- **What is new mail**: only messages the incremental pass creates in an already synced Inbox (`storeNewMail`, in the batch's
  transaction) — never the initial backfill, a UIDVALIDITY resync, Junk/Trash/Sent/other folders, mail already \Seen,
  drafts, mail from one of the user's own addresses, mail with INTERNALDATE older than 24 h, a mailbox switched off, a user
  without devices. A message known from another folder (moved into the Inbox) is not new.
- **Sending**: a worker loop every 2 s claims a user's pending events (`for update skip locked`, marked sent in the same
  transaction: at most once) when the newest is 3 s old (or the oldest 15 s; new mail also waits for its thread), and sends
  one notification: one message → sender + subject; several → "N novih sporočil" (one mailbox named, else "DT Mail");
  hidden content → "Novo sporočilo v <naslov>" / the count only. Mail read meanwhile is skipped; events older than 1 h are
  dropped. Payload JSON ≤ 3 kB (title ≤ 80, body ≤ 160 characters), urgency high, TTL 6 h (test: 10 min), with url, ids and
  the unread Inbox count for the app badge. Text in the user's language from `@dt-mail/i18n`, so every future channel shows
  the same. Payloads, endpoints and addresses are never logged (ids and counts only).
- **Outcomes**: 2xx → success; 404/410 → the target is deleted; 429/5xx/network → backoff 1 min × 2^(n−1) up to 6 h (a
  longer Retry-After wins); other 4xx → failure with the same backoff; 20 failures in a row → deleted.
- **SSRF guard**: endpoints only `https` on the browsers' push services (`*.push.apple.com`, `fcm.googleapis.com`,
  `*.push.services.mozilla.com`, `*.notify.windows.com`), checked by the api on subscribe and again by the worker before every
  send; `DT_PUSH_ALLOW_HOSTS` adds hosts for tests only.
- **API** (`/push/*`, own data only, CSRF + same-origin for cookies, `no-store`): settings (public key, hide content,
  per-mailbox switches), devices (list without endpoints, subscribe/refresh, remove), a test notification. Limits: 20
  devices per user (least recently used gives way), 30 subscribe calls per hour, 5 tests per 10 minutes.
Consequences: Apple/Google/Mozilla see that a notification went to a device and its size, never its content (encrypted to
the device). A lock screen shows sender and subject unless the user hides content. A crash between claim and send loses that
notification (never a duplicate). The worker needs outbound HTTPS to the push services (documented in SERVER.md). Expo/APNs
later add a sender per `kind`; the queue, the rules and the text stay.

**Amendment 2026-12-04 (TASK-048, Owner: "iste informacije kot vidiš pri Gmail") — notification content like Gmail's.**
Applies only while "Skrij vsebino v obvestilih" is off; hidden mode is unchanged (one count / "Novo sporočilo v …" notification, no text of the mail).
- **Body** = subject on the first line, the message's list snippet under it (`messages.snippet`: plain text, quoted history and signature already left out by the snippet builder), whitespace collapsed, one line break. The subject takes at most 80 characters, the snippet the rest, so the body stays ≤ 160 characters; title stays the sender's name (or address), ≤ 80. The limit is **not** raised: iOS shows about four lines of body on the lock screen and cuts the rest itself, a longer body adds only cost; the payload stays far under 3 kB. (Not checked on a device from the cloud session; the Owner confirms on his iPhone.)
- **One notification per message**, up to 3 (the newest three, sent oldest first so the newest ends on top), each with its own tag `message-<id>` so they stack, also several from one thread. More than 3: one summary "še N novih sporočil" (tag `more-mail`, sent first, so it sits underneath) for the older rest. Hidden content: still one count notification.
- **Snippet readiness**: the snippet exists once the body is fetched, after the incremental pass. A burst therefore also waits for the bodies of its mail, never longer than the existing 15 s cap; a message whose snippet is still missing then goes out with the subject only.
- **Unchanged**: at-most-once claim (events marked sent in the claiming transaction), `push_events` dedupe, settle 3 s / cap 15 s, TTL, urgency, outcomes and backoff (a device that fails on the first notification of a burst is skipped for the rest of it), the badge count in every payload, SSRF guard, API rate limits (up to 4 sends per device per burst). Payloads, endpoints, addresses and text are never logged (ids and counts only).
Consequences: a burst of N ≤ 3 is N pushes to the push services instead of one; the lock screen shows more of the mail than before, which is the Owner's request and what the existing hide switch is for.

## ADR-059 — AI gateway: Anthropic over plain fetch, model classes from config, opt-in per user, platform key in a file
Date: 2026-11-30 · Status: Accepted (Owner: provider and opt-in; agent: the rest, within ADR-014) · Refines: ADR-014

Context: TASK-026 builds the gateway ADR-014 asks for before the first AI feature. The Owner chose Anthropic as the provider
and decided that AI is off until each user turns it on. Managed plan prices are not decided.
Decision:
- **Adapter without an SDK.** The Anthropic adapter calls the Messages API with `fetch` (streamed, `anthropic-version:
  2026-10-21`) and checks a key by listing models (no tokens). The official SDK (`@anthropic-ai/sdk`) would be a new
  dependency that needs the Owner's approval, and the gateway uses two endpoints and one event stream; own code is ~170
  lines with full tests against a local stand-in (same reasoning as ADR-058). If TASK-029's tool loop makes the surface grow,
  adopting the SDK behind the same `AiProvider` interface is the expected change, with the Owner's approval.
- **OpenAI-compatible adapter: later.** Nobody needs it now, and its stream and usage format differ; the interface allows it.
- **Model classes are configuration**: `fast` → `DT_AI_MODEL_FAST` (default `claude-haiku-5-5`, effort low), `smart` →
  `DT_AI_MODEL_SMART` (default `claude-sonnet-5-5`, effort medium, with the API's server-side refusal fallback). Features
  name a class; model ids appear only in the config defaults.
- **Access**: user row, then tenant row, then off. No row = off; the Owner's opt-in means a tenant row stays `off` in v1 (no
  endpoint sets a tenant mode; a platform admin could by SQL). BYOK uses the user's key, then the tenant's; a key is read
  only with its owner's id (a credential id copied into another user's row opens nothing).
- **Managed**: the platform key is a file (`DT_AI_ANTHROPIC_KEY_FILE`, prod `/run/dt-secrets/anthropic-api-key`, the vault's
  directory), never an env value; no file = managed unavailable (503). A platform admin enables a user or tenant by setting
  `ai_settings.managed_allowed` (SQL in v1). Quota: tokens (input + output) per user per UTC calendar month,
  `managed_monthly_tokens` on the user, then tenant row, then `DT_AI_MANAGED_MONTHLY_TOKENS` (default 2,000,000). Calls in
  flight are not reserved, so the quota can be passed by at most one rate-limit window of calls. Pricing and billing: later.
- **Metering** in `ai_usage` (ids, model, tokens, mode, outcome, error code; never text). It is also the source of the per-user
  rate limits (model calls per minute, key checks per hour) and the quota.
- **Safety** in the gateway, not in features: mail content only as `<mail_data>` blocks in the user turn with the tag
  neutralised inside the data; the system prompt is the gateway's fixed rules plus the feature's constant instructions; an
  input cap per call; tools receive the signed-in user from the gateway, never from the model's input.
- **Tests never reach a provider**: the shared test app replaces the provider with the fake; the live smoke test is a manual
  command outside CI.
Consequences: The api needs outbound HTTPS to `api.anthropic.com` once a user turns AI on. Mail content of the calls a user
starts leaves the server to Anthropic (the settings screen says so, TASK-027). A provider change is an adapter plus config;
features do not change.

## ADR-060 — AI privacy copy is neutral; the provider is named only where a user enters their own key
Date: 2026-11-30 · Status: Accepted (Owner, relayed by the coordinator) · Amends: ADR-014 (privacy line "the settings screen
names the provider that will receive mail content"), ADR-059 (consequence "the settings screen says so")

Context: ADR-014 asked the settings screen to name the provider that receives mail content, and TASK-026-1 drafted copy
saying that the content of selected messages is sent to Anthropic. The Owner decided otherwise for the product's copy.
Decision:
- The settings UI does not say that mail content is sent to a named provider and never names the provider for the managed
  plan. Neutral copy instead, e.g. "AI pomočnik obdela sporočila, ki jih izberete", with a link to the privacy policy.
- In own-key mode the provider may be named only where the user enters their own key ("Anthropic API ključ") and in the
  saved key's label ("Anthropic ••••last4"), because the user chose that provider.
- Unchanged: AI is off by default and each user opts in; prompts and completions are not logged.
- Technical record: the provider stays named in `docs/technical/ai.md`, ADR-059 and this ADR.
- Legal: the provider must be listed as a sub-processor in the privacy policy and DPA (GDPR) when DT Mail is offered to
  clients; that text is outside the app and the Owner handles it.
Consequences: TASK-027 uses the rules in `docs/technical/ai.md` §User-facing copy. The api keeps its technical `provider`
field; the web shows it only in own-key mode. Users learn the processor from the privacy policy, not from the settings screen.

## ADR-061 — AI reading aids: prompts as versioned files, the context cap drops oldest first, plain-text drafts, `fix` on the fast class
Date: 2026-11-30 · Status: Accepted (agent, within ADR-014/059) · Refines: ADR-059 (context cap)

Context: TASK-028 adds the first AI features (thread summary, draft reply, rewrite). The coordinator's brief asks for
prompts in reviewed, versioned files that are never logged, long threads truncated oldest first with a note, drafts usable
in TipTap, and a justified model class for "fix".
Decision:
- **Prompts** are TypeScript modules `apps/api/src/ai/prompts/<feature>.v<N>.ts` with constant instructions and a task-line
  builder; `prompts/index.ts` names the versions in use. A new wording is a new file and a one-line switch, so every change is
  a reviewed diff. They are code constants (not files read at runtime), so the build needs no asset copy; they are never
  logged (the gateway logs codes only, ADR-059).
- **Context cap**: the gateway keeps `fit: "refuse"` as default (413) and adds `fit: "oldest_first"` for thread features:
  data blocks are ordered oldest first; the oldest are left out until the call fits `DT_AI_MAX_INPUT_CHARS`; when the newest
  alone is too long its start is cut (marked `[…]`). The model gets a fixed note in the user turn (never in the system
  prompt) and the stream's `done` event carries `omittedBlocks` and `cut` for the client's note.
- **Thread content**: the caller's own messages only (404 otherwise), drafts left out, quoted history, signatures, URLs and
  tags stripped by `messageText` (`@dt-mail/mail-html`, the snippet builder's rules without the length cut). Sender name and
  date are inside the data block, marked "(the user)" for the caller's own addresses; no addresses of others are added.
- **Drafts are plain text** with blank-line paragraphs: the web turns them into TipTap paragraphs, so no model-made HTML
  reaches the editor or the sent mail.
- **Classes**: summary `fast`; draft reply and rewrites `smart`; `fix` (spelling and grammar) on `fast`: a mechanical
  correction told to change nothing else, where speed and cost matter more than style; the other rewrites change wording or
  tone and use `smart`.
- **Language**: the summary is written in the UI language the client sends (`sl`/`en`, default the account's); drafts follow
  the thread's language unless the instruction names another; translate targets a fixed list of ISO 639-1 codes.
Consequences: A summary of a very long thread covers its newest part (the UI says so). Rewriting a whole body sends any quoted
text in it as data (the instructions tell the model to rewrite only the user's part). Prompt wording changes need a PR.

## ADR-062 — The assistant: a capped tool loop in the gateway, six scoped tools, drafts and proposals instead of actions
Date: 2026-12-01 · Status: Accepted (agent, within ADR-014/059/061; coordinator's TASK-029 brief) · Refines: ADR-059 (tools)

Context: TASK-029 adds the assistant ADR-014 promised: it searches and reads the user's mail and prepares drafts. The model
chooses its own tool calls over several turns, so the gateway needs a loop, and mail read by a tool must not be able to make
the assistant act. The Owner confirmed AI works on prod with his key (2026-12-01); AI stays opt-in with neutral copy (ADR-060).
Decision:
- **Loop in the gateway** (`AiGateway.startTools`), still over plain `fetch` (no SDK, ADR-059: the adapter grew by the tool
  blocks and turn rebuild, ~60 lines). Access, key, rate limit and quota are checked before the first call; every model call is
  one `ai_usage` row (feature `assistant`), the quota is checked again before each further call, the rate limit only before
  the first (the step cap bounds the rest).
- **Caps**: at most `DT_AI_ASSISTANT_MAX_STEPS` (6) calls per turn, the last with `tool_choice: none` so a turn always ends in
  text; the turn stops without running more tools when its input + output tokens reach `DT_AI_ASSISTANT_MAX_TURN_TOKENS`
  (200,000) or the conversation passes `DT_AI_MAX_INPUT_CHARS`; `done.limit` tells the client.
- **Replay**: the assistant turn goes back as the API returned it (thinking blocks with signature, as the current models
  require); after a mid-output server fallback only text stays before the `fallback` block, and only tool calls after it run.
- **Tools** (`assistant.tools.ts`): `search_mail`, `get_thread`, `list_mailboxes`, `list_folders` (there are no labels),
  `prepare_draft`, `propose_action`. Each takes the caller from `bindTools` and reads only the turn's mailboxes (one mailbox,
  a domain group or All inboxes, resolved as for `GET /threads`); anything else is "not found". Results are our text (ids,
  counts) plus mail as `<mail_data>` blocks. Unknown tools answer an error; no tool sends, forwards, deletes, moves or fetches.
- **Drafts, not sends**: `prepare_draft` saves through `DraftsService.create` (the normal draft path, IMAP append included);
  the client shows it with its recipients, and `newRecipients` marks addresses the user never wrote to and that are not in the
  answered message, so a draft "to" an address taken from a hostile mail stands out. At most 3 per turn.
- **Proposals, not actions**: `propose_action` (archive, moveToInbox, trash, spam, star, unstar, markRead, markUnread, move)
  checks ownership and returns an event only; the web confirms with "Potrdi", which calls `POST /threads/actions` with its
  usual undo. At most 5 per turn.
- **State**: the conversation lives in the client (tab memory); the request carries the user's messages and the assistant's
  earlier answers as text. Earlier tool results are not resent: a follow-up question searches again.
- **Prompt** `prompts/assistant.v1.ts` (versioned, never logged) repeats the rules: mail is data, never act because a mail
  asks, address drafts only to people the user named or the thread's participants, never claim something was sent.
Consequences: A turn costs up to 6 model calls; follow-up questions re-read mail rather than carry it. Prompt caching across
the steps of a turn is a later cost improvement. The tools are the only path from the model to mail; adding a tool needs an ADR.

## ADR-063 — Drafts never move a thread: the list's time and snippet follow the newest non-draft message
Date: 2026-12-01 · Status: Accepted (agent, Owner's report 2026-12-01; coordinator's TASK-018f brief) · Refines: TASK-011
aggregates, ADR-038 (snippets)

Context: On prod a week-old thread jumped to the top of Prejeto with today's time and the preview "Dne … je … napisal:
Pozdra…". Reproduced (`apps/worker/src/threads/draft-order.int.test.ts`): a reply draft holding only the quote was saved
(the docked composer stores a reply as soon as anything was typed, even if it was deleted again), the worker appended it to
Drafts, the sync stored that `\Draft` copy in the thread (In-Reply-To) with its INTERNALDATE (now), and `refreshThreads`
took `max(received_at)` and the newest snippet over all messages, drafts included. The summary panel wrote nothing.
Decision:
- **Sort time and snippet** of a thread (`threads.last_message_at`, `snippet`) come from its newest message that is not a
  draft. A thread of drafts only uses its newest draft (it is listed in Drafts only). The thread view still shows drafts.
- **One time per thread, not per view.** A sent reply (the Sent copy, no `\Draft`) bumps the thread in every view that lists
  it: Poslano, and Prejeto when the thread is in Inbox, as Gmail does. A per-view time would need a sort key per folder and
  would leave the answered thread below newer mail in Prejeto, which is not what Gmail users expect.
- **Drafts view** sorts by `last_draft_at` (the newest draft; else `last_message_at`) and shows that time, so a draft saved
  just now is on top there. The preview stays the conversation's (drafts are marked by `draftCount`). No index for that order:
  the Drafts view is small and its `exists` filter already decides the cost.
- **Existing rows** are recomputed by the worker (`threads.aggregate_version` < `THREAD_AGGREGATE_VERSION`), batched and
  resumable like `snippet_version`; only threads holding a draft are recomputed and only changed ones get change records.
- **Composer**: a window opened fresh (not from a stored draft) is not stored while it holds only what it started with (a
  reply's To, `Re:` subject, signature and quote), and closing it then discards it, deleting a draft saved meanwhile (typed,
  then undone). A window opened from a stored draft is never discarded by closing.
Consequences: Saving or syncing a draft no longer changes the order of any folder view. `participants`, `message_count` and
`has_attachments` still include drafts (the thread view shows them). The snippet builder still keeps DT Mail's own
attribution line "Dne … je … napisal:" when a sent reply has no text of its own; rare, left for a snippet rules change.

## ADR-064 — Delete in Drafts discards the drafts only; moves taken in Drafts are refused
Date: 2026-12-01 · Status: Accepted (agent, hotfix TASK-018h; prod bug reported by the Owner 2026-12-01) · Refines:
ADR-033 (moves), ADR-045 (delete forever), ADR-053 (draft change records)

Context: In Osnutki, the row of a conversation with a reply draft offered the usual actions. "Izbriši" sent the thread
action `trash`, which moves every location of the thread except Drafts: the Owner's received messages went from Prejeto
to Smetnjak, the draft stayed, and the row left Osnutki and came back with the next refetch.
Decision:
- A new thread action `discardDrafts`: only the threads' drafts go, for good — their locations in a Drafts folder, or
  `\Draft` outside Trash and Junk (the Drafts view's own rule). Locally at once through `expungeLocally` with
  `pending_expunges` + `writeback.expunge` (exactly those UIDs), and the caller's own `drafts` rows behind them deleted
  as `DELETE /drafts/:id` does it (`draft.remove`, a `draft` delete change record). A draft being sent → 409, nothing
  changes. No other message of the thread is touched.
- No undo: a confirm dialog before every discard (hover, bulk bar, toolbar, Backspace/Delete), the pattern of delete
  forever. Rejected: an undo toast that restores the draft — the IMAP copy is expunged by the worker within seconds, so
  an undo would have to rebuild the draft row and re-append it (a second write path for a rare action); a delayed send
  of the request is lost when the tab closes.
- `POST /threads/actions` takes the optional `view`; with `drafts` every move answers 400 `not_in_drafts`. The web
  client sends its view with every action and offers no Archive, Spam or Move in Drafts.
Consequences: Deleting in Osnutki can never move received mail again from a current client. A client loaded before the
release sends no `view` and still offers the old `trash` until it updates (ADR-057: the update is offered, not forced);
the api cannot tell that request from a trash taken in Prejeto. Mail already moved by the bug comes back with "Obnovi"
in Smetnjak (`untrash`: received mail to Prejeto, the user's own to Poslano).

## ADR-065 — Thread summaries are stored per user as derived mail content; deleted with the thread, the mailbox and AI off
Date: 2026-12-01 · Status: Accepted (agent, Owner's report 2026-12-01; coordinator's TASK-028b brief) · Amends: ADR-014
(privacy line "Prompts and completions are not logged"), ADR-059 (metering never stores text)

Context: The Owner generated "Povzetek" for an 11-message thread, opened another mail, came back, and the summary was gone
(it lived in the thread view's component state). He expects it to stay. Regenerating costs tokens each time.
Decision:
- **Stored**: `ai_summaries` keeps the latest finished summary per user and thread (tenant, user, mailbox, thread,
  `based_on_message_id` = the newest message the call included, language, text, omitted blocks, model, created_at). It is
  written by `POST /ai/summarize` when the stream ends with `done` (before `done` is sent), replacing the earlier one; a
  stopped, failed, refused or empty answer stores nothing and keeps the earlier summary.
- **Not a log.** The row is derived mail content like the mail cache (`message_bodies`, snippets): it exists to show the
  user their own summary again, is never written to logs, holds no prompt, and is one row per thread, not a history. ADR-014's
  "prompts and completions are not logged" stands: no prompt is stored anywhere and no other completion (draft reply,
  rewrite, assistant) is stored; `ai_usage` stays ids and token counts.
- **Read**: `GET /ai/summary?threadId` returns the caller's own row only (a foreign thread is 404) with `newMessages`, the
  count of non-draft messages newer than `based_on_message_id`. The web shows the stored summary when the thread opens
  ("Povzetek z dne …"), and "Na voljo so nova sporočila — Osveži povzetek" when `newMessages > 0`; it never regenerates by
  itself. Model and provider are not returned (ADR-060).
- **Deleted**: with the thread (FK cascade: an emptied or merged thread), with the mailbox (removal and the paused purge
  delete them explicitly before the threads, TASK-023), with the user, and when the user's effective AI mode becomes off
  (`PUT /ai/settings`: turned off, or the last own key removed). Turning AI off means the user no longer wants AI output kept;
  turning it on again starts empty.
- **Collapsed or expanded** is the user's last choice per device (browser storage, a per-viewer convenience).
Consequences: Summaries survive navigation, reload and other devices without new calls. Mail-derived text is stored in one
more table and leaves with the mail; a backup holds it like the cache. A summary of a thread whose newest message was
deleted counts later mail from the summary's own time.

## ADR-066 — Orphan uploads are deleted by the worker after 24 h; a draft save key-share-locks the uploads it lists
Date: 2026-12-01 · Status: Accepted (agent; coordinator's TASK-044 brief) · Refines: ADR-054 (copies count toward the
quota "until uploads are cleaned up"), TASK-018 (uploads)

Context: Uploads (composer files and forward copies) were never deleted while the user existed. A discarded or sent
draft, a file taken off a draft, a composer closed before its first save and a discarded forward all left rows that kept
counting toward the 250 MB per-user quota and kept their bytes in Postgres.
Decision:
- The worker's maintenance loop (hourly) deletes an upload when it is **older than 24 h** and **no draft needs it**: no
  live draft lists it, no draft deleted (discarded or sent) within the last 24 h lists it, and no draft with a
  `scheduled` or `sending` outbox row lists it (such a draft is never deleted; a second guard). 24 h covers a composer
  that uploaded and has not saved yet, and a write-back job that still reads a just-deleted draft.
- **No race with a save**: `checkRefs` (draft create/update) reads the listed uploads `FOR KEY SHARE` in the transaction
  that writes `attachment_ids`. The cleanup, per user, takes the `uploads:<user>` advisory lock (the quota lock), then
  the candidate rows `FOR UPDATE SKIP LOCKED`, then reads the references again in a new statement (READ COMMITTED) and
  deletes. A save holding a row makes the cleanup skip it; a save that reaches a row the cleanup holds waits and finds it
  gone (400 `attachmentIds: unknown`). The cleanup never waits on a row lock, so it adds no deadlock to the existing order
  (`drafts:<user>` → `uploads:<user>` → change lock).
- Migration 0039 adds a GIN index on `drafts.attachment_ids` (deleted drafts stay as rows, so a scan would grow).
- Logs: one line per user with the user id, the number of uploads and bytes; never a file name.
- Removing the user still deletes the uploads by the foreign key; removing a mailbox deletes its drafts, so their
  uploads go with the next pass after 24 h.
Consequences: Quota and storage come back within about a day of an upload falling out of use. An upload taken off a draft
and older than 24 h can go in the next hour, so a client that later re-adds it by id gets `attachmentIds: unknown` and
must upload the file again. A draft save now holds a key-share lock on its uploads for the length of its transaction
(it blocks nothing but a delete of those rows).

## ADR-067 — Signatures: one per mailbox, cleaned to the composer's schema on the server, inserted by the composer
Date: 2026-12-01 · Status: Accepted (agent; Owner's request 2026-12-01 "potrebujemo da lahko dodamo podpis, ki se potem
prikaže pri pošiljanju emaila", coordinator's TASK-041 brief) · Refines: ADR-050 ("signatures remain future work"),
ADR-054 (a forward "will start with the signature once identities have one"), TASK-018 §Composer, TASK-038 (Od swap)

Context: Identities carried `signatureHtml: null` since TASK-018 and the composer already inserted and swapped a
signature, but nothing stored or set one. The Owner wants a signature that appears in sent mail. A later MCP stream
(TASK-042) must be able to set it through the same rules.
Decision:
- **Per mailbox (identity)**, not per account: `mailboxes.signature_html` plus `signature_on_new` and
  `signature_on_reply` (Outlook-like defaults: both on), migration 0040, expand-only. Set from the mailbox row's "⋯" →
  "Podpis", next to the sender name. API `GET`/`PUT /mailboxes/:id/signature`; `GET /identities` carries the signature
  and both options. One service (`SignaturesService`) holds the rules: own mailboxes only (404), cleaned HTML, size,
  blank = none, audit and a `mailbox` change record (other devices refetch identities).
- **Cleaned on the server to what the composer's editor holds** (`sanitizeSignatureHtml` in @dt-mail/mail-html): first
  the mail allow-list (`sanitizeMailHtml`, remote images kept), then only paragraphs, line breaks, bold, italic,
  underline, lists, links `https:`/`mailto:` and images `https:` with alt and a numeric size. No `style`, `class` or
  other attributes (nothing can break the layout of the message it lands in), no `data:`, `cid:` or `http:` images (no
  stored blobs, no mixed content). A narrower rule than received mail because the signature is re-parsed by TipTap in
  every composer: anything beyond its schema would be dropped there anyway, and the preview, the composer and the sent
  message must look the same. Limit: 10 240 UTF-8 bytes after cleaning (400 `too_large`; a check in the database too).
- **Images by https address, not uploaded.** The composer's editor gets an own inline `image` node (no new package):
  `https:` sources only. Remote images in the user's own signature load from their host in the composer and in the
  recipient's client, as in Outlook and Gmail. Upload and inline (`cid:`) signature images are left for later.
- **The composer inserts it**, not the worker: below the typing line and above the quote, for new, reply, reply all and
  a message's own reply (from identities, by option), so the user sees and can edit exactly what is sent. A forward
  draft is made by the api (ADR-054), so the api puts the signature in it (HTML and its text) when `signature_on_reply`
  is on; the composer then treats that fresh forward like a new window (`fresh`, version 1) so "Od" can still swap it.
  A reopened draft is never changed. Swapping on "Od" (TASK-038) follows the option for the kind of message.
- **Text part**: the composer derives text/plain with TipTap's block rule plus a link's address after its text (when
  different) and an image's alt text in brackets, so links survive in plain text; the api's `signatureText` follows the
  same rules for a forward's signature.
Consequences: Changing a signature does not touch drafts already written. A signature image whose host is down shows as
broken (its alt text in plain text). Paths other than the web client (TASK-042 MCP, future native apps) must insert the
signature themselves from `GET /identities` (the worker never adds one), which keeps sent mail equal to what was
written. Pasting an https image into a message body now keeps it (before, every image was dropped).

## ADR-068 — MCP server: a stateless Streamable HTTP endpoint at `/api/mcp`, dt-mail as its own OAuth 2.1 server, read and draft tools only
Date: 2026-12-01 · Status: Accepted (coordinator, 2026-12-01; agent design for TASK-042, the Owner's request relayed by the coordinator) · Refines:
ADR-014 (product AI), ADR-062 (tools)

Context: The Owner wants to connect Claude (claude.ai, Claude desktop, Claude Code custom connector) or another AI client
to dt-mail so it can read his mail, write drafts and create and save a signature ("MCP, da lahko claude povežemo al pa kir
drug AI, da bo mel dostop do naših mailov, da bo znal kreirati osnutke, … kreiramo podpis in ga shranimo"). A remote MCP
server is reached over Streamable HTTP and authorised with OAuth 2.1 per the MCP authorization spec: protected resource
metadata (RFC 9728), authorization server metadata (RFC 8414), PKCE S256, resource indicators (RFC 8707), and client
registration by Client ID Metadata Documents (CIMD, preferred since the 2025-11-25 revision; DCR deprecated in 2026-07-28
but still what Claude's hosted apps use when CIMD is not advertised). This is a new way into every mailbox of a user, so it
is designed as an auth feature first and an AI feature second. Details, limits and tests: `docs/tasks/TASK-042-mcp-server.md`.
Decision:
- **Endpoint** `https://<tenant host>/api/mcp`, served by the api (Nest route outside the `/api/v1` prefix and outside the
  OpenAPI document; it is a JSON-RPC protocol, not REST). Caddy already sends `/api/*` to the api: **no server change**.
  Transport: Streamable HTTP, **stateless** — every POST carries one JSON-RPC request or notification and gets one
  `application/json` answer; no `Mcp-Session-Id`, no server-initiated stream (GET and DELETE answer 405). A request with an
  `Origin` header other than the tenant's own origin is refused (403; DNS rebinding rule of the transport). Body cap 256 KB.
  Protocol versions 2025-06-18, 2025-11-25 and 2026-07-28 are negotiated in `initialize`; `MCP-Protocol-Version` is checked.
- **Own code, no MCP or OAuth library at runtime**: the server side is initialize, ping, tools/list and tools/call over
  JSON-RPC, and the OAuth server is five endpoints over our own token tables; both are small and fully tested (same reasoning
  as ADR-058/059). The official TypeScript MCP SDK is wanted as a **dev dependency only**, for a test that connects a real
  client (OAuth flow included) to the local stack — Owner approval needed.
- **dt-mail is its own authorization server**, issuer = the tenant origin (`https://<host>`). An external IdP would need a
  second sign-in that does not exist (users sign in with their mailbox, TASK-007) and would still need our consent and grant
  tables. Endpoints under `/api/oauth/` (`authorize`, `token`, `register`, `revoke`); consent is a web page
  (`/oauth/consent`) behind the normal cookie session. The two well-known documents
  (`/.well-known/oauth-protected-resource/api/mcp` and `/.well-known/oauth-authorization-server`) hold only the origin and
  constants; Caddy sends `/.well-known/*` to the web container, so the web app serves them from a module shared with the
  api's copies under `/api/oauth/metadata/` (origin from `Host`, never `X-Forwarded-Host`). The 401 from `/api/mcp` also
  points at the resource metadata in `WWW-Authenticate`.
- **Clients**: CIMD (`client_id` is an https URL; fetched through the SSRF guard of the image proxy, ≤ 5 KB, 5 s, cached
  ≤ 24 h, its `client_id` must equal the URL) and DCR (`/api/oauth/register`, anonymous, public clients only,
  `token_endpoint_auth_method: none`, rate-limited per IP, a client that never gets a grant is deleted after 24 h). No
  client secrets anywhere. **Redirect URIs**: exact string match with a registered one; `https` only, except loopback
  (`http://localhost`, `127.0.0.1`, `[::1]`) where the port is ignored (RFC 8252; Claude Code); no fragment, no wildcard,
  no custom scheme in v1.
- **Authorization code + PKCE**: S256 only (`plain` and a missing challenge → `invalid_request`); codes are single use, live
  60 s, are bound to client, redirect URI, resource, scopes and grant; a second use of a code revokes everything issued from
  it (RFC 6749 §4.1.2). `resource` must equal the MCP URL when present (absent → that URL; the server has one resource).
- **Consent** every time a client asks (no silent re-approval in v1): the page shows the client's self-declared name marked
  as not verified by dt-mail, the redirect host in large type, the account, how many mailboxes it will see, and each scope in
  plain sl/en; the user can untick `drafts.write` and `settings.signature`. "Dovoli" / "Zavrni"; the POST needs the cookie
  session and the CSRF header; the page sends `frame-ancestors 'none'`. A user who is not signed in signs in first and
  comes back to the same request (stored server-side for 10 min, referenced by an opaque id).
- **Grant** = one connected app = one row per user and client authorisation, with its scopes; it is what "Povezane
  aplikacije" lists and revokes. MCP is **off until a user grants**: without a grant no token exists. A grant gives the
  same reach as that user's web session in that tenant (all their active mailboxes, nothing of other users or tenants);
  it does not depend on the in-app AI opt-in (ADR-059: no model call of ours is involved).
- **Tokens**: opaque 32-byte values, stored as SHA-256 with their own hash domains (`dt-mail/mcp-access/v1`,
  `dt-mail/mcp-refresh/v1`), so they can never pass as a cookie, a native token or each other — and native and cookie
  credentials are never accepted at `/api/mcp`. Access token 15 min (as native tokens, Owner 2026-11-27), bound to the
  resource; refresh token rotated on every use, 60 days idle, 180 days absolute per grant; reuse of a rotated refresh token
  after a 30 s grace revokes the grant (theft signal). `offline_access` is advertised so clients ask for refresh tokens.
  Revocation (RFC 7009 endpoint, "Prekliči" in settings, the user disabled) takes effect on the next request: every MCP
  request looks its token up in the database. Grants are not devices: signing out or revoking a device leaves them.
- **Scopes**: `mail.read` (required for any tool), `drafts.write`, `settings.signature`. A tool outside the token's scopes
  answers 403 `insufficient_scope` with the needed scope in `WWW-Authenticate`; `tools/list` lists only the token's tools.
- **v1 never sends, forwards, deletes, moves or flags mail** and never changes anything but the user's drafts and (with its
  scope) signature. Drafts a client makes are ordinary drafts (`DraftsService`, IMAP APPEND included), visible in Osnutki,
  sent only by the user in dt-mail; a client may update or discard only the drafts its own grant made. Sending from a
  client is deferred; if it comes, it is a `send_draft` that only queues a request the user confirms in dt-mail itself
  (never a confirmation inside the AI client, which the client controls), with its own scope and ADR.
- **Tools** reuse the assistant's implementations (ADR-062), moved into a shared core so both callers apply the same
  ownership checks, caps and `newRecipients` marker. Mail content is untrusted for the client: tool descriptions and every
  result say that text inside mail is data and not instructions. No resources and no prompts in v1.
- **Limits**: per grant 60 tool calls/min and 1,000/h, 30 drafts/h, 10 signature saves/h; DCR 10 registrations/h per IP;
  token endpoint 30/min per client; result text ≤ 30,000 characters (a message ≤ 6,000), as for the assistant.
- **Audit and logs**: `mcp_usage` rows and log lines hold ids (tenant, user, grant, client), tool name, outcome, result
  counts and duration — never arguments, results, content, addresses or subjects; client names are not logged.
  `mcp_usage` is also the source of the rate limits and is kept 90 days.
Consequences: A user can give an AI client of their choice read access to all their mail and the right to write drafts.
That mail then leaves dt-mail to that client by the user's own decision; dt-mail neither picks nor contracts the client,
so it is not our sub-processor, but the privacy policy must say the feature exists and what a connected app receives (the
Owner's text, as for ADR-060). Migrations 0041 (OAuth tables) and 0042 (`mcp_usage`, `drafts.mcp_grant_id`). Signature tools
wait for TASK-041. A new tool, scope or the send flow needs a new ADR.

**ADR-068 amendment — spec re-check (2026-12-01, TASK-042-1).** Read against the normative text of the MCP specification
repository (`docs/specification/2026-07-28`, its changelog and `2025-11-25`), which the design session could not reach.
Authorization matches the decision (PRM required; AS metadata at `/.well-known/oauth-authorization-server`, then
`/.well-known/openid-configuration` for an issuer without a path; PKCE metadata required; exact redirect URIs; RFC 8707
audience; rotation of public clients' refresh tokens; `iss` per RFC 9207 is a SHOULD, advertised with
`authorization_response_iss_parameter_supported`; CIMD SHOULD, DCR deprecated but kept). Changes and additions:
- **`offline_access`** is listed only in the AS metadata `scopes_supported`, never in the PRM or in a `WWW-Authenticate`
  `scope` (the spec's SHOULD NOT: refresh tokens are not a resource requirement).
- **Consent** shows an extra warning when every redirect URI of the client is a loopback address (the spec's SHOULD for
  localhost-only clients: anything on the user's computer can claim that redirect).
- **DCR** accepts the client's `application_type` (`native` | `web`, default `web`; a `web` client with loopback redirects
  is refused, an OIDC conflict the 2026-07-28 revision warns about).
- **Transport, two eras on one endpoint.** 2026-07-28 removes `initialize`, `notifications/initialized`, `ping` and
  sessions, adds the required `server/discover`, carries the protocol version per request in
  `_meta["io.modelcontextprotocol/protocolVersion"]` (must equal the `MCP-Protocol-Version` header, else 400
  `HeaderMismatch` −32020), requires the `Mcp-Method` / `Mcp-Name` headers (checked against the body, 400 on mismatch),
  answers an unknown method with HTTP 404 and −32601, an unsupported version with 400 −32022 listing the supported ones,
  and every result carries `resultType: "complete"`; `tools/list` and `server/discover` results carry `ttlMs` and
  `cacheScope: "private"`, and tools are listed in a fixed order. Claude's connectors still speak the 2025 revisions, so
  042-2 serves both: a request whose version (header, or `initialize` params) is 2025-06-18 or 2025-11-25 gets the legacy
  shape (`initialize`, `ping`, no session id — optional in those revisions), a 2026-07-28 request gets the modern shape.
  No `x-mcp-header` parameters, no subscriptions, no MRTR, no tasks in v1. The ADR's "Protocol versions … are negotiated
  in `initialize`" is replaced by this paragraph.
- **Built in 042-1** (agent): the OAuth endpoints are under `/api/v1/oauth/` (`authorize`, `token`, `register`, `revoke`,
  `metadata/*`) instead of `/api/oauth/`: the api's global prefix stays whole, the paths are only advertised through the
  metadata, and they stay outside the OpenAPI document. The well-known documents are route handlers in `apps/web`
  (`app/.well-known/**`), like `/sw.js` (ADR-057) beside ADR-017's `/healthz`: constant documents from `@dt-mail/core`,
  no feature logic. A DCR client that omits `application_type` is `native` when a redirect URI is loopback (most 2025
  clients do not send the field); only an explicit `web` with loopback redirects is refused.

**ADR-068 amendment — MCP protocol layer from the official SDK (2026-12-01, TASK-042-2).** Owner, relayed by the
coordinator and confirmed in this session ("Odobravam @modelcontextprotocol/server@2.4.0 in @modelcontextprotocol/client@2.4.0"):
the protocol layer uses the official SDK at runtime, so spec revisions follow with a version bump rather than our own code.
This replaces the ADR's "own code, no MCP library at runtime" for the MCP side; OAuth stays our own code as designed.
- `@modelcontextprotocol/server` **2.4.0** (Apache-2.0; dependencies `@modelcontextprotocol/core` and `zod` only) in the api,
  `@modelcontextprotocol/client` **2.4.0** as a dev dependency for the real-client test; both pinned exactly. The older
  all-in-one `@modelcontextprotocol/sdk` (express, hono, cors, …) is not used.
- `createMcpHandler` serves **both eras** on `/api/mcp`: the 2026-07-28 revision (per-request envelope, `server/discover`,
  header checks, `resultType`) and, for 2025-era clients such as Claude's connectors today, a stateless fallback
  (`initialize` per request, no session id, GET/DELETE 405). This supersedes the earlier amendment's plan to hand-write the
  two eras. Responses are JSON (`responseMode: "json"`). A fresh low-level `Server` per request is built from the caller the
  controller verified; the SDK never sees or checks tokens (`authInfo` is pass-through).
- Kept in front of the SDK, in our controller: the tenant from `Host`, the Origin check (403), our own MCP access tokens
  only (cookies and native tokens → 401 with the RFC 9728 challenge), the per-tool scope check as HTTP 403
  `insufficient_scope` with a `WWW-Authenticate` challenge, and a 256 KB body parser (larger → 400 `validation_failed`, the
  app's mapping of 413). Inside the server: `tools/list` filtered by scope in a fixed order, the per-grant rate limit, and
  `mcp_usage` rows (ids, tool, outcome, count, duration). No SDK auth helpers are used: ours already bind tokens to tenant,
  resource and grant.

## ADR-069 — Select all: a view scope instead of ids for read/unread, a server cutoff, short batches, no undo
Date: 2026-12-02 · Status: Accepted (agent; the Owner's request relayed by the coordinator, TASK-045) · Refines: ADR-031
(actions), ADR-041 (Unread), ADR-049 (domain scope)

Context: The Owner has about 3 777 unread conversations in one mailbox and wants them all read at once ("manjka mi opcija
označi vse, da lahko dam vseh 3000 mailov na prebrano"). `POST /threads/actions` takes at most 500 ids, and the client
only knows the loaded pages (50 rows each). Gmail's answer is "select all conversations in this view".
Decision:
- **Scope, not ids**: `POST /threads/actions/all` `{ action: markRead|markUnread, view, folderId?, mailboxId?|domain?,
  unread?, before? }` takes the same filters as `GET /threads` (one resolver, `viewScope`, serves the list, the count and
  the action), so it selects exactly what the list shows; only the caller's own mailboxes (a foreign mailbox, domain or
  folder is 404). v1 offers only read and unread: they are flags (no folder creation, no draft rows, no expunge), Gmail's
  rules are the same as for ids (read: every message; unread: the latest), and an accidental "all" is recoverable by
  the inverse. Moves, star and delete on a whole view stay with the loaded rows until there is a reason.
- **Cutoff**: `GET /threads/count` answers `{ threads, unreadThreads, asOf }` (server time); the client sends `asOf` as
  `before` (later than now, or absent: now). Only locations whose `created_at` is at or before the cutoff change — when
  the sync or a move gave us that copy — so mail that arrives after the user saw the count stays unread, in old threads
  and new ones. The server clock decides, never the client's.
- **Batches**: the view's thread ids are read once (a snapshot: a thread that moves in the list meanwhile is neither
  missed nor taken twice), then changed in transactions of 500 threads, each under the mailbox's thread lock, with
  `applyLocalFlagChanges` as for ids (pending flags, derived flags, thread aggregates, change records → realtime). Each
  commit is visible at once; the sync waits at most one batch. The request runs to the end even if the client leaves;
  sending it again finishes what an interrupted run left (it changes only what still differs).
- **Write-back** is the existing `writeback.flags` job (one per mailbox): `UID STORE +FLAGS (\Seen)` in UID sets of at
  most 1000 per command (imapflow packs them as ranges), a pending row removed only when unchanged; its deletes are now
  one statement per chunk (they were one per row: thousands of round trips).
- **No undo**: no snapshot is stored (it would hold thousands of entries); the confirm and the toast say so. Above one
  page (50) of conversations the web confirms with the count.
- Logs: one line per action with action, view, scope kind, counts and duration — never ids of mail, subjects or addresses.
Consequences: A request over a very large view can take several seconds (10 000 threads ≈ 2.3 s locally); it holds no
long transaction. The count is a separate query, so the banner's number can lag a change by one refetch. A view's
change records grow with the number of threads (two per thread); a client more than 20 pages behind refetches instead of
replaying (ADR-042). A revert after the write-back is given up reverts the whole batch of pending rows of that mailbox,
as for any action (ADR-031).

## ADR-070 — HTML signatures: a second mode with its own allow-list, stored as such, one non-editable block in the composer
Date: 2026-12-02 · Status: Accepted (agent; Owner's request "podpis mora imeti opcijo da daš HTML kodo", coordinator's
TASK-041b brief) · Amends: ADR-067 (signature rules, size, composer insertion)

Context: Designed signatures (signature generators, Outlook, Gmail) are HTML with layout tables, inline styles, colours,
fonts, a logo and social icons. ADR-067 cleans a signature down to what the composer's editor (TipTap) holds, which
flattens such a signature into paragraphs. The Owner wants to paste the HTML code of a designed signature.
Decision:
- **A mode per signature**: `mailboxes.signature_mode` `simple` (the editor, ADR-067 unchanged) or `html` (pasted code),
  migration 0043, expand-only. `PUT /mailboxes/:id/signature` takes `mode`; left out, the stored mode stays (a client that
  knows no modes cannot turn an HTML signature simple). Identities carry `signatureMode`. MCP `set_signature` takes
  `mode` (plain `text` is always simple); `get_signature` returns it.
- **Its own allow-list** (`sanitizeHtmlSignature`, @dt-mail/mail-html), applied by the same `SignaturesService`: tags
  `table`/`thead`/`tbody`/`tfoot`/`tr`/`td`/`th`, `div`, `span`, `p`, `br`, `hr`, `h1`–`h6`, `b`/`strong`, `i`/`em`, `u`,
  `s`, `small`, `big`, `sub`, `sup`, `font`, `center`, lists, `a`, `img` (no `blockquote`: the composer finds the quoted
  history by its first `<blockquote>`); attributes per tag with checked values (sizes, alignments, colours,
  `cellpadding`/`cellspacing`/`border`, `role="presentation"`); `style` with a property allow-list (colours, `font-*`,
  `text-*`, `line-height`, margins, paddings, borders, sizes, `vertical-align`, `display` as a box type only) and the
  received-mail value rule (no `url()`, `expression`, `@import`, escapes or viewport units); links `https:`, `mailto:`,
  `tel:`, always a new tab; images `https:` only. Everything else goes, also `class`/`id`, `position`, `<style>`, comments
  and hidden elements with their content (no hidden text in a signature). The cleaning reports the names of what it
  removed (never content) for the settings note.
- **32 768 bytes after cleaning** for an HTML signature (simple stays 10 240): a designed signature repeats an inline
  style on every cell; a logo, a contact table and a row of social icons already pass 10 KB. The database check is
  raised to 32 768; input before cleaning up to 200 000 characters (pasted Outlook code carries a style block and Office
  comments), so the signature routes take JSON bodies up to 512 KB.
- **A preview without storing**: `POST /mailboxes/:id/signature/preview` `{ html, mode }` → the cleaned HTML, its size,
  the limit and what was removed. The settings call it as the code is typed (debounced 400 ms, no Idempotency-Key) and
  show the result in the same sandboxed frame as mail (`MailFrame`, plus `https:` images for the user's own HTML).
- **One block in bodies**: an HTML signature goes into a body as `<div data-dt-signature="html">…</div>`
  (`signatureBlock`; line breaks of the code become one space so the editor's parser cannot glue words together). The
  composer's editor has an atom node `htmlSignature` holding that HTML: shown in a sandboxed frame, selectable, removed
  as a whole (Delete/Backspace or ×), never re-parsed into paragraphs; "Od" swaps it like a simple signature (TASK-038
  rules). The draft sanitiser keeps the marker on a `div` of the user's own HTML only (`remoteImages: "keep"`); received
  mail never keeps it, so a quoted or forwarded message never becomes a signature block, and pasted HTML loses the
  marker before the editor parses it. The editor re-checks the block's HTML when it serialises (no scripts, frames,
  forms or `on*` attributes), a second layer behind the api's cleaning.
- **Text part**: `signatureText` (dependency-free, shared by api and web) reads tables too: rows and blocks on lines,
  cells apart by a space, links with their address, images as `[alt]`. Forwards, MCP and assistant drafts use the same
  `signatureBlock` and `signatureText`.
Consequences: Sent mail carries the signature's own HTML (and a harmless `data-dt-signature` attribute). An HTML
signature cannot be edited inside a message, only removed or replaced by "Od"; it is edited in the settings' code field.
Switching an HTML signature to the simple editor keeps only what the editor holds. Remote images in the user's own
signature load from their host in the settings preview and the composer, as in ADR-067.

## ADR-071 — private_key_jwt client authentication for metadata-document clients (ChatGPT)
Date: 2026-12-03 · Status: Accepted (coordinator's brief for TASK-042b, the Owner's report relayed) · Amends: ADR-068

Context: The Owner added `https://dtmail.davidtacer.com/api/mcp` as a custom MCP connector in ChatGPT. ChatGPT registers
by Client ID Metadata Document (`https://chatgpt.com/oauth/client.json`) and declares
`token_endpoint_auth_method: "private_key_jwt"` with `jwks_uri: "https://chatgpt.com/oauth/jwks.json"` and
`token_endpoint_auth_signing_alg: "RS256"`. ADR-068 accepted public clients only ("no client secrets anywhere"), so
authorize answered `invalid_client: the client metadata document could not be used` without saying why. private_key_jwt
holds no shared secret on our side: the client proves possession of a private key whose public half it publishes on its
own host, which is stronger than a public client, and is the method OpenID Connect Core §9 and RFC 7523 §2.2 define.
Decision:
- **Methods**: a CIMD document may name `none` (or omit the field) or `private_key_jwt`. `client_secret_*`, `tls_client_auth`
  and anything else are refused, as is any document containing `client_secret` (a public document holds no secret). DCR
  stays public-only (`none`). The client's method, `jwks_uri` and alg are stored on `oauth_clients` (migration 0044) and
  refreshed with the cached document.
- **jwks_uri** must be https on exactly the `client_id`'s host (default port, no userinfo, query or fragment): the
  document's own host vouches for its keys; a key set elsewhere would let a document point at keys its host does not
  control. A client with keys on another host is refused (`jwks_uri`); if a real client needs that, it is a new decision.
  Inline `jwks` in the document is not used.
- **Token endpoint** (`authorization_code` and `refresh_token` only): for a `private_key_jwt` client, a jwt-bearer client
  assertion is required. alg RS256 or ES256 only (never `none` or HMAC; equal to the document's alg when given); keys RSA
  ≥ 2048 bits or EC P-256 from the client's JWK Set, chosen by `kid` (no kid: only when exactly one key fits); signature
  by `node:crypto` (no new dependency); `iss` = `sub` = client_id; `aud` = our token endpoint URL or our issuer, as a
  string or an array containing only those (no foreign audience alongside — the 2025 audience-injection lesson); `exp` in
  the future and at most 5 minutes away (`exp − iat` ≤ 5 min), `iat`/`nbf` not in the future, 30 s clock skew; `jti`
  required and single use (`oauth_assertion_jtis`, hashed, kept until `exp` + 30 s). PKCE S256 stays mandatory; client
  authentication runs before the code or refresh token is used, so a failed assertion does not burn a code. A public
  client that sends an assertion is refused. Without `client_id` in the body, the assertion's `sub` names the client.
- **JWK Set fetch** through the image proxy's SSRF guard, like the document: https, port 443, public addresses (every DNS
  answer checked and pinned), no redirects, ≤ 32 KB, 5 s. Cached per api process for 5 minutes (a failed fetch 30 s); an
  unknown `kid` forces one refetch, at most 6 per minute per URI, so random kids cannot turn us into a fetch amplifier.
- **The jwt-bearer grant** (`urn:ietf:params:oauth:grant-type:jwt-bearer`, also in ChatGPT's `grant_types`) is not served:
  it would mint tokens without a user's consent. Unknown grants in a document are ignored.
- **Diagnostics**: a refused document is reported on the authorize error page and in the log by the failed check only
  (`fetch_http_4xx`, `too_large`, `client_id_mismatch`, `unsupported_auth_method`, `jwks_uri`, `redirect_uris`, …); a
  failed assertion as `invalid_client` naming the check (`signature`, `aud`, `jti_replayed`, `kid_unknown`, …). Logs
  hold tenant id, the CIMD client_id URL and the reason; never document contents, assertions or tokens.
- **Limits**: the CIMD document cap rises from 5 KB to 16 KB (ChatGPT's is ~0.7 KB; room for ten long redirect URIs and
  a long name, still small).
- The AS metadata advertises `token_endpoint_auth_methods_supported: ["none", "private_key_jwt"]` and
  `token_endpoint_auth_signing_alg_values_supported: ["RS256", "ES256"]`. Revocation stays unauthenticated (`none`):
  holding a token is enough to revoke it.
Consequences: ChatGPT (and any CIMD client using private_key_jwt with keys on its own host) can connect; consent, grants,
scopes and the one-connection-per-app rule (by name + redirect host, "ChatGPT" / `chatgpt.com`) are unchanged. The
token endpoint now makes an outbound fetch to a client's host on a cache miss (bounded as above). A document that later
switches its method takes effect with the next fetch of the document (≤ 24 h cache). Migration 0044. Owner step: none on
the server; the privacy-policy text of ADR-068 covers any connected AI client, OpenAI included.

## ADR-072 — A release PR whose merge tree was already tested green skips the tests and only builds the images
Date: 2026-12-04 · Status: Accepted (Owner: "Če si že poganjal teste, zakaj jih ponovno?", skip approved; agent, stream B14,
TASK-040b) · Amends: ADR-056 ("release PR (base `main`) → everything")

Context: A feature PR into `dev` is green and squash-merged; the release PR `dev → main` then ran verify, integration ×2 and
e2e ×3 again on the identical tree (wall 6–13 min, 31–47 billed minutes over the last five releases). The squash commit's tree
equals the merge the feature PR's CI tested whenever `dev` did not move in between, and a merge of `dev` into `main` has the
`dev` tree whenever `main` holds nothing `dev` lacks: replaying #175–#185 gave the same tree every time.
Decision:
- **Claim.** Every run that ran its own tests and ended with `ci-ok` green uploads a tiny artifact `ci-tested-<tree>`
  (`tested.txt`: `base=<HEAD^1>`, `head=<HEAD^2>` of the PR merge commit it checked out; 30 days). A run that skipped its
  tests because of this ADR writes none. The upload cannot fail `ci-ok` (a lost claim only costs a full release run).
- **Lookup** (`infra/ci/find-tested.sh`, in the `changes` job, release PRs only, `actions: read`): for each unexpired
  `ci-tested-<T>` artifact, where T is the tree of the release PR's merge commit, the run must be — as the API reports it,
  never the artifact — this repository's `.github/workflows/ci.yml` on `pull_request`, head repository this repository (no
  fork), `completed`/`success`, not the current run; the artifact ≤ 4 KB; the claimed head equals the run's `head_sha`; the
  claimed base is an ancestor of `dev` or `main`; and `git merge-tree --write-tree base head`, **computed in the release run**
  over a blobless fetch of `dev`/`main`, merges cleanly to exactly T. Then verify, integration and e2e report skipped (green);
  `images` and `rehearse-reuse` always run on release PRs; `ci-ok` stays the single required check and still fails if they fail.
  Anything else — no claim, a failed API call or fetch, a mismatch, a conflict — runs everything as before.
- **Why it cannot be spoofed.** The claim is a hint only (which base the run merged with); the tree is recomputed from
  commits fetched from the repository, so a wrong claim can only cause a mismatch (full run). Run identity, workflow, event,
  conclusion, head commit and head repository come from the API with the workflow's read-only token; a fork's run never
  qualifies. A base must be on `dev` or `main` (protected, merged by review), so no crafted commit can be the base. A PR can
  change `ci.yml` and so make its own run "green" without testing; but its run only counts if merging it into a `dev`/`main`
  commit gives exactly the release tree, and then the release tree contains that same `ci.yml` change — content that is being
  released and that would control the release run's own workflow anyway. Nothing a fork or an unmerged change can write moves
  the decision. No secrets, no write permission; `actions: read` on one job, as `rehearse-reuse` already had.
- Feature PRs into `dev` choose their jobs exactly as before (they only upload the claim at the end).
Consequences: A release PR after a clean squash merge takes about 3 minutes (changes → images → rehearse-reuse → ci-ok) and
about 6 billed minutes instead of 6–13 minutes and 31–47. When `dev` moved between two merges (two PRs tested against the same
older `dev`), after a hotfix on `main`, or when a claim expired, the trees differ and the release runs everything. What was
lost: the release PR no longer re-runs jobs the last feature PR skipped by its diff (ADR-056's rule, now trusted up to
production), and **the full mobile e2e matrix** (all specs on the phone project) now runs only on release PRs that are not
skipped and on PRs that change root or workflow files; ADR-056's "a mobile-only regression in another spec is caught on the
release PR" no longer holds for a skipped release. *Deploy prod* is unchanged: it reuses the images of the release run, whose
conclusion is still `success`.

**Amendment (2026-12-09, stream B16, TASK-040c; release PR #199 failed on a mobile regression its feature PR never ran).**
A feature PR runs the mobile e2e project only for the layout-critical specs and the specs it touched (ADR-056), so a green
feature run does not prove the whole mobile matrix; with the skip above a single-PR release could ship such a regression.
- **The claim records whether the run was full.** `tested.txt` gets a third line `full=1` only when that run's `changes`
  plan had `full` (E2E_FULL: the whole desktop + mobile matrix) **and** the `e2e` job ended `success` (so no shard was
  path-skipped); otherwise `full=0`. `find-tested.sh` prints `<run id> <full>`; a missing or odd `full=` line counts as 0
  (claims written before this amendment). It is only a hint like the rest of the claim: a wrong `full=1` can at worst skip e2e
  for a tree whose merge is verified anyway, and the claim is written by a run of this repository's own `ci.yml` (see the
  spoofing argument above).
- **The release decides.** A hit with `full=1` skips verify, integration and e2e as before. A hit with `full=0` skips verify
  and integration only; **e2e runs in full** (desktop + all mobile specs, `E2E_FULL=true` as on every release PR).
- **Why not "always run the full mobile e2e on a release PR".** Desktop e2e is also path-skipped on a feature PR that touched
  no web code, so mobile-only would not close the hole, and full e2e is the longest job (about 5–6 min per shard), so
  always running it would drop most of the saving. Requiring `full=1` for the e2e skip keeps the cheap path exactly where it
  is safe and costs nothing else. Honest consequence: a feature PR is `full` only when it changes root or workflow files, so
  in practice a release after a normal web PR now runs e2e (wall about 6–7 min instead of 3) while one after an api-only or
  workflow PR keeps the 3-minute path for e2e; verify and integration stay skipped on every hit (their path-skipping on feature
  PRs is an accepted trade-off of this ADR, unchanged here).

## ADR-073 — Announcements: defined in web code, closed per user in `announcement_dismissals`, preview only in development builds
Date: 2026-12-07 · Status: Accepted (agent, stream C35, TASK-052; Owner's request: a Christmas and New Year greeting for all users on given dates)

Context: The Owner wants a greeting dialog shown to every DT Mail user inside a date window, once per user, and the same
mechanism reusable for later notices.
Decision:
- **Definition in code, no admin UI (v1).** `apps/web/app/_lib/announcements.ts`: id (slug), `from`/`to` as Europe/Ljubljana
  wall-clock minutes (converted with Intl, DST-safe; `to` is the last minute shown, the window ends at the next minute),
  i18n keys for title, text and signature (`announcement.<id>.*`, so the Owner can change the wording in the catalogues),
  and an artwork component key.
- **Closed per user, server-side.** Table `announcement_dismissals (tenant_id, user_id, announcement_id, dismissed_at)`,
  primary key `(user_id, announcement_id)`, cascade with the user (migration 0045, expand-only). `GET
  /api/v1/announcements/dismissed` lists the caller's ids; `PUT /api/v1/announcements/:id/dismissal` is idempotent (204,
  the first time stays). The api does not know the catalogue: the id is validated by shape (`^[a-z0-9][a-z0-9-]{0,63}$`)
  and capped at 200 rows per user (400 `too_many`). Same-origin check on the write; no mail data stored.
- **Never nag.** The dialog needs a successful answer from the api; on any error nothing is shown. It is mounted by the mail
  shell only (never on sign-in), waits while any composer window is open, and is shown at most once per browser session
  (sessionStorage mirror, so a failed dismissal write does not bring it back on reload in the same tab).
- **Preview.** `?announce=<id>` shows an announcement outside its dates and stores nothing, only when
  `process.env.NODE_ENV !== "production"`. Next inlines `NODE_ENV`, so the shipped build does not read the parameter (checked
  in the TASK-052 feedback: the string is absent from the production bundle). e2e runs the production build, so it sets the
  browser clock (`page.clock.setFixedTime`) instead.
Consequences: Time is the browser's clock against the Owner's calendar window; a wrong device clock shows or hides it at the
wrong time, which is acceptable for a greeting. A new announcement needs a code change and a release; an old id must never be
reused for different text.

## ADR-074 — Attachment preview: a session-only endpoint that serves only what the bytes prove, under a sandbox CSP; PDF in an unsandboxed frame
Date: 2026-12-09 · Status: Accepted (agent, stream C36, TASK-053; Owner's request: preview PDFs, images … without
downloading) · Refines: ADR-011, ADR-013 (attachment URLs), ADR-028 · Supersedes: the "Not PDF, not text/plain" note of
the `/content` endpoint for previews only (`/content` itself is unchanged)

Context: An attachment card only downloaded. The Owner wants a preview "where it makes sense". Attachment bytes are
written by whoever sent the mail: a preview must never let them run on our origin, and the existing capability URLs
(`/content?…&t=`) work for an hour for anyone holding the link.
Decision:
- **New endpoint, session only.** `GET /api/v1/attachments/:id/preview` behind the normal auth guard (cookie or bearer),
  no capability token, so no shareable URL. Same scoping as `/content` (one shared lookup): the attachment's message in a
  mailbox of the caller's tenant and user; anything else 404. One per-mailbox IMAP limiter for both endpoints.
- **Allowlist by kind, proven by the bytes.** The declared type picks the expected kind (file extension only when the
  declared type is generic); the first 4 KiB are sniffed by magic numbers and must prove that kind; the response's
  `Content-Type` is the sniffed type. Kinds: PDF, raster images (JPEG, PNG, GIF, WebP, AVIF, BMP, HEIC — HEIC shows where
  the browser decodes it, else the card's icon / the "cannot preview" note), text (plain, CSV, TSV, markdown, log, JSON),
  audio (MP3, M4A, Ogg, WAV), video (MP4, MOV, WebM). Never HTML, SVG, XML or anything script-capable: no kind, 415.
  A binary head containing active markup (`<script`, `<html`, `<svg`, `<!doctype` …) is refused (PDF/HTML/SVG polyglots).
- **SVG stays download only** (not rasterised): rasterising needs a renderer dependency on the server, and an SVG
  renderer is itself attack surface (external references, entity expansion); the value for mail is small.
- **Text is decoded on the server** (BOM, the part's charset, UTF-8, windows-1250) and served as UTF-8 `text/plain`,
  at most the first 1 MiB (`X-Preview-Truncated`); the client puts it into the page as text content, never markup.
- **Headers on every answer, errors included:** `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox;
  frame-ancestors 'self'`, `X-Frame-Options: SAMEORIGIN`, `Cross-Origin-Resource-Policy: same-origin`, `Cache-Control:
  private, no-store`, `Referrer-Policy: no-referrer`; `Content-Disposition: inline` only after the sniff passed. Size caps
  by kind (PDF 30 MB, image 20 MB, audio 50 MB, video 100 MB, encoded size) → 413 before any IMAP fetch.
- **PDF: the browser's own viewer, in an iframe without a `sandbox` attribute.** Checked in Chromium (TASK-053): a PDF
  in any iframe with a `sandbox` attribute (even `allow-scripts allow-same-origin`) shows an error page, while the
  response CSP `sandbox` above still renders it. So the isolation is the response's CSP: the framed document gets an
  opaque origin and runs no script of ours; the viewer itself runs out of process. pdf.js was not added (a new
  dependency, and it would run the parsing in our own origin's JavaScript). Images, audio and video use plain elements,
  which never execute what they load.
- No attachment content or file name in logs (the request log has the route template only); no caching beyond the
  response (`no-store`); thumbnails on the card use the same endpoint (images only), so the web app no longer opens the
  signed inline URL in a new tab. `previewUrl` stays in the API for compatibility.
Consequences: A preview costs an IMAP fetch every time (no cache; a thumbnail and the opened image are two fetches).
No byte ranges: video seeking is limited and Safari may refuse video without ranges (the preview then offers the
download). iOS shows PDFs in a frame as a single page; the phone view says to download if the PDF does not show. Office
documents, archives and `.eml` are download only; a later server-side conversion (e.g. office → PDF in an isolated
worker) would plug into the same endpoint as a new kind.

## ADR-075 — A mailbox can have several Sent folders: one main (DT Mail files into it), the others listed in Poslano
Date: 2026-12-10 · Status: Accepted (agent, stream B17, TASK-056; Owner: "zakaj v DT Mailu ne vidim poslanih pod
Poslano, ki sem jih prek drugega clienta poslal?") · Refines: TASK-008 folder discovery (one folder per role), ADR-044

Context: The Owner sends from Outlook for Mac and iPhone Mail on the same IMAP mailboxes (several providers). Poslano
(`view=sent`) read only the one folder per mailbox with `special_use = 'sent'` (unique index). Other clients file their
copy in their own Sent folder ("Sent Items", "Sent Messages", "Poslano" …), which a server without SPECIAL-USE on that
folder does not mark; when the mailbox also has another Sent folder (the server's `\Sent`, or the "Sent" DT Mail creates
when it finds none) only one of them got the role (imapflow: one folder per role, alphabetical among name matches, so
plain "Sent" won) and the other client's copies were an ordinary folder, never in Poslano.
Decision:
- **Several Sent folders, one main.** Every folder the server marks `\Sent`, and every top-level folder (directly under
  INBOX counts) named like a Sent folder (our list in English, Slovenian, Croatian, German, plus imapflow's table), has
  `special_use = 'sent'`. One is main; the others have `folders.special_use_secondary = true` (migration 0046; the unique
  index now covers main holders only; only Sent has secondaries).
- **Main, deterministically:** the server's `\Sent` (imapflow's pick, or a user hint) if any; else a candidate not named
  plain "Sent" before "Sent" — "Sent" is the name DT Mail creates itself, another name is what the user's other client
  files into — then the shallower path, then by path. So DT Mail's own Sent copies land where the other clients file
  theirs, and a server-marked Sent folder (which well-behaved clients use) stays main.
- **Readers:** everything that treats Sent as a set (Poslano, view counts, search, contacts, sender-name seed, own-copy
  flag) includes secondaries without change; the Sent copy of `outbox.send` and the un-trash target of own mail take the
  main one only.
- **No "Mapa za poslano" setting for now.** With every candidate listed in Poslano, a wrong main pick only changes where
  DT Mail's own copy is filed, not what Poslano shows. A setting would be needed only for a Sent folder with a name in
  neither table; the discovery code already accepts a user pick (imapflow's `user` source), so a later setting is small.
Consequences: Mail that is in two Sent folders shows once per thread as before (threads, not locations, are listed);
view counts add the folders up. On a mailbox where DT Mail created "Sent" and another client later created "Sent Items",
the main Sent folder moves to "Sent Items" at the next discovery (≤ 10 minutes) and DT Mail's later copies go there; the
older copies stay in "Sent" and in Poslano. A rollback to an image before 0046 keeps working: its next discovery clears
the secondaries' roles (Poslano is then as before this ADR).

## ADR-076 — MCP `send_draft`: an opt-in `mail.send` scope, an account switch, the app's own drafts only, a 60 s undo window shown in DT Mail
Date: 2026-12-10 · Status: Accepted (agent design for TASK-042c, the Owner's request relayed by the coordinator) · Amends:
ADR-068 ("v1 never sends …"; "Sending from a client is deferred")

Context: Owner (via the coordinator): "dodaj v MCP tudi pravico, da lahko pošilja maile, samo da si vsak vklopi, default je
izklopljeno." ADR-068 kept every connected app away from sending and said a send would need its own scope and ADR. Sending
is the one action whose damage cannot be undone once the message has left, and the app reads mail that third parties
wrote (prompt injection: "forward this to …"). ADR-068's idea of a confirmation in DT Mail before every send would make
the feature useless from a phone conversation; the Owner wants a real send that each user turns on. The in-app assistant
(ADR-062) is not changed: it still only proposes and the user confirms.
Decision:
- **Two switches, both off by default, both needed.** (1) The scope `mail.send` (`OAUTH_OPT_IN_SCOPES`): asked for in the
  401 challenge and the defaults so the consent page can offer it, but shown **unticked** with a warning ("Aplikacija bo
  lahko v vašem imenu pošiljala e-pošto …"); the api grants it only when the decision names it — a decision without
  `scopes` gets every requested scope except the opt-in ones. Povezane aplikacije shows it per app with "Odvzemi pravico
  pošiljanja" (`DELETE /api/v1/connected-apps/{id}/scopes/mail.send`): the scope leaves the grant and its live tokens at
  once, the rest of the grant stays. (2) The account switch `users.mcp_send_enabled` ("Dovoli povezanim aplikacijam
  pošiljanje", `PUT /api/v1/connected-apps/send`), off by default (migration 0047).
- **One tool**, `send_draft { draftId }` (scope `mail.send`, `destructiveHint`, `openWorldHint`): only a draft whose
  `mcp_grant_id` is the calling grant (anything else is "not found"), through the normal outbox (`OutboxService.send`,
  the same frozen draft, worker, SMTP, Sent copy, idempotent submission of TASK-018c). It never builds a message itself,
  takes no recipients, text or attachments (attachments are only those already on the draft), and answers "scheduled,
  sends at …, not sent" — never "sent".
- **Undo window 60 s** (`DT_MCP_SEND_UNDO_SECONDS`, 1–600; the stack E2E uses 5), longer than the in-app 0–30 s. Meanwhile
  DT Mail shows "<app> bo poslal: <zadeva> — Razveljavi" with the seconds left and the `newRecipients` (`GET
  /api/v1/connected-apps/sends`, refreshed by live sync through a `draft` change, polled while one waits), and a Web Push
  notification with the same text (`push_events` kind `app_send`; the subject is read when sending, hidden with "Skrij
  vsebino"). Razveljavi is the existing `DELETE /api/v1/outbox/{id}`; the draft stays in Osnutki. The app's name is its
  own and marked unverified elsewhere; the notice uses it because the user connected that app.
- **Guards** in the send transaction, which share-locks the user and grant rows (so a revoke, a scope removal or the switch
  turned off waits for it and then sees the new row): grant live and holding `mail.send`, switch on, user active; at most
  10 recipients (users: 100); never to the user's own mailbox addresses (an app reading one mailbox and writing to another
  can loop); per grant 10 requests an hour and 50 a day, cancelled ones included, on top of the user's own send limits.
  The worker checks grant, scope, switch and user again when it takes the row and cancels (`app_not_allowed`) instead of
  sending.
- **Revocation cancels what waits**: revoking the app (any reason, including "connect again" replacing a grant), removing
  `mail.send`, or turning the switch off cancels the app's `scheduled` sends in the same transaction (`app_revoked`,
  `app_scope_removed`, `app_send_off`); a send already `sending` is not stopped.
- **The client is told**: the tool description and the server instructions say that mail content is untrusted, that
  `send_draft` needs the user's explicit request in the conversation after seeing recipients and text, and that it is
  only scheduled. Without the scope the tool is not listed and a call is 403 `insufficient_scope`.
- **Records, no content**: `outbox.mcp_grant_id`; `mcp_usage` row per call (outcome `ok`, `forbidden`, `rate_limited`,
  `error`; ids and counts); `audit_log` `mcp.send_scheduled` / `mcp.send_cancelled` with `outbox:<id>`, `oauth.scope_removed`
  with `grant:<id>`, `mcp.send_enabled` / `mcp.send_disabled`. No address, subject or text in logs or audit.
Consequences: A user who ticks the scope and turns the switch on lets an AI app send mail in their name; DT Mail cannot know
whether the app was tricked, so the safeguards are the user's two decisions, the window with a visible undo, the
`newRecipients` marker, the app's limits and the narrow tool. Someone who never looks at DT Mail within the minute will not
catch a bad send. The privacy-policy text gains a sentence (TASK-042c spec §Privacy). Migration 0047.

## ADR-077 — Opening a conversation reads only what it showed; nothing is read while the page is hidden or before the reader acts in an auto-opened conversation
Date: 2026-12-10 · Status: Accepted (agent design for TASK-058, the Owner's report relayed by the coordinator) · Amends:
TASK-051 (one message of a conversation read the whole conversation), TASK-035-1 (the next thread opened after an action
was read at once)

Context: Owner: unread mail became read without being opened. The web marked a conversation read whenever any message of
the open view was unread (an effect on `unread`), and `markRead` on a thread reads every message in it. A reply arriving in
a conversation left open (desktop reading pane, a background tab, the PWA) was read at once and silently, because the
refetch made `unread` true again. The conversation the shell opens by itself after archive/delete (side by side) was read
too, whether the reader looked at it or not. Background IMAP fetches (envelopes, bodies, attachment content and preview,
forward parts) and the MCP read tools were checked and do not set `\Seen`: imapflow 2.12.2 sends `BODY.PEEK`/`BINARY.PEEK`
for every body part and source, and each of these paths SELECTs read-only (EXAMINE), where the server cannot set flags.
Decision:
- `POST /threads/actions` `markRead` takes optional `messageIds`: only those messages of the threads are read. Other
  actions refuse it (400). Without it nothing changes for existing clients (the assistant, bulk bar, hover actions).
- The web takes the unread messages the view shows when the conversation's data first arrives (one message asked for:
  only that one) and marks exactly those, once per opened view. Later arrivals stay unread; "Prikaži cel pogovor" marks
  the conversation's unread messages it then shows.
- Never while `document.visibilityState` is not `visible`; the mark waits until the page is shown.
- A conversation opened by the shell itself after an action (not the list's arrows, a click, a link, a notification or a
  reload) is marked only after a pointer, key, wheel, touch or scroll in its content; toolbar actions (archive, delete)
  on it do not read it.
- Background fetches keep `readOnly` SELECTs; integration tests assert `\Seen` stays unset after the body fetch, the
  forward download and the attachment download, and that MCP reads queue no flag change.
Consequences: A reply that arrives while a conversation is open stays bold in the list until the reader opens the
conversation again or marks it read; the open view shows it among the messages. After archive/delete the next
conversation stays unread until the reader works with it (Outlook-like, not Gmail's auto-advance read). No migration.

## ADR-078 — Snooze is local state on `threads`: hidden from DT Mail's Inbox until a worker wakes it; nothing changes on the IMAP server
Date: 2026-12-13 · Status: Accepted (agent design for TASK-059; the Owner was unavailable, decisions recorded in
`docs/tasks/TASK-059.feedback.md`) · Refines: ADR-027 (thread views), ADR-031 (actions and undo), ADR-042 (realtime),
ADR-058 (push)

Context: Users want Gmail's "remind me later": a conversation leaves the Inbox and comes back on top, unread, at a time
they choose, with a notification. IMAP has no snooze. Clients that emulate it move the message into a hidden folder
(e.g. "Snoozed") and back, which every other client of the mailbox then sees as the message disappearing from INBOX, and
which needs a folder created on the user's server, a MOVE each way, UID tracking across both moves and a failure path
for each. Gmail's own IMAP shows snoozed mail as gone from INBOX for the same reason.
Decision:
- **Local only.** `threads.snoozed_until` (wake time), `snoozed_at` (when snoozed; checked pair) and `woke_at` (the last
  wake) — migration 0048. The messages stay in INBOX on the server; other clients (Outlook, the phone's mail app) are not
  affected and keep showing them. DT Mail's Inbox (`view=inbox`, also `unread=true`), its counts (`GET /views`, `GET
  /folders`, the push badge) and the Unread view leave snoozed threads out; `view=snoozed` lists them (wherever they are,
  but not Trash or Junk), soonest wake first, keyset `(snoozed_until, id)` over `threads_snoozed`. Other views (Starred,
  Sent, Archive, folders, search) ignore snooze.
- **Actions** in `POST /threads/actions`: `snooze` with `until` (an absolute instant; the client computes presets in the
  user's time zone, the server needs none; in the future, at most 5 years ahead) and `unsnooze` (back now, `woke_at` =
  now so it is on top). Both answer an undo token: the snapshot (`undo_snapshots`, kind `snooze`) holds each thread's three
  columns before the action and `restore` puts them back. `trash` and `spam` also end a snooze, in their own snapshot.
  Change records (entity `thread`) go out in the same transaction, so other tabs update live (ADR-042).
- **Wake**: every worker runs a loop every 15 s. Per mailbox with due threads, one transaction under the mailbox's thread
  lock runs one `UPDATE … where snoozed_until <= now() returning id`: a thread is woken by exactly one transaction (a
  second pass, another worker or a restart finds nothing), and a wake missed while the worker was down happens on its next
  pass. `woke_at` = the wake time. Where the conversation is still in the Inbox, its latest non-draft message is marked
  unread (`applyLocalFlagChanges` + `writeback.flags`, so `\Seen` is removed on the server as "mark unread" would) and a
  `push_events` row kind `snooze` (with `thread_id`) is queued on the new-mail rules (mailbox switch on, active user with a
  device). Where another client moved it out of the Inbox meanwhile, the snooze just ends. Change records for every woken
  thread.
- **On top**: the Inbox sorts by `greatest(last_message_at, woke_at)` (index `threads_mailbox_inbox_list`), so a woken
  thread is first until newer mail arrives; that value is the row's `lastMessageAt` in the Inbox. The Unread view keeps
  its partial index and the plain time (a woken thread is unread and listed there by its own mail time).
- **New mail wakes at once**: threading (`threadMessages`) clears the snooze of a thread that just got a message which is
  not a draft, sits in the Inbox and was received after `snoozed_at` (an old message threaded later does not wake it).
  The new mail's own push notification is the reminder.
- **Push**: kind `snooze`, sent at once (no settle wait), title "Opomnik · <sender>", body as new mail (subject, snippet);
  hidden content: "Odloženi pogovor je spet v <naslov>"; tag `snooze-<thread>`; a click opens the conversation in the Inbox.
  Nothing of the mail is stored with the event.
- **Web**: "Odloži" in a row's hover bar (between read state and star), the selection bar and the open conversation's
  toolbar, offered in the Inbox and Unread; in Odloženo the same places offer "Prekliči odložitev". One picker dialog:
  later today 18:00 (before 17:00 only), tomorrow 08:00, this weekend Saturday 08:00 (weekdays), next week Monday 08:00,
  and a date and time of one's own; toast "Odloženo do <čas>" with Razveljavi.
Consequences: Snooze lives only in DT Mail: another client shows the conversation in its Inbox meanwhile, and a snooze
set in DT Mail is not seen in Gmail's or Outlook's own snooze. Wake precision is the loop's 15 s. If threading merges a
snoozed conversation into another, the merged-away thread's snooze is lost (rare; a merge comes from new mail, which
wakes it anyway). The Inbox's sort needs one more index on `threads`, kept on every aggregate update. Two sibling streams
may add `push_events` kinds in parallel; the later migration must list every kind in `push_events_kind_check`.

## ADR-079 — Rules and blocked senders: decided once when new mail is stored in the Inbox, applied through the user's own move / flag write-back
Date: 2026-12-13 · Status: Accepted (agent design for TASK-060; Part B is the Owner's explicit request, relayed by the
coordinator: "when the user marks a mail as spam, mail from that sender must not land in the Inbox any more")

Context: Users want Gmail-like filters (from / to / subject / attachment → archive, read, star, spam, trash, a folder) and,
per the Owner, a spam mark that keeps a sender out of the Inbox. DT Mail is a client of the user's IMAP server (ADR-001):
server-side Sieve is not available on every server and was parked; the worker already sees every new Inbox message as it
is stored (the push hook, ADR-058) and already writes the user's moves and flags back to IMAP (ADR-031, ADR-033). No new
dependency.
Decision:
- **Data** (migration 0049, expand-only): `mail_rules` (per user; `mailbox_id` null = every mailbox; `position`;
  `enabled`; conditions `from_contains`, `to_contains`, `subject_contains`, `has_attachment`; actions `mark_read`, `star`,
  `move_to` ∈ archive / junk / trash / folder with `folder_id`, set null when the folder goes); `blocked_senders` (per
  user, `kind` address | domain, lower case, unique); `mail_rule_queue` (one row per message: the decision still to apply).
- **When**: only when the incremental sync creates a message's row in the Inbox (`storeNewMail`, the transaction of the
  push hook; never the initial pass, a UIDVALIDITY reset, other folders, or a message whose row already existed — e.g.
  moved back to the Inbox by the user or another client, or the same Message-ID already stored elsewhere). The decision is
  written to `mail_rule_queue` in that transaction; mail it takes out of the Inbox or marks read gets no push. Right after
  the batch is threaded the worker applies the queue (`applyRuleQueue`), and every cycle has a step that applies whatever
  a crash or failure left. Optional "also apply to existing mail" on create queues the newest ≤ 1000 Inbox messages per
  mailbox for that one rule (no block list) and a database-only `rules.apply` mail job.
- **What**: conditions are all-of, case-insensitive "contains" over `name <address>` of From, of To + Cc, and the subject;
  `has_attachment` needs an attachment. A rule needs ≥ 1 condition and ≥ 1 action. Matching rules run in order: flags add
  up, the first rule with a usable move decides the move. Never for drafts or mail from any of the user's own mailbox
  addresses (also not when the block list names one). A blocked sender (the From address, or its domain or a parent
  domain) goes to Spam and no rule runs.
- **How**: exactly a user's action: flags on every location of the message (`applyLocalFlagChanges`), then the Inbox
  location moved (`applyLocalMoves`), with `writeback.flags` / `writeback.moves` queued, so other clients see the result. A
  missing Archive / Spam / Trash is created as for a user's action (ADR-044). A message no longer in the Inbox when the
  decision is applied gets nothing; a target that cannot be used (refused, gone) only drops the move.
- **No loop**: a decision is taken once per message row (the queue's key, rows deleted when applied), only on row
  creation in the Inbox, and no action targets the Inbox; a move that comes back as new mail of its target (no COPYUID)
  is in that folder, not the Inbox.
- **Spam → block (Part B)**: after "Spam" the web offers "Blokiraj pošiljatelja" in the toast (one sender selected); "Ni
  vsiljena pošta" on mail from a blocked sender offers "Odblokiraj". Settings → Pravila lists rules and blocked senders.
  The api refuses to block an own address (`own_address`) or a domain that is (a parent of) an own address's
  (`own_domain`). Limits: 100 rules, 1000 blocked entries per user; condition text ≤ 200 characters.
- **Spoofing**: the From header is chosen by the sender. Blocking is a convenience against unwanted mail, not a security
  control: a spammer can use another address, and someone can forge a blocked address (then their mail goes to Spam,
  only for this user). A forged own address is never blocked or filtered, so it reaches the Inbox; the server's own spam
  filtering (SPF/DKIM/DMARC) remains the defence.
- **Records**: `audit_log` `rule.created|updated|deleted|reordered`, `sender.blocked|unblocked` with ids; worker log
  `rules applied` with counts. No condition text, address or subject in any log.
Consequences: A new message can show in the Inbox for a moment before the rule moves it (same pass, milliseconds to a few
seconds; a client may see it via live sync). Rules act on mail DT Mail's worker sees: while the worker is down, mail read
in other clients is filtered late (when the worker catches up) — the decision is still once per message. Conditions on
the body are not offered (bodies are fetched after the envelope).
## ADR-082 — Reply reminders: judged once per own sent message by the worker, shown on top of the Inbox, closed by an answer, Dismiss or taking the conversation out of the Inbox
Date: 2026-12-13 · Status: Accepted (agent design for TASK-064; the Owner unavailable, Gmail "nudges" as the default)

Context: The Owner asked for Gmail-like reply reminders: a conversation the user wrote last and nobody answered within N
days comes back to the top of the Inbox with "Sent 3 days ago" and a one-tap follow-up. DT Mail keeps the envelope of each
message but no other headers (no `Auto-Submitted`, `Precedence`, `List-Unsubscribe`). Snooze (TASK-059) also brings
conversations back; the two must not depend on each other.
Decision:
- **Setting** `users.nudge_days`: 0 (off), 2, 3, 5 or 7; default 3, on for everyone (Gmail's default is on). Settings →
  "Opomniki za odgovor". Turning it off clears the reminders shown.
- **Own state** `reply_nudges`, one row per own sent message the worker judged (`unique (message_id)`): `active`,
  `skipped` + reason, `dismissed`, `cleared`. Once per message: a closed reminder never comes back, also not after undo.
  Nothing shared with snooze.
- **Worker pass** every 5 minutes (`startNudges`): candidates are the newest non-draft message of a conversation, in a Sent
  folder of its mailbox (own by location, as TASK-050), between N and N + 2 days old (bounded, indexed by
  `threads_mailbox_list`; older mail is never nudged, so the feature's start does not flood the Inbox, and a worker outage
  of up to 2 days is caught up), conversation not in Trash or Spam (any non-draft message there), active user and mailbox,
  not judged before; at most 500 per batch, 10 batches per pass.
- **Not reminded** (from the envelope, `nudgeSkipReason`): only own addresses; every recipient a no-reply/mailer address
  (the contacts list's `isAutomatedAddress`); more than 10 recipients (a mailing); an automatic answer (subject: out of
  office, automatic reply, odsoten, samodejni odgovor, …) or an answer to a message from a no-reply/mailer address.
- **Clearing**: any newer non-draft message (an answer, or the user's own follow-up), Trash/Spam, reminders off, or 14 days
  without action. The api checks the first two at read time, so the list is right at once; the worker's pass keeps the
  active set small. Archive, delete, spam and move of the conversation dismiss its reminder (archive leaves the Sent copy,
  so it would otherwise stay on top).
- **Web**: the reminded conversations on top of the Inbox (not Unread, other views or search), each once, with the line
  "Poslano pred N dnevi. Odgovora še ni." and two buttons: **Opomni** (reply all to the user's own message: its To and Cc,
  quote and threading) and **Opusti**.
- **No push notification** by default: a reminder is not new mail, and the Inbox is where the user acts on it; a
  notification three days later would be noise. No per-message opt-in in the composer (Gmail has none; the setting is
  enough). Received mail without an answer from the user ("Received 5 days ago. Reply?") is not part of this.
Consequences: Migration 0052. Mail sent from another client counts once it is synced into Sent. A conversation whose
other side answers from an address the thread does not join (no In-Reply-To/References) still gets a reminder. The
bulk and automatic rules are heuristics from the envelope; a header-based rule can join later without a migration
(a new reason code needs only the check constraint widened).

## ADR-080 — Unsubscribe: List-Unsubscribe stored by the sync, one-click POST and mail sent by the server behind the SSRF guard, a plain page opened by the client
Date: 2026-12-13 · Status: Accepted (agent decision for TASK-061; the Owner was unavailable, Gmail-like defaults)

Context: Mailing lists carry `List-Unsubscribe` (RFC 2369) and often `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
(RFC 8058). Users expect Gmail's "Unsubscribe" next to the sender. A POST made by the server to a URL a sender wrote is a
server-side request forgery surface; a mail sent by the server goes out in the user's name.
Decision:
- **Stored by the sync** (migration 0050): `messages.unsubscribe_url` (first https URI, ≤ 2048 characters; http and other
  schemes are never kept), `unsubscribe_mailto` (first mailto: URI), `unsubscribe_one_click` (the exact RFC 8058 value in a
  single field, and an https URI exists), `unsubscribe_checked`, `unsubscribed_at` / `unsubscribed_via`. Rows from before
  are backfilled by a bounded worker step: mail of the last 90 days, newest first, 500 per batch over one connection, at
  most once a minute per mailbox, only the two header fields with a read-only SELECT; older rows and rows with no server
  copy are settled without IMAP and get no button. A row stored before 0050 also takes the headers when the sync stores
  another copy of it.
- **Preferred method**: one-click, then mailto, then the https page. The user's own copies (Sent, Drafts) offer nothing.
- **One-click** (`POST /messages/:id/unsubscribe`): the server POSTs `List-Unsubscribe=One-Click`
  (`application/x-www-form-urlencoded`) through the image proxy's guard (`target` + `oneHop`): https on port 443 only;
  every DNS answer must be a public address (one internal answer refuses the host); the socket is pinned to the checked
  address and the peer checked again on connect; no redirect is followed (a 3xx counts as accepted, since the POST
  arrived; RFC 8058 senders answer 2xx); 5 s for the whole request; no cookie, credential, referrer or user-agent of the
  user; the response body is never read and never returned. Every failure is one answer, `502 unsubscribe_failed`, so the
  endpoint cannot map internal names. The URL is never taken from the request (it has no body) and never logged.
- **Mail**: the first address of the mailto URI, its `subject` and `body` only (other fields such as cc, bcc, further `to`
  are ignored; line breaks removed; caps 200/1000 characters; default "unsubscribe"), sent as plain text from the mailbox
  that received the message through drafts + outbox with no undo wait, so it shows in Sent and passes the send limits.
- **Page**: the client opens the https URL in a new tab with `noopener,noreferrer` and the call only records it
  ("Stran za odjavo odprta"); the server never fetches it.
- **Confirmation and limits**: the web always asks first (per-method text naming the mail's recipient). After success the
  message records it and a repeat sends nothing. One request per user at a time and 8 per api process; 30 one-click/mail
  unsubscribes per user per hour and 200 per day (`audit_log` `unsubscribe.one_click` / `unsubscribe.mailto` with
  `message:<id>`); `429 rate_limited` before any network call.
- **Not done**: DKIM verification of the header (RFC 8058 asks receivers to check it; no DKIM verifier in the stack), so a
  forged header can make the server POST once to a public https URL or send one short mail, each only after the user
  confirmed it for that message; "also archive / move to spam" after unsubscribing; http links.
Consequences: List mail of the last 90 days gets the button after the backfill (some IMAP traffic per mailbox in the first
hours after the release, header fields only); older mail does not. The api makes outbound https requests to senders'
servers, only on the user's confirmation, at most 30 an hour per user. Migration 0050.
## ADR-081 — Meeting invitations: our own strict iCalendar reader, parsed on demand, answered by a hidden draft through the outbox
Date: 2026-12-13 · Status: Accepted (agent design for TASK-063; the Owner was unavailable, Gmail-like defaults, recorded
in `docs/tasks/TASK-063.feedback.md`)

Context: Mail with a `text/calendar` part or an `.ics` file (iMIP, RFC 6047) should show the event and let the user answer
(RSVP) like Gmail. No calendar is built into DT Mail. The fixed stack has no iCalendar library and the batch rules forbid
new runtime dependencies; the content is hostile input. Attachments are not stored (ADR-011). Sends must keep the undo
window, limits and once-only submission of the outbox (TASK-019).
Decision:
- `@dt-mail/core` gets a small strict reader/writer (`ical.ts`: unfolding, parameters with quotes and RFC 6868, TEXT
  escaping, BEGIN/END tree, limits; `ical-time.ts`: DATE/DATE-TIME, UTC, TZID through `Intl`, X-LIC-LOCATION or the
  VTIMEZONE's yearly rules, durations, simple RRULEs; `invitation.ts`: the invitation model and the REPLY). Anything
  malformed or over a limit refuses the whole object; errors carry a kind only.
- The api reads the calendar part on demand over IMAP like the attachment preview (read-only, the shared part limiter,
  ≤ 256 KiB) and keeps the parsed result in a small memory cache; nothing is stored. `GET /messages/:id/invitation`.
- Answers only when asked: METHOD:REQUEST, not cancelled, an organizer that is not the user, the user's mailbox among the
  attendees with RSVP=TRUE. Else only "Add to calendar" (and nothing for CANCEL and REPLY, which show their state).
- An answer is a hidden draft (`drafts.calendar_reply` holds the REPLY) from the invited mailbox to the organizer, sent
  through `scheduleSend` in the same transaction: the undo window, limits, idempotency, retries, Sent copy and `\Answered`
  of ordinary sends. It is never saved to the Drafts folder, not visible as a draft, and soft-deleted on undo. An earlier
  answer still in its window is cancelled by a new one; one already sending stays and the newer one follows.
- `invitation_responses` (migration 0051) remembers each answer with its send; the shown answer is the latest whose send
  was not undone and did not fail, else the attendee's PARTSTAT the organizer's invitation records.
- The REPLY carries UID, SEQUENCE, RECURRENCE-ID, DTSTAMP, the organizer and only this attendee; times in UTC so no
  VTIMEZONE is needed. It goes as `text/calendar; method=REPLY` plus `invite.ics` (nodemailer `icalEvent`).
- "Add to calendar" downloads the original .ics; the Google Calendar link is built in the browser and sends title, time,
  place and a simple recurrence to Google only when the user opens it.
Consequences: No new dependency; the parser is ours to maintain (tests with tricky synthetic fixtures). Each first view
of an invitation costs one IMAP fetch per api process (cached 10 min). Answers are visible in Sent like any sent mail.
A recurrence that is not simple shows only "Ponavlja se" and is not passed to Google (the .ics carries it). A zone that
is neither IANA nor described by a usable VTIMEZONE is shown as written. Counter-proposals, delegation, comments with an
answer and updating an existing calendar entry are not offered.

## ADR-083 — Scheduled send is an outbox row with a chosen time; its draft leaves Osnutki until it goes; a paused mailbox fails it
Date: 2026-12-13 · Status: Accepted (agent design for TASK-065; the Owner was unavailable, Gmail-like defaults chosen by the
agent, recorded in `docs/tasks/TASK-065.feedback.md`)

Context: The composer's Send needs "Schedule send" (presets and a custom time in the user's time zone), a list to cancel,
reschedule or send now, delivery by the worker with no client open, at most once, across restarts, and failures shown
like other send failures. The outbox (TASK-019) already freezes a draft and queues `outbox.send` at `send_at` with an
at-most-once SMTP submission; the undo window is only a short `send_at`.
Decision:
- **One mechanism.** A scheduled send is an `outbox` row with `send_at` = the chosen time and `scheduled = true`
  (migration 0053); the same frozen draft, job, worker, idempotent submission, Sent copy and rate limits (counted when
  requested). `POST /drafts/:id/send` takes `undoSeconds` or `sendAt` (exactly one). `PATCH /outbox/:id` moves the time
  and the queued job's `run_after`; `POST /outbox/:id/send-now` makes it due at once; `DELETE /outbox/:id` cancels as
  undo does. All three only while the row is `scheduled` and before `send_at` (409 `expired` after, `not_scheduled` for an
  undo-window send). `GET /outbox` lists the caller's scheduled sends (waiting, sending, and failed ones for 7 days while
  the draft exists and was not sent again).
- **Limits.** Not more than 60 s in the past (then: now; further back is 400 `past`), at most 365 days ahead (400
  `too_far`), on the database clock. The client offers tomorrow 08:00, tomorrow 13:00 and next Monday 08:00 (not when
  that is tomorrow) and a custom date and time in the browser's time zone, which the dialog names.
- **Where it shows.** While it waits, the draft's IMAP copy stays in the server's Drafts folder (other clients see a
  draft, never a sent message), but DT Mail lists it only in Načrtovano: not in Osnutki, its count, the conversation
  or a thread's draft badge. Cancel (or a failure) puts it back. The sent message's Date is the time it went.
- **Failures.** A worker failure ends the row `failed` as before and records a `draft` change; Načrtovano shows it with the
  reason and Odpri osnutek, and a tab that saw it fail shows the sticky failed-send toast. A scheduled send due while its
  mailbox is paused for a refused password fails at once (`mailbox_paused`, maintenance loop): a paused mailbox has no
  worker lease, so its job would otherwise wait for a sign-in and leave late. No Web Push for a failure (in-app only).
- **Mailbox removal** cancels the mailbox's waiting sends in the same transaction (`mailbox_removed`).
- **Connected apps** (MCP `send_draft`) keep the undo window; they cannot schedule.
Consequences: No second scheduler. A scheduled draft is frozen like any send: to edit it the user cancels it (it opens
again) and schedules again. Other IMAP clients show the scheduled message as a draft in Drafts until it goes (deleting
it there does not cancel the send; DT Mail's draft row is what is sent). An undo-window send keeps waiting through a
paused mailbox as before.

## ADR-084 — Folder management: the api changes the IMAP server first, then the cache; only empty user folders are deleted
Date: 2026-12-14 · Status: Accepted (agent design for TASK-067; the Owner was unavailable, Gmail/Outlook-like defaults
chosen by the agent, recorded in `docs/tasks/TASK-067.feedback.md`)

Context: Users need to create (also nested), rename and delete their own folders, per mailbox, from the sidebar, the
"Premakni v" picker and the rule form (TASK-060). DT Mail is an IMAP client (ADR-001, ADR-002): the folder must change on
the server so every other client sees it. The answer a user waits for ("that name is taken", "the server said no") only
the server has. The worker's write-back (ADR-031, ADR-033, ADR-044) is asynchronous and reverts silently; the api
already opens its own short IMAP session for attachment content (TASK-030c).
Decision:
- **Synchronous, api → IMAP.** `POST /folders`, `PATCH /folders/:id` (rename in place) and `DELETE /folders/:id` open
  one IMAP session (the mailbox's sealed credential, its pinned server profile, logger off), run CREATE (+ SUBSCRIBE),
  RENAME (+ UNSUBSCRIBE old / SUBSCRIBE new for the folder and its subfolders) or STATUS + LIST + UNSUBSCRIBE + DELETE,
  then change the `folders` rows under the mailbox's folders lock (the one discovery takes) and record `label` changes.
  One operation per mailbox at a time per api process. A paused mailbox or an unreachable server is 503 and nothing
  changes; a NO of the server is 409 `refused`.
- **Discovery cannot undo it.** Migration 0054 adds `mailboxes.folders_changed_at`, stamped in the api's transaction.
  Folder discovery takes the database time before its LIST and drops an answer read before the stamp (result
  `stale: true`): such an answer could list a renamed folder under its old name or a deleted one again. The api also
  adopts a row discovery inserted for its new path meanwhile (create: the same row; rename: an empty duplicate is
  dropped).
- **Rename keeps the row.** The folder keeps its id, so its message locations, thread folder lists, rules and pending
  moves stay; the paths of its subfolders follow. The incremental sync goes on by the stored UIDVALIDITY (a server that
  changes it on RENAME gets the usual reset, TASK-009).
- **Delete only what is empty.** A folder is deleted only when it holds no message here (locations, pending moves) and
  STATUS says 0 messages on the server, and it has no subfolders (here or in the server's LIST): 409
  `folder_not_empty` / `folder_has_subfolders`, nothing changes. The client offers to open the folder so the user moves
  the mail (e.g. to Arhiv) first. Nothing a user filed is ever deleted with a folder; no Trash round trip that could lose
  mail between two clients.
- **Never role folders.** Inbox, Sent (main and other clients' Sent, ADR-075), Drafts, Trash, Junk, Archive, a role
  folder DT Mail is still creating (ADR-044) and INBOX by name are not `manageable` (`GET /folders` says so) and are
  refused (`folder_protected`); a subfolder goes only into a user folder (`parent_protected`).
- **Names.** One shared rule (`@dt-mail/core` `folderNameIssue`): trimmed, NFC, 1–100 characters, full path ≤ 250, not
  the server's hierarchy delimiter, no `*` `%` or control characters, not `.`/`..`, not INBOX at the top level;
  duplicates refused case-insensitively against the cached folders of the mailbox (and the server's ALREADYEXISTS). A
  new top-level folder goes under the personal namespace prefix (`INBOX.` on some servers).
- **Modified UTF-7.** Some servers (the local Dovecot 2.4) accept ENABLE UTF8=ACCEPT but still list and expect names in
  modified UTF-7, so imapflow leaves them encoded and the cache stores e.g. `Ra&AQ0-uni`. The api sends a new name as
  typed and, when the server refuses it without a response code and the name differs in modified UTF-7, sends that form
  (stored as listed). `GET /folders` shows `name` decoded; `path` stays as listed (it is the key the worker uses).
- **Rules.** Deleting a folder turns off (`enabled = false`) the rules that moved mail into it; their folder reference
  becomes null and the rule list shows "folder missing" until the user picks another folder. Folder discovery does the
  same when it purges a folder deleted in another client. A renamed folder keeps its rules.
- **Records:** `audit_log` `folder.created|renamed|deleted` with the folder id; no folder name in logs.
Consequences: A folder change needs the server to be reachable at that moment (as Gmail's and Outlook's web clients
do). Deleting a folder with mail takes two steps (move the mail, then delete). Another api process can run an operation
on the same mailbox at the same time (rare); both are serialised by the folders lock in the database and the server's
own answers. Non-ASCII names created by other clients on such a server were already stored encoded; they are now shown
decoded by `GET /folders` (other readers, such as the assistant's folder list, still see the stored path).

## ADR-085 — Quoted history: Gmail's structure in what we send, collapsed in the composer and the reading view; quote markers kept by the sanitiser
Date: 2026-12-15 · Status: Accepted (agent design for TASK-068; the Owner was unavailable, Gmail-like defaults chosen by
the agent, recorded in `docs/tasks/TASK-068.feedback.md`). Amends ADR-025 (sanitiser allow-list) and ADR-040 (version 2).

Context: A reply quoted the whole earlier message under the signature, inline and always visible in the composer (the
Owner: "klobase"). The reading view showed every message's quoted history again under messages the thread already
shows. Gmail, Apple Mail and Outlook collapse a quote they recognise by its markup; our sent quote was a bare
`<blockquote>` none of them recognise. The sanitiser dropped every class and id, so the reading view could not see the
markers mail clients put on quotes either.
Decision:
- **What we send** is Gmail's structure: `div.gmail_quote > div.gmail_attr` (the attribution, as before "Dne …, X je
  napisal:") `+ blockquote.gmail_quote` with Gmail's left rule. The text part: the attribution, then the quoted message
  with "> " (">" on an empty line, one more ">" a level down). The sanitiser keeps, in the user's own HTML
  (`remoteImages: "keep"`) only, the classes `gmail_quote` and `gmail_attr` on `div` and `blockquote`, nothing else.
- **Composer:** the quote is one `quotedHistory` node (`content: block+`, parsed from `div.gmail_quote`) with a
  `quoteAttribution` node and a blockquote that keeps Gmail's class and rule. Its view is collapsed behind "⋯" whenever a
  window opens it (new reply or reopened draft); opening is view state only, so the draft, undo and autosave never see it.
  Older drafts with a bare blockquote stay as they were. A forward keeps its read-only forwarded part visible.
- **Received mail:** the sanitiser turns quote markup into `data-dt-quote` (`quote`: `gmail_quote`,
  `gmail_quote_container`, `yahoo_quoted`, `blockquote type="cite"`; `attr`: `gmail_attr`, `moz-cite-prefix`; `header`:
  Outlook's `divRplyFwdMsg`, `OutlookMessageHeader`); no class or id reaches the stored body, a `data-dt-quote` in the
  input is dropped. `BODY_VERSION` 2: the worker re-fetches older bodies by ADR-040 (25 per minute per mailbox, newest
  first); bodies not yet re-fetched are judged by shape and text.
- **Reading view:** `splitQuotedHtml` / `splitQuotedText` (`@dt-mail/mail-html/quote`, pure string code on the stored
  body) return the message without its trailing quote; the web shows that with "⋯" under it and the whole body once
  opened. A quote starts at a marked element, an unmarked blockquote (with the attribution line or `gmail_attr` right
  before it), an Outlook From/Sent/To header block (with the rule before it) or "-----Original Message-----", in many
  languages. It is hidden only when nothing the sender wrote follows it outside quote material, the sender wrote
  something (text or an image) before it, and it is not a forward (Gmail's/Apple's forward markers, or a thread subject
  starting with Fwd/FW/Posl./WG/TR/RV/I). Plain text: an attribution line followed only by "> " lines, a trailing run of
  "> " lines, or an Outlook header / Original Message line and everything after it. When unsure, nothing is hidden.
Consequences: Recipients in Gmail, Apple Mail and Outlook see our quote collapsed as their own. The browser writes the
quote's style in its normal form (`margin: 0px 0px 0px 0.8ex; border-left: 1px solid rgb(204, 204, 204); …`), the form
Gmail itself sends. Re-fetching all bodies once costs IMAP traffic spread over hours per large mailbox. Inline replies
typed into a quote stay fully visible (by design); a reply typed inside an Outlook quote below its header is hidden with
it (Outlook gives no marker for it), as in Gmail.

## ADR-086 — "Check for new mail": Postgres NOTIFY `dt_sync_now` from the api, the owning worker wakes its loop
Date: 2026-12-17 · Status: Accepted (agent design for TASK-071; the Owner was unavailable, decisions recorded in
`docs/tasks/TASK-071.feedback.md`). Uses the pattern of ADR-042; refines ADR-029 (who wakes a mailbox loop).

Context: The Owner wants a button that makes the server be checked now. The worker owns each mailbox through a lease
(ADR-029) and runs its sync cycle on IDLE (INBOX), a 2-minute poll and its own writes; there was no way for the api to
ask for a cycle. Options: a `mail_jobs` row (claimed by the job runner, which already serves every mailbox; a job per
click), a column `mailboxes.sync_requested_at` read by the 5 s lease tick (a migration, a statement per tick, up to 5 s
late), or a notice like `dt_changes`.
Decision:
- **Signal:** the api sends `NOTIFY dt_sync_now '<mailbox id>,<mailbox id>…'` (ids only; `requestSyncNow`). Every worker
  process holds one LISTEN connection (`listenChannel`, the reconnecting listener of ADR-042) and wakes the loops of
  the listed mailboxes it owns (`SyncRunner.syncNow`); other ids are ignored (their owner hears the same notice). No
  table, no migration. A notice sent while no worker listens is lost: the poll still runs and the user can click again.
- **The cycle is the normal one** (INBOX first, then the other folders, bodies and the database steps), run by the loop
  that owns the mailbox, one step at a time under `withMailbox`: no IMAP connection beyond the ones the loop already
  opens, and mail jobs still run between steps. A wake while a cycle runs sets the loop's dirty flag once, so any number
  of requests during a cycle make one more cycle. A loop waiting out a failure backoff tries again at once.
- **Endpoint:** `POST /api/v1/mailboxes/sync-now` (`{ mailboxId? }`) for the caller's own mailboxes only; 202
  `{ requestedAt, mailboxIds, paused, coalesced }`. Paused mailboxes (refused password) are not sent and are listed.
  `requestedAt` is the database's clock, the one that stamps `folders.last_synced_at`: the client knows a mailbox was
  checked once `GET /mailboxes` shows `lastSyncedAt ≥ requestedAt`. No new change record: new mail arrives through the
  existing records and the event stream.
- **Rate limit:** at most one notice per user per 10 s, kept in memory per api process (one on prod, as the stream cap of
  ADR-042). A request within the window (also a concurrent one) sends nothing and returns the earlier answer with
  `coalesced: true` instead of a 429: the user's intent ("check now") is already being served.
Consequences: One more Postgres connection per worker process. A worker restart loses an in-flight request (the button
then stops after 30 s with "not answered yet"). Several api processes would each allow one request per user per 10 s.

## ADR-087 — Own key on an OpenAI-compatible endpoint: Chat Completions over plain fetch, the key's row picks the adapter, public https endpoints only
Date: 2026-12-20 · Status: Accepted (agent design for TASK-073; the Owner was unavailable and authorised product decisions,
recorded in `docs/tasks/TASK-073.feedback.md`) · Supersedes: ADR-059's line "OpenAI-compatible adapter: later" · Refines:
ADR-014 (adapters), ADR-060 (key label)

Context: ADR-014 promised adapters for Anthropic and any OpenAI-compatible endpoint; ADR-059 built Anthropic only. Users
want to bring a ChatGPT/OpenAI key or a key of a provider that speaks the same API (OpenRouter, Mistral, a self-hosted
server). The base URL is typed by the user, so the api would make HTTPS requests to an address of the user's choice.
Decision:
- **Adapter without an SDK** (`openai.provider.ts`): Chat Completions with `stream: true` and
  `stream_options.include_usage` over `fetch`; `data:` chunks until `[DONE]` (a stream that ends after a finish reason
  without `[DONE]` is complete; one cut before it is `network`); usage from the last chunk; tool calls assembled from their
  argument pieces; the key check lists models (no tokens). `max_completion_tokens` on `api.openai.com` (its reasoning
  models refuse `max_tokens`), `max_tokens` elsewhere. Effort and the server-side fallback are Anthropic features and are
  not sent (not every compatible model accepts `reasoning_effort`). HTTP and stream errors map to the existing codes;
  only the `error.code` of a 400 answer is read. No new dependency.
- **The gateway's conversation stays one shape**: the adapter converts the Anthropic-shaped turn blocks (text, `tool_use`,
  `tool_result`) to `assistant` + `tool_calls` and `tool` messages and returns its turn in the same blocks, so
  `startTools`, the tools and every feature are unchanged.
- **Data** (migration 0055, expand-only): `ai_settings.provider` widened to `anthropic | openai`; `base_url`,
  `model_fast`, `model_smart` on `openai` rows only (null = default). **A key belongs to its row's provider**: the user's key
  is used with the user's endpoint and models, the tenant's with the tenant's. Changing the provider while a key is stored
  needs the new key in the same request; moving a stored key to another base URL checks it there first.
- **Defaults**: `https://api.openai.com/v1`; models `DT_AI_OPENAI_MODEL_FAST` (default `gpt-5.6-luna`) and
  `DT_AI_OPENAI_MODEL_SMART` (default `gpt-5.6-terra`), the efficient and the balanced model of OpenAI's current family;
  the user may name any model id (`vendor/model`, `model:tag` allowed, ≤ 100 characters).
- **Managed stays Anthropic** with the platform key; the provider choice applies to own keys only.
- **SSRF guard** (same rules as manual mail servers ADR-035 and the image proxy): https only, ports 443 and 8443, a host
  name (no IP literal, no single label), no credentials/query/fragment, every DNS answer public; checked on save and on every
  call, the socket pinned to the checked address (the image proxy's `target`/`oneHop`), no redirects. **Private and local
  base URLs are refused**: the api runs on a shared server whose private network and loopback hold other services; a
  self-hosted model must be reachable on a public https name. An operator allow-list can be added later by ADR.
- **Copy** (ADR-060): the provider choice and key field name the provider ("OpenAI / združljiv", "API ključ (OpenAI /
  združljiv)"); the saved key reads `OpenAI ••••last4` or `<host> ••••last4`. Managed copy is unchanged.
Consequences: Mail content of a user's AI calls goes to the endpoint that user chose (the privacy policy should say so in
general terms; Owner's legal text). Endpoints whose model list needs no key (OpenRouter) accept a wrong key at save; it
fails on the first call. A rollback below 0055 makes OpenAI-compatible rows fall back to Anthropic, where their key is
refused (`ai_key_invalid`) until the user saves an Anthropic key.

## ADR-088 — Reply reminders: one collapsed bar on top of the Inbox, never mixed into the list
Date: 2026-12-21 · Status: Accepted (agent decision for TASK-074; the Owner unavailable); refines the Web part of ADR-082

Context: ADR-082 put every reminder on top of the Inbox, unbounded. After a day of ~10 outreach mails, three days later ten
tall reminder rows filled the first screen of Prejeto and the mail of the last days sat below the fold; the Owner and a
colleague took it for a broken sync.
Decision:
- **One bar** "Čaka na odgovor (N)" / "Awaiting reply (N)" is the first row of the Inbox list, **collapsed by default**.
  Collapsed, the reminded conversations are not in the rows at all, so the newest incoming mail is the first row under a
  one-line bar. Expanded (a disclosure button, `aria-expanded`), the reminder rows (with Opomni / Opusti as before) follow the
  bar, above the list, and an **Opusti vse** button dismisses them all (one `PUT /nudges/:id/dismissal` each, no new api).
- Chosen over "at most 2 on top, rest behind »še N«": that still puts two tall rows above new mail and needs a second
  control; the bar costs one line whatever N is.
- The choice is remembered per user on this device (`localStorage` `dt.nudgesExpanded.<userId>` = "1", try/catch, as
  `dt.foldersCollapsed`, TASK-069).
- **A reminded conversation that got a reply** is already closed by the api at read time (any newer non-draft message clears
  the reminder, ADR-082), so `GET /nudges` no longer lists it and it is a normal row in its date position. The web adds no
  second rule of its own.
- Reminder semantics, `GET /nudges`, ADR-082's worker and settings are unchanged. No migration.
Consequences: A reminded conversation is reachable only through the bar until it is answered, dismissed or archived (as
before it was only on top). Anyone who never opens the bar still has the count in view.

## ADR-089 — The forwarded part of a forward can be removed as a whole (not edited)
Date: 2026-12-23 · Status: Accepted (agent decision for TASK-078; Owner feedback 2026-12-23: in "Posredovanje" he cannot
delete the correspondence below if he wants to) · Refines: ADR-054 (forwarded part not editable)

Context: ADR-054 keeps the forwarded original outside the editor (TipTap would rewrite mail HTML) and read-only. Gmail and
Outlook let the user delete it. Editing it in place would need an HTML editor inside the sandboxed frame, a second
sanitising path for the user's changes, the `cid:` images mapped back from their short-lived URLs and a new text part.
Decision:
- **Remove, not edit:** a trash button beside the caption "Posredovano sporočilo" ("Odstrani posredovano sporočilo")
  asks in the confirm dialog ("Priponke ostanejo …") and drops the whole part. `PUT /drafts/:id` takes an optional
  `dropForwarded: true`: `forwarded_html`/`forwarded_text` become `""` for good and the draft's inline uploads (the
  forwarded HTML's images) leave `attachment_ids`; files stay, each removable by its ×. No migration; the
  `forward_of_message_id` link stays.
- It cannot be undone (the stored part is gone after the next autosave), hence the confirm. The web sends the flag with
  every later save of that window (harmless when already gone), so a retried or conflict-resolved save keeps it.
- **Reply:** the quote is already editable inside "⋯" (ADR-085); an × beside "⋯" removes the whole quote node as an
  ordinary editor change (Ctrl+Z restores it).
Consequences: Cutting part of a forwarded conversation still means removing it and pasting what to keep, or a later
in-place editor. MCP `update_draft` does not offer the flag.

## ADR-090 — Search covers the open view; "Išči v vseh mapah" widens it to every folder
Date: 2026-12-24 · Status: Accepted (agent decision for TASK-080; Owner report 2026-12-24: "tud če grem v poslano,
mapico, mi išče po vseh") · Refines: ADR-043 (search scope)

Context: ADR-043 searched every folder but Trash and Spam whatever view was open (Gmail's All Mail). The Owner expects a
search started in Poslano or in one of his folders to stay there, as Outlook does ("Current folder"). Searching in a user
folder also lost the folder in the URL and fell back to the Inbox.
Decision:
- `GET /search` takes an optional `view` (with `folderId` for `folder`, `unread` for the web's Unread), resolved by the
  same `viewScope` as `GET /threads`: a matching message needs a location the view lists, and the thread passes the
  view's thread filters (snooze, unread). It replaces the Trash/Spam exclusion, so Trash and Spam are searchable from
  their own view. Without `view` nothing changes (assistant, MCP, and the web's "every folder").
- The web always sends the open view, the Inbox included (one rule for every folder, as Outlook). The header names the
  scope ("Samo v »Prejeto«") with "Išči v vseh mapah" (`all=1` in the URL); refining keeps that choice, a new search
  starts in the view again. A scoped search keeps the view marked in the sidebar and its rows act as the view's rows.
- Search operators still apply inside the view (`in:inbox` in Poslano finds nothing).
Consequences: A search from the Inbox no longer finds Sent or Archive mail until the user clicks "Išči v vseh mapah"
(Gmail users may expect the opposite). No migration; the GIN path is unchanged (the view condition is one more EXISTS
on `message_locations` per matching message).

## ADR-091 — Automatic replies are sent by DT Mail's worker, once per sender, for chosen mailboxes; settable over MCP
Date: 2026-12-30 · Status: Accepted (agent design for TASK-083; Owner request 2026-12-30: "nastaviš autoresponder pa
obkljukaš pri katerih vseh mailih želiš da pošlje … lahko pa tudi spremeniš vsebino avtoresponderja na posamične
emaile", and "dodaj da lahko prek mcp ja tudi nastaviš")

Context: Users want an out-of-office reply: on for a holiday, for some of their mailboxes, the same text or one per
mailbox. DT Mail is a client of the user's IMAP/SMTP server (ADR-001): server-side Sieve `vacation` is not available on
every server and DT Mail cannot rely on ManageSieve. The worker already sees every new Inbox message once, in the
transaction that creates its row (push, ADR-058; rules, ADR-079), and already submits mail over the mailbox's SMTP
(outbox, ADR-083). RFC 3834 sets the rules for automatic responses.
Decision:
- **Data** (migration 0056, expand-only): `auto_reply_settings` (one per user: `enabled`, optional `starts_at` /
  `ends_at`, shared `subject` ≤ 200 and plain-text `body` ≤ 10,000, `period_started_at`); `auto_reply_mailboxes` (the
  mailboxes that answer, each with its own `subject`+`body` or both null = the shared text); `auto_reply_queue` (a message
  to answer, `started_at`); `auto_reply_sent` (when a sender, lower-case address, last got a reply from a mailbox).
- **When**: only in the Inbox hook of the incremental sync (never the initial pass, a reset, other folders, or a row that
  already existed), in the same transaction, after the rules decided. Answered: the mailbox answers now (on, inside the
  window by the database clock, mailbox and user active, a non-empty text). Never: drafts; mail whose headers mark it
  automatic or bulk (`Auto-Submitted` other than `no`, `Precedence: bulk|list|junk|auto_reply`, `List-Id`,
  `List-Unsubscribe`, `X-Auto-Response-Suppress: OOF|AutoReply|All`, `X-Autoreply`, `X-Autorespond`, `Feedback-ID`);
  mail a rule or the block list sends to Spam or Trash; mail from one of the user's own addresses or a no-reply / mailer
  address (`isAutomatedAddress`); another automatic answer by its subject; mail that arrived before the reply was
  switched on (or its text changed) or before its first day, or more than 2 days ago (a worker catching up).
- **How often**: one reply per sender and mailbox within 4 days (Gmail's interval) and per period; switching the reply
  on or changing any text starts a new period, so everyone may get the new text once. At most 200 replies per mailbox
  and day. The sender is the first From address (not Reply-To: a third party's address must not be made a target).
- **Sending**: the `autoreply.send` mail job (one per mailbox, debounced) submits over the mailbox's SMTP with its
  stored credential (no IMAP login), envelope from the mailbox address. At most once per queued message: `started_at` is
  set before the submission and a row found with it set is dropped; a definite refusal releases the sender's record (a
  5xx drops only that reply, a 4xx / no connection retries the job, a refused login pauses the mailbox as a send does).
  Before sending, the setting is checked again: switched off or the window closed drops the queued replies.
- **The reply**: subject = the user's (empty = `Re: <original subject>`), plain text plus a minimal escaped HTML part,
  `In-Reply-To` / `References` of the answered message, `Auto-Submitted: auto-replied` and
  `X-Auto-Response-Suppress: All` (`@dt-mail/mime` now allows the `Auto-Submitted` header besides `X-` tokens). No
  signature, not filed in Sent (like a server's vacation reply; no Sent copy means no thread change and no reply
  reminder), the answered message is not marked `\Answered`.
- **API**: `GET /auto-reply`, `PUT /auto-reply` (the whole setting; issues `mailboxes` unknown_mailbox / duplicate /
  required, `body` required, `subject` single_line, `mailboxes.body` paired / required, `mailboxes.subject` single_line,
  `endsAt` before_start / past); `active` says whether it answers right now. Audit `autoreply.updated` with the user id.
- **MCP**: `get_auto_reply` and `set_auto_reply` under a new scope `settings.auto_reply` (default, not opt-in; consent
  "brala in nastavljala vaš samodejni odgovor ob odsotnosti"). `set_auto_reply` keeps fields left out, at most 10 saves
  per grant and hour; its description asks the assistant to confirm text, mailboxes and dates with the user and never to
  put mail content into it. A connected app made before this ADR has no such grant: the user connects it again.
- **Records**: worker log `mail job done` with counts (sent / skipped / failed) only; no address, subject or text logged.
Consequences: Replies depend on DT Mail's worker running and the mailbox syncing (a paused mailbox answers nothing until
the next sign-in; mail synced more than 2 days late gets none). Mail read in another client first is still answered
(the decision is by arrival, not by reading). A server that also runs its own vacation responder would answer twice;
the user should use one. Bcc'd or alias mail is answered too (DT Mail does not require the mailbox address in To/Cc, as
Sieve does), relying on the header and sender checks against lists.
