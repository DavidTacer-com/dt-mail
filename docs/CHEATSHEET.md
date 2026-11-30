# Cheat sheet (Owner)

Never contains secret values: only names and where they live.

## Commands

| What | Command |
|---|---|
| Install | `pnpm install` (Node 22, pnpm 10 via `corepack enable`) |
| All checks | `pnpm lint && pnpm typecheck && pnpm test && pnpm build` |
| Web dev server | `pnpm build` once, then `pnpm --filter @dt-mail/web dev` → http://localhost:3000 |
| API dev server | `pnpm env:up`, then `pnpm --filter @dt-mail/api dev` → http://localhost:3001/api/v1/health, contract at `/api/v1/openapi.json` |
| Worker | `pnpm --filter @dt-mail/worker dev` |
| Local services | `pnpm env:up`, then `pnpm env:seed`; stop with `pnpm env:down` (`env:reset` also deletes data) |
| Show a test inbox | `pnpm env:list -- alice@dt-mail.test` |
| Database migrations (local) | `pnpm db:migrate`, `pnpm db:status`, `pnpm db:down` (`docs/technical/database.md`) |
| Regenerate / check the API contract | `pnpm api:generate` / `pnpm api:check` (`docs/technical/api.md`) |
| Integration tests | `pnpm test:int` (services must be up) |
| Build images | `docs/technical/deployment.md` §Images |
| Production stack locally + smoke | `docs/technical/deployment.md` §Production compose |
| Health | web `/healthz`, API `/api/v1/health`, worker `:3002/healthz` (inside the container network) |
| Shell tests (guard, deploy hook) | `pnpm test:sh` |
| Release to prod | merge a PR `dev → main` → workflow *Deploy prod* |
| Rollback | Actions → *Deploy prod* → Run workflow on `main` with the previous SHA (`docs/SERVER.md` §B.5) |
| Migration status on prod | `docs/SERVER.md` §B.5 "Migrations" |
| Restore a backup | `docs/SERVER.md` §B.5 (only with the Owner's ok) |

## URLs
- Local Mailpit (caught outgoing mail): http://127.0.0.1:8025
- Local test IMAP: `127.0.0.1:1143`, users `alice@dt-mail.test` / `bob@dt-mail.test`, password `dtmail-local` (local test value)
- dev: not deployed, runs locally (ADR-019). prod: `https://dtmail.davidtacer.com` (live since 2026-11-27); health `https://dtmail.davidtacer.com/api/v1/health`; server and rules in `docs/SERVER.md`.

## Secrets (names and where they live, never values)
| Name | Where |
|---|---|
| `DT_PG_PASSWORD` | `/opt/dt-mail/.env` on the server (generated there, B.4.1); Owner's password manager |
| `PROD_SSH_HOST`, `PROD_SSH_PRIVATE_KEY`, `PROD_SSH_KNOWN_HOSTS` | GitHub → Settings → Environments → `prod` |
| VAPID key (Web Push) | `/opt/dt-mail/secrets/vapid-key.pem` on the server (Owner step in `docs/technical/push.md`); optional copy in the Owner's password manager |
| Registry login for deploys | none stored: the deploy job's own `GITHUB_TOKEN`, valid for one run |

Local test passwords above are not secrets. `.env.example` lists variable names as they are added.
