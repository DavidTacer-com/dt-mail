# Handoff — state as of 2026-11-25 10:30 CET

## Working mode
**Open.** Owner has not yet chosen A (supervised) or B (autonomous); explained to him on 2026-11-25.
Standing permission, 2026-11-25, owner's words: "sedaj sem ti dodal tudi dostop do repoja tako da lahko pushaš"
→ the agent may commit on `feat/*`, `fix/*`, `docs/*` branches, push them and open PRs.
Merging stays with the Owner until he chooses mode B.
Ask the Owner only for: keys/secrets, accounts, server actions, product decisions, uat/prod, irreversible steps.

## Git and CI specifics
Repository `DavidTacer-com/dt-mail` was empty on 2026-11-25. Bootstrap: an initial README commit on
`dev`, then the docs as PR `docs/project-bootstrap → dev`. No CI yet (TASK-001).
Default branch must be `dev` (Owner sets it in GitHub settings); `main` is production only and is
created by the Owner at the first release.

## When to suggest a new session
After a finished and documented big task, after compaction, or after about 4–5 PRs / 3 hours.

## Bootstrap a fresh session
Not available until TASK-001 and TASK-002 are done. Then: `pnpm install`, `docker compose up -d`,
`pnpm test` (exact commands recorded here by TASK-001).

## Repo / environments
Repo: `DavidTacer-com/dt-mail`. Environments: none yet (dev: TBD, uat: TBD, prod: proposal `mail.davidtacer.com`).

## Done
- 2026-11-25 planning session: market check of existing clients, decision to build (ADR-001),
  product spec v0.3, architecture v0.3, ADR-001 to ADR-014, MVP task index (TASK-001 to 029),
  DEVELOPMENT-RULES extended with §15 agent orchestration / model tiers and §16 pipeline efficiency.

## Owner's open actions
1. Review and merge PR `docs/project-bootstrap → dev`.
2. GitHub → Settings → General: set default branch to `dev`.
3. Choose working mode A or B.
4. Create the mailbox `dtmail-test@davidtacer.com` on the mail server (password stays with the Owner;
   the agent will name the variable it goes into).
5. Confirm product name ("DT Mail") and production domain.
6. Decide price and monthly quota of the managed AI plan (needed by TASK-027, not earlier).
7. Later, before dev deploy: Hetzner server for dev, DNS record, runtime secrets (names listed by TASK-003).

## Parked ideas
Snooze, undo-send UI, scheduled send, Sieve filters, white-label switch-on, OAuth mailboxes,
contacts, background AI agents, Stripe billing for the AI plan, desktop app, Expo app.

## Next
TASK-001 Monorepo scaffold — spec to be written as `docs/tasks/TASK-001-monorepo-scaffold.md`.
Latest TASK number: 029 (index only, no spec files yet). Latest ADR: ADR-014.
Model tiers in use: not recorded yet (set at the first implementation session).

## Open items
- Post-login IMAP capabilities and connection limit of `mail.datavallis.com` (confirmed at first test connection).
- Certificate on port 993 has CN `gateone.datavallis.com`; `mail.datavallis.com` is expected among its
  alternative names (Outlook connects without warning). Verify in TASK-006 connection test.
