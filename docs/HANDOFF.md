# Handoff — state as of 2026-12-30

## Current state (2026-12-30)
- **Prod:** `main` at `ff20cc0` (release PR #274), deployed 2026-12-30 (*Deploy prod* green). Migrations up to
  **0056**, ADRs up to **ADR-091**. Next free: migration **0057**, **ADR-092**, task **TASK-084**.
- **Release #274 (2026-12-30):** TASK-083 automatic reply while away (#272 engine, API and MCP, ADR-091; #273 web).
  Settings → Samodejni odgovor: on/off, optional first/last day, subject and text, per-mailbox choice and text; a bar
  above the list while on. One reply per sender per mailbox per 4 days and per period, RFC 3834 skips, 200/day cap,
  SMTP only, not filed in Sent. `GET/PUT /auto-reply`; MCP `get_auto_reply` / `set_auto_reply` under the new default
  scope `settings.auto_reply` (connected apps must reconnect to get it). Migration 0056 (four new tables, additive).
  Owner merged the release. Release CI green on the first run. Rollback: redeploy `b75ddfc`.
- **Release #270 (2026-12-30):** TASK-082 star a single message in an expanded conversation (#269): a star on each
  sub-row (existing `POST /messages/actions`); the conversation stays starred while any of its messages is; `s` on a
  focused sub-row. Web only, no migration. Owner merged the release. Release CI green on the first run. Rollback:
  redeploy `cfdc767`.
- **Release #267 (2026-12-28):** TASK-081 forwarded messages in the thread text (#266): MCP `get_thread`, the assistant's
  `get_thread` and the AI summary / draft reply keep a forwarded message (From/Date/Subject and text) instead of only the
  forwarder's signature (Owner report: "Claude ne zna prebrat posredovanih sporočil"). No migration. Owner merged the
  release. e2e shard 1/3 hit the 12-min job limit again (all its tests had passed) and passed on re-run: worth splitting
  the e2e shards or raising the limit. Rollback: redeploy `ab67620`.
- **Release #264 (2026-12-25):** TASK-080 search in the open folder (#263, ADR-090): a search covers the open view
  (Sent, a user folder, Archive, Trash, Inbox …); "Išči v vseh mapah" widens it to every folder; `GET /search` takes
  optional `view`/`folderId`/`unread`. No migration. Owner approved the release ("združi"). Rollback: redeploy `82606fc`.
- **Release #261 (2026-12-23):** TASK-079 calmer mail list (#259): sender 16 px semibold, subject 14.5 px, preview
  13.5 px muted, Outlook-like date sections (Danes … Starejše, `dateGroup` in `@dt-mail/core`; header
  `li[role=presentation][data-date-group]`, rows stay ≤ 81 px). TASK-078 remove the forwarded message and a reply's quote
  in the composer (#260, ADR-089). No migration. Owner approved the release ("Ok super je"). A slow e2e shard hit the
  12-min job limit once on the release run and passed on re-run.
- **Release #258 (2026-12-23):** TASK-077b "Drug ponudnik" removed from the provider select (#257, Owner); DataVallis
  (default) and Domenca.com remain, an address with no known server added with DataVallis still opens the server step.
- **Release #255 (2026-12-23):** TASK-077 choose the mail provider when adding a mailbox (#254): "Ponudnik e-pošte"
  (last on the form) with DataVallis (default), Domenca.com (`mail.<domain>`, IMAP 993 / SMTP 465 SSL, sent at once) and
  another provider (server step); hosted address + `manual` → 400 `email`/`known_server`. No migration. Owner asked to
  merge and deploy ("mergaj vse pa daj na prod tudi"). Not tried with a live Domenca mailbox (TLS name unverified).
- **Release #249 (2026-12-21):** TASK-076 reminders bar polish (#248): right/down chevron, tinted bar, grouped
  reminder rows with a left accent and a gap before the list, focus ring only for keyboard. No migration.
- **Release #246 (2026-12-21):** TASK-074 reply reminders in one collapsed bar "Čaka na odgovor (N)" (#244, ADR-088):
  ten reminders had buried new mail and the Owner thought sync had stopped. TASK-075 clock icon + tooltip for a
  conversation back from snooze, `wokeAt` on thread summary/detail (#245).
- **Release #242 (2026-12-20):** up to 30 mailboxes per user (#241).
- **Release #239 (2026-12-20):** TASK-072 drag conversations onto sidebar folders (#237); TASK-073 own key for OpenAI or an
  OpenAI-compatible endpoint (#238, 0055, ADR-087; defaults gpt-5.6-luna / gpt-5.6-terra, checked against OpenAI docs, not
  with a live key). Upgrade test 0054→0055, rollback, forward passed.
- **Release #235 (2026-12-17):** TASK-070 report spam from the reader toolbar and the `!` key (#233); TASK-071 check for
  new mail now: sidebar refresh button and list "Osveži" → `POST /mailboxes/sync-now` → NOTIFY `dt_sync_now` (#234,
  ADR-086).
- **Released 2026-12-15 … 2026-12-16 (all Live):** release #225: TASK-066 send split button, X and outside-click close
  on the snooze and schedule pickers (#224); TASK-067 folder management (#226, #227; 0054, ADR-084). Release #229:
  TASK-068 collapsed quoted history, Gmail quote structure (#228, ADR-085; BODY_VERSION 2 re-fetches old bodies at
  25/min per mailbox). Release #231: TASK-069 collapsible »Moje mape« and INBOX-prefixed Drafts/Trash/Junk detected as
  role folders (#230). Finding: on servers without SPECIAL-USE dt-mail used to create duplicate root Drafts/Trash/Junk;
  existing duplicates stay, nothing is moved automatically (Owner may clean up by hand).
- **Released 2026-12-02 … 2026-12-13 (all Live):** TASK-041/041b signatures, TASK-042 MCP server (+ ChatGPT
  private_key_jwt #181, one grant per app #174), TASK-043, TASK-044, TASK-045…047, TASK-048 Gmail-like push, TASK-049/049b
  toolbar, TASK-040b/c CI skip for tested trees, TASK-050, TASK-051 threads in the list, TASK-052 holiday greeting (0045),
  TASK-053 attachment preview, TASK-054/055 drafts badge and count, TASK-056 other clients' Sent (0046, ADR-075), TASK-057
  header addresses, TASK-042c MCP send behind opt-in (0047, ADR-076), TASK-058 no implicit mark-read (#207, ADR-077), and
  release #220: TASK-059 snooze (0048, ADR-078), TASK-060 rules + block sender (0049, ADR-079), TASK-061 one-click
  unsubscribe (0050, ADR-080), TASK-062 swipe left on the phone, TASK-063 meeting invitations (0051, ADR-081), TASK-064
  reply reminder (0052, ADR-082), TASK-065 scheduled send (0053, ADR-083). Product decisions the streams took without the
  Owner are in each `docs/tasks/TASK-0xx.feedback.md`.
- **Open after #220:** swipe confirmed by the Owner on the iPhone (2026-12-20); in the phone drawer the
  action of a refused mailbox is now reached by scrolling (two new navigation rows); TASK-024 stays last (needs server work by the Owner).

## State on 2026-12-01 (history)
- **Prod:** `main` at `530ea7a` (release PR #154), deployed 2026-12-01 at `https://dtmail.davidtacer.com`.
  Migrations up to **0038**, ADRs up to **ADR-065**. `dev` has nothing that is not in `main`.
- **How a release works:** the agent opens the PR `dev → main` (release checks + rollback in the body); the Owner merges
  it; *Deploy prod* then reuses the images CI built for the identical tree (ADR-056, `find-prebuilt.sh` /
  `reuse-images.sh`; it builds only when no validated build exists). The single required PR check is `ci-ok`.
  Docs-only PRs run no CI.
- **Releases since #124:** #130 (9691e7c→f2288fa: TASK-040 CI rework, range select TASK-015c, row star TASK-034c, tooltips
  TASK-034d, docked reply TASK-018e) · #137 (e25bcfa: PWA + Web Push TASK-022-1…5, reply/reply all/forward from any message
  TASK-016g; migration 0035, ADR-057/058) · #139 (5414c96: TASK-022b notification click) · #146 (c4f2445: AI gateway TASK-026-1/2,
  AI privacy copy ADR-060, AI settings + usage UI TASK-027; migration 0036, ADR-059) · #154 (530ea7a: AI summary and composer
  assist TASK-028-1/2 ADR-061, settings layout TASK-027b, assistant with tools TASK-029-1/2 ADR-062, drafts never move a
  thread TASK-018f / no draft on open TASK-018g / Delete in Drafts discards only TASK-018h (0037, ADR-063/064), stored
  summaries TASK-028b (0038, ADR-065)).
- Earlier since #125 (already in HANDOFF below or in the task index): TASK-036 switch primary (#118), TASK-037 sender name,
  TASK-038 small fixes, TASK-039 recipient suggestions.

### Owner steps still open
1. **Managed AI plan:** price and monthly quota (placeholder 2,000,000 tokens/user/month, `DT_AI_MANAGED_MONTHLY_TOKENS`), the
   platform key file `/opt/dt-mail/secrets/anthropic-api-key` (block in `docs/technical/ai.md` §Owner step), then the release
   that sets `DT_AI_ANTHROPIC_KEY_FILE`; a platform admin enables a user by SQL (same file). Not needed for BYOK.
2. **Privacy page:** a `/privacy` page or set `NEXT_PUBLIC_DT_PRIVACY_URL` (AI copy links to it, ADR-060).
3. **Legal text (Owner's, outside the app):** name Anthropic as a sub-processor in the privacy policy / DPA.
4. **Live AI check:** run `pnpm test:live:ai` once with a real key in the shell (never CI, never in the repo).
5. Public-repo settings from TASK-040 feedback: fork-PR approval, read-only workflow token, SHA-pinned actions required,
   secrets only in environment `prod`, branch protection with `ci-ok`, run "Cache warm" once.
6. Done: VAPID key is installed on the server (`docs/technical/push.md`); Web Push works on the Owner's iPhone.

### Open follow-ups
- TASK-041 Signatures, TASK-042 MCP server, TASK-043 Small fixes batch 2 (undo toast overlaps the phone assistant sheet;
  composer too small with the AI panel open), TASK-044 Orphan upload cleanup: planned, see the task index.
- TASK-024 (restore and rollback drills, alerts) stays last by the Owner's priority.
- The signature does not follow a changed From (TASK-037 feedback; folded into TASK-041).
- Idempotency in-progress lease shorter / released on shutdown (TASK-018c); contacts cannot be removed by the user; drop
  redundant index `mailboxes_tenant_primary_address` in a later contract migration; OpenAI-compatible AI adapter not built
  (ADR-059); snippet builder keeps the attribution line of a sent reply with no own text (TASK-018f feedback); old tabs
  loaded before #154 still send `trash` from Drafts until reloaded (TASK-018h).
- (2026-12-01) Next free was migration 0039, ADR-066; see the top for the current numbers.

## Working mode
**Mode B — autonomous.** Chosen by the Owner on 2026-11-25, his words: "izbiram B (avtonomno)".
Standing permissions:
- commit on `feat/*`, `fix/*`, `docs/*` branches, push, open PRs to `dev`;
- merge to `dev` when every CI check is green (docs-only PRs have no checks), then delete the branch
  (no dev deploy exists, ADR-019; prod and the merge to `main` stay with the Owner).
Never: `main`/prod, servers, DNS, the mail server, secrets.
Ask the Owner only for: keys/secrets, accounts, server actions, product decisions, prod, irreversible steps.

## Parallel streams (ADR-023, Owner 2026-11-27)
Three cloud sessions build the beta (sign-in, sync, thread list, reading, compose, send): **A** API and accounts
(004b-2 → 005 → 006 → 007 → 019), **B** sync engine (008 → 013), **C** web (014 → 016 → 018). This coordinating
session reviews and merges their PRs, keeps this file and `docs/tasks/README.md`, and opens release PRs `dev → main`
(the Owner merges them). Streams: spec in the feature PR, PRs up to ~1500 lines, migration/ADR numbers taken right
before merge, no edits to HANDOFF or the task index.

## Git and CI specifics
- Default branch `dev` (set by the Owner 2026-11-25). `main` = production, created by the Owner at the first release.
- Releases: the agent opens the PR `dev → main` with release checks and rollback; the Owner merges it (Owner,
  2026-11-27: "drgič mi ti odpri PR za dev v main, jaz pa bom mergal").
- Flow `feat/* → dev → main`. No uat (ADR-015).
- Every PR is a new branch from the latest `origin/dev`; never reuse or re-push a merged branch.
- Branches are deleted after merge to `dev`: GitHub "Automatically delete head branches" is on (Owner,
  2026-11-25). The agent cannot delete remote branches from the cloud session (403). Start a session with
  `git fetch --prune`.
- CI: `.github/workflows/ci.yml`, job `verify` (details in `docs/technical/monorepo.md`). Docs-only PRs run no CI.
  PR run: `verify`, then `integration` and `images` in parallel. Since TASK-003a nothing runs on a push to `dev`
  (ADR-019); the merge to `main` will build + deploy + smoke (TASK-003b).
- Branch names always follow the repo rules (`feat/TASK-XXX-name`, `docs/name`, `fix/name`), also when a cloud
  session suggests a `claude/*` branch. Owner, 2026-11-25: "delaj kot je treba". PRs #4–#6 used one
  `claude/*` name before this was settled.
- Docker in a cloud session: the daemon is not running at start; start it with `dockerd` in the background.
  Docker Hub pulls are unauthenticated and can hit 429 rate limits; retry later.
- From this environment `gh pr create` does not work (GraphQL blocked); use
  `gh api repos/DavidTacer-com/dt-mail/pulls -f title=… -f head=… -f base=dev -f body=…`.

## When to suggest a new session
After a finished and documented big task, after compaction, or after about 4–5 PRs / 3 hours.

## Bootstrap a fresh session
```
git fetch --prune origin && git checkout -B <branch> origin/dev
corepack enable            # pnpm version comes from package.json "packageManager"
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm env:up && pnpm env:seed && pnpm test:int    # needs Docker
```
Node 22 required. In a cloud session start Docker first (see Git and CI specifics).
Quirk: `next dev` reads workspace packages from `dist`, so run `pnpm build` once before it.
Quirk: in a cloud session `docker build` needs `--secret id=ca,src=/root/.ccr/ca-bundle.crt` (TLS proxy).
Quirk: run the prod compose locally only with `-p dt-mail-prodtest` (`docs/technical/deployment.md`).

## Repo / environments
Repo: `DavidTacer-com/dt-mail`. Environments: `local` and `prod` (ADR-019). `dev` is the integration branch,
not deployed; acceptance runs locally. **prod is live** at `https://dtmail.davidtacer.com` (since 2026-11-27) on
the shared Rendera server `178.105.246.70`. A release = PR `dev → main` merged by the Owner → *Deploy prod*.

**Before any server work read `docs/SERVER.md` in full.** The server also runs another client's production;
the agent only writes copy-paste blocks, the Owner runs them after "ok". Never `178.104.83.252` (other server).

## Done
- 2026-11-25 planning session: market check of existing clients, decision to build (ADR-001),
  product spec v0.3, architecture v0.3, ADR-001 to ADR-014, MVP task index (TASK-001 to 029),
  DEVELOPMENT-RULES extended with §15 agent orchestration / model tiers and §16 pipeline efficiency.

- 2026-11-25: PR #1 (project bootstrap) merged by the Owner. PR #2: mode B, dev + prod only (ADR-015),
  branch rules.

- 2026-11-25: PR #2 merged by the agent (mode B). Owner deleted the two merged branches and enabled
  automatic branch deletion.

- 2026-11-25: PR #4 TASK-001 spec merged. PR #5 TASK-001 monorepo scaffold + CI merged to dev
  (CI `verify` run 45588943129: green, 42 s). TASK-001 status: Built (nothing deployed until TASK-003).

- 2026-11-25: Owner chose Dovecot + Mailpit for local/CI mail (ADR-016). PR #7 TASK-002 spec merged.
  PR #8 TASK-002 merged to dev (CI run 45596583859: `verify` 59 s, `integration` 47 s, green). Status: Built.

- 2026-11-25: PR #10 TASK-003 spec (split 003a / 003b), ADR-017 (GHCR + SSH deploy). Owner gave the shared
  Rendera server guide → `docs/SERVER.md`, ADR-018 (behind Caddy, forced-command deploy key), PR #11.
- 2026-11-25: Owner: no deployed dev, merge to `main` deploys prod at `dtmail.davidtacer.com` (ADR-019); DNS done.
  TASK-003 spec rewritten for prod (adds backups).

- 2026-11-25: Owner closed Twenty's public port 3000 with a Hetzner Cloud Firewall (PR #14 records it).
  PR #15 TASK-003a merged to dev (health endpoints, `Dockerfile`, `infra/prod/compose.yml`, `smoke.sh`, PR-only
  CI with `images` job; one review round, 9 findings fixed). PR CI 2 min 35 s; merge started no workflow.
  Status: Built. Proof in `docs/tasks/TASK-003.feedback.md`.

- 2026-11-25: TASK-003b built on `feat/TASK-003b-prod-deploy` (deploy-prod.yml, deploy hook, guard, backup.sh,
  install blocks in `docs/SERVER.md` §B.4). Hook run against real Docker locally; backup + restore tested.

- 2026-11-27: PR #17 TASK-003b merged. Owner ran the server install (`docs/SERVER.md` §B.4, log in §B.2), created
  GitHub environment `prod` and branch `main`; first *Deploy prod* run 45994191598 green (2 m 39 s), smoke OK at
  `https://dtmail.davidtacer.com`. Nightly backup at 03:15 live. TASK-003: Live on prod.

- 2026-11-27: Owner approved Kysely + pg for the database layer (ADR-020). TASK-004 spec written
  (`docs/tasks/TASK-004-database-baseline.md`), PR #19.
- 2026-11-27: TASK-004 built (`@dt-mail/db`, migration `0001_baseline`, `migrate` compose service). A local
  deliberate break showed a migration failing inside `up` leaves nothing serving, so the deploy hook now runs
  `migrate` before `up` (ADR-021). PR #20 merged (CI 2 min 53 s, green; one review round, 8 findings fixed).
  Status: Built; proof in `docs/tasks/TASK-004.feedback.md`.
- 2026-11-27: release PR #23 (`dev → main`) merged by the Owner; *Deploy prod* run 46002728437 green (images 2 m 13 s,
  deploy 35 s), `dt-db: up 0001_baseline: Success`, smoke OK. TASK-004: Live on prod. `PREVIOUS_SHA` = 1f65221.
- 2026-11-27: Owner approved `@nestjs/swagger` + `class-validator` and `openapi-typescript` + `openapi-fetch`
  (ADR-022). TASK-004b spec written (PR #25).
- 2026-11-27: TASK-004b-1 built (database in the api, health 503, OpenAPI + generated client with `api:check` in CI,
  validation, error format). Found and fixed: pg pool idle errors crashed the api when Postgres restarted. Proof in
  `docs/tasks/TASK-004b.feedback.md`. PR #26 merged (CI 3 min 25 s; one review round, 4 findings fixed).
- 2026-11-27: Owner merged `dev → main` (8ddb7c5); *Deploy prod* run 46009637958 green, `dt-db: nothing to do`, smoke
  OK. TASK-004b-1 live on prod. Owner chose parallel streams to the beta (ADR-023).
- 2026-11-27: streams A, B, C started as cloud sessions. Stream A: PR #30 TASK-004b-2 merged (cursor pagination,
  `Idempotency-Key` with 120 s lease, `changes` + `GET /api/v1/sync`, default-deny `AuthGuard` with `@Public()`;
  migrations 0002, 0003; `idempotency_keys.response_body` is `json`, not `jsonb`, to keep key order on replay).
  Every write to `changes` goes through `recordChange` (per-user advisory lock).
- 2026-11-27 (streams): merged to dev — #31 TASK-008 folders (0004), #33 TASK-005 vault `@dt-mail/vault` (0005, ADR-024),
  #34 TASK-009 envelopes (0006), #35 TASK-006 server profiles `@dt-mail/mail-servers` (0007), #36 TASK-010 bodies
  (0008, ADR-025: new dependency `sanitize-html`, Owner-approved; bodies stay in Postgres for the beta, object storage
  decided with attachment caching), #37 TASK-007-1 web sign-in (0009: mailboxes, devices, auth_attempts; FKs
  folders/messages → mailboxes; mailbox-scoped test rows via `createTestMailbox`). Next free: migration 0010, ADR-026.
- Endpoint ownership adjusted (coordinator, within ADR-023): stream B builds the thread/message read and action
  endpoints over its tables (TASK-030a); stream A builds account endpoints, image proxy and attachment content
  (TASK-030). Web endpoint shapes: stream C's request, routed 2026-11-27.
- 2026-11-27 (streams, cont.): merged — #39 TASK-014 design system + shell (ADR-026, direction "A · Papir" chosen by
  the Owner; deps Fontsource Literata/Source Sans 3, TanStack Query, Zustand, Playwright; CI job `e2e`), #40 TASK-007-2
  native tokens + devices (0010), #41 TASK-030a capability URL signer, #42 TASK-011 threading (0011), #43 TASK-030
  part b (/me theme, /mailboxes, /folders, /views, /identities), #44 TASK-014b live shell + sign-in screen, #45
  TASK-030c image proxy (SSRF guard) + attachment content, #46 TASK-031-1 thread/message read endpoints (0012,
  ADR-027), #47 TASK-031-2 change records from sync, #48 TASK-018-1 drafts/uploads API + `mail_jobs` outbox (0013),
  #49 TASK-015 thread list, #50 TASK-031-3 messages.draft_id + signed attachment URLs (0014).
  Next free: migration 0015, ADR-028.
- Stream sessions (all finished 2026-11-27): A, A2 `session_01VKnrU5MkSNGz8mepTfH54Y`, B, B2
  `session_01VKnrU6bb9wAKSdetyD6nAZ`, C, C2 `session_01VKnrU3z99KkTCGGLuMaem2`. New work starts new sessions. Agreed contracts: drafts APPEND via `mail_jobs`
  (A2 owns table + draft consumers, B2 reuses it for write-back); undo = server snapshot + `restore` action with an
  opaque 10-min token (TASK-013); message HTML iframe with `allow-same-origin` but no scripts (C writes the ADR,
  superseding architecture §7.3).
- 2026-11-27 (streams, final): merged — #52 TASK-018-2 drafts worker + `@dt-mail/mime`, #54 TASK-016 thread view
  (ADR-028), #55 vector logo + brand `#92F90A`, #56 TASK-012-1 incremental sync, #57 TASK-019-1 send API (0015), #58
  TASK-019-2 SMTP send (0016), #59 TASK-012-2 sync runner + IDLE + worker DB env on prod (0017, ADR-029), #60 TASK-018
  composer (ADR-030, TipTap), #61 TASK-013-1 flag write-back (0018, ADR-031), #62 TASK-018b send + undo (ADR-032), #63
  TASK-013-2 move write-back (0019, ADR-033), #64 TASK-015b server-token undo, #65 TASK-032 stack E2E, #66 smoke check
  follows the `/` redirect. Beta scope complete on dev.
- 2026-11-28 (Owner feedback on the beta): merged — #70 TASK-012c folder discovery right after the app's own APPEND,
  #71 TASK-016b native-looking message body, #72 70k-purge test flake (chunked purge, jit off), #73 vh height filter;
  released in #74 (prod e2f664f). Then #75 favicon and app icons, #76 TASK-007b further mailboxes with manual servers
  and SSRF guard (0020, ADR-035), #77 TASK-033-1 mailbox switcher and All inboxes cues, #78 TASK-016c Outlook-like dark
  rendering of HTML mail (ADR-036), #79 TASK-007c shared addresses: sign-in always works (0021, ADR-037, Owner
  2026-11-28), #80 TASK-033-2 add-mailbox dialog and new password.

## Owner's open actions
1. Create the mailbox `dtmail-test@davidtacer.com` (Owner confirmed he will; password stays with him,
   the agent names the variable it goes into).
2. Confirm product name ("DT Mail"). Production domain: `dtmail.davidtacer.com` (Owner, 2026-11-25).
3. Decide price and monthly quota of the managed AI plan (see "Owner steps still open" at the top).
4. Done 2026-11-27: new deploy hook installed (B.4.2, checksums equal, Compose v5.1.4); release PR #23 merged.
5. Done 2026-11-27: server install (B.4.1–B.4.7), GitHub environment `prod`, branch `main`, first deploy.

6. Done 2026-11-27: vault key created on the server and copied to the password manager. Open: after the first release
   with TASK-007, run `dt-vault status` (command in `docs/technical/vault.md` §Production, with
   `DT_IMAGE_TAG=$(cat DEPLOYED_SHA) … -p dt-mail`); the agent asks for it in the release PR.
7. Send the original DT logo as a vector (SVG/AI/PDF) to stream C; the app uses a reconstruction from the raster.

## Parked ideas
Snooze, undo-send UI, scheduled send, Sieve filters, white-label switch-on, OAuth mailboxes,
contacts, background AI agents, Stripe billing for the AI plan, desktop app, Expo app.

## Next
**Beta live on prod since 2026-11-28** (release PR #68, eb78d05). Second release #74 (e2f664f): drafts show at once,
native-looking message body. Third release #82 (63f887f, *Deploy prod* run 46186930959: migrations 0020–0021,
smoke OK): several mailboxes per account with a switcher and All inboxes, add-mailbox dialog, Outlook-like dark mode
for HTML mail, favicon, shared addresses (ADR-037). Release checks passed on 918677f (stack E2E 7/7; local
prod-compose upgrade, rollback, forward). Owner checked `users.primary_mailbox_id is null` on prod before the merge:
0 rows.
Owner feedback 2026-11-29 (LinkedIn-style notification vs Outlook): merged #84 TASK-011b clean preview snippets
(0022, ADR-038; old snippets rebuilt in the sync cycle), #85 TASK-016d HTML mail fidelity (hidden preheaders stay
hidden, borders and radii, blocked images as sized boxes, the mail's own font stack; ADR-039), #86 TASK-016e stored
bodies re-fetched and re-sanitised with the current rules (0023, ADR-040; 25 per batch, at most every 60 s per
mailbox, newest first: extra IMAP traffic for some hours after the release). Release checks on 593fbee passed: stack
E2E 7/7; local prod-compose upgrade from 63f887f (0022–0023), rollback, forward.
Release #88 (d271224, *Deploy prod* run 46246146657, migrations 0022–0023, smoke OK) shipped #84–#86.
Owner feedback 2026-11-29 (2): merged #89 TASK-034 hover Delete, "Neprebrano" (Unread) view, instant tooltips (0024,
ADR-041). Release checks on 0f3b2e7 passed: stack E2E 7/7; local prod-compose upgrade from d271224 (0024), rollback,
forward. Follow-up noted: "Delete forever" in Trash.
Release #91 (15b1a04) shipped #89. Owner 2026-11-29: keyboard shortcuts (TASK-021) dropped; next streams A4 realtime,
B5 search, C8 delete forever + mailbox removal + paused purge; then C9 domain groups, B6 hotfix, C10 width.
Merged since: #92/#94 TASK-017 realtime (SSE + Postgres NOTIFY, ADR-042, no Caddy change), #93 TASK-020-1 search index
+ API (0025, ADR-043; web part 020-2 in progress), #95 TASK-033-3 mailboxes grouped by domain, #97 TASK-016f full-width
reading pane + alt-text contrast (ADR-047), #98 e2e CI timeout 20 min, #99 TASK-013c create a missing
Trash/Archive/Junk on first use (0026, ADR-044; Owner's new mailbox had only INBOX). Release checks on d5ac1a0 passed:
stack E2E 9/9; local prod-compose upgrade from 15b1a04 (0025–0026), rollback, forward.
In progress: B5 020-2 search UI; C8 #96 delete forever (ADR-045, 0027), part 2 remove mailbox (ADR-046, 0028),
part 3 purge paused (ADR-048, 0029). Migrations must land in number order (allowUnorderedMigrations=false).
Release #102 (462cb4a, *Deploy prod* run 46270427241, smoke OK) shipped #92–#99. Merged since: #100 TASK-020-2 search
UI, #96 TASK-023-1 delete forever + empty Trash (0027, ADR-045), #103 TASK-023-2 remove a further mailbox (0028,
ADR-046), #105 TASK-023-3 purge paused further mailboxes after 7 days (0029, ADR-048), #104 send.spec flake. Release
checks on 51c0c55 passed: stack E2E 9/9; local prod-compose upgrade from 462cb4a (0027–0029), rollback, forward.
Owner feedback 2026-11-29 (3), stream C11 (TASK-035): open the next thread after an action removes the open one; stale
hover bar; clicking a domain group shows that domain's mailboxes together. Noted: desktop sidebar footer clipped at
900 px height (since #95); data export (TASK-023 later part); live drafts; Web Push under TASK-022.
Owner request 2026-11-29: switching the primary (sign-in) mailbox, TASK-036 in the task index, not started. Owner
decision (option B): the old primary address keeps signing in to the same account after the switch.
Releases since: #107 (030cb5b: search UI, delete forever, remove mailbox, paused purge), #113 (a943202: open next
thread, domain group view, sender name), #115 (f05f407: hotfix TASK-018c, a failed send never looks sent), #124
(9691e7c, *Deploy prod* 46421020365, smoke OK: #116 small fixes + live drafts 0031, #117 list keys, #119 Unread sticky,
#118 switch primary 0032 ADR-052 (Owner option B), #120 forward with attachments 0033 ADR-054, #121 recipient
suggestions 0034 ADR-055). Release checks on 79469f6: stack E2E 12/12; prod-compose upgrade/rollback/forward.
#122 TASK-040 (ADR-056) merged to dev after #124: sharded, path-filtered CI with single required check `ci-ok`; Deploy
prod reuses images CI built for a validated release-PR tree (else builds). First release after it: check
`rehearse-reuse` and the deploy log line "CI run … built and validated tree".
2026-11-30: Actions minutes (2,000/month) ran out; the Owner made the repo public. No secrets found in the repo.
Owner steps for the public repo (TASK-040 feedback): fork-PR approval for outside collaborators, read-only workflow
token, SHA-pinned actions required, secrets only in environment `prod`, run "Cache warm" once.
Owner priorities 2026-11-30: next PWA + Web Push (TASK-022, tested on his iPhone 17 Pro, latest iOS), then AI
(TASK-026+), last TASK-024 (restore/rollback drills, alerts). Stream models: cheaper models for simple tasks
(Owner request). Open follow-ups: idempotency in-progress lease shorter / released on shutdown (TASK-018c); orphan
upload cleanup (forward copies count toward quota); contacts cannot be removed by the user; drop redundant index
mailboxes_tenant_primary_address in a later contract migration.
Owner decision 2026-11-28 (TASK-007c follow-up): attaching a mailbox to another account with its password is accepted,
as with any mail client on several computers; no notice to the primary owner. Small task to plan: purge the cache of
an attachment paused by a password change after 7 days.
Then: rollback and restore drills (TASK-003 open items); 70k-purge integration test flake (statement timeout in
`refreshThreads` under load, seen twice) needs a small fix task; after the beta: TASK-017 realtime push, TASK-020
search, TASK-022 PWA, AI (TASK-026+).
Next time the deploy hook changes for another reason: start postgres with `up -d --wait --no-recreate postgres` before
`run --no-deps migrate` (TASK-004b feedback).
Latest TASK number: 044 (planned: 041–044). Latest ADR: ADR-065. Latest migration: 0038. See "Current state" at the top.
Model tiers in use: high / standard / light = the strongest / mid / smallest model Claude Code offers
in the session. Concrete model names are not written into the repo (cloud session rule); the
feedback file records the tier per part.

## Open items
- Post-login IMAP capabilities and connection limit of `mail.datavallis.com` (confirmed at first test connection).
- Certificate on port 993 has CN `gateone.datavallis.com`; `mail.datavallis.com` is expected among its
  alternative names (Outlook connects without warning). Verify in TASK-006 connection test.
