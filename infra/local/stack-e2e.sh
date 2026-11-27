#!/bin/sh
# Beta E2E against the real local stack (TASK-032, docs/technical/local-environment.md §Stack E2E).
# Needs Docker. Starts the services from empty volumes (the local database and test mailboxes are wiped: a reseed gives
# the fixture mail new UIDs, and a cache left from an earlier run would let the browser act on messages the sync is
# still replacing), loads the fixture mail, migrates, adds the dt-mail.test server profile, builds, then runs
# apps/web/playwright.stack.config.ts (api, worker, web and a one-origin proxy are started by Playwright).
# Ports 3001, 3100 and 3200 must be free. Local test values only; never against prod.
set -eu
cd "$(dirname "$0")/../.."
pnpm env:reset
pnpm env:up
pnpm env:seed
pnpm db:migrate
pnpm env:profile
[ "${STACK_SKIP_BUILD:-}" = 1 ] || pnpm build
pnpm --filter @dt-mail/web test:e2e:stack "$@"
