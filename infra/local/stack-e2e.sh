#!/bin/sh
# Beta E2E against the real local stack (TASK-032, docs/technical/local-environment.md §Stack E2E).
# Needs Docker. Starts the services from EMPTY volumes: the local database and test mailboxes of this repository's
# compose project are wiped (a reseed gives the fixture mail new UIDs, and a cache left from an earlier run would let the
# browser act on messages the sync is still replacing). Then fixture mail, migrations, the dt-mail.test server profile,
# the build, and apps/web/playwright.stack.config.ts (api, worker, web and a one-origin proxy are started by Playwright).
# Ports 3001, 3002, 3100 and 3200 must be free; stop a dev api/worker first. Local test values only; never against prod.
set -eu
cd "$(dirname "$0")/../.."

# Only the local Docker engine, only the local test services.
if [ -n "${DOCKER_HOST:-}" ] || [ "$(docker context show 2>/dev/null || echo default)" != "default" ]; then
  echo "stack-e2e: refusing to run against a non-local Docker engine (DOCKER_HOST or a docker context is set)" >&2
  exit 2
fi
unset PGHOST PGPORT PGUSER PGDATABASE PGPASSWORD DT_TEST_MAIL_HOST DT_TEST_IMAP_PORT DT_TEST_SUBMISSION_PORT DT_TEST_MAILPIT_URL

if [ "${STACK_E2E_RESET:-}" != 1 ]; then
  if [ -t 0 ]; then
    printf 'This wipes the local dt-mail database and test mailboxes (docker compose down -v). Continue? [y/N] '
    read -r answer
    [ "$answer" = y ] || [ "$answer" = Y ] || { echo "stack-e2e: cancelled"; exit 1; }
  else
    echo "stack-e2e: set STACK_E2E_RESET=1 to allow wiping the local dt-mail volumes" >&2
    exit 2
  fi
fi

pnpm env:reset
pnpm env:up
pnpm env:seed
pnpm db:migrate
pnpm env:profile
[ "${STACK_SKIP_BUILD:-}" = 1 ] || pnpm build
pnpm --filter @dt-mail/web test:e2e:stack "$@"
