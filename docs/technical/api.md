# API — `/api/v1` conventions (TASK-004b, ADR-013, ADR-022)

Status: **Built** (004b-1: database, OpenAPI, client, validation, errors — live on prod; 004b-2: pagination,
idempotency, auth guard, sync — built, not yet released).

## Layout (`apps/api/src`)
| Path | What |
|---|---|
| `setup.ts` | `configureApp(app)`: prefix `api/v1`, request id, validation pipe, error filter, `GET /api/v1/openapi.json`. Used by `main.ts`, tests and the OpenAPI CLI, so all three see the same app |
| `db/db.module.ts` | Global `DB` (Kysely from `@dt-mail/db`, pool 10, destroyed on shutdown) and `DB_PING` (health) |
| `common/errors.ts` | `ERROR_CODES`, `ApiException`, error DTOs, `@ApiErrors(...)` |
| `common/error.filter.ts` | Global filter: every non-2xx body has the error format; 5xx logged as one JSON line |
| `common/validation.ts` | Global `ValidationPipe`, class-validator errors → `details` |
| `common/request-id.ts` | `X-Request-Id` handling |
| `common/cursor.ts`, `common/page.ts` | Cursor codec, `PageQueryDto`, `toPage`, `@ApiPage(ItemDto)` |
| `auth/` | `Principal`, `PRINCIPAL_SOURCE` (nobody until TASK-007), global `AuthGuard`, `@Public()`, `@CurrentPrincipal()`, `@ApiAuth()` |
| `idempotency/` | Global `IdempotencyInterceptor` |
| `search/` | `GET /api/v1/search`: `query.ts` (operator parser, pure), `search.queries.ts` (the SQL), `search.load.ts` (load test, `pnpm test:load:search`) |
| `ai/` | AI gateway (`AiGateway`, adapters, access, prompt safety) and `/api/v1/ai/*` (TASK-026, `ai.md`) |
| `rules/` | `/api/v1/rules`, `/api/v1/blocked-senders` (TASK-060, ADR-079) |
| `sync/` | `GET /api/v1/sync`, `GET /api/v1/sync/events` (SSE) and `RealtimeHub` (TASK-017) |
| `openapi.ts`, `openapi-cli.ts` | Document builder, deterministic JSON, CLI used by `pnpm api:generate` |
| `test-app.test-util.ts` | Test-only: the real app with the database faked (or real with `realDb`); `principal` option, `headerPrincipal` (`X-Test-Principal: <tenantId>/<userId>`) |
| `int.test-util.ts` | Test-only: `createIntApp(controllers)` = real app on its own migrated throwaway database, `newUser()` |

## Rules for every endpoint
1. A DTO class per body, query and response. **Explicit types in DTOs**: `@ApiProperty({ type: String })`,
   `type: () => Dto` for nested ones, `@Type(() => Number)` for query numbers, `@Inject(TOKEN)` in constructors.
   `@Body()` / `@Query()` parameter types still come from decorator metadata (`design:paramtypes`), which `tsc`
   and Vitest emit but **`tsx` does not**: under tsx a body DTO disappears from the document and is not validated.
   So the OpenAPI CLI and `pnpm --filter @dt-mail/api dev` run the tsc build (`dist/`), never tsx (found in the
   TASK-004b-1 review; checked with a probe body DTO: `requestBody` present from `dist`, absent from tsx).
2. Declare the success response (`@ApiOkResponse({ type })` etc.) and the errors with `@ApiErrors("not_found", …)`
   (`internal` is always added). `openapi.test.ts` fails for an operation without a 2xx response or the error schema.
3. Throw `ApiException(code, message, details?)` for expected failures; anything else becomes `internal`.
4. Run `pnpm api:generate` and commit `packages/api-client/openapi.json` and `src/schema.ts`. CI runs `pnpm api:check`
   and fails when they are stale.
5. User-owned data: every query filters by tenant and user (authorization tests per DEVELOPMENT-RULES §6.6).
6. Every route needs a principal unless marked `@Public()` (global guard, default deny). Protected controllers carry
   `@ApiAuth()` and `@ApiErrors("unauthenticated", …)`; `openapi.test.ts` fails for an operation without security that
   is not in its `PUBLIC_OPERATIONS` list. Read the caller with `@CurrentPrincipal()`.
7. Lists: `PageQueryDto` (or an own query DTO with the same cursor rules), keyset query fetching `limit + 1` rows,
   `toPage(...)`, `@ApiPage(ItemDto)`.
8. Mutations: nothing to do for idempotency — the interceptor and the document cover every POST/PUT/PATCH/DELETE. Return
   the body (no `@Res()` without `passthrough`), so it can be stored and replayed.

## Validation
Global pipe with `whitelist`, `forbidNonWhitelisted`, `transform`: unknown properties are **rejected**
(`issue: "unknown_property"`). Constraint names become `issue` in snake case (`isString` → `is_string`, `max`).
Nested fields are joined with `.` (`inner.n`). Malformed JSON → `validation_failed`.

## Error format
```json
{ "error": { "code": "validation_failed", "message": "Request validation failed", "requestId": "<uuid>",
             "details": [{ "field": "limit", "issue": "max" }] } }
```
| Code | Status |
|---|---|
| `validation_failed` | 400 (also other 4xx without a code of their own, e.g. 413, 415) |
| `unauthenticated` | 401 |
| `forbidden` | 403 |
| `not_found` | 404 (also 405) |
| `conflict`, `idempotency_in_progress` | 409 |
| `idempotency_key_reuse` | 422 |
| `rate_limited` | 429 |
| `internal` | 500 (also every other 5xx) — message always `Internal error` |
| `unavailable` | 503 — message `Service unavailable` |
| `ai_off` | 403 — AI off or the mode cannot be used (`details[0]`: `mode`/`off`, `no_key`, `managed_not_allowed`) |
| `ai_input_too_large` | 413 — over the per-call input cap or too large for the provider |
| `ai_key_invalid` | 422 — the provider rejected the key |
| `ai_quota_exceeded` | 429 — the managed plan's monthly tokens are used up (`Retry-After` until the next month) |
| `ai_provider_error` | 502 — the provider failed (`details[0]`: `provider`/`rate_limited`, `overloaded`, `unavailable`, `timeout`, …) |

The status always equals the code's status. Errors raised by Nest or Express (malformed JSON, unknown route, …) get a
fixed message per code (`Malformed request`, `Not found`, …): their own text can echo the body, path or query. Clients branch on `code` only; user-facing text comes from
`packages/i18n` by code. A 5xx is logged as `{"msg":"request failed","requestId","method","route","status",
"errorClass"}`: no body, headers, query values or error message. Paths outside `/api/v1` get Express's own 404.

## Request id
`X-Request-Id` from the client is kept when it is a UUID (lower-cased), otherwise replaced by a new one; it is in the
response header and in every error body.

## OpenAPI and the client
- `pnpm api:generate` builds the api and its workspace dependencies, runs `apps/api/dist/openapi-cli.js` (Nest preview
  mode: no provider is instantiated, so no database or network) and `openapi-typescript`; output `packages/api-client/openapi.json` (keys sorted) and
  `packages/api-client/src/schema.ts` (lint-ignored). `pnpm api:check` regenerates into a temp dir and compares.
- Served at `GET /api/v1/openapi.json` (no auth, `no-store`). No Swagger UI.
- Security schemes declared for TASK-007: cookie `dt_session` and bearer.
- `@dt-mail/api-client`: `createApiClient({ baseUrl, fetch?, headers? })` (openapi-fetch, standard `fetch` only),
  `isApiError(body)`, types `paths`, `components`, `ApiErrorBody`, `ApiErrorCode`.

```ts
const api = createApiClient({ baseUrl: "https://dtmail.davidtacer.com" });
const { data, error } = await api.GET("/api/v1/health");
```

## Auth (TASK-007, ADR-012, ADR-013)
`AuthGuard` (`APP_GUARD`, default deny) asks `PRINCIPAL_SOURCE` for the caller (`{ tenantId, userId, sessionId }`).
Tests override it (`createTestApp({ principal: headerPrincipal })`); `createIntApp([], { realAuth: true })` keeps the
real one.

| Endpoint | What |
|---|---|
| `POST /api/v1/auth/sign-in` (public) | `{ email, password, deviceName? }` → 200 `{ userId, mailboxId, created, csrfToken }` + cookie `__Host-dt_session` |
| `POST /api/v1/auth/sign-out` | Revokes the session (CSRF header required), 204, clears the cookie |
| `GET /api/v1/me` | `{ userId, tenantId, locale, csrfToken, mailboxes: [{ id, address, status, primary }] }` |
| `POST /api/v1/auth/token` (public) | Native sign-in: `{ email, password, platform, deviceName? }` → `{ userId, mailboxId, deviceId, created, accessToken, accessExpiresAt, refreshToken, refreshExpiresAt }`, no cookie |
| `POST /api/v1/auth/refresh` (public) | `{ refreshToken }` → a new pair; the old refresh token is spent |
| `GET /api/v1/devices` | `{ items: [{ id, name, platform, createdAt, lastSeenAt, current }] }` (devices with a live token) |
| `DELETE /api/v1/devices/:id` | Revokes the device and all its tokens (204; 404 if not the caller's) |

Sign-in: JSON only and same-site (below) → tenant by `Host` → rate limit **before any DNS or IMAP work**: attempts in
15 min, 3 per canonical address (any case), 10 per client IP (IPv6 per /64, IPv4-mapped unwrapped); hashes only, table
`auth_attempts`; 429 `rate_limited` + `Retry-After`. Check and reservation are one step under advisory locks: the attempt
row is written before the IMAP login, so parallel requests count while in flight (tested: 8 at once → 3 logins) →
server profile (`mail-servers.md`) → existing mailbox rules → IMAP login → find or create user and primary mailbox,
store or replace the password in the vault → device + session. A reserved attempt stays when the password failed,
is given back when DNS, IMAP or the vault is unavailable (503 `unavailable`), and a success removes it and clears the
address's earlier failures. Wrong password, unknown server, non-address and refused account all answer the same 401
`Invalid email or password`. A successful sign-in sets `auth_failed` mailboxes back to `active` (ADR-012).
Existing accounts: an address that already has a mailbox signs in only (a) through that mailbox's own server profile
(a forged MX answer pointing at another configured server cannot replace its password), (b) with the stored login
name, (c) if it is one of the user's sign-in mailboxes (`sign_in`: the primary or an earlier primary, ADR-052), (d) while the user is `active`. An address that is only other
accounts' further mailbox is no existing account: its first sign-in creates one (ADR-037, "sign-in always works"). Suspended users' sessions stop working
too.

Cookie: `__Host-dt_session=<32 random bytes, base64url>; Path=/; Max-Age=90 days; HttpOnly; Secure; SameSite=Lax`.
The `__Host-` prefix makes browsers refuse a version with a Domain or another path, so a sibling subdomain on the shared
server cannot plant one; when several values arrive anyway, the first valid one counts. The database keeps only its
SHA-256. Valid 30 days from the last use (moved at most once an hour), 90 days at most (Owner,
2026-11-27); the device must not be revoked; the session must belong to the request host's tenant.
CSRF: mutating requests with the cookie need `X-CSRF-Token` = the `csrfToken` from sign-in or `GET /me` (derived from
the session token, not stored); missing or wrong → 403 `forbidden`. Login CSRF (signing a browser in to the attacker's
account): sign-in needs `Content-Type: application/json` (400 otherwise; a cross-site form cannot send it without a
CORS preflight, and CORS is off), and `Origin` (when sent) must name the request host, `Sec-Fetch-Site: cross-site` is
refused (403).
Tenant: `tenants.primary_domain` = Host (port and a trailing dot stripped, lower case), else the default tenant; a
suspended tenant's host → 403. Cached 60 s, at most 1000 hosts (oldest dropped). Client IP for limits: `X-Forwarded-For` from trusted peers only (`DT_TRUST_PROXY`, `deployment.md`).
Native clients (TASK-007-2): `Authorization: Bearer <access token>`; no CSRF (a browser never adds the header by
itself). A request with an `Authorization` header is judged by it alone: a cookie next to it is ignored. Access tokens
last 15 minutes, refresh tokens 60 days from the last use (Owner, 2026-11-27), each a `sessions` row (`kind` `access` /
`refresh`; hashed with the kind as domain, `sha256("dt-mail/<kind>/v1|<token>")`, so they never match a cookie lookup,
also not in an older release after a rollback). Refresh rotates: the spent token stays as a revoked row with
`replaced_by`; presenting it again revokes the whole device (theft detection, audit `device.revoked_reuse`), except
within 30 s of the rotation while the replacement is still unused (a parallel or retried refresh after a lost
response): then only 401. Lock order is device, then its sessions, in refresh and in every revoke (no deadlock between
a refresh and a sign-out; tested). `POST /auth/sign-out` revokes the
caller's device (all its tokens); `DELETE /devices/:id` does the same for any of the caller's devices. Token kinds are
not interchangeable (tested). Sign-in rules and limits are shared with the web sign-in.

## Account endpoints for the web shell (TASK-030)
All need a principal and filter by tenant and user (`apps/api/src/account/`).
| Endpoint | Response |
|---|---|
| `GET /api/v1/me` | adds `user: { id, name, email, locale }` (name and email of the primary mailbox) and `tenant: { id, name, theme: { logoUrl, tokens } }`; earlier fields stay |
| `GET /api/v1/mailboxes` | `{ items: [{ id, address, displayName, syncState: ok \| syncing \| error, lastSyncedAt, isPrimary, cachePurged }] }` — `cachePurged` = paused 7 days, cache deleted (TASK-023-3); — `error` = the server refused the stored password (fix with `PATCH … { password }`); `syncing` = the inbox has not finished its first sync (other folders do not hold it back); `isPrimary` = the account's primary address; `signIn` = its address signs in to this account (the primary and earlier primaries, ADR-052); `manual` = added with manual server settings (cannot become primary) |
| `POST /api/v1/mailboxes` | TASK-007b: `{ email, password, displayName?, manual?: { imap: { host, port: 993\|143, tls: tls\|starttls }, smtp: { host, port: 465\|587\|25, tls }, username? } }` → 201 the new `MailboxDto`. 400 `validation_failed` details: `server`/`unknown_server` (send `manual`), `email`/`known_server` (the address has a preconfigured server: send it without `manual`, TASK-077), `manual`/`known_server` (a manual host is a preconfigured server's), `manual.<imap\|smtp>.host`/`not_allowed\|unresolvable\|invalid`, `password`/`invalid_credentials`; an address other accounts also hold is accepted (ADR-037), `email`/`invalid\|too_many_mailboxes`; 409 `email`/`already_added`; 429 + `Retry-After`; 503 `server`/`dns`, `imap\|smtp`/`unreachable`. Rules: `accounts.md` |
| `DELETE /api/v1/mailboxes/:id` | TASK-023-2: 204; a further mailbox is gone from every endpoint at once, its cache is purged by the worker, the server is not touched; 409 `id`/`primary_mailbox`; 404 for another user's id or one already removed (`accounts.md` §Remove) |
| `POST /api/v1/mailboxes/:id/primary` | TASK-036: `{ password }` → 200 the new primary's `MailboxDto`; the old primary keeps signing in; 400 `password`/`invalid_credentials`; 409 `id`/`already_primary`, `not_sign_in_server`, `sign_in_taken` (told only after the password was accepted); 404; 429 + `Retry-After`; 503 (`accounts.md` §Switch) |
| `PATCH /api/v1/mailboxes/:id` | `{ displayName?, password? }` (at least one) → 200 `MailboxDto`; a password is checked by IMAP login + SMTP AUTH, stored, and resumes an `auth_failed` mailbox; 404 for another user's id; same 400/429/503 as above |
| `GET /api/v1/folders?mailboxId=` | `{ items: [{ id, mailboxId, name, path, parentPath, delimiter, specialUse, manageable, unreadCount, totalCount }] }`, selectable and present folders only; another user's `mailboxId` → 404. `name` is decoded when the server lists it in modified UTF-7 and shown without an `INBOX.` written into a top-level name on a server whose delimiter is not `.` (TASK-069, `folderDisplayName`), `path`/`parentPath` stay as listed; `manageable` = a user folder (TASK-067: no role, not INBOX) that can be renamed, deleted and hold new subfolders |
| `GET /api/v1/views` | `{ items: [{ view: inbox \| starred \| drafts \| sent \| archive \| trash \| junk, unreadCount, totalCount }] }` over all the user's mailboxes |

The counts are messages (locations) except the Drafts `totalCount`: the number of conversations `GET /threads?view=drafts` lists (TASK-055, by the same query as `GET /threads/count`). One mailbox or a domain group gets its Osnutki number from `GET /threads/count?view=drafts&mailboxId|domain`; a folder row (`GET /folders`) keeps counting the locations in that folder.
| `GET /api/v1/identities` | `{ items: [{ mailboxId, address, displayName, signatureHtml, signatureMode, signatureOnNew, signatureOnReply, isDefault }] }`: the mailbox's cleaned signature (null = none), its mode (`simple` | `html`, TASK-041b: the composer inserts `html` as one block) and whether the composer inserts it in new messages / in replies and forwards (TASK-041) |
| `GET /api/v1/mailboxes/:id/signature` | TASK-041: `{ html, mode, onNew, onReply }` (`mode` `simple` | `html`, TASK-041b; `html` null = no signature; both options default true); `Cache-Control: no-store`; another user's, a removed or an unknown id → 404 |
| `PUT /api/v1/mailboxes/:id/signature` | TASK-041, ADR-067, ADR-070: `{ html: string \| null, mode?, onNew?, onReply? }` → 200 the stored `{ html, mode, onNew, onReply }`. The HTML is cleaned by the rules of its mode (`sanitizeSignatureHtml` for `simple`, `sanitizeHtmlSignature` for `html`, @dt-mail/mail-html) and the cleaned version is returned; blank = null; the mode and options left out stay. Input over 200 000 characters → 400 `html`/`max_length` (bodies up to 512 KB on the signature routes); over 10 240 (`simple`) or 32 768 (`html`) UTF-8 bytes after cleaning → 400 `html`/`too_large` (nothing changes); 404 as GET. Audit `mailbox.signature_updated`, change record `mailbox`/`upsert` (devices refetch identities). Service `SignaturesService` (exported by `AccountModule` for TASK-042) |
| `POST /api/v1/mailboxes/:id/signature/preview` | TASK-041b, ADR-070: `{ html, mode }` → 200 `{ html, bytes, maxBytes, removed }`: what `PUT` would store, nothing stored, no audit or change record. `removed` (`html` mode; null for `simple`): `{ tags, attributes, styles, images, links }` — names only. Same validation and 404 as `PUT`; no Idempotency-Key needed |

Counts are folder locations (a duplicate copy in one folder counts twice), not threads, until stream B's threads exist.
`starred` = flagged messages with a location in a present folder outside Trash and Junk (as Gmail).
Tenant theme: only `logoUrl` (normalized https URL or a path on this host, never `//` or `/\`; no quotes, parentheses,
braces, semicolons, backslashes or spaces) and `tokens` (name `^[a-z][a-z0-9-]{0,63}$`, value of CSS-safe characters
with balanced parentheses, no `url(`/`expression(`, ≤ 100 chars) leave the server; anything else in `tenants.theme`
stays private. Clients use `logoUrl` only as `<img src>` and set tokens with `style.setProperty("--" + name, value)`,
never by building CSS text.

## Capability URLs (TASK-030a)
Links the sandboxed mail iframe loads without a cookie: `CapabilityUrls` (`apps/api/src/capability/capability-urls.ts`,
global `CapabilityModule`; inject it with `@Inject(CapabilityUrls)`).
- `signImageUrl(principal, messageId, url)` → `/api/v1/img/<token>`. `messageId` a lower-case UUID; `url` absolute
  http/https without credentials; the token carries its normalized form (`URL.href`: ASCII, percent-encoded), at most
  2048 characters, else `TypeError`.
- `signAttachmentUrl(principal, attachmentId, "inline" | "attachment")` →
  `/api/v1/attachments/<uuid>/content?disposition=<d>&t=<token>` (`attachmentId` must be a UUID).
- `verify(token, "img" | "att")` → the claims of that kind (tenant, user, target, `exp`) or null; shapes are checked.
Token = base64url JSON claims (`v`, key version `k`, …) + `.` + HMAC-SHA256 over `dt-mail/cap/v1|<payload>`, at most 4096
characters (one path segment), canonical encoding only. Key: HKDF (SHA-256, info `dt-mail/capability-url/v1`) of the
vault master key — no extra secret; the active version signs, every loaded version verifies. Lifetime 1 hour. Without
the vault key, signing throws `CapabilityUnavailableError` (render images blocked) and `verify` returns null. The vault
is one per process (`VaultModule`, global).

Consumers (the image proxy and attachment endpoints, TASK-030c) must still check: `claims.tenantId` equals the request
host's tenant (one key signs for every tenant); the message or attachment exists and belongs to that tenant and user;
the user is active (a token outlives sign-out by up to an hour); they serve `claims.url` / `claims.disposition`, never
the query values; the proxy guards SSRF (private, loopback and link-local addresses, also after redirects and DNS
rebinding) and sends `Referrer-Policy: no-referrer`. Tokens are bearer credentials in URLs: no log line may contain
`/api/v1/img/…` or `t=` (the api logs route templates only).

## Threads and messages (TASK-031, ADR-027)
Read endpoints over the sync engine's cache (`apps/api/src/mail`). All need a principal, answer `Cache-Control:
no-store`, and scope every query by the caller's tenant and mailboxes (`mailboxes.user_id`); another user's or an
unknown id is 404 `not_found`, a malformed id 400.

| Endpoint | What |
|---|---|
| `GET /api/v1/threads?view=&mailboxId=&domain=&folderId=&unread=&limit=&cursor=` | `{ items: ThreadSummary[], nextCursor }`, `lastMessageAt` desc, `id` desc (`lastMessageAt`/`snippet` = the newest non-draft message; in `view=drafts` `lastMessageAt` = the newest draft, ADR-063); `view` default `inbox`; `folderId` only and always with `view=folder` (400 `required` / `not_allowed`); foreign `mailboxId`/`folderId` or a missing folder → 404; `unread=true\|false`; `domain` = the caller's mailboxes in that domain (ADR-049, below) |
| `GET /api/v1/threads/:id` | `{ id, mailboxId, subject, folderIds, messages: MessageMeta[] }` oldest first |
| `GET /api/v1/messages/:id/body?images=blocked\|shown` | `{ state, text, html, remoteImages, truncated }` |

- Views (ADR-027): a thread is in a view when one of its messages is in the view's folder (role folder of each
  mailbox, or `folderId`); starred = flagged outside Trash/Junk; drafts = in Drafts or draft-flagged outside
  Trash/Junk. The summary is the whole thread: `subject` of the first message, `snippet` of the latest one that has one,
  `participants` = senders in thread order, deduplicated, at most 4, `isSelf` against all the user's addresses;
  `folderIds` without missing folders; `draftCount` = messages with `\Draft`.
- `MessageMeta.from` = first From address (null when none); `Addr.name` null when the header had no display name;
  `draftId` = `messages.draft_id` (TASK-031-3: set by the envelope sync from `X-DT-Draft-Id` for an existing draft of the
  mailbox); attachments carry `downloadUrl` (`signAttachmentUrl(…, "attachment")`) and `previewUrl` (`…, "inline"`,
  only for the types the content endpoint serves inline: `INLINE_SAFE` of `media/attachments.controller.ts`, else
  null), both 1 h and null without the vault key; attachments in part order, inline images included (`inline`, `contentId`).
- Body: `pending` sets `messages.body_requested_at` once (lazy fetch, picked up by the worker's body run) and returns
  nulls; the client asks again after the message's next change record. `failed` returns nulls. HTML is the stored
  sanitised HTML with `@dt-mail/core` `rewriteMailImages`: every `cid:` image gets `signAttachmentUrl(…, "inline")` (no
  such part, or no vault key → `src` removed); with `images=shown` every remote image (`data-dt-src`) gets
  `signImageUrl` — a URL the signer refuses (not http/https, over 2048 characters) or `CapabilityUnavailableError`
  leaves that image blocked. `remoteImages` is the stored count either way. Signed URLs are bearer tokens: never log
  responses. `cid:` matches inline image parts only (`attachments.inline`), Content-IDs compared case-insensitively,
  the first part wins.
- Isolation: every subquery of a thread also requires the message (and folder) to be in the thread's own mailbox — the
  schema does not tie `messages.thread_id` to a thread of the same mailbox, so a corrupt row cannot leak another user's
  mail (tested with a stray message in another user's and in the caller's other mailbox).
- `unread=true` walks the partial index `threads_mailbox_unread` (only unread threads, same order; migration 0024,
  ADR-041), so the Unread view (`view=inbox&unread=true`) does not step over every read thread of a mailbox.
- Unified lists run one keyset query per mailbox (each walks `threads_mailbox_list` in order) and merge them; a single
  `mailbox_id in (…)` query sorted every thread of the user on each page (review round 1, EXPLAIN on 2 × 30k threads).
- Known limits: the cursor carries milliseconds; it relies on `last_message_at` being written from JS dates (all
  writers do). A requested body whose message has no location in a listed, selectable folder stays `pending` (the body
  run cannot reach it); `body_requested_at` is not cleared after the fetch.

## Domain scope (TASK-035-2, ADR-049)
`domain=<domain>` on `GET /threads`, `GET /search` and `POST /views/trash/empty` (body) narrows the list to the caller's
own mailboxes whose address is in that domain (after the last `@`, trimmed, lower case: the web's grouping rule):
`scopeMailboxes` in `apps/api/src/mail/mail.queries.ts`, shared by the three. Resolved from the caller's mailboxes only
(`scopeOf`), so another user's mailbox in the same domain is never included; a domain the caller has no mailbox in is
404 (whoever else has one there); `domain` with `mailboxId` is 400 (`domain`/`not_allowed`); 1–253 characters without
space, `@` or `/` (400). Pagination: the same per-mailbox keyset merge and cursor as All inboxes.
Tests: `apps/api/src/mail/domain-scope.int.test.ts`.

## Search (TASK-020, ADR-043)
`GET /api/v1/search?q=&mailboxId=&domain=&view=&folderId=&unread=&tz=&limit=&cursor=` (`apps/api/src/search`) → `{ items: ThreadSummary[], nextCursor }`,
the same summaries, order (`lastMessageAt` desc, `id` desc) and cursor as `GET /threads`; `Cache-Control: no-store`.
- `q` 1–500 characters (400 otherwise); `mailboxId` one of the caller's (another user's → 404, omitted = All inboxes);
  `tz` an IANA zone for `before:`/`after:` (default UTC, unknown → 400 `tz invalid`).
- Language (`query.ts`, pure, unit-tested): words (the last bare word also as a prefix), `"phrases"`, `-` negation,
  `from:`, `to:` (To/Cc/Bcc), `subject:`, `has:attachment`, `is:unread`, `is:starred`,
  `in:inbox|sent|drafts|archive|trash|spam`, `before:`/`after:YYYY-MM-DD` (`after:` includes the day); unknown
  operators and values are text; an operator without a value is ignored; at most 30 terms. Text terms become one
  `to_tsquery('dt_search', …)` of quoted literals (no input changes its syntax), weight-labelled for
  `subject:`/`from:`/`to:`; a query without lexemes and without operators is an empty page.
- Semantics (`search.queries.ts`): every term applies to one message; a thread is listed when one of its messages (of
  the thread's own mailbox) matches all terms. Trash and Spam only with `in:trash`/`in:spam`; `in:drafts` as the Drafts
  view. Scoped by tenant and mailboxes on `threads`, `messages` and `message_search`.
- `view` (TASK-080, ADR-090): only what that view lists. Resolved by `viewScope` exactly as `GET /threads` (same
  mailboxes, `folderId` required for `folder` and only there, another user's folder → 404, `unread` with the Inbox is
  the web's Unread): a matching message needs a location of the view (`viewCondition`), and the thread passes the
  view's own filters (Inbox without snoozed threads, Snoozed only them, `unread`). It replaces "not in Trash or Spam",
  so `view=trash|junk` searches those. `folderId` or `unread` without `view` → 400 `not_allowed`. Omitted = every
  folder but Trash and Spam (the assistant and MCP tools search that way).
- Plan: the text part walks the GIN index (`mailbox_id`, `tsv`); the statement runs with `enable_seqscan = off`
  (transaction-local), because the planner does not count detoasting a vector and otherwise evaluates `@@` on every
  stored vector for a common word (343 ms on the 50k fixture → 77 ms). Load test: `pnpm test:load:search`.
- Privacy: `q` is never logged (the error filter logs route and status only; Caddy keeps no access log); Postgres logs
  statements with `$n` placeholders on error, never parameters.

## Thread and message actions (TASK-013-1, ADR-031)
| Endpoint | What |
|---|---|
| `POST /api/v1/threads/actions` | `{ threadIds[1..500], action, folderId?, messageIds?, undoToken? }` → 200 `{ items: ThreadSummary[], undo: { token, expiresAt } \| null }` |
| `POST /api/v1/messages/actions` | `{ messageIds[1..500], action, undoToken? }` → 200 `{ items: MessageMeta[], undo }` |
- Flag actions: `markRead`, `markUnread`, `star`, `unstar`; on threads `markUnread` and `star` act on the latest
  message, `markRead` and `unstar` on all (Gmail). `restore` undoes. `markRead` with `messageIds[1..500]` (TASK-058,
  ADR-077) reads only those messages of the threads (ids not in them are ignored); any other action with `messageIds`
  is 400 `validation_failed` (`messageIds`/`only_mark_read`). The web sends the unread messages it showed on opening.
- Move actions (threads only, TASK-013-2, ADR-033) take the thread's locations by the role of their folder:
  | Action | Takes locations in | To |
  |---|---|---|
  | `archive` | Inbox | Archive |
  | `moveToInbox` | Archive, ordinary folders | Inbox |
  | `trash` | everything but Trash and Drafts | Trash |
  | `untrash` | Trash | Inbox; a message from one of the user's addresses → Sent (Inbox if none) |
  | `spam` | Inbox, Archive, ordinary folders | Junk |
  | `notSpam` | Junk | Inbox |
  | `move` + `folderId` | everything but Sent, Drafts, Trash and Junk (TASK-018h) | `folderId` (selectable, of the threads' mailbox) |
  The target folder of a role is the mailbox's folder with that role. A mailbox without a Trash, Archive or Junk gets
  one on first use (ADR-044): the row is created at once (`folders.server_create = 'pending'`, listed by
  `GET /folders`, a `label` change record), the move proceeds locally, the worker creates the folder on the server
  before its MOVE. Name: the most common known name for the role among other mailboxes on the same server ("Deleted
  Items", "Junk Email", …), else Trash / Archive / Junk; an existing role-less folder of that name takes the role.
  Serialised by the mailbox's folders lock: concurrent actions make one row. 409 `conflict` and nothing changes for
  the whole request when: the server refused to create it less than 10 minutes ago (`action` /
  `<role>_folder_not_created`; after that the next action tries again), or the name is taken by a folder that cannot
  hold the role, or the mailbox has no Inbox (`action` / `no_<role>_folder`). `untrash`, `moveToInbox`, `notSpam` need
  only the Inbox and are unchanged. `move` without `folderId` → 400 (`required`), an
  unknown or foreign folder → 400 (`unknown`), threads of another mailbox → 400 (`other_mailbox`). The undo of a move
  moves back exactly the copy the action moved (its placeholder UID, or the newest location of the message in that
folder once the worker gave it its real UID); before the write-back this cancels the IMAP move.
- Ids: unique lower-case UUIDs; any foreign or unknown id → 404 for the whole request and nothing changes. Mutating, so
  CSRF (cookie) and `Idempotency-Key` apply as everywhere.
- The change is local in one transaction (locations, derived flags, thread aggregates, change records) and the response
  shows it; the worker writes it to IMAP (`sync-engine.md` §Write-back). `undo` is null when nothing changed;
  `{ action: "restore", undoToken }` puts back exactly the flags that action changed — once, within 10 minutes, only
  the caller's (else 404); its response has `undo: null`.

- Delete forever (TASK-023-1, ADR-045): `deleteForever` (threads only) deletes the threads' messages **in Trash** for
  good — locally at once (a message left without a location goes with its body and attachment rows), on the server by
  the worker (`writeback.expunge`); copies in other folders stay; `undo` is always null. Threads that keep other
  messages come back in `items`.
- Discard drafts (TASK-018h, ADR-064): `discardDrafts` (threads only)
  deletes the threads' **drafts** for good: their locations in a Drafts folder, or flagged `\Draft` in any folder but
  Trash and Junk (what the Drafts view lists). Locally at once with the IMAP copies queued (`pending_expunges`,
  `writeback.expunge`, as delete forever); the caller's own `drafts` rows behind them (`messages.draft_id`) are deleted
  as `DELETE /drafts/:id` does it (`deleted_at`, a `draft.remove` job that also clears copies the sync has not seen yet,
  a `draft` delete change record). Received and sent mail of the threads is never touched; `undo` is always null. A
  draft with a scheduled or running send → 409 `threadIds` / `sending` and nothing changes.
- Optional `view` (TASK-018h): the view the action was taken in. With `view: "drafts"` every move (`archive`, `trash`,
  `spam`, `moveToInbox`, `untrash`, `notSpam`, `move`) answers 400 `action` / `not_in_drafts` and nothing changes: a
  thread move taken in Drafts moved the conversation's received mail and left the draft (prod bug 2026-12-01). The web
  client sends its view with every action; without `view` the api cannot tell (older clients until they update).
- `POST /api/v1/views/trash/empty` `{ mailboxId?, domain? }` → 200 `{ removed }`: every message in Trash when the request
  started, of that mailbox or of all the caller's mailboxes, in transactions of 2000 locations; no undo. A foreign or
  unknown `mailboxId` → 404.

### Actions on a whole view (TASK-045, ADR-069)
| Endpoint | What |
|---|---|
| `GET /api/v1/threads/count` | the filters of `GET /threads` (`view`, `folderId`, `mailboxId` or `domain`, `unread`; no cursor/limit) → 200 `{ threads, unreadThreads, asOf }` |
| `POST /api/v1/threads/actions/all` | `{ action: markRead\|markUnread, view, folderId?, mailboxId?, domain?, unread?, before? }` → 200 `{ threads, changed }` |
- One resolver (`viewScope` in `mail.queries.ts`) gives the list, the count and the action their mailboxes and location
  condition, so "all in the view" is exactly what the list pages through. Same 400/404 rules as `GET /threads`.
- `before`: the cutoff, normally the `asOf` of the count the user saw (ISO 8601; later than now or absent = now). Only
  locations with `created_at <= before` change; mail stored later stays as it is.
- `markRead`: every unread copy of every message of each thread (threads with `unread_count > 0` only); `markUnread`:
  the read copies of each thread's latest message. Copies in a missing folder are left alone.
- The thread ids are read once, then changed in transactions of 500 (`VIEW_ACTION_BATCH`) under the mailbox's thread
  lock, each with pending flags, one `writeback.flags` job per mailbox and change records. `threads`: threads in which
  something changed; `changed`: message copies whose flag changed. No undo (no snapshot). Sending it again changes only
  what still differs. One log line `{ msg: "view action", action, view, scope, threads, changed, ms }`.
- Both queries are driven by the view's locations (folder primary key), not by an `EXISTS` per thread: on fresh
  statistics after a big insert that was planned as a nested loop (3 s for 10 000 threads; measured in TASK-045).

### Snooze (TASK-059, ADR-078)
| Endpoint | What |
|---|---|
| `POST /api/v1/threads/actions` | `{ action: "snooze", threadIds, until }` / `{ action: "unsnooze", threadIds }` → 200 `{ items, undo }` |
| `GET /api/v1/threads?view=snoozed` | the caller's snoozed threads in scope (mailbox, domain or all), not in Trash/Junk, soonest wake first |
- `until`: ISO 8601 instant, strictly in the future and at most `SNOOZE_MAX_DAYS` (5 × 366) ahead; 400 `until`:
  `required`, `invalid`, `in_past`, `too_far`; `until` with any other action: 400 `until`/`only_snooze`. Ids as for every
  action (any foreign or unknown id: 404, nothing changes).
- Local only: `threads.snoozed_until/snoozed_at` set (unsnooze: cleared, `woke_at` = now). No mail job, nothing on IMAP.
  Threads whose state does not change are left out of the undo; none changed → `undo: null`. `restore` puts back the three
  columns. `trash` and `spam` clear a snooze and include it in their own undo.
- `ThreadSummaryDto.wokeAt` and `ThreadDetailDto.wokeAt` (TASK-075): the wake time while it still explains the Inbox position (later than the newest mail, not snoozed again, still in the Inbox), else null.
- `ThreadSummaryDto.snoozedUntil` and `ThreadDetailDto.snoozedUntil` (null = not snoozed). `view=inbox` (with or without
  `unread`) and `GET /threads/count?view=inbox` leave snoozed threads out; the Inbox's `lastMessageAt` is
  `greatest(last_message_at, woke_at)`. `GET /views` and `GET /folders` subtract the snoozed threads' Inbox messages
  (`snoozedInboxCounts` in `@dt-mail/db`). There is no `snoozed` entry in `GET /views` (no count, like Gmail).
- Tests: `apps/api/src/mail/snooze.int.test.ts`.

## Image proxy and attachment content (TASK-030c)
Both are `@Public()`: the capability token is the permission (`apps/api/src/media/`). Every token failure (bad
signature, expired, other kind, a tenant other than the request host's, a user no longer active, a message or
attachment that is not that user's) answers the same 404 `not_found`, so a token never says why it does not work.

`GET /api/v1/img/<token>` — remote image of a message:
- Target: `claims.url` only (http/https, ports 80, 443, 8080, 8443, no credentials). SSRF guard on every hop
  (`ssrf.ts`, `safe-fetch.ts`): the host is resolved once; **every** answer must be a public unicast address (refused:
  private, loopback, link-local/metadata, CGNAT, multicast, reserved, documentation, IPv4-mapped/compatible, NAT64,
  6to4, Teredo, unique-local, site-local); the connection goes to the checked address (pinned through `lookup`, an IPv4
  answer first, so a second DNS answer — rebinding — is never used; the socket's peer is compared too, as defence in
  depth). Redirects (301/302/303/307/308) are followed by hand, at most 3, each target checked again. A refused target
  answers like an unreachable one (below): telling them apart would map the server's internal DNS names.
- Upstream request: `Accept: image/…`, `Accept-Encoding: identity`, `User-Agent: DT-Mail-Image-Proxy/1`; never the
  user's cookies, referrer, user agent or IP headers. Caps: 10 MB (declared or streamed), 5 s socket inactivity, 15 s
  in all. Upstream error, non-200, too large, timeout → 404 `not_found` (`Image not available`).
- The type comes from the bytes only (PNG, JPEG, GIF, WebP, BMP, ICO, AVIF); SVG, HTML and anything unrecognised →
  404. Response headers: `Content-Type` = the sniffed type, `Cache-Control: private, max-age=3600`,
  `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`,
  `Referrer-Policy: no-referrer`, `Content-Disposition: inline`; upstream headers (cookies …) are never passed on.
- At most 6 fetches per user and 32 in all at once in a process (200 / 500 waiting), beyond that 429 `rate_limited`;
  a request whose client left is not fetched, and a running fetch is aborted when the client closes the connection.

`GET /api/v1/attachments/<id>/content?disposition=&t=` — attachment bytes:
- The path id and `disposition` must equal the token's (a mismatch is 404); the token's disposition is served.
- Streamed from IMAP on demand (`imap-part.ts`): the mailbox's server profile and sealed credential, read-only SELECT
  of a present folder holding the message, `UIDVALIDITY` must equal the synced value, `FETCH` of the part by
  `attachments.part_id`, transfer encoding removed, text not converted (the file's own bytes). A connection per
  download, at most 3 per mailbox at once (Dovecot allows 10 per user and IP), 50 waiting, beyond that 429. Message,
  part or folder gone, stale UIDVALIDITY → 404; server unreachable or login refused → 503 `unavailable`; a mailbox in
  `auth_failed` → 503 without a login attempt (a known-bad password retried per click could get the api's address
  banned by the mail server).
- `inline` only for raster images (not SVG), common audio and video, with the stored type (parameters dropped). Every
  other type — HTML, SVG, scripts, PDF (a built-in viewer on our origin is a large attack surface and does not run
  sandboxed), text (charset unknown) — is a download as `application/octet-stream`, even when the token says inline.
  `Content-Disposition` with an ASCII `filename` and RFC 5987 `filename*=UTF-8''…` (control characters, quotes, `%`,
  `/` and `\` removed or replaced; at most 255 code points, lone surrogates replaced). `nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: no-store` (mail content stays out of the disk
  cache), `Referrer-Policy: no-referrer`; all header values are built before the first is set. No `Content-Length`
  (the stored size is the encoded one).


## Attachment preview (TASK-053, ADR-074)
`GET /api/v1/attachments/<id>/preview` — **Built**. Session auth (cookie or bearer, the default guard), no capability
token: the URL works only with the user's own session, so it cannot be shared. Scoping and IMAP fetch are shared with
`/content` (`media/attachment-source.ts`: the attachment's message must be in a mailbox of that tenant and user that is
not `removing`; one per-mailbox limiter `PART_LIMITER` for both endpoints, 3 at once, 50 waiting). Another user's or an
unknown id → 404; no session → 401; `auth_failed` mailbox → 503 without a login.
- **Kind** from the declared type (`preview-type.ts` `expectedKind`): PDF; JPEG, PNG, GIF, WebP, AVIF, BMP, HEIC; text
  (plain, CSV, TSV, markdown, log, JSON, NDJSON); audio (MP3, M4A, Ogg, WAV); video (MP4, MOV, WebM). The file extension
  counts only when the declared type is generic (`application/octet-stream` …). HTML, SVG, XML, office files, archives,
  `.eml`, executables have no kind → 415 `preview_unavailable` (download only).
- **Bytes decide**: the first 4 KiB are sniffed (`servedType`): magic numbers (`%PDF-` at offset 0, PNG, JPEG, GIF, RIFF
  WEBP/WAVE, BMP with a DIB header, `ftyp` brands, EBML, OggS, ID3/MPEG frame) must prove the expected kind, and no
  active markup (`<script`, `<html`, `<svg`, `<!doctype`, `<iframe`, `<body` …) may appear in that head (PDF/HTML/SVG
  polyglots). `Content-Type` is the **sniffed** type, never the declared one. Mismatch → 415 `preview_unavailable`.
- **Text**: no binary signature and no control bytes in the head (a UTF-16 BOM allowed); at most the first 1 MiB is read
  (`maxBytes` on the IMAP download), decoded by BOM, the part's declared charset, UTF-8, then windows-1250, and answered
  as `text/plain; charset=utf-8` with `X-Preview-Truncated: true|false`. Markup in it stays text (the client shows it as
  text content).
- **Size caps** (encoded size from BODYSTRUCTURE, also the IMAP `maxBytes`): PDF 30 MB, image 20 MB, audio 50 MB, video
  100 MB → 413 `preview_too_large` before IMAP is touched. No byte ranges (video seeking is limited; Safari may not play
  video without ranges — the client then offers the download).
- **Headers on every answer, errors included**, set before anything is read: `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox; frame-ancestors 'self'`, `X-Frame-Options: SAMEORIGIN`,
  `Cross-Origin-Resource-Policy: same-origin`, `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer`;
  success adds `Content-Disposition: inline` with the RFC 5987 file name. Chromium's PDF viewer works under this CSP
  (checked in TASK-053).
- Thread metadata: `AttachmentMetaDto.previewKind` (`declaredPreviewKind`: the kind within its size cap, else null) tells
  a client whether to offer a preview. The request log carries the route template only, never the id or the file name.

## Drafts and uploads (TASK-018)
`apps/api/src/drafts/`. All need a principal; every id is checked against the caller (tenant + user).
| Endpoint | What |
|---|---|
| `GET /api/v1/drafts/:id` | `Draft` |
| `POST /api/v1/drafts` | `{ mailboxId, replyToMessageId?, forwardOfMessageId?, to, cc, bcc: [{ name?, address }], subject, html, text, attachmentIds }` → 201 `Draft` |
| `PUT /api/v1/drafts/:id` | same fields + `version` (+ optional `dropForwarded`, below) → `Draft` with `version + 1`; another version → 409 `conflict` (`details: [{ field: "version", issue: "stale" }]`) |
| `DELETE /api/v1/drafts/:id` | 204 |
| `POST /api/v1/uploads` | multipart, one field `file` → 201 `{ id, filename, mime, size }` |
| `POST /api/v1/messages/:id/forward` | `{ timeZone? }` → 201 `Draft` (TASK-018d, below) |
`Draft` = `{ id, mailboxId, version, replyToMessageId, forwardOfMessageId, to, cc, bcc, subject, html, text,
attachmentIds, attachments: [{ id, filename, mime, size, state, errorCode, inline }], forwardedHtml, forwardedText,
createdAt, updatedAt }`. `state` is `ready` for uploads; forwarded copies start `pending`.
- Ownership: `mailboxId`, the reply/forward message and every upload must be the caller's, else 400
  `validation_failed` with `details: [{ field, issue: "unknown" }]`; another user's draft is 404.
- Addresses: a plain `local@domain.tld` (Unicode allowed; no quoted local part, spaces, controls, quotes, commas,
  angle brackets, semicolons, backslashes or brackets; a dot in the domain) — these values go into MIME headers.
  Names: no CR/LF (400); other control characters and U+2028/2029 in names and the subject become spaces.
- Limits: ≤ 100 recipients per list, subject ≤ 998, text ≤ 1 000 000 characters, ≤ 50 attachments of ≤ 25 MB together
  (`details: [{ field: "attachmentIds", issue: "too_large" }]`), ≤ 500 live
  drafts per user (`details: [{ field: "drafts", issue: "quota" }]`). HTML ≤ 2 000 000 characters in and stored (after
  sanitising, which can grow it: `issue: "max_length"`), ≤ 30 000 tags (`issue: "too_complex"`; the sanitiser is
  quadratic on deep unclosed nesting). JSON bodies up to 5 MB on `/api/v1/drafts` only; every other route keeps 100 KB.
- Uploads: ≤ 25 MB (`details: [{ field: "file", issue: "too_large" }]`, also when the declared length is larger, before
  the body is read), one file, no other fields; at most 2 uploads per user and 8 in all at once in a process (multer
  buffers the file), beyond the queue 429; filename without path, control or bidi characters, raw UTF-8 names
  re-decoded; type/subtype only; ≤ 250 MB stored per user (`issue: "quota"`; an upload no draft lists any more leaves the
  quota 24 h after it was made or its last draft was deleted, worker maintenance, TASK-044, ADR-066). A draft save whose
  upload was removed meanwhile is 400 `attachmentIds: unknown`. An `Idempotency-Key` on an upload does not
  cover the file (the hash is taken before multer reads it): reuse a key only to retry the same file.
- HTML is sanitised with the mail sanitiser (`@dt-mail/mail-html`, ADR-025) before it is stored; the user's own
  remote images stay in `src` (`remoteImages: "keep"`), and of all classes only `gmail_quote` and `gmail_attr` on `div` and
  `blockquote` stay (a reply's quote in Gmail's structure, TASK-068, ADR-085).
- IMAP (ADR-002): every create/update queues `draft.append` (`{ draftId, version }`, due 10 s later: autosaves within that
  time merge into one upload) and DELETE `draft.remove`
  (`{ draftId, mailboxId }`) in `mail_jobs`, in the same transaction, key `draft:<id>` (a queued job is merged with the
  next one: kind and payload replaced). Moving a draft to another mailbox also queues `draft.remove` for the old one. The worker writes the Drafts folder (`sync-engine.md` §Mail jobs).
- Drafts are in `changes` (TASK-038, ADR-053): create and update record `entity: "draft"`, `op: "upsert"`; DELETE and a
  completed send record `op: "delete"`, in the same transaction, for the owner only. The record has the draft id and
  nothing else (no subject, address or text). Other devices refresh Osnutki and its counts from it.

### Forward (TASK-018d, ADR-054)
`POST /api/v1/messages/:id/forward` (`ForwardController` in `drafts/`, service `DraftsService.forward`, builder
`drafts/forward.ts`); `Idempotency-Key` as on every POST (a repeat replays the same draft).
- The message must be in one of the caller's mailboxes that is not being removed, else 404 (nothing is made). A body
  still `pending` → 409 `conflict` with `details: [{ field: "id", issue: "body_pending" }]` (and the body is requested,
  as `GET /messages/:id/body` does); a `failed` body forwards with the header block only.
- The draft: the original's mailbox; `subject` `Fwd: …` (an existing `Fwd:`/`FW:`/`WG:`/`Posl.:` prefix stays as it is,
  `Re:`-like prefixes give way); To/Cc/Bcc empty; `html` `<p></p>` followed by the mailbox's signature (an HTML one in its marked block `<div data-dt-signature="html">`, TASK-041b) when it has one and
  `signature_on_reply` is on (TASK-041), `text` its readable version (`signatureText`), else `""`; `forwardOfMessageId`; `forwardedHtml`/`forwardedText` = `---------- Posredovano sporočilo ----------` (English
  users: `---------- Forwarded message ----------`) with Od/Datum/Zadeva/Za and Kp (only with Cc), the date in
  `timeZone` (IANA name, `[A-Za-z0-9_+-/]` ≤ 64, an unknown zone → `Europe/Ljubljana`), then the original: sanitised
  HTML as stored (remote images still blocked in `data-dt-src`), or the text escaped with `white-space: pre-wrap`.
  The text form carries the original text below the header (no `>` quoting). `PUT` never changes these two fields,
  except `dropForwarded: true` (TASK-078, ADR-089): both become `""` for good and the draft's inline uploads
  (`content_id` set, the forwarded HTML's images) leave `attachmentIds`; files stay. Repeating it is harmless; a
  non-boolean is 400.
  In the response `cid:` images of `forwardedHtml` point at short-lived URLs of the original's parts (blocked when no
  vault key is loaded); the stored value keeps `cid:`.
- Attachments: every non-inline attachment of the original, and the inline images its HTML refers to (`cid:`), become
  new uploads of the caller (`state: pending`, `source_attachment_id`, `content_id` for inline ones; new ids) in the
  order of their parts; inline parts the HTML never refers to are not carried (the reader does not show them either).
  More than 50 → 400 `attachments: too_many`; the user's 250 MB upload quota counts them with the original's size
  (`attachments: quota`). `forward.fetch` is queued on the original's mailbox (`sync-engine.md` §Mail jobs) with the
  usual `draft.append`.
- Limits: the 25 MB total does not stop the forward; a draft may keep (or shrink) an attachment set over 25 MB on `PUT`,
  never grow it (`attachmentIds: too_large`). `POST /drafts/:id/send` refuses while a copy is `pending` (409 `conflict`,
  `attachmentIds: pending`), with a `failed` one (400, `attachmentIds: failed`) or over 25 MB together (400,
  `attachmentIds: too_large`): nothing is dropped silently; the user removes what does not fit.

## Send (TASK-019)
`apps/api/src/drafts/outbox.*`. All need a principal; the draft and outbox rows must be the caller's (else 404).
| Endpoint | What |
|---|---|
| `POST /api/v1/drafts/:id/send` | `{ undoSeconds: 0..30 }` or `{ sendAt }` (scheduled send, TASK-065), exactly one → 201 `{ outboxId, sendAt }` |
| `GET /api/v1/outbox/:id` | `{ id, draftId, state: scheduled \| sending \| sent \| failed \| cancelled, sendAt, sentAt, errorCode }` |
| `GET /api/v1/outbox` | Načrtovano (TASK-065): `{ items: [{ id, draftId, mailboxId, state: scheduled \| sending \| failed, sendAt, errorCode, subject, to (first 3), recipients }] }`, soonest first, at most 200 |
| `PATCH /api/v1/outbox/:id` | `{ sendAt }`: a new time for a scheduled send still waiting → 200 outbox row; 409 `expired` (its time came), `not_scheduled` (an undo-window send), or the state |
| `POST /api/v1/outbox/:id/send-now` | Pošlji zdaj: a scheduled send still waiting is due at once → 200 outbox row; 409 as PATCH |
| `DELETE /api/v1/outbox/:id` | undo: 204 while `scheduled` and before `sendAt`; otherwise 409 `conflict` with `issue` `expired` (window over), `sending`, `sent`, `failed` or `cancelled` |
- A send freezes the draft: `PUT`/`DELETE /drafts/:id` and a second send answer 409 (`details: [{ field: "id", issue:
  "sending" }]`) while a send is scheduled or running; an undo unfreezes it. One active send per draft (unique index).
  A draft whose send went out is never sent again (`issue: "sent"`; the worker deletes it after sending).
- `undoSeconds`: a JSON integer 0–30 (no coercion: `"5"`, `""`, `true` are 400).
- At least one recipient (`issue: "required"`), at most 100 in to + cc + bcc (`"too_many"`).
- Rate limits per user over sliding windows (`SEND_LIMITS`): per hour 100 sends, 500 recipients, 300 requests
  including cancelled ones; per day 500 sends, 2000 recipients, 1500 requests → 429 `rate_limited` with `Retry-After`
  = the longest wait among the exceeded limits, computed on the database clock; checked under a per-user advisory lock.
- The send request queues `outbox.send` in `mail_jobs` with `run_after = sendAt` in the same transaction; an undo marks
  that job done (`cancelled`). The worker moves the row `scheduled → sending` under the row lock (TASK-019-2), so an
  undo and a start never both succeed.
- Scheduled send (TASK-065, ADR-083): `sendAt` (ISO 8601) at most 365 days ahead (`issue: "too_far"`); up to 60 s in the
  past is sent at once (a slow device clock), earlier is `"past"`; both or neither of `undoSeconds`/`sendAt` →
  `"undo_seconds_or_send_at"`; checked on the database clock, stored with ms precision (= the job's `run_after`). The row
  has `scheduled = true`; the send counts toward the rate limits when it is requested. Scheduling, cancelling, a new
  time and a failure record a `draft` change (ids only), so every device refreshes Osnutki and Načrtovano. While it
  waits (or is being sent) its draft's IMAP copy is not listed in Osnutki, not counted there, not in the conversation
  (`GET /threads/:id`) and not in a thread's `draftCount` (`scheduledCopy` in `mail.queries.ts`). `PATCH`/`send-now`
  move the queued job's `run_after` with the row. Načrtovano lists failed scheduled sends for 7 days, until the draft is
  sent again or deleted. Removing a mailbox (`DELETE /mailboxes/:id`) cancels its waiting sends (`mailbox_removed`).
  MCP `send_draft` keeps the undo window only (no scheduling by apps).

## Unsubscribe (TASK-061, ADR-080)
`apps/api/src/unsubscribe/`. `MessageMeta.unsubscribe` = `{ method: one_click | mailto | link, url, address,
unsubscribedAt, unsubscribedVia }` or null (no List-Unsubscribe, or the user's own copy in Sent/Drafts). `url` is set only
for `link` (an https page), `address` only for `mailto`; the one-click URL is never sent to the client.

| Endpoint | What |
|---|---|
| `POST /api/v1/messages/:id/unsubscribe` | no body → 200 `{ via, unsubscribedAt }`; 404 another user's/unknown message; 409 `conflict` `id: no_unsubscribe`; 429 `rate_limited`; 502 `unsubscribe_failed` |

- The target is always the stored header of a message in the caller's mailboxes; a body is ignored. After success the
  message records `unsubscribed_at`/`via`, a `message` change record goes out, and a repeat answers the stored result
  without sending anything.
- `one_click` (`one-click.ts`): POST `List-Unsubscribe=One-Click` through the image proxy's guard (`media/safe-fetch.ts`
  `target` + `oneHop`; policy token `ONE_CLICK_POLICY`): https, port 443, public addresses only (every DNS answer; pinned
  connection; peer re-checked), no redirects (a 3xx counts as accepted), 5 s total, no user data, the answer's body is
  never read. Any failure is the same 502 (only the reason and status are logged, with the message id; never the URL).
- `mailto` (`mailto.ts`): first address, `subject` and `body` only (≤ 200/1000 characters, no line breaks, default
  "unsubscribe"); a draft from the receiving mailbox (text only) is created and sent with `undoSeconds: 0`
  (`DraftsService.create` + `OutboxService.send`, so the send limits apply and it lands in Sent).
- `link`: records only; the client opens the page.
- Limits: one request per user at a time (`KeyedLimiter(1, 2)`), 8 per process; `UNSUBSCRIBE_LIMITS` 30 per hour, 200 per
  day per user for one_click + mailto, counted in `audit_log` (`unsubscribe.one_click`/`unsubscribe.mailto`,
  `message:<id>`) under a per-user advisory lock.

## Meeting invitations (TASK-063, ADR-081)
`apps/api/src/invitations/`; the iCalendar reader and the REPLY writer are `@dt-mail/core` (`ical.ts`, `ical-time.ts`,
`invitation.ts`). Both endpoints need a principal; the message must be in one of the caller's mailboxes (else 404).
| Endpoint | What |
|---|---|
| `GET /api/v1/messages/:id/invitation` | the parsed invitation (`InvitationDto`): `method` (REQUEST, CANCEL, REPLY, PUBLISH, OTHER), `attachmentId`, `summary`, `location`, `start`/`end` (`allDay`, `at` = UTC instant when the zone is known, `local` = wall time as written, `timeZone` = TZID, `iana`), `cancelled`, `organizer`, `attendeeCount` (rooms and resources not counted), `recurrence` (`simple` with freq/interval/byDay/count/until, or `complex`), `occurrence`, `answers` (REPLY only, ≤ 50), `canRespond`, `respondAs` `{ mailboxId, address }`, `response` `{ partstat, state: scheduled \| sending \| sent \| invitation, outboxId }`. 404 `not_found` with `issue` `none` (no calendar part), `too_large`, `invalid` |
| `POST /api/v1/messages/:id/invitation/respond` | `{ partstat: ACCEPTED \| TENTATIVE \| DECLINED, undoSeconds: 0..30 }` → 201 `{ outboxId, sendAt, partstat }`; undo with `DELETE /outbox/:id`. 409 `conflict` with `issue` `not_request`, `cancelled`, `no_organizer`, `not_invited`, `organizer`, `no_rsvp`; 429 as for a send |
- The calendar part: the message's attachment with type `text/calendar` (preferred), `application/ics`, `text/x-vcalendar`
  or `application/x-ics`, or `application/octet-stream`/`text/plain` named `*.ics`. It is fetched from IMAP on demand
  through the attachment path (read-only SELECT, `BODY.PEEK`, the shared per-mailbox `PART_LIMITER`), at most
  `MAX_ICS_BYTES` (256 KiB) decoded, decoded by its charset, parsed, and kept parsed for 10 minutes in a 200-entry memory
  cache keyed by attachment id (after the ownership check). Nothing of it is stored or logged.
- Parser limits (`ICS_LIMITS`): 256 Ki characters, 10 000 content lines, 16 Ki characters per unfolded line, 200
  components, depth 4, 2 000 properties per component, 20 parameters per property; a repeated parameter, a quote inside
  a bare parameter value, control characters, unbalanced BEGIN/END or content after END:VCALENDAR refuse the whole object.
  Text is unescaped, cleaned of controls and capped (summary and location 500, names 200, UID 1 000 characters); at most
  500 attendees are kept (all counted). Dates from 1900 to 2200 only.
- Time zones: an IANA TZID (or the VTIMEZONE's `X-LIC-LOCATION`) through `Intl`; else the VTIMEZONE's own yearly
  STANDARD/DAYLIGHT rules (`FREQ=YEARLY;BYMONTH;BYDAY=±nDD`, `RDATE`, Outlook's Windows names); else floating (`at` null,
  shown as written with the name). A time in a DST gap moves forward; a repeated time takes the first.
- Who answers: the attendee whose address is one of the caller's active mailboxes (the message's own mailbox first).
  `canRespond` needs METHOD:REQUEST, not cancelled, an organizer that is not that mailbox, and `RSVP=TRUE` on the attendee.
- An answer (one transaction, per user and event under an advisory lock): earlier answers for the same event and
  occurrence still `scheduled` before `send_at` are cancelled (their hidden drafts soft-deleted); a hidden draft is made
  from the invited mailbox to the organizer (subject/text in the user's locale from `@dt-mail/i18n`, `reply_to_message_id`
  = the invitation when it is in that mailbox, `drafts.calendar_reply` = the REPLY); `scheduleSend` queues it like
  `POST /drafts/:id/send` (same limits, undo window, idempotency); `invitation_responses` records it. The hidden draft
  is never appended to the Drafts folder, is not returned by `GET/PUT/DELETE /drafts/:id` or MCP `list_drafts`, and is
  soft-deleted when its send is undone (`cancelScheduled`) or sent.
- The REPLY (RFC 5546 §3.2.3): `METHOD:REPLY`, the same UID, SEQUENCE and RECURRENCE-ID, DTSTAMP now, DTSTART/DTEND in
  UTC (or as dates), SUMMARY, the ORGANIZER, and only this ATTENDEE with its PARTSTAT. The worker sends it as a
  `text/calendar; method=REPLY` alternative plus `invite.ics` (nodemailer `icalEvent`, RFC 6047).
- `response`: the latest `invitation_responses` row whose outbox row is `scheduled`, `sending` or `sent` (undone and
  failed answers do not count); without one, the attendee's PARTSTAT in the invitation when it is an answer (`state:
  invitation`, given elsewhere).

## Pagination
Query `limit` 1–100 (default 50), `cursor` ≤ 512 chars. Response `{ items, nextCursor }`, `nextCursor` null on the last
page. Keyset only: `where (sort_key, id) < (…)` with an index on the same columns, never `OFFSET`.
Cursor: base64url (no padding) of `{ "v": 1, ...position }`, decoded strictly against a per-endpoint shape
(`decodeCursor(cursor, { seq: cursorField.bigint })`; checks `bigint`, `uuid`, `timestamp`): exactly the shape's keys,
version 1. Anything else → 400 `validation_failed`, `details: [{ field: "cursor", issue: "invalid" }]`. The cursor is
not a security boundary and is not signed: it carries only a position, and every query filters by tenant and user, so
an edited cursor moves only within the caller's own rows (tested with another user's cursor).

## Idempotency
Global interceptor on POST, PUT, PATCH, DELETE of **authenticated** routes; the document declares the optional
`Idempotency-Key` header and the 400/409/422 responses on each of them (not on public operations).
- Key: 1–255 printable ASCII (0x20–0x7E), else 400 `validation_failed` (`field: "Idempotency-Key"`).
- Scope: tenant + `user:<id>` (lower-cased). Request hash: SHA-256 over method, route template (`/api/v1/x/:id`,
  also stored in `route`), the concrete path with its query, and the body as canonical JSON (keys sorted). The same key
  on another target or query is a reuse (422), never a replay of the other target's response.
- First request: row `in_progress`, handler runs; status < 500 → row `completed` with status and body (stored as
  `json`, so the replay has the same key order); thrown error (also a 4xx such as validation) or 5xx → row deleted, a
  retry runs again.
- Repeat: same hash + completed → stored status and body, header `Idempotent-Replayed: true`, handler not run; same
  hash + in progress → 409 `idempotency_in_progress`; other hash → 422 `idempotency_key_reuse`; expired (24 h) → row
  replaced, handler runs. An `in_progress` row older than 120 s (`IN_PROGRESS_LEASE_SECONDS`) is abandoned (process
  died) and claimed again; if storing the outcome fails, the row is deleted. Handlers that run longer than the lease
  can run twice on a retry.
- Not stored: headers set at runtime and streamed bodies (`StreamableFile`); mutating handlers return plain JSON.
- Public routes (no principal) ignore the header: a shared anonymous scope would let one caller replay another's
  response (a sign-in response holds a session).
- Rows: `idempotency_keys` (`database.md`). Cleanup `deleteExpiredIdempotencyKeys` is scheduled by TASK-024 (open).

## Sync
`GET /api/v1/sync?cursor=&limit=` (auth required, `no-store`): the caller's change records with `seq` after the
cursor, ascending; `limit` 1–500 (default 200). Response `{ changes: [{ seq, entity, entityId, op, at }], cursor,
hasMore }`. No cursor → from the start. `cursor` is always returned: the last change's position, or the request's
cursor when there was nothing new. `hasMore: true` → call again right away. Writers append with `recordChange` from
`@dt-mail/db` in the transaction of the data change (stream B).

### Live: `GET /api/v1/sync/events` (TASK-017, ADR-042)
Server-sent events that say "there are new change records"; the client then replays `GET /sync` from its cursor.
- Signal: `recordChange`/`recordChanges` send Postgres `NOTIFY dt_changes '<tenant>:<user>:<seq>'` in the writer's
  transaction (delivered only after commit, in commit order; one per user and transaction, the highest seq). Each api
  process has one LISTEN connection (`listenChanges` = `listenChannel("dt_changes")`, reconnect 1 s → 30 s; the worker
  uses the same listener for `dt_sync_now`, TASK-071) and `RealtimeHub` hands each notice to the
  open streams of that tenant + user only. No mail content anywhere in this path.
- Auth: as any route (cookie or bearer, the global `AuthGuard`); no CSRF token. Same-origin only: `Sec-Fetch-Site:
  cross-site`, `Origin: null` or an `Origin` of another host → 403 `forbidden`. At most 8 streams per user per api
  process → 429 `rate_limited`.
- Body (`text/event-stream; charset=utf-8`, `Cache-Control: no-store, no-transform`, `X-Accel-Buffering: no`):
  `retry: 3000`, then `event: ready` `data: {"cursor":"…"}` (the user's newest change, a `GET /sync` cursor), then
  `event: changes` `data: {"seq":"…"}` and `event: resync` `data: {}` (notices may have been lost: the listener
  reconnected, or one came while the stream opened), `: ping` every 25 s.
- The session is re-checked every 60 s (revoked or expired session, revoked device, inactive user → the stream ends);
  the check does not move the idle expiry. A stream with more than 64 KB unsent is cut. On shutdown every stream ends.
- Behind Caddy: the prod block passes it unchanged (`docs/SERVER.md` §B.1).

## Health
`GET /api/v1/health`: `select 1` with a 2 s timeout. The api's pool sets a server-side `statement_timeout` of 10 s
and TCP keepalive, so stalled pings cannot pin all connections. 200 `{ status: "ok", …, checks: { db: "ok" } }` or 503
`{ status: "degraded", …, checks: { db: "fail" } }` without error text. The deploy smoke check needs 200 and `ok`.

## Contacts (TASK-039, ADR-055)
`GET /api/v1/contacts/suggest?q=&limit=` (`apps/api/src/contacts`) → `{ items: [{ address, name }] }`, best first;
`Cache-Control: no-store`. `q` 1–200 characters (else 400), `limit` 1–20, default 8. Matches the start of the address or
of any word of the name, ignoring case and accents. People the user sent to rank first, then people who only wrote to
them; by count and recency (`rankContact`). Left out: the caller's own addresses, no-reply-like and bulk senders unless
sent to (`AUTOMATED_LOCAL_PARTS` in `@dt-mail/core`). Scoped by tenant, user and the caller's mailboxes (`scopeOf`; a mailbox
being removed is out). Neither `q` nor the result is logged. Tests: `contacts.int.test.ts`, `pnpm test:load:contacts`
(worst p95 25 ms on 50k messages). Status: Built.

## Announcements (TASK-052, ADR-073)
`GET /api/v1/announcements/dismissed` → `{ ids: string[] }` (the caller's closed announcements, oldest first, `no-store`).
`PUT /api/v1/announcements/:id/dismissal` → 204, idempotent (the first closing time stays); `id` matches
`^[a-z0-9][a-z0-9-]{0,63}$` (else 400), at most 200 per user (400 `too_many`), cross-site write 403. Status: Built.

## Folder management (TASK-067, ADR-084)
`apps/api/src/folders/`. Every call changes the IMAP server first, over the api's own short session (sealed credential,
pinned server profile, imapflow logger off; one operation per mailbox at a time per process), then the `folders` rows
under the mailbox's folders lock, stamps `mailboxes.folders_changed_at` (folder discovery drops older LIST answers) and
records `label` changes; audit `folder.created|renamed|deleted` with the id. JSON and same-origin as every write.
| Endpoint | Behaviour |
|---|---|
| `POST /api/v1/folders` | `{ mailboxId, name, parentId? }` → 201 `FolderDto`. CREATE under the personal namespace prefix or inside the user folder `parentId` (same mailbox), then SUBSCRIBE; the row is created (or adopted when discovery listed it meanwhile) with the server's UIDVALIDITY |
| `PATCH /api/v1/folders/:id` | `{ name }` → 200 `FolderDto`, same id. RENAME in place; the subfolders' paths follow; subscriptions move to the new names; mail, rules, pending moves keep the id. The same name (decoded) is a no-op; a case-only change is allowed |
| `DELETE /api/v1/folders/:id` | → 200 `{ disabledRules }`. Only an empty user folder without subfolders: no location or pending move here, STATUS 0 messages and no child in the server's LIST. UNSUBSCRIBE + DELETE (NONEXISTENT = already gone), the row is deleted, rules moving into it are turned off |

Errors: 400 `validation_failed` `name`/`blank|too_long|delimiter|invalid_character|reserved` (`folderNameIssue` in
`@dt-mail/core`: trimmed NFC, ≤ 100 characters, path ≤ 250, not the delimiter, no `*` `%` or control characters, not
INBOX at the top level), `parentId`/`unknown`; 404 for another user's mailbox or folder; 409 `conflict` with
`details[0].issue`: `folder_exists` (case-insensitive, also the server's ALREADYEXISTS), `folder_protected` (role folders,
INBOX), `parent_protected`, `no_hierarchy`, `folder_gone` (renamed while deleted elsewhere), `folder_not_empty`,
`folder_has_subfolders`, `refused` (any other NO of the server); 429 when five operations wait for one mailbox; 503 for a
paused mailbox, a missing credential or server profile, or no connection. A name the server refuses as UTF-8 (Dovecot 2.4
wants modified UTF-7 even after ENABLE UTF8=ACCEPT) is sent once more in modified UTF-7 and stored as such.

## Rules and blocked senders (TASK-060, ADR-079)
`apps/api/src/rules/` (`RulesService`; the engine itself is `@dt-mail/db` `rules.ts`, shared with the worker). All
responses `no-store`; writes need JSON and are refused cross-site (403); another user's id is 404 and changes nothing.
- `GET /api/v1/rules` → `{ items: Rule[] }` in order. `Rule`: `id`, `mailboxId` (null = every mailbox), `enabled`,
  `position`, `conditions { from, to, subject, hasAttachment }`, `actions { markRead, star, moveTo, folderId }`
  (`moveTo` archive | spam | trash | folder | null; `spam` is stored as the `junk` role), `folderMissing`, times.
- `POST /api/v1/rules` (body as `Rule` without ids/times, plus optional `applyToExisting`) → 201 `Rule` + `queued` (the
  existing Inbox messages queued for it: newest ≤ 1000 per mailbox in scope, then the `rules.apply` job). Last in the
  order. 400 with field/issue: `conditions`/`required` (blank text counts as none), `actions`/`required`,
  `mailboxId`/`unknown` | `required_for_folder`, `actions.folderId`/`required` | `unknown` (not the rule's mailbox, Inbox,
  Drafts, Sent, missing, not selectable) | `not_allowed`, `rules`/`too_many` (100).
- `PUT /api/v1/rules/{id}` replaces conditions, actions, mailbox and `enabled`; the position stays. `DELETE
  /api/v1/rules/{id}` → 204 (decisions already queued are still applied). `PUT /api/v1/rules/order { ids }` → the list;
  `ids` must be every rule of the caller once (400 `ids`/`mismatch`).
- `GET /api/v1/blocked-senders` → `{ items: { id, kind, value, createdAt }[] }` newest first. `POST
  /api/v1/blocked-senders { address, wholeDomain? }` → 200 entry, idempotent (an existing entry is returned); the address
  is trimmed and lower-cased; 400 `address`/`invalid` | `own_address` | `own_domain` (the domain of, or a parent domain
  of, any of the caller's mailbox addresses) | `too_many` (1000). `DELETE /api/v1/blocked-senders/{id}` → 204.
- Audit: `rule.created|updated|deleted|reordered`, `sender.blocked|unblocked` with `rule:<id>` / `sender:<id>`. Status:
  Built.
## Reply reminders (TASK-064, ADR-082)
`GET /api/v1/nudges[?mailboxId=|?domain=]` → `{ items: [{ id, messageId, sentAt, dueAt, thread: ThreadSummary }] }`: the
caller's active reminders, newest first, at most 20; checked at read time too (the user's message is still the
conversation's newest non-draft message, nothing of it in Trash or Spam, reminders on). Scope as `GET /threads` (foreign
mailbox or unknown domain 404). `PUT /api/v1/nudges/:id/dismissal` → 204, idempotent, 404 when not the caller's, cross-site
403; records a `thread` change. `GET /api/v1/nudges/settings` → `{ days }`; `PUT` the same body (`days` ∈ 0, 2, 3, 5, 7,
else 400; JSON only; 0 clears the active reminders). `POST /threads/actions` `archive`, `trash`, `spam` and `move` also
dismiss the reminders of those threads. Status: Built.

## Automatic reply (TASK-083, ADR-091)
`GET /api/v1/auto-reply` → `{ enabled, startsAt, endsAt, subject, body, mailboxes: [{ mailboxId, subject, body }], active
}` (off and empty when never set; `active` = on, inside the window now, at least one mailbox). `PUT /api/v1/auto-reply`
with the same fields but `active` replaces the setting (JSON only, cross-site 403): `subject` ≤ 200 single line (empty =
"Re: <original subject>"), `body` ≤ 10,000 plain text, a mailbox's `subject` and `body` both null (shared text) or both
set (its own); mailboxes left out stop answering. 400 `validation_failed` issues: `mailboxes` unknown_mailbox (not the
caller's) / duplicate / required (on without a mailbox), `body` required (a mailbox using the shared text and it is
empty), `subject` single_line, `mailboxes.subject` single_line, `mailboxes.body` paired / required, `endsAt`
before_start / past (switched on and already over). Switching it on or changing a text starts a new period (every sender
may get one reply again). Audit `autoreply.updated` (`user:<id>`). Status: Built.

## Web Push (TASK-022-4, ADR-058)
`apps/api/src/push`, all `Cache-Control: no-store`, the caller's own data only (another user's device or mailbox → 404),
mutations with CSRF (cookies) and same-origin checks:
- `GET /push/settings` → `{ publicKey, hideContent, mailboxes: [{ mailboxId, address, enabled }] }`; `publicKey` null while
  the server has no VAPID key (`DT_VAPID_KEY_FILE`, `push.md`). `PATCH /push/settings` `{ hideContent?, mailboxes? }` (all or
  nothing).
- `GET /push/targets` → `{ items: [{ id, kind, label, createdAt, lastSuccessAt, failing, stale }] }` (never the endpoint).
  `POST /push/targets` `PushSubscription.toJSON()` → 201 target; only the browsers' push services (400 `endpoint`/
  `not_allowed`), valid P-256 keys (400 `keys`/`invalid`), 503 without a key; an endpoint stored for another user moves to the
  caller; 20 devices per user (least recently used goes), 30 calls per hour (429 + `Retry-After`). `DELETE /push/targets/:id` 204.
- `POST /push/test` → 202, queued for the worker; 409 without devices; 5 per 10 minutes.
Label from the User-Agent ("Safari · iPhone"), the User-Agent itself is not stored. Tests: `push.int.test.ts`. Status: Built.

## AI (TASK-026, ADR-014, ADR-059)
`apps/api/src/ai`, all `Cache-Control: no-store`, the caller's own settings only, writes with CSRF (cookies) and same-origin
checks. A key is never returned (only `"Anthropic ••••last4"`, `"OpenAI ••••last4"` or `"<host> ••••last4"`) and never logged; prompts and completions are never logged.
- `GET /ai/settings` → `{ mode, choice, ready, reason, provider: anthropic|openai, key: { label, source } | null,
  endpoint: { baseUrl, modelFast, modelSmart } | null (own OpenAI-compatible row; null fields = default),
  openaiDefaults: { baseUrl, modelFast, modelSmart }, managedAllowed, managedAvailable, usage: { periodStart, periodEnd,
  byokTokens, managedTokens, managedQuota } }`.
- `PUT /ai/settings` `{ mode?: off|byok|managed|null, apiKey?, removeKey?, provider?: anthropic|openai, baseUrl?, modelFast?,
  modelSmart? }` (TASK-073: changing the provider with a stored key needs `apiKey` → else 400 `apiKey`/`required`; endpoint
  fields only for `openai` → else 400 `<field>`/`openai_only`; base URL SSRF guard → 400 `baseUrl`/`invalid`|`not_https`|
  `port`|`not_allowed`|`unresolvable`; empty or null = default): a new key is checked with the provider first
  (422 `ai_key_invalid`, nothing stored), then sealed; `byok` without any key → 400 `mode`/`no_key`; `managed` without the
  plan → 400 `mode`/`managed_not_allowed`; removing the last key turns own-key mode off. Key checks: 10 per hour (429).
- `POST /ai/test` `{ apiKey?, provider?, baseUrl? }` → `{ ok, label }`: checks the given key (not stored; at the provider and
  base URL given, else the caller's) or the stored one at its own endpoint (409 without one).
- `POST /ai/ping` `{ modelClass? }` → `text/event-stream` (`delta`, `done` or `error`, `: ping`): a short answer through the
  gateway with the caller's mode, metered as `ping`. Refusals before the stream are JSON errors (`ai_off`, `ai_quota_exceeded`,
  `rate_limited`, `unavailable`). Helper for features: `sendAiStream` in `ai/sse.ts`. `done` carries `omittedBlocks` and
  `cut` (context cap, ADR-061).
- TASK-028 (`assist.controller.ts`), same streaming and refusals, plus 404 for a thread or message that is not the caller's:
  `POST /ai/summarize { threadId, locale?: sl|en }` (fast); `POST /ai/draft-reply { threadId?, messageId? (one required; `messageId` alone finds its thread), instruction (1–1000),
  tone?: neutral|formal|friendly|brief }` (smart); `POST /ai/rewrite { text (1–30000), action:
  shorten|expand|formal|friendly|fix|translate, targetLanguage? }` (smart, `fix` fast; `targetLanguage` only and always with
  `translate`). Details in `ai.md` §Features. A summary that ends with `done` is stored (TASK-028b): `GET /ai/summary?threadId`
  → `{ summary: { text, createdAt, language, basedOnMessageId, omittedBlocks, newMessages } | null }` (the caller's own; 404
  for a foreign thread; `Cache-Control: no-store`; no tokens).
- TASK-029 (`assistant.controller.ts`): `POST /ai/assistant { messages: [{ role: user|assistant, text (1–8000) }] (1–30,
  first and last the user's), mailboxId? | domain?, tz? }` (smart, metered `assistant` per model call). Scope as in `GET
  /threads` (404 for another user's mailbox or a domain without the caller's mailboxes). Besides `delta` the stream carries
  `tool` `{name, phase, ok?}`, `source` `{threadId, mailboxId, subject, from, date}`, `draft` `{draftId, mailboxId, replyToMessageId, to,
  subject, excerpt, newRecipients}` and `proposal` `{id, action, threadIds, threads, folderId, folderName}`; `done` is `{stopReason, limit,
  steps, inputTokens, outputTokens, model, mode}`. Nothing is sent, moved or deleted: a proposal is confirmed by the client
  with `POST /threads/actions`. Details in `ai.md` §Assistant.
Tests: `ai.int.test.ts`, `gateway.int.test.ts`, `assist.int.test.ts`, `assistant.int.test.ts`. Status: Built.
