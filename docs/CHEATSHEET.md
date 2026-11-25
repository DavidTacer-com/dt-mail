# Cheat sheet (Owner)

Never contains secret values: only names and where they live.

## Commands

| What | Command |
|---|---|
| Install | `pnpm install` (Node 22, pnpm 10 via `corepack enable`) |
| All checks | `pnpm lint && pnpm typecheck && pnpm test && pnpm build` |
| Web dev server | `pnpm build` once, then `pnpm --filter @dt-mail/web dev` → http://localhost:3000 |
| API dev server | `pnpm --filter @dt-mail/api dev` → http://localhost:3001/api/v1 (no routes yet) |
| Worker | `pnpm --filter @dt-mail/worker dev` |

## URLs
None yet (dev deploy is TASK-003).

## Secrets
None yet. `.env.example` lists variable names as they are added.
