# Task plan — MVP

One task = one branch = one PR (~800 changed lines max). Order follows the lifecycle
scaffold → infra + deploy skeleton → features. Each task gets its own `TASK-XXX.md` spec
before work starts; this file is the index.

Specs written: TASK-001 (`TASK-001-monorepo-scaffold.md`, status: Built), TASK-002 (`TASK-002-local-environment.md`, status: Built), TASK-003 (`TASK-003-deploy-skeleton.md`, status: Live on prod 2026-11-27; open: rollback drill, restore drill on the server), TASK-004 (`TASK-004-database-baseline.md`, status: Live on prod 2026-11-27), TASK-004b (`TASK-004b-api-foundation.md`, two PRs: 004b-1 Live on prod 2026-11-27, 004b-2 Built (PR #30)). Stream PRs (spec in the PR, status Built on dev): TASK-005 (#33), TASK-006 (#35), TASK-007-1 web sign-in (#37), TASK-008 (#31), TASK-009 (#34), TASK-010 (#36), TASK-007-2 (#40), TASK-011 (#42), TASK-014 (#39), TASK-014b (#44), TASK-015 (#49), TASK-018-1 drafts API (#48), TASK-030 (#41 030a, #43, #45 030c), TASK-031 (#46, #47, #50), TASK-012 (#56, #59), TASK-013 (#61, #63), TASK-015b (#64), TASK-016 (#54), TASK-018 (#48, #52, #60, #62 018b), TASK-019 (#57, #58), TASK-032 stack E2E (#65). Beta scope complete on dev (2026-11-27); **Live on prod 2026-11-28** (release eb78d05). After the beta (Owner feedback): TASK-012c (#70), TASK-016b (#71, #73), purge flake (#72) — Live 2026-11-28 (e2f664f); favicon (#75), TASK-007b (#76), TASK-033 (#77 033-1, #80 033-2), TASK-016c (#78), TASK-007c (#79) — Live 2026-11-28 (63f887f); TASK-011b (#84), TASK-016d (#85), TASK-016e (#86) — Live 2026-11-29 (d271224); TASK-034 (#89) — Live 2026-11-29 (15b1a04); TASK-017 (#92, #94), TASK-020-1 (#93), TASK-033-3 (#95), TASK-016f (#97), TASK-013c (#99) — Live 2026-11-29 (462cb4a); TASK-020-2 (#100), TASK-023 (#96, #103, #105) — Live 2026-11-29/30 (030cb5b…9691e7c). Since #125, Live on prod 2026-12-01 (530ea7a, release #154): TASK-040 CI rework (#122), TASK-015c (#127), TASK-034c/d (#128, #129), TASK-018e (#126), TASK-022/022b PWA + Web Push (#132–#136, #138), TASK-016g (#131), TASK-026 AI gateway (#140–#142), TASK-027/027b (#143, #147), TASK-028/028b (#144, #145, #153), TASK-029 assistant (#148, #149), TASK-018f/g/h drafts fixes (#150–#152). TASK-024 stays last by Owner priority. TASK-021 keyboard shortcuts dropped by the Owner (2026-11-29).

Status labels: Planned / Built / Live.

Beta (ADR-023): streams A (004b-2, 005, 006, 007, 019), B (008–013), C (014, 015, 016, 018) in parallel.

## Phase 0 — Scaffold and skeleton

| ID | Title | Scope | Proof |
|---|---|---|---|
| TASK-001 | Monorepo scaffold | pnpm workspaces, `apps/web`, `apps/api`, `apps/worker`, `packages/core`, `packages/api-client`, `packages/i18n`, `packages/tokens`, `packages/db`; lint rule keeping `packages/core` free of DOM/Node imports; lint, typecheck, test runner, CI; docs skeleton, DEVELOPMENT-RULES, HANDOFF | CI green on an empty app; one test that can fail |
| TASK-002 | Local environment | Docker Compose: Postgres, Redis, Dovecot IMAP seeded with fixture mail, Mailpit SMTP capture (ADR-016; S3 stand-in deferred) | `docker compose up` + a script lists the seeded inbox over IMAP |
| TASK-003 | Deploy skeleton to prod | 003a: Dockerfile, health endpoints, prod-like compose, smoke script, image CI. 003b: merge to `main` → GHCR → forced-command SSH deploy to `dtmail.davidtacer.com` on the shared Rendera server, guard, rollback, backups, Caddy block (ADR-017–019, `docs/SERVER.md`) | Health check of web, API and worker on prod |
| TASK-004 | Database baseline | Kysely + pg (ADR-020), migrations up/down, compose `migrate` service on prod; `tenants`, `users`, `sessions`, `audit_log`; default tenant in the baseline migration | Migrations up/down on a clean DB in CI |
| TASK-004b | API foundation | `/api/v1` conventions: OpenAPI generation, generated `packages/api-client`, CI drift check, error format, cursor pagination, `Idempotency-Key` middleware, `changes` log + `GET /sync` skeleton | Drift check fails when an endpoint changes without regenerating; replayed mutation with the same key runs once |

## Phase 1 — Accounts and mailboxes

API conventions for all later tasks are set in TASK-004b (ADR-013).

| ID | Title | Scope | Proof |
|---|---|---|---|
| TASK-005 | Credential vault | Envelope encryption module, key versioning, rotation command | Unit tests; ciphertext unreadable without master key; rotation test |
| TASK-006 | Server profiles | `mail_servers`, domain and MX matching, admin seed for `mail.datavallis.com`, connection test (IMAP + SMTP) | Fixture domain resolves to its profile by list and by MX; unknown domain resolves to none |
| TASK-007 | Sign-in with mailbox credentials | IMAP-backed sign-in, auto-provision user + primary mailbox, `devices`, cookie sessions for web and access + refresh tokens for native clients, per-device revoke, CSRF, strict rate limit, password-changed flow, tenant resolution by host | New fixture mailbox signs in with email + password only; user B cannot read user A; brute-force attempt is throttled |
| TASK-007b | Add further mailboxes | Email + password on known servers; autodiscovery and manual override for others; SSRF guard | Second mailbox appears in unified inbox; private IPs rejected |

| TASK-030 | Account and mail endpoints for the web (stream A) | `/me` with tenant theme, `/mailboxes`, `/folders` with counts and unified role counts, `/identities`, image proxy and attachment content via short-lived capability URLs (SSRF guard) | Authz tests; capability URL expires and is bound to user + message |
| TASK-030a | Thread and message endpoints (stream B, with 011/013 if they fit) | `GET /threads` (views, unified, cursor), `GET /threads/:id`, `GET /messages/:id/body`, thread and message actions, `thread`/`message` change records | Authz tests; actions reflected on the IMAP server after write-back |
| TASK-026 | AI gateway foundation | `ai` module, provider adapter interface, Anthropic + OpenAI-compatible + fake adapters, access resolution (off / byok / managed), key storage in the vault, `ai_settings`, `ai_usage` metering, streamed `/api/v1/ai` skeleton | Fake-provider tests; key never returned or logged; managed call over quota is refused |

## Phase 2 — Sync engine

| ID | Title | Scope | Proof |
|---|---|---|---|
| TASK-008 | Folder discovery | LIST, special-use mapping, `folders` table | Fixture server folders mapped correctly, incl. a server without special-use |
| TASK-009 | Initial sync: envelopes | Newest-first batched fetch, `messages`, `message_locations`, de-duplication, resumable | 10k-message fixture syncs; restart mid-sync produces no duplicates |
| TASK-010 | Body parsing and storage | `mailparser`, text extraction, HTML sanitising, snippet, attachment metadata, 90-day eager rule | Regression corpus of awkward mails parses without loss |
| TASK-011 | Threading | References/In-Reply-To linking, subject fallback, `threads` denormalisation | Fixture conversations group as expected; out-of-order arrival still threads |
| TASK-012 | Incremental sync + IDLE | CONDSTORE/QRESYNC path, fallback diff, UIDVALIDITY reset, mailbox lock and takeover | Change made by a second IMAP client appears within seconds; kill a worker, another resumes |
| TASK-013 | Write-back queue | Flags, move, archive, delete, with MOVE fallback and revert on failure | Each action verified on the server by a second IMAP client |

## Phase 3 — Reading UI

| ID | Title | Scope | Proof |
|---|---|---|---|
| TASK-014 | Design system and app shell | Tokens, theme (light/dark, tenant), sidebar, top bar, responsive panes, i18n sl/en | Playwright screenshots desktop + mobile |
| TASK-015 | Thread list | Unified and per-mailbox list, pagination, multi-select, bulk actions, optimistic updates, undo toast | E2E: archive, undo, mark read reflected on server |
| TASK-016 | Thread view | Message cards, sandboxed HTML iframe, image blocking + proxy, attachments download/preview | Security tests: script, form and tracker fixtures are neutralised |
| TASK-017 | Realtime and sync feed | Change records to `changes`, Redis pub/sub → WebSocket, `GET /sync` cursor replay, query invalidation | New mail appears in an open tab without reload |

## Phase 4 — Writing

| ID | Title | Scope | Proof |
|---|---|---|---|
| TASK-018 | Compose and drafts | Docked composer, rich text, attachments upload, From selector, signatures, autosave to Drafts | Draft visible in another IMAP client; reopen restores it |
| TASK-019 | Send pipeline | MIME build, `outbox`, SMTP submit, APPEND to Sent, `\Answered`, retries, rate limit | Reply threads correctly in the fixture server and in an external Gmail test inbox |

## Phase 5 — Search, mobile, hardening

| ID | Title | Scope | Proof |
|---|---|---|---|
| TASK-020 | Search | `tsvector` index, operator parser, search UI | Operator tests; p95 < 300 ms on 50k fixture |
| TASK-021 | Keyboard shortcuts | Gmail-default map, help overlay | E2E for the core shortcuts |
| TASK-022 | PWA and Web Push | Manifest, service worker, offline shell, channel-neutral `push_targets` with the `webpush` sender, per-mailbox toggle | Push received on a real Android and a real iPhone (Owner test) |
| TASK-023 | Mailbox removal and data export | Full deletion of cache, blobs and credentials; export of account data | Deletion test leaves no rows or blobs |
| TASK-024 | Observability and runbooks | Sync lag metric, alerts, backup + restore drill, key-rotation runbook | Restore drill executed and documented |
| TASK-025 | Security review and load test | Authz sweep, rate-limit check, 500-mailbox simulated load | Report with findings fixed or ticketed |

## Phase 6 — AI features (ADR-014)

Built on TASK-026. Can start as soon as thread view (TASK-016) and compose (TASK-018) exist.

| ID | Title | Scope | Proof |
|---|---|---|---|
| TASK-027 | AI settings and usage UI | Per-user mode, provider and key entry with validation, tenant default, managed plan flag for platform admin, usage view | E2E: save key, switch modes, usage counter moves |
| TASK-028 | Thread summary and composer assist | Summary on demand, draft reply from instruction, rewrite / tone / translate, streaming UI | E2E with fake provider; context size cap test |
| TASK-029 | Assistant with tools | Assistant panel, `search_mail`, `get_thread`, `list_labels`, `prepare_draft`, confirmation UI for suggested actions | Hostile-mail fixture set causes no side effect; user B's mail unreachable from user A's assistant |

## Planned (Owner requests)

| ID | Title | Scope | Proof |
|---|---|---|---|
| TASK-036 | Change the primary mailbox | Owner request 2026-11-29: the account's sign-in mailbox (primary, ADR-037) can be switched to one of its own further mailboxes in settings. Confirm with the target mailbox's password; the old primary becomes a further mailbox and keeps its data; `is_primary` and `users.primary_mailbox_id` move in one transaction. Refused if another account already has that address as its primary (ADR-037 unique primary per address) — the UI explains it. Sessions stay valid; the sidebar footer and group order follow the new primary. | Integration: after the switch, sign-in with the new address enters the same account; another account's primary is never taken over. Owner decision 2026-11-29 (option B): after the switch the old primary address keeps signing in to this same account (both addresses are sign-in identities of the account); the spec records it in an ADR amending ADR-037 |
| TASK-041 | Signatures | Live. Per-identity signature, inserted in new drafts and replies, follows a changed From. | |
| TASK-042 | MCP server | Live. Connect Claude or other AI clients to dt-mail over MCP, scoped to the user's own mail. | |
| TASK-043 | Small fixes batch 2 | Live. Undo toast overlaps the phone assistant sheet; composer too small with the AI panel open. | |
| TASK-044 | Orphan upload cleanup | Live. Remove uploads no draft or sent message references (forward copies count toward quota). | |
| TASK-058 | No implicit mark-read | Live 2026-12-10 (#207, ADR-077). Opening marks read only what was shown; auto-advanced threads stay unread. | |
| TASK-059 | Snooze | Live 2026-12-13 (#217, #219; 0048, ADR-078). | |
| TASK-060 | Rules and block sender | Live 2026-12-13 (#212, #218; 0049, ADR-079). | |
| TASK-061 | One-click unsubscribe | Live 2026-12-13 (#210; 0050, ADR-080). | |
| TASK-062 | Swipe left on the phone | Live 2026-12-13 (#209). Archive / Delete; no swipe right. | |
| TASK-063 | Meeting invitations (.ics) | Live 2026-12-13 (#216; 0051, ADR-081). | |
| TASK-064 | Reply reminder | Live 2026-12-13 (#211; 0052, ADR-082). | |
| TASK-065 | Scheduled send | Live 2026-12-13 (#213; 0053, ADR-083). | |
| TASK-066 | Send split button, picker close | Live 2026-12-15 (#224). | |
| TASK-067 | Folder management | Live 2026-12-15 (#226, #227; 0054, ADR-084). Drag and drop is a follow-up. | [spec](TASK-067-folders.md) |
| TASK-068 | Collapsed quoted history | Live 2026-12-15 (#228, ADR-085). | [spec](TASK-068-quoted-history.md) |
| TASK-069 | Collapsible »Moje mape«, INBOX-prefixed role folders | Live 2026-12-16 (#230). | [spec](TASK-069-folders-collapse.md) |
| TASK-070 | Report spam from the reader | Live 2026-12-17 (#233). "Vsiljena pošta" in the open conversation's toolbar and Gmail's `!` key. | [spec](TASK-070-reader-spam.md) |
| TASK-071 | "Preveri novo pošto": check the server now | Live 2026-12-17 (#234). Sidebar footer refresh button and "Osveži" → `POST /mailboxes/sync-now` → NOTIFY `dt_sync_now` → the owning worker's sync cycle (ADR-086, no migration). | [spec](TASK-071-sync-now.md) |
| TASK-073 | Own key on OpenAI or an OpenAI-compatible endpoint | Live 2026-12-20. Chat Completions adapter over plain fetch, base URL behind the SSRF guard (public https only), provider/endpoint/models in AI settings; managed stays Anthropic (0055, ADR-087). | [spec](TASK-073-openai-adapter.md) |
| TASK-075 | Icon for a conversation back from snooze | Live 2026-12-21. `wokeAt` on the thread summary and detail while the wake time explains the Inbox position; clock icon with tooltip in the row, a line in the open conversation (no migration, no new ADR). | [spec](TASK-075-woken-snooze-icon.md) |
| TASK-072 | Drag conversations to a folder | Live 2026-12-20. Desktop drag from the list onto »Moje mape« folders and Prejeto, Arhiv, Koš, Neželeno (no api change, no migration). | [spec](TASK-072-drag-to-folder.md) |
| TASK-074 | Reply reminders in one collapsed bar | Live 2026-12-21. Ten reminders no longer bury new mail in Prejeto: one bar "Čaka na odgovor (N)", collapsed by default, "Opusti vse" (no api change, no migration, ADR-088). | [spec](TASK-074-nudges-bar.md) |
| TASK-076 | Polish of the reply-reminder bar | Live (release #249). Right/down chevron like »Moje mape«, tinted bar and grouped reminder rows with a divider, focus ring only for keyboard (web only). | [spec](TASK-076-nudges-bar-polish.md) |
| TASK-077 | Choose the mail provider when adding a mailbox | Live 2026-12-23 (#254, release #255). "Ponudnik e-pošte" in "Dodaj nabiralnik": DataVallis (default), Domenca.com (settings filled from its instructions); "Drug ponudnik" removed by the Owner (TASK-077b); hosted address with `manual` → `email`/`known_server` (no migration, no new ADR). | [spec](TASK-077-mail-providers.md) |
| TASK-078 | Remove the forwarded message in the composer | Live 2026-12-23 (#260, release #261). "Odstrani posredovano sporočilo" drops the forwarded part after a confirm (`PUT` `dropForwarded`, inline images go, files stay); × beside a reply's "⋯" removes the quote (no migration, ADR-089). | [spec](TASK-078-remove-forwarded.md) |
| TASK-079 | Calmer mail list | Live 2026-12-23 (#259, release #261). Sender larger and semibold, subject a size down, preview muted; Outlook-like date sections (web only, no migration). | [spec](TASK-079-list-hierarchy.md) |
| TASK-080 | Search in the open folder | Live 2026-12-25 (#263, release #264). A search covers the open view (Sent, a user folder, …) with "Išči v vseh mapah" to widen it; `GET /search?view=` (ADR-090, no migration). | [spec](TASK-080-search-in-view.md) |
| TASK-081 | Forwarded messages in the thread text for MCP and AI | Live 2026-12-28 (#266, release #267). `get_thread` (MCP, assistant) and the AI thread content keep a forwarded message (From/Date/Subject and text) instead of only the forwarder's signature (no api shape change, no migration, no new ADR). | [spec](TASK-081-forwarded-in-thread-text.md) |
| TASK-082 | Star a single message in an expanded conversation | Live 2026-12-30 (#269, release #270). A star on each message row of an expanded conversation (`POST /messages/actions`, already in the api); the conversation is starred while any message is (no api change, no migration, no new ADR). | [spec](TASK-082-message-star.md) |
| TASK-083 | Automatic reply while away | Live 2026-12-30 (#272, #273, release #274). Auto-reply per mailbox with optional days and per-mailbox text; `GET/PUT /auto-reply`, MCP `get_auto_reply` / `set_auto_reply` (scope `settings.auto_reply`); ADR-091, migration 0056. | [spec](TASK-083-auto-reply.md) |

## After MVP

Snooze / undo send UI / scheduled send · Sieve filters · white-label switch-on and tenant
admin · Gmail and Microsoft OAuth · contacts · background AI agents and Stripe billing for the AI plan · desktop app (macOS first) ·
mobile app (Expo), both on the existing `/api/v1` (ADR-013).
