# Monorepo

Status: **Built** (TASK-001, health endpoints TASK-003a). Nothing is deployed yet.

## Layout

| Path | Package | What it is |
|---|---|---|
| `apps/web` | `@dt-mail/web` | Next.js (App Router) + Tailwind 4. Presentation only; no server actions; one route handler, `/healthz` (ADR-017, `deployment.md`). App shell, theme, i18n, API seam: `web.md` |
| `apps/api` | `@dt-mail/api` | NestJS. Global prefix `api/v1`, port from `PORT` (default 3001). Routes: `GET /api/v1/health`, `GET /api/v1/openapi.json`; conventions in `api.md` |
| `apps/worker` | `@dt-mail/worker` | Node process; logs JSON lines, health server on `DT_WORKER_HEALTH_PORT` (3002), stops on SIGTERM/SIGINT. Sync engine modules (`sync-engine.md`, folder discovery since TASK-008), not yet scheduled |
| `packages/core` | `@dt-mail/core` | Platform-neutral logic (no DOM, Node, React or framework APIs) |
| `packages/i18n` | `@dt-mail/i18n` | `sl.json`, `en.json`, typed `t(locale, key)`; default locale `sl` |
| `packages/tokens` | `@dt-mail/tokens` | Design tokens as data (direction A · Papir, `docs/design/DESIGN.md`); `cssVariables(theme, overrides?)` gives `--dt-color-*`, fonts, sizes; `sanitizeOverrides` for tenant colours |
| `packages/api-client` | `@dt-mail/api-client` | Typed `/api/v1` client: committed `openapi.json` + generated `src/schema.ts`, `createApiClient` on openapi-fetch (`api.md`) |
| `packages/db` | `@dt-mail/db` | Kysely + `pg`: schema types, migrations, `dt-db` CLI (`database.md`) |
| `packages/vault` | `@dt-mail/vault` | Envelope encryption of stored secrets, `credentials` store, rotation, `dt-vault` CLI (`vault.md`) |
| `packages/mail-servers` | `@dt-mail/mail-servers` | Server profiles, address → profile by domain or MX, IMAP/SMTP connection probe, `dt-servers` CLI (`mail-servers.md`) |
| `packages/test-mail` | `@dt-mail/test-mail` | Synthetic fixture mail, seed and list CLIs, integration tests (`local-environment.md`) |

All packages are ESM (`"type": "module"`), TypeScript strict (`tsconfig.base.json`), Node 22 (`.nvmrc`),
pnpm 10 (`packageManager` in the root `package.json`). Internal dependencies use `workspace:*`.

## How packages resolve each other

Each library's `exports` has three conditions:

```json
{ "@dt-mail/source": "./src/index.ts", "types": "./dist/index.d.ts", "default": "./dist/index.js" }
```

- Typecheck (`customConditions` in `tsconfig.base.json`), Vitest (`resolve.conditions`) and the
  `dev` scripts of api/worker (`tsx --conditions=@dt-mail/source`) read the TypeScript source, so no build is
  needed for them.
- `next build`, `next dev` and `node dist/...` read `dist`. `pnpm build` builds packages before apps
  (pnpm runs workspace scripts in dependency order). Run `pnpm build` once before `pnpm --filter @dt-mail/web dev`.

## `packages/core` guard (ADR-013)

Enforced twice:
- ESLint (`eslint.config.js`): `no-restricted-imports` for Node built-ins (`node:*` and bare names), `react`,
  `react-dom`, `react-native`, `next`, `next/*`, `@nestjs/*`; `no-restricted-globals` for `window`, `document`,
  `navigator`, `localStorage`, `sessionStorage`, `process`, `Buffer`, `__dirname`, `__filename`, `require`, `global`.
- TypeScript: `packages/core/tsconfig.json` has `lib: ["ES2022"]` and `types: []`. Tests are excluded from it
  and checked by `tsconfig.test.json` (they need Node and Vitest types).

## Scripts (root)

| Command | Does |
|---|---|
| `pnpm lint` | ESLint over the repo, zero warnings allowed |
| `pnpm typecheck` | `tsc --noEmit` in every package |
| `pnpm test` | Vitest, all `{apps,packages}/*/src/**/*.test.ts` and `apps/web/app/**/*.test.ts`; fails if no test is found |
| `pnpm test:sh` | Shell tests: `infra/deploy/guard.test.sh`, `infra/prod/deploy-hook.test.sh`, `infra/prod/server-doc.test.sh` (SERVER.md copies match the scripts) |
| `pnpm build` | `tsc` for packages, api and worker; `next build` for web |

Per app: `pnpm --filter @dt-mail/<web|api|worker> dev` and `start`.
`pnpm test:int` runs integration tests against the local services (`local-environment.md`). `pnpm test:e2e` runs the
web app's Playwright tests against the production build (run `pnpm build` first; `web.md`).

## Adding a package

1. `packages/<name>/` with `package.json` (copy `packages/tokens`), `tsconfig.json`, `tsconfig.build.json`, `src/index.ts`.
2. Name it `@dt-mail/<name>`, add it to consumers with `workspace:*`.
3. New runtime or dev dependencies outside the fixed stack need Owner approval (ADR-003).

## CI

`.github/workflows/ci.yml` (TASK-040, ADR-056). Runs on `pull_request` to `dev` and `main`; a merge or a push runs nothing
(DEVELOPMENT-RULES §16.2, ADR-019); a new push to the same PR cancels the run in progress. No secrets, read-only token.

| Job | Runs when | What |
|---|---|---|
| `changes` | always | `infra/ci/changes.mjs` reads the PR diff and the workspace graph, writes the plan to the job summary; on a release PR also `infra/ci/find-tested.sh` (below) |
| `verify` | any non-docs change (and `docs/SERVER.md`) | install → lint → typecheck → test → `test:sh` (shell and `infra/ci` tests) → build → `api:check` |
| `integration (1/2)`, `(2/2)` | api/worker closure, `docker-compose.yml`, `infra/local`, release PR, root/workflow change | `env:up` → `env:seed` → `test:int --shard` → logs on failure → `env:down` |
| `e2e (1/3)`…`(3/3)` | web closure, release PR, root/workflow change | build web → Playwright browsers (cached) → `infra/ci/e2e-run.sh` |
| `images` | Dockerfile, any `package.json`, lockfile, `tsconfig*`, `next.config`, `infra/prod/compose.yml`, workflows, release PR | builds the three images, no push; on a release PR also `docker save` → artifact `dt-mail-images-<tree>` |
| `ci-ok` | always (`if: always()`) | red if any job failed or was cancelled; skipped counts as green. **Require this one check.** When green and the run ran its own tests, uploads the claim `ci-tested-<tree>` (below) |

`verify`, `integration` and `e2e` start together. E2E: release PRs (and root/workflow changes) run desktop + mobile in full;
other PRs run desktop in full and mobile for `shell threads thread-view compose small-fixes mail-body` plus the specs the PR
changed (list in `infra/ci/e2e-run.sh`; `E2E_MOBILE_SPECS` narrows the mobile project in `playwright.config.ts`).
**Release PR skip (TASK-040b, ADR-072).** On a PR to `main`, `changes` runs `infra/ci/find-tested.sh <repo> <tree>` with the
tree of the merge commit. It looks for an artifact `ci-tested-<tree>` (written by `ci-ok` of an earlier green run: `base=` and
`head=` of the merge that run checked out) and accepts it only if the API says the run is this repository's `ci.yml` on
`pull_request`, not from a fork, `completed`/`success`, the claimed head is the run's head, the claimed base is on `dev` or
`main`, and `git merge-tree` of the two, computed in this job (blobless fetch of `dev`/`main`, about 2 s), is exactly the tree.
Then `verify` and `integration` are skipped, and `e2e` too when the claim says `full=1` (TASK-040c: that run executed the whole
desktop + mobile matrix, i.e. `full` plan and the `e2e` job `success`); a claim without it runs e2e in full on the release PR
(the job summary links the run that tested the tree and says which). `images` and
`rehearse-reuse` still run, and `ci-ok` still requires them. No match, or any error: everything runs. Tests:
`infra/ci/find-tested.test.sh` (stub `gh`, real git against a local bare repository; in `pnpm test:sh`).

`cache-warm.yml` writes the pnpm and Playwright caches on `dev` (push touching the lockfile, `apps/web/package.json` or
`.nvmrc`, and Mondays/Thursdays) because a PR's own caches are invisible to other PRs. Every action is pinned to a commit SHA
(the tag is in a comment); to bump one, look the SHA up and change both.

## Agent guard rails

`.claude/settings.json` denies `ssh`, `scp`, `rsync`, `sudo`, force-push, `git reset --hard`, `git clean`, and reading
`.env` files other than `.env.example` (DEVELOPMENT-RULES §8).
