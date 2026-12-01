# Technical docs — maintenance map

Every PR that changes a path below updates the doc next to it in the same PR.

| Path | Doc | Status |
|---|---|---|
| `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.js`, `vitest.config.ts` | `monorepo.md` | Built |
| `apps/*`, `packages/*` (layout, package rules) | `monorepo.md` | Built |
| `.github/workflows/*` | `monorepo.md` §CI | Built |
| `.claude/settings.json` | `monorepo.md` §Agent guard rails | Built |
| `docker-compose.yml`, `infra/local/**`, `packages/test-mail/**`, `vitest.int.config.ts` | `local-environment.md` | Built |
| `Dockerfile`, `.dockerignore`, `infra/prod/**`, `infra/deploy/**`, health endpoints, `.github/workflows/deploy-*.yml` | `deployment.md` | Live on prod (TASK-003) |
| `apps/api/src/**` conventions, `packages/api-client/**` | `api.md` | Built |
| `packages/db/**` (schema, migrations, CLI) | `database.md` | Live on prod (TASK-004); `folders`, `messages`, `message_locations` Built (TASK-008/009) |
| `apps/worker/src/**` except health (sync engine) | `sync-engine.md` | Built (TASK-008–011, TASK-031-1) |
| `packages/vault/**`, `infra/local/vault/**` (vault, key file, rotation runbook) | `vault.md` | Built |
| `packages/push/**`, `apps/worker/src/push/**`, `apps/api/src/push/**` (Web Push: VAPID key, encryption, queue, sender, api) | `push.md` | Built |
| `apps/api/src/ai/**` (AI gateway: access, adapters, prompt safety, metering) | `ai.md` | Built (TASK-026) |
| `apps/api/src/oauth/**`, `apps/api/src/mcp/**`, `apps/api/src/mail-tools/**`, `packages/core/src/oauth.ts`, `apps/web/app/.well-known/**`, `apps/web/app/oauth/**` (MCP endpoint and tools, authorization server, consent, connected apps) | `mcp.md` | Built (TASK-042-1, 042-2) |
| `packages/mail-servers/**` (profiles, matching, probe, SSRF guard, SMTP AUTH check) | `mail-servers.md` | Built |
| `apps/api/src/account/mailboxes.*` (further mailboxes, manual servers) | `accounts.md` | Built (TASK-007b) |
| `apps/web/**` (shell, theme, i18n, API seam, e2e), `packages/tokens/**`, `packages/i18n/**` | `web.md`, `../design/DESIGN.md` | Built (TASK-014) |
| Server facts, ports, install blocks (generated from `infra/prod/*`), change log | `../SERVER.md` | Live |

Status labels: **Live** (in use on an environment) · **Built** (in the repo) · **Planned** (spec/ADR only).
