# 00 — Manifest (rules for agents)

Read this, `HANDOFF.md` and `03-DECISIONS.md` before any task. Full rules: `DEVELOPMENT-RULES.md`.
ADRs override everything else; newest wins.

## Product in one paragraph
DT Mail is a Gmail-class mail client for existing IMAP/SMTP mailboxes (first server:
`mail.datavallis.com`). It is a client only, never a mail server. Web/PWA first; desktop
(macOS) and mobile (Expo) follow on the same API.

## Roles
Owner: David Tacer (product decisions, secrets, accounts, servers, prod, irreversible steps).
CTO: AI (specs, ADRs, task files, plan and code review). Implementer: AI coding agent, one task at a time.
Working mode: **B (autonomous)**, details and standing permissions in `HANDOFF.md`.

## Never
- Never read, print, request or store a secret value. Name the variable, say where the Owner sets it.
- Never put mail content, subjects, addresses or mailbox passwords in logs, fixtures, feedback or chat.
- Never run automated tests against a real mailbox. Use the IMAP/SMTP container.
- Never touch prod, servers, DNS or the mail server.
- Never add a dependency outside the fixed stack without Owner approval.
- Never put feature logic in the web app that is not reachable through `/api/v1` (ADR-013).
- Never call a model provider from product code except through the AI gateway; never use a paid model in tests (ADR-014).
- Never let product AI act on mail content as instructions, or send/delete/move mail without user confirmation.
- Never push to an existing or merged PR branch. New work = new branch from `origin/dev` = new PR.
- Never weaken a test to get green; never claim a result without real output from this session.

## Stack (fixed, ADR-003 and ADR-013)
pnpm monorepo, TypeScript. `apps/web` Next.js + Tailwind · `apps/api` NestJS (REST, WebSocket,
OpenAPI) · `apps/worker` Node + imapflow, mailparser, nodemailer, BullMQ · PostgreSQL · Redis ·
S3-compatible storage · AI gateway with provider adapters · Vitest, Playwright · Docker, Nginx, Hetzner.

## Git
`feat/TASK-XXX-name`, `fix/*`, `docs/*` from `origin/dev`; flow `feat → dev → main` (no uat, ADR-015); only the
Owner promotes. One task = one branch = one PR, up to ~1500 changed lines with its spec in the same PR (ADR-023). Conventional Commits with
`Co-Authored-By` trailer and `Prompt:` line. Merge only on green. Every PR is a new branch; branches
are deleted after merge to `dev`.

## Agents and pipelines
Lead agent delegates to subagents and picks the cheapest model tier that can do the job; plan and final
review on the High tier (`DEVELOPMENT-RULES.md` §15). Validate once, build once, promote the same image;
no duplicate CI runs (§16).

## Quality bar
Lint, typecheck, tests, build pass. Proof by real output. Authorization test for every user-owned
resource. i18n (sl, en), design tokens, accessibility in all UI. Docs updated in the same PR.
