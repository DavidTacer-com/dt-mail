# TASK-001 feedback
Status: DONE locally · CI result on the PR is recorded in the next docs PR (HANDOFF)

## Models used (part — tier — subagent yes/no)
- Spec, plan, implementation, deliberate breaks, docs — high — no subagent (small task, one context).
- Final review — NOT RUN by a separate agent context in this session; the Owner or the next session reviews the PR.

## Pipeline (CI duration, deploy duration, runs triggered)
- CI: one `verify` run expected on the PR; duration recorded in HANDOFF after the run. No deploy (TASK-003).

## What I implemented
pnpm 10 workspace (Node 22, ESM, TypeScript strict) with `apps/web` (Next.js 16 + Tailwind 4, one page with the
product name from `@dt-mail/i18n` in the brand colour from `@dt-mail/tokens`), `apps/api` (NestJS 12, prefix
`api/v1`, no routes), `apps/worker` (JSON log line, clean stop on SIGTERM/SIGINT), packages `core`
(`normalizeEmailAddress`), `i18n`, `tokens`, `api-client` and `db` (empty). Root ESLint flat config with the
`packages/core` guard, Vitest root config, CI workflow, `.claude/settings.json` deny-list, docs.

## Files changed (path — why)
- `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.nvmrc`, `tsconfig.base.json`, `.gitignore`, `.editorconfig`, `.env.example` — workspace root.
- `eslint.config.js` — lint for the repo, Next.js rules for web, ADR-013 guard for core.
- `vitest.config.ts` — one test run for all packages; resolves workspace packages to source.
- `apps/web/**` — Next.js skeleton. `apps/api/**` — NestJS skeleton + smoke test. `apps/worker/**` — worker skeleton + test.
- `packages/*/**` — libraries (package.json with source/dist exports, tsconfigs, sources, tests).
- `.github/workflows/ci.yml` — CI `verify` job.
- `.claude/settings.json` — agent deny-list.
- `docs/technical/README.md`, `docs/technical/monorepo.md`, `docs/CHEATSHEET.md` — new docs.
- `docs/HANDOFF.md`, `docs/DEVELOPMENT-RULES.md` §13, `docs/tasks/README.md` — updated.

## Deviations from the task (and why)
1. TypeScript **6.0.3**, not the latest 7.x: `typescript-eslint` 8.74 requires `typescript <6.1.0`.
2. `@next/eslint-plugin-next` instead of `eslint-config-next`: the latter bundles React/import/a11y plugins that are
   not yet declared compatible with ESLint 10. React hooks / a11y lint rules come with TASK-014 (UI work) if needed.
3. Vitest uses one root config with an include glob, not one project per package. Same coverage, simpler; split
   into projects when packages need different environments (e.g. jsdom for web).
4. i18n has a second key `app.tagline`: `app.name` is identical in sl and en, so a locale test on it could not fail.
5. Worker is split into `worker.ts` (testable `startWorker`) and `main.ts` (process wiring); spec named only `src/main.ts`.
6. `pnpm.onlyBuiltDependencies: ["esbuild"]` in the root `package.json`: pnpm 10 blocks install scripts by default and
   `tsx`/`vite` need the esbuild binary check.
7. `packages/core` typecheck uses two tsconfigs (source without Node/DOM types; tests with Node types), so test
   imports from `vitest` cannot weaken the source guard.
8. `.claude/settings.json` lists concrete `.env` file names instead of `.env*` minus `.env.example`: deny rules cannot
   express exceptions, and a blanket `.env*` would block `.env.example`.
9. PR size: 873 added / 7 deleted lines excluding `pnpm-lock.yaml` (≈ 280 of them docs) — above the ~800 guideline;
   not split because the scaffold only works as a whole.

## New dependencies (package@version — why)
All from the spec's allowed list. Root dev: typescript@6.0.3, @types/node@22.20.6, eslint@10.15.0, @eslint/js@10.0.1,
typescript-eslint@8.74.0, globals@17.14.0, vitest@5.1.1, tsx@4.23.15, @next/eslint-plugin-next@16.4.6.
Web: next@16.4.6, react@19.3.1, react-dom@19.3.1; dev: @types/react, @types/react-dom, tailwindcss@4.3.5,
@tailwindcss/postcss@4.3.5, postcss. API: @nestjs/core, @nestjs/common, @nestjs/platform-express (12.6.1),
reflect-metadata@0.2.2, rxjs@7.8.2; dev: @nestjs/testing@12.6.1.

## How to verify (command — expected result)
- `pnpm install --frozen-lockfile && pnpm lint && pnpm typecheck && pnpm test && pnpm build` — exit 0, 14 tests pass.
- `pnpm --filter @dt-mail/api dev` — log line `{"msg":"api listening","port":3001}`.
- `pnpm --filter @dt-mail/worker dev` — `{"msg":"worker started"}`.
- `pnpm build && pnpm --filter @dt-mail/web dev` — http://localhost:3000 shows "DT Mail" and "Vsa pošta na enem mestu.".

## Test results (real outputs, counts)
Fresh copy of the working tree (tracked + new files only, no `node_modules`/`dist`), full chain, exit 0:
```
Done in 830ms using pnpm v10.34.9
 Test Files  4 passed (4)
      Tests  14 passed (14)
apps/web build: ✓ Compiled successfully in 2.0s
fresh exit 0
```
`pnpm test` in the repo:
```
 RUN  v5.1.1 /home/user/dt-mail
 Test Files  4 passed (4)
      Tests  14 passed (14)
   Duration  376ms (import 51%, transform 29%, tests 18%, worker 3%)
```
Web build: routes `/` and `/_not-found`, both static.
API (built): `node dist/main.js` with `PORT=3101` → `Nest application successfully started`, `{"msg":"api listening","port":3101}`.
API (dev, tsx): `PORT=3102` → `{"msg":"api listening","port":3102}`; `GET /api/v1` → 404 (no routes yet, expected).
Worker (built): start, SIGTERM → `{"msg":"worker started"}` `{"msg":"worker stopped"}`, exit 0.
Web (dev): `GET /` → `<h1 class="text-3xl font-semibold text-brand">DT Mail</h1>` and `Vsa pošta na enem mestu.`.

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. `import { readFileSync } from "node:fs"` in `packages/core/src/email.ts` →
   `1:1 error 'node:fs' import is restricted from being used by a pattern. packages/core must not use Node APIs (ADR-013) no-restricted-imports`,
   lint exit 1 → restored → lint exit 0.
2. `export const _w = window.location;` in core →
   lint: `1:19 error Unexpected use of 'window'. packages/core must not use DOM or Node globals (ADR-013) no-restricted-globals` (exit 1);
   typecheck: `src/email.ts(1,19): error TS2304: Cannot find name 'window'.` (exit 2) → restored → lint exit 0, typecheck exit 0.
3. First `normalizeEmailAddress` expectation changed to `"ana@EXAMPLE.com"` →
   `AssertionError: expected 'ana@example.com' to be 'ana@EXAMPLE.com'`, `Tests 1 failed | 13 passed (14)`, exit 1 →
   restored → `Tests 14 passed (14)`, exit 0.
4. `app.name` removed from `en.json` →
   `FAIL packages/i18n/src/index.test.ts > i18n catalogues > sl and en have the same key set`,
   `AssertionError: expected [ 'app.tagline' ] to deeply equal [ 'app.name', 'app.tagline' ]`, exit 1 →
   restored → `Tests 14 passed (14)`, exit 0.

## NOT RUN (item — reason)
- CI on GitHub — runs on the PR after push; result and duration go into HANDOFF.
- Review by a separate agent context — not started in this session (cost; small skeleton without logic).

## Docs updated
`docs/technical/README.md` (new), `docs/technical/monorepo.md` (new), `docs/CHEATSHEET.md` (new), `docs/HANDOFF.md`,
`docs/DEVELOPMENT-RULES.md` §13, `docs/tasks/README.md`, `.env.example`.

## Open questions / risks
- `next dev` reads workspace packages from `dist`; a stale build shows old values. Acceptable for now; revisit in
  TASK-014 (option: Turbopack resolve conditions or `transpilePackages` with source exports).
- No branch protection / required checks on `dev` yet; merge-on-green is followed by the agent, not enforced by GitHub.
  Owner may add "Require status checks: verify" for `dev` (docs-only PRs would then need the check to be optional).

## Suggested commit message
`feat: monorepo scaffold with web, api, worker, shared packages and CI (TASK-001)`
