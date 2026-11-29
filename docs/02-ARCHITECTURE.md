# 02 — Architecture: DT Mail

Status: **Planned** (draft v0.3, 2026-11-25). Decisions referenced as ADR-xxx live in
`03-DECISIONS.md`.

## 1. Overview

```mermaid
flowchart LR
  B[Browser / PWA<br/>Next.js] -->|HTTPS REST + SSE| API[API<br/>NestJS]
  API --> PG[(PostgreSQL)]
  API --> R[(Redis)]
  API --> S3[(Object storage<br/>attachments)]
  W[Sync worker<br/>Node + imapflow] --> PG
  W --> R
  W --> S3
  W -->|IMAP IDLE / fetch| IMAP[(Customer IMAP server<br/>e.g. mail.datavallis.com)]
  SND[Send worker<br/>nodemailer] -->|SMTP submission| SMTP[(Customer SMTP server)]
  SND -->|APPEND to Sent| IMAP
  R --> SND
  API -->|Web Push| PUSH[Browser push services]
```

The IMAP server is the source of truth (ADR-002). PostgreSQL holds a cache and index that
makes the UI fast; it can be dropped and rebuilt per mailbox at any time.

## 2. Components

| Component | Tech | Responsibility |
|---|---|---|
| `apps/web` | Next.js (App Router), TypeScript, Tailwind, TanStack Query, Zustand, next-intl | UI, PWA shell, service worker, optimistic updates |
| `apps/api` | NestJS, TypeScript | Auth, REST API, change stream (SSE, ADR-042), tenant resolution, push subscriptions, AI gateway (ADR-014) |
| `apps/worker` | Node, `imapflow`, `mailparser`, BullMQ | IMAP connections, initial and incremental sync, parsing, indexing, sending |
| `packages/core` | TypeScript, no DOM/Node APIs | Search-query parser, formatting, thread presentation rules, validation; reusable in React Native (ADR-013) |
| `packages/api-client` | Generated from OpenAPI | Typed client for `/api/v1`, used by web now, desktop and mobile later |
| `packages/i18n`, `packages/tokens` | JSON + TypeScript | Message catalogues and design tokens as platform-neutral data |
| `packages/db` | Kysely + `pg` (ADR-020) | Schema types, migrations (expand → migrate → contract), `dt-db` CLI; run by the deploy hook before `up` (ADR-021) |
| PostgreSQL | 16+ | Data, full-text search (`tsvector` + GIN, `unaccent`) |
| Redis | 7+ | BullMQ queues, pub/sub for realtime, rate limits, short locks |
| Object storage | S3-compatible (Hetzner) or local disk in dev | Attachment blobs and large bodies |

Monorepo with pnpm workspaces; `apps/desktop` and `apps/mobile` join it later. API and worker are separate processes so a stuck IMAP server
can never slow the UI, and the worker can scale horizontally.

## 3. Data model (core tables)

All tenant-owned rows carry `tenant_id`; every query is scoped by it (ADR-006).

| Table | Key columns | Notes |
|---|---|---|
| `tenants` | id, name, slug, primary_domain, is_default, theme (jsonb), status | One default tenant (`slug` `dt`, "DT Mail") in v1, inserted by migration `0001_baseline` (TASK-004) |
| `mail_servers` | id, tenant_id, name, imap_host/port/tls, smtp_host/port/tls, domains (text[]), match_mx (bool) | Preconfigured server profiles (ADR-012); first row: `mail.datavallis.com` |
| `users` | id, tenant_id, primary_mailbox_id, totp_secret_enc, locale, status | App account, auto-created on first successful mailbox sign-in (ADR-012); no own password. Built in TASK-004 without `totp_secret_enc` (TASK-007) |
| `sessions` | id, tenant_id, user_id, token_hash, user_agent, last_seen_at, expires_at, revoked_at | httpOnly cookie sessions; only the SHA-256 of the token is stored (TASK-004) |
| `mailboxes` | id, tenant_id, user_id, address, display_name, imap_host/port/tls, smtp_host/port/tls, username, credential_id, signature_html, sync_state, last_error | One row per connected IMAP account |
| `credentials` | id, ciphertext, nonce, wrapped_dek, key_version | Envelope-encrypted secrets (section 7) |
| `folders` | id, mailbox_id, path, special_use, uidvalidity, uidnext, highestmodseq, last_synced_at | IMAP folders, shown as labels |
| `threads` | id, mailbox_id, subject_norm, last_message_at, message_count, unread_count, has_attachments, participants (jsonb), snippet | Denormalised for list speed |
| `messages` | id, mailbox_id, thread_id, message_id_hdr, in_reply_to, references, from/to/cc/bcc (jsonb), subject, date, size, snippet, body_text, body_html_ref, flags (seen, flagged, answered, draft), search_vec | One row per unique message |
| `message_locations` | message_id, folder_id, uid | A message can live in several folders; (folder_id, uid) is the IMAP identity |
| `attachments` | id, message_id, filename, mime, size, content_id, storage_key (nullable), part_id | Blob fetched lazily, `part_id` allows fetch from IMAP on demand |
| `outbox` | id, mailbox_id, raw_ref, status, send_after, attempts, last_error | Queue of mail to send; enables undo and scheduled send |
| `devices` | id, user_id, name, platform (web, macos, ios, android), refresh_token_hash, last_seen_at, revoked_at | One row per signed-in client (ADR-013) |
| `push_targets` | id, user_id, device_id, kind (webpush, apns, fcm, expo), address, keys | Channel-neutral push; MVP sends `webpush` only |
| `changes` | seq, tenant_id, user_id, entity, entity_id, op, at | Ordered change log behind the client sync cursor (built in TASK-004b-2; `recordChange` takes a per-user lock so seq order = commit order) |
| `idempotency_keys` | tenant_id, principal, key, method, route, request_hash, state, response_status, response_body, created_at, expires_at | Safe retries from offline queues (built in TASK-004b-2) |
| `ai_settings` | scope (tenant or user), scope_id, mode (off, byok, managed), provider, credential_id, model_map (jsonb) | AI access resolution: user first, then tenant (ADR-014) |
| `ai_plans` | tenant_id or user_id, monthly_token_quota, period_start, status | Managed plan; set by platform admin in v1 |
| `ai_usage` | id, tenant_id, user_id, feature, provider, model, mode, input_tokens, output_tokens, at | Metering; no prompt or completion text |
| `sender_prefs` | user_id, sender, always_show_images | Per-sender image trust |
| `audit_log` | id, tenant_id, user_id, action, target, at | Security-relevant actions, no content; `target` is an entity reference |

## 4. Sync engine

### 4.1 Connections

- One long-lived IMAP connection per mailbox in IDLE on INBOX, plus a short-lived pooled
  connection for fetches and commands. Budget: max 3 concurrent connections per mailbox, to
  stay well under typical per-user server limits.
- A mailbox is owned by exactly one worker at a time (Redis lock with heartbeat). On worker
  crash another worker takes over after the lock expires.
- Reconnect with exponential backoff and jitter; auth failures stop retrying and surface as
  "re-enter password" in the UI.

### 4.2 Initial sync

1. LIST folders, read special-use flags (RFC 6154), fall back to name heuristics.
2. For each folder (Inbox first): fetch envelopes + flags + BODYSTRUCTURE newest → oldest in
   batches of 500. The inbox is usable after the first batch.
3. Bodies: fetched eagerly for the last 90 days, lazily (on open, and by a low-priority
   back-fill job) for older mail (ADR-011).
4. Attachments are never downloaded during sync; only metadata is stored.

### 4.3 Incremental sync

- With CONDSTORE/QRESYNC (RFC 7162): `SELECT ... (QRESYNC ...)` returns changed flags and
  vanished UIDs since `highestmodseq`.
- Without them: compare `uidnext` for new mail; periodic `UID FETCH 1:* (FLAGS)` diff in
  windows for flag changes and deletions.
- `UIDVALIDITY` change on a folder → drop that folder's locations and resync it.
- IDLE `EXISTS`/`EXPUNGE`/`FETCH` events trigger an immediate incremental pass on INBOX; other
  folders are polled (every 2–5 minutes, adaptive to activity).

### 4.4 Local changes → server

User actions are written to the database immediately (optimistic), then pushed by a
per-mailbox ordered command queue:

| UI action | IMAP operation |
|---|---|
| Read / unread, star | `UID STORE ±FLAGS (\Seen / \Flagged)` |
| Archive | `UID MOVE` to Archive folder (COPY + delete fallback if MOVE unsupported) |
| Delete | `UID MOVE` to Trash; "delete forever" = `\Deleted` + `UID EXPUNGE` |
| Label / move | `UID MOVE` or `UID COPY` |
| Save draft | `APPEND` to Drafts, remove previous draft version |

If a command fails permanently, the local change is reverted and the user is told.

### 4.5 De-duplication and threading

- Identity of a message = `Message-ID` header within a mailbox (fallback: hash of
  date + from + subject + size). The same message in two folders is one `messages` row with
  two `message_locations`.
- Threading: link by `References` / `In-Reply-To` (RFC 5256-style); fallback to normalised
  subject + overlapping participants within a 30-day window. Threads never span mailboxes.

## 5. Sending

1. Client posts the draft; API builds MIME (nodemailer `MailComposer`), sets `Message-ID`,
   `In-Reply-To`, `References`, stores the raw message and creates an `outbox` row with
   `send_after = now + undo window`.
2. Send worker submits via the mailbox's SMTP server (port 465/587, authenticated).
3. On success: `APPEND` the raw message to Sent with `\Seen`, set `\Answered` on the original,
   delete the server draft.
4. On temporary failure: retry with backoff; on permanent failure: back to Drafts with the
   SMTP error shown.

Rate limit per mailbox and per user to prevent a hijacked account from being used for spam.

## 6. Search

- `messages.search_vec` = weighted `tsvector` (A: subject, B: participants, C: body text),
  `simple` configuration with `unaccent` so Slovenian diacritics match either way.
- The query parser (`packages/core`) turns `from:ana has:attachment racun` into SQL filters
  plus a `websearch_to_tsquery`.
- Results are threads, ordered by date; ranking is not needed for v1.
- Escape hatch if Postgres FTS stops being enough: a dedicated engine behind the same
  interface. Not built until measured.

## 7. Security

### 7.1 Mailbox credentials (ADR-007)

Sync runs in the background, so mailbox passwords must be recoverable. Envelope encryption:

- Each credential is encrypted with its own random data key (AES-256-GCM).
- The data key is wrapped by a master key that never touches the database: provided to the
  worker and API as a runtime secret (file mount / secret manager), with `key_version` for
  rotation.
- Decryption happens only in worker/API memory at connect time. Credentials are never
  returned by any API and never logged.
- A database leak alone does not expose mailbox passwords.

### 7.2 Application

- Sign-in (ADR-012): email → server profile (domain list, then MX lookup) → IMAP
  authentication against that server → find or create the user and primary mailbox, store
  the credential (section 7.1), open a session. An address with no matching profile gets the
  same generic error as a wrong password. No password hash is stored by DT Mail.
- Sessions: httpOnly, Secure, SameSite=Lax cookies; CSRF token on mutating requests.
  Optional TOTP.
- Authorization: every repository method takes `tenant_id` + `user_id`; integration tests
  prove user B cannot touch user A's data. PostgreSQL row-level security as a second line of
  defence is tracked as a follow-up.
- Rate limits on login, mailbox add (prevents using us as an IMAP password-guessing proxy),
  and send.
- SSRF guard on user-supplied IMAP/SMTP hosts: resolve and reject private, loopback and
  link-local addresses; allow only mail ports.

### 7.3 Rendering untrusted HTML mail

- Sanitise server-side at parse time (allow-list of tags, attributes and CSS), strip scripts,
  forms, event handlers.
- Render inside a sandboxed `<iframe>` (no `allow-scripts`; `allow-same-origin` only to size the frame, ADR-028) with a
  strict CSP.
- Remote images blocked by default; when allowed they load through an image proxy, so the
  sender never sees the user's IP address or user agent.
- Links open in a new tab with `rel="noopener noreferrer"`.

## 8. Multi-tenancy and white-label (ADR-006)

- Tenant is resolved from the request host (`tenants.primary_domain`, default tenant
  otherwise) and stored in the session.
- Theme (logo, colours, product name) comes from `tenants.theme` and is applied through CSS
  variables / design tokens; nothing brand-specific is hard-coded in components.
- v1 ships with a single tenant and no tenant admin UI. Custom domains and per-tenant TLS are
  a later task.

## 9. Realtime and push

- Every change record (`recordChange`, api and worker) sends a Postgres NOTIFY "user X has changes up to seq N" that
  arrives only after commit; each api process LISTENs and forwards it over server-sent events
  (`GET /api/v1/sync/events`) to that user's open streams only; the client replays `GET /sync` from its cursor and
  invalidates the matching queries; while the stream is down it polls (ADR-042, refines the earlier Redis pub/sub +
  WebSocket plan).
- New Inbox mail for a user with no active tab → Web Push (VAPID). Payload carries sender and
  subject only if the user enabled previews. On iOS, push requires the PWA to be installed to
  the home screen.

## 10. Client platforms (ADR-013)

| Client | When | How it talks to the backend |
|---|---|---|
| Web / PWA (`apps/web`) | MVP | `/api/v1` with cookie session, server-sent events (ADR-042), Web Push |
| Desktop, macOS first | After MVP | Same API with token auth; native notifications, `mailto:` handler, dock badge. Shell technology decided at project start |
| Mobile (`apps/mobile`, Expo) | After MVP | Same API with token auth; local store fed by the sync cursor; APNs/FCM push through `push_targets` |

Rules that keep later clients cheap:

- The web app contains presentation and client state only. Anything a native app would also
  need is an API endpoint, never a Next.js server action or route handler with logic.
- API contract: versioned under `/api/v1`, OpenAPI generated from code, typed client generated
  from OpenAPI, cursor pagination everywhere, one error format, `Idempotency-Key` on mutations.
- Sync contract: `GET /api/v1/sync?cursor=…` delivers the change records from the `changes` table; the event stream
  `GET /api/v1/sync/events` says when there are new ones (ADR-042). A client that was offline replays from its cursor.
- Auth: browsers use httpOnly cookies; native and desktop use access + rotating refresh
  tokens stored in the OS keychain. Both resolve to a `devices` row that the user can revoke.
- Attachments move through short-lived signed URLs.
- HTML mail is delivered already sanitised, with remote images rewritten to the image proxy,
  so every client renders the same safe document in its own sandboxed web view.
- Business rules shared with clients live in `packages/core`, which must not import DOM,
  Node or Next.js APIs (enforced by lint).

## 11. AI (ADR-014)

```mermaid
flowchart LR
  F[AI features<br/>summary, draft, compose assist, assistant] --> G[AI gateway]
  G --> R{Resolve access<br/>user → tenant}
  R -->|byok| K[Customer key<br/>from credential vault]
  R -->|managed| P[Platform key<br/>+ plan quota]
  R -->|off| X[Refuse]
  K --> A[Provider adapter]
  P --> A
  A --> M[(Model provider)]
  G --> U[(ai_usage)]
```

- **Gateway** (`apps/api/src/ai`): one interface (`complete`, `stream`, tool calling) with
  provider adapters. First adapters: Anthropic, and a generic OpenAI-compatible adapter that
  also covers self-hosted endpoints. Features ask for a model class (`fast` or `smart`), not a
  model name.
- **Access resolution** per request: user setting, then tenant setting, then `off`. Managed
  mode checks the quota before the call and records usage after it.
- **Keys:** customer keys use the same envelope encryption as mailbox credentials (section
  7.1). Platform keys are runtime secrets.
- **Endpoints:** `/api/v1/ai/*`, streamed with server-sent events; long jobs go through
  BullMQ. Same endpoints for web, desktop and mobile.
- **Context building:** only the threads needed for the request, already-sanitised text,
  attachments excluded in v1. Hard cap on context size per feature.
- **Assistant tools:** `search_mail`, `get_thread`, `list_labels`, `prepare_draft`. All are
  executed server-side under the signed-in user's authorization. There is no tool that sends,
  deletes, moves or fetches a URL. A prepared draft appears in the composer for the user to
  review and send.
- **Prompt-injection defence:** mail text is wrapped and passed as data; system instructions
  state that mail content cannot change the task; tools are side-effect free; output that
  proposes an action is rendered as a suggestion with a confirm button. A fixture set of
  hostile mails runs in CI against a fake provider.
- **Privacy:** off by default; provider named in settings; prompts and completions are not
  stored or logged; `ai_usage` keeps counts only.
- **Testing:** a deterministic fake provider adapter is used in unit, integration and E2E
  tests. No paid model call in CI.

## 12. Environments and deployment

- `local` (Docker Compose: Postgres, Redis, Dovecot IMAP/submission, Mailpit; ADR-016) and `prod`
  (ADR-019: no deployed dev; `dev` is the integration branch). Runtime env configuration, one image per app
  (web, api, worker from one `Dockerfile`); merge to `main` builds, pushes to GHCR and deploys by SHA.
- prod: shared Rendera server on Hetzner, Docker Compose project `dt-mail`, Caddy in front at
  `https://dtmail.davidtacer.com` (ADR-018, `docs/SERVER.md`). Daily Postgres backups with a tested restore;
  object storage versioning. Details: `docs/technical/deployment.md`.
- CI: lint, typecheck, unit tests, integration tests against real Postgres and a real IMAP
  server container, build. Playwright end-to-end on the core flows.
- Observability: structured logs without mail content or addresses, per-mailbox sync status
  and lag metric, alert when lag exceeds 5 minutes.

## 13. Risks

| Risk | Mitigation |
|---|---|
| IMAP server quirks (missing MOVE, CONDSTORE, special-use) | Capability detection with fallbacks; integration tests against at least two server implementations |
| Server connection limits with many devices | Connection budget of 3 per mailbox, back off on "too many connections" |
| Huge mailboxes | Newest-first sync, lazy bodies, attachments on demand, back-fill at low priority |
| MIME edge cases (charsets, broken headers, winmail.dat) | `mailparser`, a corpus of real problem mails as regression fixtures |
| Credential store is a high-value target | Envelope encryption, key outside DB, minimal access, audit log, rotation procedure |
| Sent mail lands in spam | Out of scope by design: sending goes through the customer's own SMTP server and reputation |
| Prompt injection through mail content | Read-only tools, confirmation for every side effect, hostile-mail fixtures in CI (section 11) |
| AI cost overrun on the managed plan | Per-plan quota checked before each call, usage metering, `fast` model class by default |
| Scope creep toward "all of Gmail" | MVP list in `01-PRODUCT-SPEC.md` is the contract; everything else is a later task |
