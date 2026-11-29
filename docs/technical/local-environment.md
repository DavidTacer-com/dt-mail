# Local environment

Status: **Built** (TASK-002). Used locally and by the CI `integration` job. Decisions: ADR-016.

## Services (`docker-compose.yml`)

All host ports are bound to `127.0.0.1`.

| Service | Image | Host port | Purpose |
|---|---|---|---|
| `postgres` | `postgres:17-alpine` | 5432 | Database `dtmail`, user `dtmail` (used from TASK-004) |
| `redis` | `redis:7-alpine` | 6379 | Queues, pub/sub (used from the sync tasks) |
| `imap` | `dovecot/dovecot:2.4.2` | 1143 IMAP (plain, STARTTLS offered), 1993 IMAPS, 1587 submission | Disposable IMAP server with fixture mail |
| `mailpit` | `axllent/mailpit:v1.34.0` | 8025 (UI + API) | Captures every message sent through submission |

No S3 stand-in yet (ADR-016).

## Credentials model

- Every Dovecot user exists implicitly (image's static passdb) and shares one password: `DT_TEST_MAIL_PASSWORD`,
  default `dtmail-local`. Postgres uses `DT_LOCAL_PG_PASSWORD`, default `dtmail-local`.
- These are **local disposable test values**, not secrets. Real mailbox passwords never go into this setup.
- The IMAP plain port allows cleartext login (`auth_allow_cleartext = yes`); the certificate is the image's
  self-signed snakeoil one. Both are local-only shortcuts.

## Dovecot configuration (`infra/local/dovecot/dt-mail.conf`)

- `listen = *` (IPv4 only; some sandboxes have no IPv6 inside containers and Dovecot then refuses to start).
- Special-use folders auto-created and subscribed: Drafts, Sent, Trash, Junk, Archive.
  Users of the domain `nodrafts.dt-mail.test` get no Drafts folder (userdb field in `infra/local/dovecot/dt-mail.conf`,
  TASK-012c): a mailbox without Drafts, as on servers that create role folders only on demand. A CREATE of `Drafts` there
  still gets `\Drafts` from the config. Users of `inboxonly.dt-mail.test` get none of the five, only INBOX (a freshly
  created mailbox, ADR-044); a CREATE of `Trash`, `Junk` or `Archive` gets its attribute from the config, other names
  (`Deleted Items`) none. `dev-profile.sql` matches that domain to the local Dovecot too. A name of over 255 characters
  is refused (`NO [CANNOT]`): the integration tests use it for a real refused CREATE.
- Submission relays to `mailpit:1025`; nothing can reach a real recipient.
- Capabilities seen at login (2026-11-25): `IDLE CONDSTORE QRESYNC MOVE UIDPLUS SPECIAL-USE LIST-STATUS ESEARCH`
  plus `SORT THREAD=REFERENCES BINARY NOTIFY UTF8=ACCEPT COMPRESS=DEFLATE` and others. The integration test asserts
  the first eight.

## Fixture mail (`packages/test-mail`)

- Users `alice@dt-mail.test` and `bob@dt-mail.test`. Synthetic content only (DEVELOPMENT-RULES §17).
- `buildFixtureMailbox(user)` returns 8 messages with fixed Message-IDs and dates:
  INBOX 6 (plain, HTML with inline image, CSV attachment, thread messages 1 and 3, UTF-8 subject
  "Čestitke ob šestici"), Sent 1 (thread message 2), `Projects/Alpha` 1. Flags: one flagged, three unread.
- `pnpm env:seed` empties INBOX, Sent and `Projects/Alpha` for both users and APPENDs the fixtures. Idempotent:
  contents are the same after every run; UIDs grow (as on a real server after delete + append).
- `bulkImportInbox(user, messages)` loads thousands of synthetic messages into a user's INBOX in about a second: it
  writes a maildir and runs `doveadm import` inside the `imap` container (`docker compose cp` + `exec`), because IMAP
  APPEND costs ~3 ms per message. Needs the docker CLI (local and CI). Used by the 10k envelope sync test (TASK-009). The copied maildirs stay in the
  container's `/tmp` (the image has no `rm`); `pnpm env:reset` clears them with the container.
- Adding a fixture: add an entry in `fixtures.ts`, keep it synthetic, update the counts above and the integration test.

## Commands

| Command | Does |
|---|---|
| `pnpm env:up` | Start all services and wait until healthy |
| `pnpm env:seed` | Load fixture mail |
| `pnpm env:list -- <user> [folder]` | Print count, UID, flags and subject of a folder |
| `pnpm test:int` | Integration tests (`**/*.int.test.ts`, `vitest.int.config.ts`) |
| `pnpm env:profile` | Server profile for `dt-mail.test` → the local Dovecot (`infra/local/dev-profile.sql`, idempotent) |
| `pnpm env:down` / `pnpm env:reset` | Stop / stop and delete volumes |

`pnpm test` excludes `*.int.test.ts`. Missing services make `pnpm test:int` fail with
"Cannot connect to the test IMAP server … Run `pnpm env:up` first."

Overrides for tests (rarely needed): `DT_TEST_MAIL_HOST`, `DT_TEST_IMAP_PORT`, `DT_TEST_SUBMISSION_PORT`,
`DT_TEST_MAILPIT_URL`.

## Web against the local api (TASK-012-2)
The whole stack on one machine: sign in as a fixture user, the worker syncs the local Dovecot, the web app shows it.
Nothing here needs TLS: the profile uses plain IMAP on 1143, which the api and worker accept only outside
`NODE_ENV=production`.
```
pnpm env:up && pnpm env:seed        # services + fixture mail (alice@dt-mail.test, bob@dt-mail.test)
pnpm db:migrate && pnpm env:profile # schema + server profile for dt-mail.test
pnpm build                          # the api and worker run from dist (api.md: never tsx)

# shell 1 — api on :3001
export PGHOST=127.0.0.1 PGUSER=dtmail PGDATABASE=dtmail PGPASSWORD=${DT_LOCAL_PG_PASSWORD:-dtmail-local}
export DT_VAULT_KEYS_FILE=$PWD/infra/local/vault/vault-keys
(cd apps/api && node dist/main.js)

# shell 2 — worker (sync runner + mail job runner), same exports
(cd apps/worker && node dist/main.js)

# shell 3 — web on :3000, /api/v1 forwarded to the api
DT_API_ORIGIN=http://localhost:3001 pnpm --filter @dt-mail/web dev
```
Open `http://localhost:3000` and sign in as `alice@dt-mail.test` with the test password (`DT_TEST_MAIL_PASSWORD`,
default `dtmail-local`). The first sign-in creates the user and mailbox; the worker takes the mailbox within ~5 s (lease
tick), syncs folders, envelopes and bodies, and keeps INBOX in IDLE. A change from a second client (`pnpm env:list`,
Thunderbird on `localhost:1143`, or a script) shows up within about a second. Measured in this recipe: sign-in →
`GET /api/v1/threads` lists alice's 5 inbox threads; an APPEND by a second IMAP client is in the list **700 ms** later.
Without a browser: `curl -c jar -H 'Content-Type: application/json' -d '{"email":"alice@dt-mail.test","password":"dtmail-local"}'
http://localhost:3001/api/v1/auth/sign-in`, then `curl -b jar http://localhost:3001/api/v1/threads` (curl sends the
`__Host-` cookie to `localhost` over http). Stop the worker with Ctrl-C (leases are released); a killed worker's
mailboxes are taken over by the next worker after 60 s.

## Stack E2E (TASK-032)
`STACK_E2E_RESET=1 pnpm test:e2e:stack` runs the beta flows in a real browser against the whole local stack
(`infra/local/stack-e2e.sh`). It starts from **empty volumes: the local dt-mail database and test mailboxes are wiped**
(`pnpm env:reset`; a reseed gives the fixture mail new UIDs, and a cache left from an earlier run would let the browser
act on messages the sync is still replacing). Without `STACK_E2E_RESET=1` it asks (y/N) on a terminal and refuses
otherwise; it refuses a remote Docker engine (`DOCKER_HOST` or a docker context) and unsets `PG*` and `DT_TEST_*`, so it
only ever touches this repository's local compose services. Then `env:up`, `env:seed`, `db:migrate`, `env:profile`,
`pnpm build` (skip with `STACK_SKIP_BUILD=1` when every `dist` is current: the spec loads `@dt-mail/test-mail` and the
servers from `dist`), and `apps/web/playwright.stack.config.ts`: Playwright starts the built api (:3001), the worker
(health :3002), the standalone web server (:3100) and `apps/web/e2e-stack/proxy.mjs` (:3200), which gives them one
origin like Caddy in prod (`/api/*` → api, Host kept). The browser uses `http://localhost:3200`: the api picks the
tenant by host, and Chromium keeps the `Secure` `__Host-dt_session` cookie on `http://localhost`. Ports 3001, 3002,
3100, 3200 must be free (stop a dev api or worker first). Extra arguments go to Playwright (`… test:e2e:stack -g reply`).
Flows (`apps/web/e2e-stack/beta.spec.ts`, Chromium desktop, one worker; a test fails on any page or console error, an
api answer ≥ 500 or a request to the remote image host): sign in as alice, the seeded threads listed; an HTML message
appended by a second IMAP client is synced (listed after a reload: no live push before TASK-017), opens sandboxed with
remote images blocked and its script inert; star and mark unread reach Dovecot (read back by a second client) and are
put back; archive moves the message to Archive on Dovecot and undo by the server's token moves it back; a reply is sent, Mailpit receives it with `In-Reply-To`, the Sent copy appears; a send undone in the window
never reaches Mailpit, and the reopened draft sent again does; last (it changes alice's account), alice adds bob's
mailbox through "Dodaj nabiralnik" (TASK-033-2), All inboxes lists a message only bob has with bob's mailbox cue next
to alice's threads, and a reply from it is sent from bob (Mailpit `From`, bob's Sent, not alice's).
Measured 2026-11-28 in a cloud session: 7 tests in about 84 s (1.4 min), the stack set-up and build on top.
Not in CI: it needs the full build and every service for a minute of browser time on top of the `e2e` job and depends
on the worker's timing (IDLE, lease, job ticks); run it before each release and after changes to sync, send or sign-in.

## Known differences from `mail.datavallis.com`

- Not yet compared: the production server's post-login capabilities and connection limit are an open item in
  HANDOFF (checked at the first test connection, TASK-006). Record differences here when known.
- Production requires TLS on 993; locally the plain port is used.
