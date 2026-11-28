# TASK-032 — Beta E2E against the real local stack
Depends on: TASK-012-2 (local recipe), TASK-013-1/-2 (flag actions, moves), TASK-015b (undo by token), TASK-018b (send + undo), TASK-019 (send pipeline)
Read first: docs/technical/local-environment.md §Web against the local api; docs/technical/web.md §Tests

## Goal
One command proves the beta end to end in a real browser: the built api, worker and web against Postgres, Dovecot and
Mailpit — not the mocked API of `apps/web/e2e`.

## Scope
- `pnpm test:e2e:stack` (`infra/local/stack-e2e.sh`): fresh services, fixture mail, migrations, server profile, build,
  then `apps/web/playwright.stack.config.ts` (api, worker, standalone web, one-origin proxy `e2e-stack/proxy.mjs`).
- Flows: sign in as alice@dt-mail.test → seeded threads; a live HTML message (second IMAP client) sandboxed with remote
  images blocked; star / mark unread and archive + undo visible on the IMAP server through a second client; reply →
  Mailpit (threaded) +
  Sent copy; a send undone in the window never reaches Mailpit.
- CI or not: decided by time and stability (see local-environment.md §Stack E2E).

## Not in scope
Other moves (trash, spam, move to a folder): the archive flow covers the same write-back path.

## Must not touch
`apps/api`, `apps/worker`, `packages/db` code; `docs/HANDOFF.md`, `docs/tasks/README.md`; prod, real mail servers.

## Allowed dependencies
None new (`@dt-mail/test-mail` is a workspace package).

## Acceptance criteria
`pnpm test:e2e:stack` green twice in a row locally; deliberate breaks fail it; docs updated.
