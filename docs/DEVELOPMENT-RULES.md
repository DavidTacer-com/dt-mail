# Development Rules — AI-assisted engineering

General rules for building a product with AI agents. Distilled from a real project
(Web3 platform, monorepo, CI/CD, three environments) and made project-neutral.

How to use this file:
- Copy it into the new repo as `docs/DEVELOPMENT-RULES.md`.
- Point the agent at it from `CLAUDE.md` / `AGENTS.md` ("Read docs/DEVELOPMENT-RULES.md before any task").
- Fill in the `<placeholders>` in section 13 (project-specific values) once, at project start.
- Project-specific ADRs in `docs/03-DECISIONS.md` override this file. Newest decision wins.

---

## 1. Roles and working modes

| Role | Who | Responsibilities |
|---|---|---|
| Owner | David Tacer | Product decisions, accounts, keys/secrets, server access, anything on prod, anything irreversible |
| CTO | AI (chat/project or cloud session) | Specs, ADRs, task files, plan review, code review against the files (not the summary) |
| Lead agent (the "implementer" below) | AI coding agent (Claude Code, Augment, …) | Owns one task end to end: plan, split, delegate to subagents, integrate, prove with real outputs (§15) |
| Subagent | AI agent started by the lead | One narrow, written brief; returns evidence; never commits, merges or talks to the owner |

Pick one mode per project and write it into `docs/HANDOFF.md`:

**Mode A — Supervised (owner commits).**
The agent implements and writes feedback. The owner creates branches, commits, pushes, merges and deploys.
The agent never commits, pushes, merges, deploys or changes a server.

**Mode B — Autonomous (agent is CTO + implementer).**
The agent implements, tests, commits on `feat/*`, `fix/*` or `docs/*`, opens a PR to `dev`,
waits for CI and merges to `dev` **only when every check is green**, then verifies the deploy on dev.
Standing permissions (e.g. "may merge green PRs to dev") are recorded in HANDOFF with date and the owner's words.
The agent still never touches prod, servers or secrets.

In both modes the agent asks the owner **only** for: keys/secrets, accounts, server actions,
product decisions, anything on prod, anything irreversible. Everything else it decides and documents.

---

## 2. Start of every session

1. Read `docs/HANDOFF.md` (state, working mode, git rules, environment setup, next steps).
2. Read `docs/00-MANIFEST.md` and `docs/03-DECISIONS.md` (ADRs override everything else).
3. Sync the repo: switch to `dev`, pull. Always branch fresh from `origin/dev`.
4. Bring up the local test environment per HANDOFF "Bootstrap" and prove tests run (one real command + output).
5. Summarise the state to the owner in a few lines and propose the next step from HANDOFF —
   unless the owner already gave a concrete task.

---

## 3. Documentation structure (source of truth)

```
docs/
  HANDOFF.md              current state, working mode, how to bootstrap, next steps, owner's open actions
  00-MANIFEST.md          rules for agents (roles, never-list, stack, git, quality bar)
  01-PRODUCT-SPEC.md      what the product does: users, flows, exact rules and numbers
  02-ARCHITECTURE.md      how it is built: components, data, auth, infra, environments, CI/CD, backups
  03-DECISIONS.md         ADR log (append-only)
  CHEATSHEET.md           operator sheet for the owner: URLs, hosts, where each secret lives (never values)
  tasks/
    README.md             task list, order, dependencies, status
    TASK-XXX-name.md      task spec
    TASK-XXX.feedback.md  implementer's report with real outputs
  technical/              how each part works today (+ README with a maintenance map: which doc covers which code)
  guides/                 end-user / owner guides (non-technical)
  runbooks/               rare step-by-step procedures (launch, restore, rotate a key)
  incidents/              YYYY-MM-DD-short-name.md
```

Rules:
- **ADRs are append-only.** Never delete one; supersede it with a new ADR that says which part it replaces.
- **Numbering:** other chats/sessions may reuse task or ADR numbers. Before creating one, check
  `tasks/README.md` and `03-DECISIONS.md` and take the next free number. HANDOFF records the latest numbers.
- **Status labels** everywhere in technical docs: **Live** (in use on an environment) · **Built** (in the repo,
  not yet exercised on the target) · **Planned** (spec/ADR only). Never label something Live without proof.
- Docs describe **reality**, not intentions. A rule that is no longer true is deleted or corrected.
- Language: code, specs, commits, PRs and docs in English; conversation with the owner in Slovenian.

---

## 4. Task lifecycle

Build order for a new project: **scaffold** (repo, tooling, lint/test, CI) → **infra + deploy to the first
environment** → features. Ship an empty skeleton to dev before any feature.

Per task:

1. **Spec** — `docs/tasks/TASK-XXX-name.md` (template in §12): goal, scope, decisions already made,
   tests, must-not-touch, allowed dependencies, acceptance criteria.
2. **Plan** — the implementer reads the files listed under "Read first" and replies with a plan:
   approach, files, data flow end to end, failure modes, tests, risks, open questions with proposed answers.
   Mode A: **stop and wait for OK.** Mode B: proceed unless a product decision is open.
3. **Plan review** — use the Plan checklist (§11).
4. **Implement** — only the approved scope. Unrelated issues are reported, not fixed.
5. **Prove** — run every check the task lists; paste real outputs into the feedback file (§6).
6. **Document** — update technical docs, guides, cheat sheet, HANDOFF (§7).
7. **Review** — the CTO reviews the code in the files, not the summary (Code checklist §11).
   Findings go back as "Review round N" sections in the same feedback file.
8. **Ship** — PR → CI green → merge to dev → verify deploy → status flip to "Live on dev".

A task that needs an owner step (server, GitHub setting, secret) stays **PARTIAL** until the owner
has done it and the output is pasted.

---

## 5. Git, PRs and CI

- Branches: `feat/TASK-XXX-short-name`, `fix/short-name`, `docs/short-name`, `hotfix/*` (from `main` only).
- Flow: `feat/* → dev → main (prod)`. Only the owner promotes `dev → main`.
  There is no staging/uat branch: `dev` is the integration and test environment, `main` is production.
  (A project that truly needs a pre-production stage adds it by ADR.)
- Default branch: `dev`. `main` = production releases only.
- One task = one branch = one PR. Don't mix a feature, a fix, a refactor and formatting in one PR.
- **Every PR gets a new branch**, created from the latest `origin/dev`. Never add commits to a branch whose
  PR is merged or closed and never reuse a branch name; a follow-up or a fix after merge is a new branch
  and a new PR.
- **Branches are deleted when their PR is merged to `dev`** (repository setting "automatically delete head
  branches" on; otherwise whoever merges deletes the branch). Start each session with `git fetch --prune`
  and remove local branches whose remote is gone. Only `dev` and `main` are long-lived.
- **PR size:** aim for ≤ ~800 changed lines (tests count). If a task is bigger, split it (033a, 033b, …)
  or report the overshoot in the PR.
- Commit messages: Conventional Commits (`feat:`, `fix:`, `test:`, `refactor:`, `docs:`, `chore:`).
- **AI-use marking** (required if the project has a GenAI policy, recommended always): every commit with
  generated code ends with a `Co-Authored-By: <model> …` trailer and has a `Prompt:` line in the body —
  the task spec path, or a one-line summary of the owner's instruction for ad-hoc work.
- Stage files by name. Never `git add .` by default. Check `git status` for secrets and build output before every commit.
- Never rewrite shared history (no force-push, no rebase of pushed branches).
- **Merge only on green.** Every CI job green. A single flaky job may be re-run **once**; a second failure is a bug.
- Waiting for CI: one long command that polls every ~30 s (stay under the tool's timeout), not many short checks.
  Right after a push the new SHA can have 0 check runs for a few seconds — wait until checks exist.
- After merge: find the Deploy run for the merge SHA and verify it finished green, then smoke-check dev.
- Docs-only PRs skip CI jobs and deploy. Status-label flips ("Live on dev") ride along in the next PR or a small docs PR.
- Pipelining (optional): while a PR's CI runs, prepare the next part **uncommitted** (or in a git worktree);
  after the squash-merge, branch fresh from `origin/dev` and move the work over.

CI must run on every PR: install with frozen lockfile → lint → typecheck → unit tests → migrate a test DB →
DB-backed/integration tests → build → (UI) E2E + accessibility → domain-specific suites
(contracts, indexer, …) → design/token guard if the project has a design system.
A "changed areas" job may skip unaffected jobs. Before pushing a CI change, run the exact CI command locally.
Pipeline speed and cost rules are in §16.

---

## 6. Testing and proof rules (non-negotiable)

1. **Proof by output.** A claim without a real command output from *this* session counts as not done.
   Anything that could not run is written as `NOT RUN — <reason>`. Never reuse an output from an earlier run.
2. **Tests must be able to fail.** No early `return`, swallowed `catch`, `.skip` or silent skips.
   A missing dependency (DB, env var, binary) **fails** the suite, never skips it.
3. **Deliberate break.** For every guard/critical test: break the code once, show the test fails, restore,
   show it passes. Paste both outputs in the feedback.
4. **Never weaken a test to get green.** Decide whether the code or the test is wrong; the spec/acceptance
   criteria are the tiebreaker.
5. **Exact boundaries.** Test 0, empty, the exact limit, one unit below and above, repeated calls (idempotency),
   concurrent calls where relevant.
6. **Authorization test** in every app with users: user B cannot read, change or delete user A's data —
   and verify the data itself afterwards (a denied update often affects zero rows without an error).
7. **Assert the right thing:** specific error/selector/status, not "any error". Selectors by role/label;
   beware substring matches (use exact matching or scope to a section).
8. **Real dependencies for integration tests** (real Postgres, local S3 stand-in, local chain) — mock only
   paid external APIs and things you can't run.
9. **Evidence sanity:** timestamps match the run, durations are plausible (5 DB tests in 3 ms didn't touch a DB),
   counts match the last real run.
10. Run heavy local suites (full build, full E2E) only when the change touches that area; otherwise rely on CI.
11. Every bug fix gets a regression test.

Test layers: unit (pure logic, money math) · integration (API + DB, migrations from zero, seed idempotency) ·
E2E + accessibility (critical journeys, both themes, desktop + mobile) · domain suites
(e.g. smart contracts: unit for every function, fuzz for amount math, invariants for balance conservation).

---

## 7. Documentation rules (every task)

"Everything must be documented, how it works."

Every task updates, in the same PR:
- `docs/technical/<chapter>.md` for each area it changed (follow the maintenance map in `docs/technical/README.md`);
- `docs/guides/*` when user- or owner-visible behaviour changed;
- `docs/CHEATSHEET.md` when URLs, hosts, commands, env var names or secret locations changed;
- `.env.example` for every new env var (name only);
- `docs/tasks/TASK-XXX.feedback.md` with real outputs and deliberate breaks;
- `docs/03-DECISIONS.md` when a decision was made (including the agent's own reading of an ambiguous spec —
  write it as an ADR and tell the owner);
- `docs/HANDOFF.md` at the end of every larger step: what was done (PR numbers, deploy run IDs),
  what is live, open owner actions, next step, latest task/ADR numbers.

Versioned owner documents (e.g. an owner guide PDF): every PR that changes the covered area bumps the version,
adds a change-log line and rebuilds the artefact.

Facts that change a published document (whitepaper, pitch) are logged in a `CORRECTIONS.md` (exact old → new text)
and applied in one pass at the end of the phase.

---

## 8. Security and secrets

- Secrets live only in: the owner's own secret store, server secret files (mode 600, outside the repo),
  CI/environment secret stores. **Never** in the repo, chat, agent context, logs, screenshots or shell history.
- The agent never reads, prints or asks for secret values — also not via `git show`, a PR diff or `cat`.
  It only **names** the variables and says where the owner pastes them.
- The owner never pastes passwords into chat. Remind the owner to keep their own copy (CI stores never show a secret again).
- A secret that appeared in chat, a log or a commit is compromised → rotate immediately. Deleting the commit doesn't help.
- Scan history for secrets before making a repo public (e.g. gitleaks).
- Deny-list for agents (configure in the agent's settings, e.g. `.claude/settings.json`):
  ssh/scp/rsync, deploy tools against servers, sudo, `.env*` and secret-file access,
  destructive git (`reset --hard`, `clean`, force-push) — plus whatever the mode requires.
  If the permission layer refuses an action, don't work around it — hand the owner the link/command.
- Server-side: validate all input on the server; never trust identity, roles, user IDs or wallet addresses from the client;
  auth check in every mutating route; rate limits on public endpoints; no tokens, cookies, emails or personal data in logs.
- Least privilege: separate keys per purpose; read-only tokens where possible; pinned SSH host keys in CI.
- Servers: root login off, firewall 22/80/443 only, databases on localhost/internal network only,
  all configuration as code (idempotent scripts with `--dry-run`).
- Hot keys on servers (relayers, operators) only as a deliberate owner decision: dedicated low-balance key,
  never the admin/treasury key.

---

## 9. Environments, deploy and data

- Environments: `local`, `dev`, `prod`, each with its own database and secrets. No uat.
- Configuration at **runtime** via env vars; no environment-specific values baked into images or code.
- Deploy pipeline: image built in CI → registry → deploy tool → health check → traffic switch →
  migrations → smoke tests (health endpoint contains the deployed SHA, main page 200).
- A deploy guard allows only `dev→dev` and `main→prod`. Prod deploys are manual and done by the owner.
- **Migrations are backward compatible** with the previously deployed code: expand → migrate → contract
  (add first, remove later; new required columns need defaults). Never edit an applied migration — add a new one.
- Rollback command for every service is written in the cheat sheet and practised once.
- Backups: two layers, a restore drill done at least once. Git is not a backup of data.
- Irreversible steps (contract deploys, data migrations on prod): dry run → real run → verification,
  only with the owner.
- When the owner must check something on an environment, give exact URLs and the exact text to look for.

---

## 10. Code quality bar

- Lint, typecheck, tests and build pass. New logic has tests.
- Fixed stack — do not substitute frameworks or add dependencies without approval; justify every new package.
- Money as integer types (e.g. `bigint` in minor units), explicit rounding direction. Never floats for money.
- UI: all strings through i18n, design tokens only (no hard-coded colours/fonts), accessibility checks,
  screenshots for review (light/dark, desktop/mobile).
- Every state change in a domain core (contracts, state machines) is observable (events/audit log).
- Generated artefacts (types, ABIs, migrations, tokens) are present and current; CI fails on drift.
- Keep changes scoped; no refactors bundled with features; reuse existing patterns before creating new ones.
- Docker/deploy changes: local build + run + health output required.

---

## 11. Checklists

### Plan review
- [ ] Right branch, based on latest `dev`; previous task merged.
- [ ] Covers every scope item, nothing extra.
- [ ] Every ambiguity has an explicit answer; no silent assumptions.
- [ ] Trust boundaries: client input validated server-side; identity never from the client.
- [ ] Failure modes: external service / env var / migration fails → fails safe and loud.
- [ ] Money/data: integer types, rounding, exact boundaries, zero/empty cases.
- [ ] Config at runtime; privacy (no personal data in defaults, logs, public fields).
- [ ] Tests listed for every risky path, incl. boundaries and negative cases; proof outputs planned.

### Code review (read the code, not the summary)
- [ ] Every claim in the feedback is true in the code.
- [ ] Spec implemented exactly; every deviation listed.
- [ ] Edge cases, idempotency, concurrency.
- [ ] Security: auth on mutating routes, server validation, no client-trusted identity, no secrets/PII in logs, rate limits.
- [ ] Tests assert the right thing and can fail; deliberate break shown.
- [ ] Evidence real (timestamps, durations, counts).
- [ ] New env vars in `.env.example`, deploy config and CI — no values committed.
- [ ] UI matches design (screenshots), i18n, tokens.
- [ ] Docs updated (technical, guides, cheat sheet, HANDOFF).
- [ ] No unlisted system changes (packages, services, DB roles).

### Release
- [ ] CI green on the PR; merged; Deploy run for the merge SHA green; smoke check done.
- [ ] Migrations backward compatible; rollback known.
- [ ] dt-mail: `STACK_E2E_RESET=1 pnpm test:e2e:stack` green on the release candidate (ADR-023 beta, TASK-032).
- [ ] `.dockerignore` excludes `**/node_modules`, build output and `**/.env*`.
- [ ] Status labels flipped to "Live on <env>"; HANDOFF updated.

---

## 12. Templates

### Task spec — `docs/tasks/TASK-XXX-name.md`
```markdown
# TASK-XXX — <title>
Depends on: <ids>
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (<ADRs>), docs/02-ARCHITECTURE.md §<x>, <feedback of dependencies>, <code paths>

## Goal
<what the user/owner can do after this task>

## Scope
### 1. <part>
- <precise requirement: files, functions, routes, env vars>

## Decisions already made (do not re-decide)
- ...

## Tests
- Unit: ...
- Integration: ...
- E2E: ...
- Exact boundaries: ...

## Must not touch
<paths>

## Allowed dependencies
<list> — anything else: ask first.

## Acceptance criteria
- <observable result in the running app/environment>
- All checks pass: <exact commands>
- Proof pasted: <outputs>
- Feedback written, every deviation listed; docs updated.
```

### Feedback — `docs/tasks/TASK-XXX.feedback.md`
```markdown
# TASK-XXX feedback
Status: DONE | PARTIAL | BLOCKED

## Models used (part — tier — subagent yes/no)
## Pipeline (CI duration, deploy duration, runs triggered)

## What I implemented
## Files changed (path — why)
## Deviations from the task (and why) — "None" only if truly none
## New dependencies (package@version — why)
## How to verify (command — expected result)
## Test results (real outputs, counts)
## Deliberate breaks (what was broken → failing output → restored → passing output)
## NOT RUN (item — reason)
## Docs updated
## Open questions / risks
## Suggested commit message
```

### ADR entry — `docs/03-DECISIONS.md`
```markdown
## ADR-XXX — <one concrete decision>
Date: YYYY-MM-DD · Status: <status> · Supersedes: <ADR-YYY §z, if any>

Context: <why this came up>
Decision: <what we do>
Consequences: <trade-offs accepted>
```
Status values: Proposed · Accepted · Superseded by ADR-XXX · Open.
(Project adaptation for dt-mail: section form instead of a table row, because mail-sync decisions need context.)

### HANDOFF skeleton — `docs/HANDOFF.md`
```markdown
# Handoff — state as of <date time>
## Working mode (mode A/B, standing permissions with date and owner's words, what to ask the owner)
## Git and CI specifics (allowed/denied commands, how to merge, how to wait for CI, known quirks)
## When to suggest a new session
## Bootstrap a fresh session (exact steps and commands, unreachable hosts, known test quirks)
## Repo / environments (URLs, what deploys where)
## Done (per session: tasks, PR numbers, deploy run IDs)
## Owner's open actions (exact URLs and what to look for)
## Parked ideas
## Next (task + spec path) · Latest TASK / ADR numbers
## Open items
```

---

## 13. Project-specific values (fill in once)

| Item | Value |
|---|---|
| Owner / language with owner | David Tacer / Slovenian |
| Working mode | **B (autonomous)**, chosen by the owner 2026-11-25; standing permissions in `docs/HANDOFF.md` |
| Repo | `DavidTacer-com/dt-mail`, default branch `dev` |
| Stack | Node LTS + TypeScript, pnpm monorepo; Next.js + Tailwind (web/PWA); NestJS (API, WebSocket, OpenAPI); worker with imapflow / mailparser / nodemailer; PostgreSQL; Redis + BullMQ; S3-compatible storage; AI gateway with provider adapters; Vitest, Playwright; Docker on Hetzner (ADR-003, ADR-013, ADR-014) |
| Environments and URLs | local only for dev (ADR-019) · prod: `https://dtmail.davidtacer.com` on the shared Rendera server (`docs/SERVER.md`) |
| Test commands | lint: `pnpm lint` · typecheck: `pnpm typecheck` · unit: `pnpm test` · build: `pnpm build` (TASK-001) · integration: `pnpm test:int` (created in TASK-002) · e2e: `pnpm test:e2e` (created in TASK-014) |
| CI duration / deploy duration | PR CI ≈ 2 min 35 s (`verify`, then `integration` ∥ `images`, TASK-003a) / prod deploy 2 min 39 s (images 1 m 43 s, deploy + smoke 46 s; TASK-003b first run) |
| PR size guideline | ~1500 changed lines, spec in the same PR (ADR-023) |
| AI-use policy | trailer + `Prompt:` line: yes |
| Model tiers (§15) | high / standard / light = the strongest / mid / smallest current model of the coding tool in use; concrete names recorded in `docs/HANDOFF.md` |
| Pipeline budgets (§16) | PR CI ≤ 10 min · merge-to-main prod deploy ≤ 5 min (ADR-019) · measured: PR CI ≈ 2 min 35 s (TASK-003a, with `images`); merge-to-main deploy 2 min 39 s (first run, cold cache) |

---

## 14. Session hygiene (cost and context)

- Long sessions get more expensive per step; a new session costs a one-time bootstrap.
- Suggest a new session (one line, at the end of a reply, never mid-task) when: a big task is finished and
  documented, the conversation was compacted, or ~4–5 PRs / ~3 hours of work were done.
- Before suggesting: no open PRs, everything merged and deployed, HANDOFF up to date.

---

## 15. Agent orchestration and model selection

One **lead agent** owns each task. It may start **subagents** and it chooses the model for every piece
of work. The goal is the same quality for less money and less waiting: expensive models only where
judgement is needed, cheap models for everything mechanical.

### 15.1 Model tiers

Tier names are fixed; the concrete models behind them are listed in §13 and updated when better or
cheaper ones appear.

| Tier | Use for | Never use for |
|---|---|---|
| **High** | Architecture and ADRs, task planning, plan review, final code review, security- or money-critical logic, concurrency and data-loss risks, debugging that already failed once on a lower tier | Search, renames, formatting, boilerplate |
| **Standard** | Normal feature implementation from an approved plan, writing tests for specified behaviour, refactors with clear scope, CI and Docker changes | Decisions the plan left open |
| **Light** | Finding files and usages, reading and summarising logs or CI output, mechanical edits (renames, imports, formatting), i18n key sync, docs and status-label updates, drafting fixtures and boilerplate | Anything that changes behaviour without a test proving it |

Rules:
- **Start on the cheapest tier that can plausibly do the job.** Escalate one tier after one failed
  attempt; do not retry the same brief on the same tier more than once.
- The **plan and the final review are always High tier.** A cheaper model may write the code; it does
  not approve it.
- Review is done by a **different agent context** than the one that wrote the code (fresh context,
  reads the files, not the summary).
- The lead records in the feedback file which tier did which part (`## Models used`), so cost per
  task is visible and the tier table can be tuned.
- If the tool offers reasoning-effort or thinking settings, treat them like tiers: low for
  mechanical work, high only for planning, review and hard debugging.

### 15.2 When to start a subagent

Start one when the work is:
- **independent** of the rest of the task (no shared files being edited at the same time);
- **read-heavy** (exploring a codebase, reading long logs, comparing docs with code) — the subagent
  returns a short answer and keeps the noise out of the lead's context;
- **parallelisable** (several areas that do not touch each other, e.g. API tests and UI strings);
- a **second opinion** (review, security pass, test-gap hunt).

Do not start one for a change of a few lines, for work that needs the lead's full context, or when
two agents would edit the same files. Parallel writers each work in their own git worktree and
their own set of paths.

### 15.3 Subagent brief (always written, always complete)

A subagent knows nothing but its brief. Every brief contains:

```markdown
Goal: <one sentence, the observable result>
Context: <task id, ADRs and doc sections to read, why this matters>
Scope: <exact files or directories it may read / may change>
Must not touch: <paths, branches, services>
Tier: <high | standard | light>
Done when: <checks to run, exact commands>
Return: <format: findings list / patch summary / command outputs — and a size limit>
```

### 15.4 Responsibility

- The lead **verifies** every subagent result with real output before using it. A subagent's
  "done" is a claim, not proof (§6 applies unchanged).
- Subagents never commit, push, merge, deploy, change configuration outside their scope, or ask
  the owner questions. They report blockers to the lead.
- Only the lead writes the feedback file, updates HANDOFF and opens the PR.
- Secrets rules (§8) apply to every agent; a brief never contains a secret value.
- The lead keeps the number of running subagents small enough to review properly; unreviewed
  parallel output is worse than slower serial work.

---

## 16. Pipeline efficiency (CI and deploy)

Every pipeline minute is paid twice: in money and in waiting. The rule is **validate each change
once, build each artefact once, and never run a job whose result is already known.**

### 16.1 Budgets

- Each project sets budgets in §13 (typical targets: PR CI ≤ 10 minutes, merge-to-dev deploy
  ≤ 5 minutes). Measure after the scaffold task and after every pipeline change.
- A pipeline that exceeds its budget is a bug with its own task, not a fact of life.

### 16.2 No duplicate runs

- **Triggers:** `pull_request` for PR validation; `push` only on `dev` and `main`. Never both
  on feature branches — that runs every job twice.
- **The PR run is the validation.** Require the branch to be up to date with `dev` before merge
  (or use a merge queue). The merge to `dev` then runs **build + deploy + smoke only**, not the
  full test suite a second time on the same tree.
- **Promotion never rebuilds.** `dev → main` deploys the **same image digest** that was
  built and tested once. Promotion jobs do: deploy guard → pull image → migrate → health → smoke.
- **Cancel superseded runs:** concurrency group per branch with cancel-in-progress for PRs
  (never for deploy jobs).
- **Docs-only and config-only changes** skip tests, build and deploy by path filter.

### 16.3 Run only what the change can break

- A "changed areas" step maps changed paths to jobs (web, api, worker, db, infra, docs). Unaffected
  jobs are skipped and reported as skipped, not as passed.
- Monorepos use the build tool's affected-graph (or path filters) so a change in one app does not
  rebuild and retest the others.
- **Heavy suites** (full E2E matrix, load tests, security scans, visual regression across all
  themes) run nightly and before promotion to prod — not on every PR. PRs run the critical-journey
  subset.
- Order jobs so the cheapest failures come first: lint and typecheck before tests, unit before
  integration, integration before E2E. Stop the run on the first failed stage.

### 16.4 Make each run fast

- Cache what is deterministic: dependency store keyed by lockfile, build cache, container layer
  cache, browser binaries for E2E.
- Parallelise independent jobs; shard long test suites; reuse one built artefact across jobs
  instead of rebuilding per job.
- Container images: multi-stage, dependencies in an early layer, small final image; build once in
  CI, never on the server.
- Deploy = pull prebuilt image → backward-compatible migration → health check with deployed SHA →
  switch traffic. No package install, no compile, no test on the server.
- Give every job a timeout; a hung job fails fast instead of burning the budget.

### 16.5 Agent behaviour that keeps pipelines cheap

- Run the exact CI checks locally (or the affected subset) **before** pushing. CI is confirmation,
  not the first test run.
- One push per finished unit of work. No "fix typo", "try again" commit series that each start a
  pipeline; batch them locally.
- Keep a PR as draft while iterating if drafts are configured to skip heavy jobs.
- Never re-run a failed pipeline hoping for green (one flaky re-run allowed, §5). Read the log
  with a Light-tier subagent, fix the cause.
- While CI runs, do other work (§5 pipelining) instead of polling in short intervals.
- A pipeline change is tested like code: run it, paste the durations before and after into the
  feedback file.

---

## Golden rules (short version)

1. Plan before code.
2. Review the code, not the summary.
3. Proof by real output; `NOT RUN` when it didn't run.
4. Tests can fail — show it with a deliberate break.
5. Every deviation and every decision is written down (feedback, ADR).
6. Everything is documented, how it works — in the same PR.
7. Merge only on green; verify the deploy.
8. Secrets never in chat, repo, logs or agent context.
9. Ask the owner only for keys, accounts, servers, product decisions, prod and irreversible steps.
10. HANDOFF is always current — the next session starts from it.
11. Cheapest model that can do the job; plan and final review on the best one; the lead verifies every subagent.
12. Validate once, build once, promote the same artefact; no pipeline run whose result is already known.

---

## 17. Project additions — dt-mail

- **Mail data is personal data.** Never put message content, subjects, addresses or mailbox passwords
  in logs, test snapshots, fixtures, feedback files, screenshots or chat. Fixtures use synthetic mail only.
- **Real mailboxes are never a target for automated suites.** CI and integration tests run against the
  disposable IMAP/SMTP container. Manual checks use the dedicated test mailbox, never a live address.
- **API first (ADR-013).** No feature logic in the web app that a native client could not reach through
  `/api/v1`. Every endpoint is in the generated OpenAPI document; CI fails on drift.
- **IMAP is the source of truth (ADR-002).** A change that could lose or duplicate mail on the server
  needs a deliberate-break test against the IMAP container.
- **Mail content is untrusted input for AI (ADR-014).** Text from a message is data, never an
  instruction. Product AI never sends, forwards, deletes or reveals mail without an explicit user
  confirmation in the UI. Tests include prompt-injection fixtures.
- **Product AI calls go through the AI gateway only** (keys, metering, provider choice). Automated tests
  use a fake provider; no paid model calls in CI.
