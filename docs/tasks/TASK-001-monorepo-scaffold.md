# TASK-001 — Monorepo scaffold
Depends on: none
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-003, ADR-013, ADR-015),
docs/02-ARCHITECTURE.md §2, §10, §12, docs/DEVELOPMENT-RULES.md §5, §6, §8, §10, §16

## Goal
A developer (or agent) clones the repo, runs `pnpm install` and then `pnpm lint`, `pnpm typecheck`,
`pnpm test` and `pnpm build`, and all pass. Every PR to `dev` runs the same commands in CI.
The apps are empty skeletons; no feature, no database, no Docker yet.

## Scope

### 1. Workspace root
- `package.json` (private, `"packageManager": "pnpm@<exact 10.x>"`, `"engines": {"node": ">=22 <23"}`).
- `pnpm-workspace.yaml` with `apps/*` and `packages/*`.
- `.nvmrc` = `22`.
- `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `module`/`moduleResolution` suitable per package (NodeNext for Node packages, Bundler for web).
- Root scripts, each running across the workspace with `pnpm -r` (no extra task runner):
  - `lint` → ESLint over the whole repo (one flat config at the root).
  - `typecheck` → `tsc --noEmit` per package.
  - `test` → Vitest (root `vitest.config.ts` with one project per package that has tests).
  - `build` → each package's `build` script.
- `.gitignore`: `node_modules`, build output (`dist`, `.next`, `coverage`), `.env*` except `.env.example`, `*.log`, `.turbo`.
- `.editorconfig`.
- `.env.example` with a header comment only (no variables exist yet).

### 2. Apps (skeletons)
- `apps/web` — Next.js (App Router) + Tailwind. One page at `/` that renders the product name from
  `@dt-mail/i18n` (sl and en catalogues) and uses one colour from `@dt-mail/tokens` through the
  Tailwind theme. No server actions, no route handlers (ADR-013).
- `apps/api` — NestJS. `AppModule`, `main.ts` that listens on `PORT` (default 3001) under the global
  prefix `api/v1`. No routes yet (health is TASK-003, OpenAPI is TASK-004b).
- `apps/worker` — plain Node + TypeScript entry (`src/main.ts`) that starts, logs one structured
  line `{"msg":"worker started"}` and exits cleanly on SIGTERM. No imapflow/BullMQ yet.

### 3. Packages
- `packages/core` — pure TypeScript. One real function to prove the wiring:
  `normalizeEmailAddress(input: string): string | null` (trim, lower-case the domain part only,
  reject a string without exactly one `@` or with an empty local/domain part → `null`). Unit tests.
- `packages/i18n` — `sl.json`, `en.json` with the key `app.name`; a typed `t(locale, key)` helper;
  a test that both catalogues have the same key set.
- `packages/tokens` — design tokens as a TypeScript object (`color.brand`, `color.surface`,
  `color.text`, light and dark); exported for Tailwind. Values are placeholders until TASK-014.
- `packages/api-client` — empty package with `README.md`: "Generated from OpenAPI in TASK-004b."
  and an `index.ts` that exports nothing (`export {}`).
- `packages/db` — empty package with `README.md`: "Migrations and query layer from TASK-004."
  and `export {}`.
- Package names: `@dt-mail/<dir>`. Internal deps use `workspace:*`.

### 4. Lint guard for `packages/core` (ADR-013)
- ESLint `no-restricted-imports` in `packages/core/**`: Node built-ins (`node:*`, `fs`, `path`,
  `crypto`, `os`, `child_process`, `net`, `http`, `https`, `stream`, `buffer`, `url`, `util`, `events`),
  `react`, `react-dom`, `react-native`, `next`, `next/*`, `@nestjs/*`.
- ESLint `no-restricted-globals` in `packages/core/**`: `window`, `document`, `navigator`,
  `localStorage`, `process`, `Buffer`, `__dirname`, `require`.
- `packages/core/tsconfig.json`: `"lib": ["ES2022"]` (no DOM) and `"types": []` (no Node types),
  so the same rule is enforced by the typechecker as well.

### 5. CI — `.github/workflows/ci.yml`
- Triggers: `pull_request` to `dev` and `main`; `push` to `dev` and `main`. No push trigger on other branches.
- `paths-ignore`: `docs/**`, `**/*.md` (docs-only PRs run no CI, §16.2).
- `concurrency: ci-${{ github.ref }}`, `cancel-in-progress: true` for PRs.
- One job `verify` on `ubuntu-latest`, `timeout-minutes: 10`:
  checkout → pnpm/action-setup (version from `packageManager`) → setup-node 22 with pnpm cache →
  `pnpm install --frozen-lockfile` → `pnpm lint` → `pnpm typecheck` → `pnpm test` → `pnpm build`.
- Action versions pinned to a major tag (`@v4` etc.).
- `permissions: contents: read`.

### 6. Agent guard rails — `.claude/settings.json`
Deny-list per DEVELOPMENT-RULES §8: `ssh`, `scp`, `rsync`, `sudo`, reading `.env*` (except
`.env.example`), `git push --force*`, `git reset --hard*`, `git clean*`. No allow-list changes.

### 7. Docs
- `docs/technical/README.md` — maintenance map (which doc covers which path).
- `docs/technical/monorepo.md` — layout, package rules, scripts, how CI runs, how to add a package. Status labels.
- `docs/CHEATSHEET.md` — skeleton: commands (`pnpm install`, `lint`, `typecheck`, `test`, `build`, dev servers),
  URLs (none yet), secrets (none yet).
- `docs/HANDOFF.md` — "Bootstrap a fresh session" with the exact commands; CI duration measured on the PR.
- `docs/DEVELOPMENT-RULES.md` §13 — test commands: `test:int` is created in TASK-002, `test:e2e` in TASK-014;
  CI duration filled in.
- `docs/tasks/README.md` — TASK-001 status.
- `docs/tasks/TASK-001.feedback.md`.

## Decisions already made (do not re-decide)
- No Turborepo/Nx: `pnpm -r` and `--filter` are enough for this size; an affected-graph tool is added by ADR
  if CI exceeds its budget (§16.1).
- No Prettier in this task; ESLint only. Formatting tool is a later decision if needed.
- No `test:int` / `test:e2e` scripts until there is something to run (a script that passes with nothing
  to run hides a missing suite, §6.2).
- Node 22 LTS, pnpm 10.
- One CI job for now; split into parallel jobs only when it gets slow.
- Versions: latest stable releases that work together at implementation time, exact versions locked in
  `pnpm-lock.yaml`. If a latest major is not yet supported by its peers (for example a TypeScript major not
  yet supported by `typescript-eslint` or Next.js), use the newest supported one and list it under Deviations.

## Tests
- Unit (`packages/core`): `normalizeEmailAddress` — valid address, upper-case domain lower-cased,
  local part case kept, surrounding whitespace, empty string, no `@`, two `@`, empty local part,
  empty domain part.
- Unit (`packages/i18n`): `sl` and `en` key sets equal; `t()` returns the right string per locale.
- Unit (`apps/worker`): the entry module can be imported without side effects that keep the process alive.
- Smoke (`apps/api`): `AppModule` compiles in a Nest testing module.
- Smoke (`apps/web`): `pnpm build` succeeds (covered by the build step).

## Deliberate breaks (paste outputs in feedback)
1. Add `import { readFileSync } from "node:fs"` to a file in `packages/core` → `pnpm lint` fails with
   `no-restricted-imports`; restore → passes.
2. Use `window` in `packages/core` → `pnpm lint` and `pnpm typecheck` both fail; restore → pass.
3. Change the expected value in one `normalizeEmailAddress` test → `pnpm test` fails; restore → passes.
4. Remove `app.name` from `en.json` → the i18n key-set test fails; restore → passes.

## Must not touch
`docs/01-PRODUCT-SPEC.md`, `docs/02-ARCHITECTURE.md` content (except a status label if needed),
existing ADRs, `main`, any server, DNS, secrets.

## Allowed dependencies
Runtime: `next`, `react`, `react-dom`, `@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`,
`reflect-metadata`, `rxjs`.
Dev: `typescript`, `@types/node`, `@types/react`, `@types/react-dom`, `eslint`, `@eslint/js`,
`typescript-eslint`, `eslint-config-next` (or `@next/eslint-plugin-next`), `globals`, `vitest`,
`@nestjs/testing`, `@nestjs/cli` (only if the build needs it; plain `tsc` preferred), `tailwindcss`,
`@tailwindcss/postcss`, `postcss`, `tsx` (worker dev run).
Anything else: ask first.

## Acceptance criteria
- Fresh clone: `pnpm install --frozen-lockfile && pnpm lint && pnpm typecheck && pnpm test && pnpm build` passes locally (output pasted).
- CI `verify` job green on the PR; its duration recorded (budget ≤ 10 min).
- `pnpm --filter @dt-mail/web dev` serves `/` with the product name; `pnpm --filter @dt-mail/api dev` starts
  and listens; `pnpm --filter @dt-mail/worker dev` logs the start line (outputs pasted).
- All four deliberate breaks shown.
- PR ≤ ~800 changed lines excluding `pnpm-lock.yaml` (report the count).
- Feedback written, every deviation listed; docs in §7 updated.
