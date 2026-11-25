# TASK-002 feedback
Status: DONE locally · CI result recorded in HANDOFF after the PR run

## Models used (part — tier — subagent yes/no)
- Spec, implementation, deliberate breaks, docs — high — no subagent.
- Separate review context — NOT RUN (see below).

## Pipeline (CI duration, deploy duration, runs triggered)
- New job `integration` after `verify`. Durations recorded in HANDOFF after the PR run. No deploy.

## What I implemented
`docker-compose.yml` with Postgres 17, Redis 7, Dovecot 2.4.2 and Mailpit 1.34.0 (ports on 127.0.0.1, healthchecks);
Dovecot override `infra/local/dovecot/dt-mail.conf` (IPv4 listen, special-use folders, cleartext on the local port,
submission relay to Mailpit); package `@dt-mail/test-mail` with a deterministic synthetic fixture generator, an
idempotent IMAP APPEND seed, a folder listing CLI and 7 integration tests; root scripts `env:*` and `test:int`;
CI job `integration`; docs.

## Files changed (path — why)
- `docker-compose.yml`, `infra/local/dovecot/dt-mail.conf` — local and CI services.
- `packages/test-mail/**` — fixtures, seed, list, IMAP helper, integration tests.
- `package.json` (scripts), `vitest.config.ts` (excludes `*.int.test.ts`), `vitest.int.config.ts` (new), `pnpm-lock.yaml`.
- `.github/workflows/ci.yml` — `integration` job.
- `.env.example` — two local test variables.
- `docs/technical/local-environment.md` (new), `docs/technical/README.md`, `docs/technical/monorepo.md`,
  `docs/CHEATSHEET.md`, `docs/HANDOFF.md`, `docs/tasks/README.md`.

## Deviations from the task (and why)
1. Dovecot healthcheck uses `doveadm service status imap-login` instead of reading the IMAP greeting: the image has
   no shell tools (`sh` exists, `cat`/`nc` do not).
2. `listen = *` added to the Dovecot config: without IPv6 in the container Dovecot exits with
   `listen(::, 31024) failed: Address family not supported by protocol` (seen in this sandbox).
3. Mailpit SMTP port is not published to the host (only 8025); Dovecot reaches it on the compose network. Matches the spec.
4. Spec said "UIDs re-assigned only once"; the test instead asserts that contents equal the fixtures after a second
   seed and that UIDs are unique. UIDs grow after each seed (delete + append), as on a real server.
5. Root CLI scripts are `env:list` → package script `list-folder`: `pnpm list` is a built-in pnpm command.
6. Versions: imapflow 2.12.2 and nodemailer 10.6.1 (latest majors); `@types/nodemailer` 8.0.2 used for types because
   nodemailer 10 ships none. Only `createTransport`/`sendMail` are used, which the types cover.
7. Deliberate break 3: with the IMAP service stopped, Vitest reports the first failing hook and marks the other tests
   of that file as skipped; the run still fails (exit 1) and names the cause. No test is skipped by our code.

## New dependencies (package@version — why)
`imapflow@2.12.2`, `nodemailer@10.6.1` (fixed stack, ADR-003), dev `@types/nodemailer@8.0.2`.
Docker images: `postgres:17-alpine`, `redis:7-alpine`, `dovecot/dovecot:2.4.2`, `axllent/mailpit:v1.34.0` (ADR-016).

## How to verify (command — expected result)
- `pnpm env:up` — four containers healthy.
- `pnpm env:seed` — `seeded alice@dt-mail.test: 8 messages`, same for bob.
- `pnpm env:list -- alice@dt-mail.test` — 6 INBOX messages (below).
- `pnpm test:int` — 7 tests pass.

## Test results (real outputs, counts)
```
seeded alice@dt-mail.test: 8 messages
seeded bob@dt-mail.test: 8 messages
```
```
alice@dt-mail.test INBOX: 6 messages
1	$HasNoAttachment \Recent \Seen	Welcome to the test mailbox
2	$HasAttachment \Flagged \Recent \Seen	Weekly notes
3	$HasAttachment \Recent	Order list
4	$HasNoAttachment \Recent \Seen	Room booking for Thursday
5	$HasNoAttachment \Recent	Re: Room booking for Thursday
6	$HasNoAttachment \Recent	Čestitke ob šestici
bob@dt-mail.test Sent: 1 messages
1	$HasNoAttachment \Seen	Re: Room booking for Thursday
```
IMAP probe after login (raw, local server):
```
a1 OK [CAPABILITY IMAP4rev1 SASL-IR LOGIN-REFERRALS ID ENABLE IDLE SORT SORT=DISPLAY THREAD=REFERENCES THREAD=REFS THREAD=ORDEREDSUBJECT MULTIAPPEND URL-PARTIAL CATENATE UNSELECT CHILDREN NAMESPACE UIDPLUS LIST-EXTENDED I18NLEVEL=1 CONDSTORE QRESYNC ESEARCH ESORT SEARCHRES WITHIN CONTEXT=SEARCH LIST-STATUS BINARY MOVE REPLACE SNIPPET=FUZZY PREVIEW=FUZZY PREVIEW SPECIAL-USE STATUS=SIZE SAVEDATE COMPRESS=DEFLATE INPROGRESS NOTIFY LITERAL+ UTF8=ACCEPT FILTER=SIEVE] Logged in
* LIST (\Drafts) "/" Drafts
* LIST (\Sent) "/" Sent
* LIST (\Trash) "/" Trash
* LIST (\Junk) "/" Junk
* LIST (\Archive) "/" Archive
* LIST () "/" INBOX
```
`pnpm test:int`:
```
 Test Files  1 passed (1)
      Tests  7 passed (7)
   Duration  2.05s (tests 94%, import 5%, transform 2%)
```
`pnpm lint` exit 0, `pnpm typecheck` exit 0, `pnpm test` 14 passed, `pnpm build` exit 0.

## Deliberate breaks (what was broken → failing output → restored → passing output)
1. `imap_capability { QRESYNC = no }` added to the Dovecot config, `imap` restarted →
   `FAIL … advertises every capability the sync engine relies on`,
   `AssertionError: missing capability QRESYNC: expected [ 'IMAP4rev1', 'SASL-IR', …(40) ] to include 'QRESYNC'`,
   `Tests 1 failed | 6 passed (7)`, exit 1 → restored, restarted → `Tests 7 passed (7)`, exit 0.
2. Seed changed to create missing folders but not empty them →
   `FAIL … holds exactly the fixture messages after a seed` `AssertionError: INBOX: expected [ …(12) ] to deeply equal [ …(6) ]`
   and `FAIL … gives the same contents when seeded twice` `expected [ …(18) ] to deeply equal [ …(6) ]`,
   `Tests 2 failed | 5 passed (7)`, exit 1 → restored, reseeded → `Tests 7 passed (7)`, exit 0.
3. `docker compose stop imap` →
   `Error: Cannot connect to the test IMAP server at 127.0.0.1:1143 as alice@dt-mail.test: connect ECONNREFUSED 127.0.0.1:1143. Run \`pnpm env:up\` first.`,
   `Tests 1 failed | 6 skipped (7)`, exit 1 (see deviation 7) → started → `Tests 7 passed (7)`, exit 0.

## NOT RUN (item — reason)
- CI `integration` job — runs on the PR; result in HANDOFF.
- Review in a separate agent context — not started (cost; test infrastructure without product logic). Owner or next
  session can review the PR.

## Docs updated
`docs/technical/local-environment.md` (new), `docs/technical/README.md`, `docs/technical/monorepo.md`,
`docs/CHEATSHEET.md`, `docs/HANDOFF.md`, `docs/tasks/README.md`, `.env.example`.

## Open questions / risks
- Docker Hub rate limits (429) were hit once in this sandbox while pulling; GitHub runners usually have a higher
  limit. If CI hits it, the fix is a registry mirror or login (Owner action: Docker Hub token as CI secret).
- Production server differences are unknown until TASK-006 (recorded in `local-environment.md`).

## Suggested commit message
`feat: local environment with Postgres, Redis, Dovecot and Mailpit, fixture mail and integration tests (TASK-002)`
