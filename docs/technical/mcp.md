# MCP server and its authorization server

Status: **Built** (TASK-042-1a: authorization server, consent and connected-apps API; 042-1b: consent page, settings
section and well-known routes in the web app, its own PR). **Built** (042-2 … 042-4): the MCP endpoint `/api/mcp` with
the read, draft and signature tools. **Built** (TASK-042c): `send_draft` behind the opt-in scope `mail.send` and the
account switch (ADR-076, §Sending below). Decisions: ADR-068 and its amendment, ADR-076. Spec:
`docs/tasks/TASK-042-mcp-server.md`, `docs/tasks/TASK-042c-mcp-send.md`.

## What it is
A user connects an AI client (Claude custom connector, Claude Code, another MCP client) to their DT Mail. The client
finds the authorization server from the MCP endpoint, registers itself (DCR) or is known by its metadata document (CIMD),
sends the user's browser to DT Mail's consent page, and receives a short-lived access token and a rotating refresh token.
The user sees and revokes every such grant in Settings → Povezane aplikacije.

## Endpoints

| Path | Served by | Auth | Notes |
|---|---|---|---|
| `/.well-known/oauth-protected-resource/api/mcp` (and without the suffix) | web (route handler) | public | RFC 9728; resource = `<origin>/api/mcp` |
| `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration` | web (route handler) | public | RFC 8414; issuer = `<origin>` |
| `/api/v1/oauth/metadata/{protected-resource,authorization-server}` | api | public | the same documents (`@dt-mail/core` builds both) |
| `POST /api/v1/oauth/register` | api | public | RFC 7591, public clients only, 10/h per IP, 200/day per tenant |
| `GET /api/v1/oauth/authorize` | api | public | validates, stores a 10-min request, 302 → `/oauth/consent?r=…` |
| `GET /api/v1/oauth/requests/:id`, `POST …/decision` | api | **cookie session** (+ CSRF) | the consent page; bound to the first user who opens it |
| `POST /api/v1/oauth/token` | api | public | `authorization_code` (PKCE S256) and `refresh_token` (rotating); 30/min per IP + client |
| `POST /api/v1/oauth/revoke` | api | public | RFC 7009; refresh token → whole grant |
| `GET /api/v1/connected-apps`, `DELETE /api/v1/connected-apps/:id` | api | session or native token | list and revoke; also returns the connector URL and `sendEnabled` |
| `DELETE /api/v1/connected-apps/:id/scopes/:scope` | api | session or native token | removes one scope (not `mail.read`) from the grant and its live tokens (TASK-042c) |
| `PUT /api/v1/connected-apps/send`, `GET /api/v1/connected-apps/sends` | api | session or native token | the account switch for app sends; app sends still in their undo window (TASK-042c) |

The origin is built from the request's `Host` (`originFromHost`: https, http only for loopback in development), never
from `X-Forwarded-Host`. The tenant is resolved from the same host as for every other request. The OAuth protocol
endpoints answer RFC errors (`{error, error_description}`), are excluded from OpenAPI, and send `Cache-Control: no-store`.
An authorize request with an unknown client or an unregistered redirect URI shows a plain error page and never redirects.

## Tables (migrations 0041, 0044)
`oauth_clients` (DCR rows and cached CIMD documents), `oauth_requests` (pending consents, id stored hashed),
`oauth_grants` (connected apps), `oauth_codes` (60 s, single use), `oauth_tokens` (access 15 min, refresh 60 days idle
and at most 180 days from consent). Every secret (request id, code, access and refresh token) is 32 random bytes,
base64url, stored only as `sha256("dt-mail/mcp-<kind>/v1|" + value)`; the kinds can never be confused with each other
or with cookie and native tokens (`sessions`). Cleanup of expired rows and unused DCR clients (24 h without a grant)
runs from the register and authorize paths at most every 10 minutes per process.
Migration 0044 (TASK-042b, ADR-071) adds `oauth_clients.token_endpoint_auth_method` (`none` | `private_key_jwt`),
`jwks_uri` and `token_endpoint_auth_signing_alg`, and `oauth_assertion_jtis` (the SHA-256 of each accepted client
assertion's `jti`, `sha256("dt-mail/oauth-jti/v1|" + jti)`, kept until the assertion's `exp` + 30 s; same cleanup).

## Lifecycle rules
- PKCE S256 only; `plain` or a missing challenge is refused before any code exists.
- A code is redeemed once; a second redemption revokes the grant (`code_reuse`).
- A refresh token rotates on every use. The rotated token still works for 30 s (lost response): a replay revokes the
  pair issued at its first use (and anything issued from that pair) before one new pair is issued, so the grant never
  has two live chains; after 30 s its use revokes the grant and every token of it (`token_reuse`). Scope may be narrowed on refresh, never widened.
- `resource` (RFC 8707) must be `<origin>/api/mcp` when sent (case-insensitive scheme and host); tokens carry it, and
  `verifyAccessToken` checks it, the tenant, the grant, the user's status and expiry on every call.
- Revocation (connected apps, RFC 7009, suspended user) counts from the next request.

## CIMD
A `client_id` that is an https URL with a path is fetched by `fetchClientMetadata` through the image proxy's SSRF guard
(`fetchRemoteImage`): public addresses only (every DNS answer checked and the connection pinned), port 443, no
redirects, ≤ 16 KB (TASK-042b; ChatGPT's is ~0.7 KB), 5 s. The document must name its own URL as `client_id`, list 1–10
redirect URIs by our rules, contain no `client_secret`, and name `token_endpoint_auth_method` `none` (or omit it) or
`private_key_jwt` (below); `client_secret_*` and other methods are refused. `grant_types` must include
`authorization_code`; other grants it names (ChatGPT's `urn:ietf:params:oauth:grant-type:jwt-bearer`) are ignored and
never served. Cached by `Cache-Control: max-age`, clamped to 5 min – 24 h. A `web` client with loopback redirect URIs is
refused (OIDC rule); a DCR client without `application_type` and with a loopback redirect is `native`.

**Why a document is refused** — the authorize error page says `invalid_client: the client metadata document could not be
used (<reason>)` and the api logs `{"event":"oauth_cimd_refused","tenant":…,"client_id":<URL>,"reason":…}` — ids and
the reason only, never document contents: `fetch_blocked` (SSRF guard: non-public address, other port),
`fetch_timeout`, `fetch_redirect`, `fetch_http_3xx|4xx|5xx` (status class), `fetch_failed`, `too_large`, `not_json`,
`client_id_mismatch`, `redirect_uris`, `client_secret`, `unsupported_auth_method`, `jwks_uri`, `signing_alg`,
`grant_types`, `web_loopback_redirect`.

## private_key_jwt clients (TASK-042b, ADR-071)
A CIMD document with `token_endpoint_auth_method: "private_key_jwt"` (ChatGPT) must give a `jwks_uri` that is https on
exactly the `client_id`'s host (default port, no userinfo, query or fragment), and may give
`token_endpoint_auth_signing_alg` `RS256` or `ES256`. Authorize and consent are unchanged (PKCE S256 still required). At
the token endpoint (`authorization_code` and `refresh_token`), `OauthService.authenticatedClient` requires
`client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer` and a `client_assertion` (compact JWS,
≤ 8 KB) and checks, in order (`client-auth.ts`): alg RS256 | ES256 (never `none`/HS*; equal to the document's alg when
it names one; `crit` refused; `jku`/`jwk`/`x5u` ignored) → `iss` = `sub` = client_id → `aud` the token endpoint URL or
the issuer (string, or an array of only those) → `exp` in the future (30 s skew) and ≤ 5 min away, `exp − iat` ≤ 5 min,
`iat`/`nbf` not in the future → `jti` present → key from the client's JWK Set (by `kid`; without a kid only when one key
fits) → signature (`node:crypto`; ES256 as R‖S) → `jti` stored (a second use is refused). Keys: RSA ≥ 2048 bits or EC
P-256, `use` absent or `sig`. Any failure is 401 `invalid_client` with `client authentication failed (<check>)`, logged
as `oauth_client_auth_failed` with tenant, client_id and the check. Client authentication runs before the code or
refresh token is touched, so a refused request does not use up a code. Without `client_id` in the body, the assertion's
`sub` names the client. A public client (`none`, every DCR client) that sends an assertion is refused.

JWK Sets are fetched through the same SSRF guard (443, public addresses, no redirects, ≤ 32 KB, 5 s), cached in the api
process for 5 min (a failed fetch for 30 s); an unknown `kid` forces one refetch (key rotation), at most 6 forced
refetches a minute per URI; concurrent fetches share one request. The AS metadata advertises
`token_endpoint_auth_methods_supported: ["none", "private_key_jwt"]` and
`token_endpoint_auth_signing_alg_values_supported: ["RS256", "ES256"]`. The `jwt-bearer` grant is not served.

## Consent page (`apps/web/app/oauth/consent`)
Signed-out users go through `/sign-in?next=/oauth/consent?r=…` (`safeNext` accepts exactly that shape). The page shows the
self-declared name with "Ni preverjeno", the redirect host large, the registration date, a warning for loopback-only
clients, the account and mailbox count, the scopes (mail.read fixed) and a privacy note. "Zavrni" is the primary button,
has focus and is the form's default (Enter); Escape denies too. `next.config` sends `frame-ancestors 'none'` and
`X-Frame-Options: DENY` for `/oauth/*`.

## Logging and privacy
Nothing here logs tokens, codes, client assertions, document contents, client names, redirect URIs, addresses or IPs (DCR
keeps only a SHA-256 of the IP). Refusals of a client are logged with tenant id, the CIMD client_id URL and the failed
check only (TASK-042b).
Mail a connected client reads goes to that client's provider by the user's choice; the privacy-policy text is in the
task spec (§Privacy).

## Tests
`apps/api/src/oauth/oauth.int.test.ts` (flow over HTTP: DCR, authorize errors, consent binding and CSRF, token errors,
code reuse, rotation and theft, hashing, tenant/resource binding, suspended user, connected apps, RFC 7009, CIMD
caching), `private-key-jwt.int.test.ts` (ChatGPT's document: happy path with a local RSA key and a stand-in JWKS,
every assertion refusal, jti replay, kid rotation, refused documents and their reasons, jwt-bearer grant, one connection
per app), `client-auth.test.ts` (parse, keys, claims, cache), `cimd.test.ts` (SSRF: loopback, private, link-local,
rebinding, redirect, size, status class; document rules incl. ChatGPT's), `redirect.test.ts`,
`packages/core/src/oauth.test.ts`, `apps/web/app/_lib/oauth/well-known.test.ts`, `apps/web/e2e/oauth-consent.spec.ts`.

## MCP endpoint (`/api/mcp`, TASK-042-2)
`apps/api/src/mcp`: `mcp.controller.ts` (HTTP front: tenant, Origin, bearer, scope challenge), `mcp.handler.ts` (the
SDK's `createMcpHandler` with one low-level `Server` per request), `tools.ts` (tool definitions over the shared
`apps/api/src/mail-tools/read.ts`, which `GET /threads` and the in-app assistant use too), `usage.ts` (`mcp_usage` and the
per-grant limits). The route is excluded from the `/api/v1` prefix and from OpenAPI; its JSON body parser allows 256 KB.

| Request | Answer |
|---|---|
| no / unknown / expired token, a cookie or a native token | 401, `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/api/mcp", scope="mail.read drafts.write settings.signature mail.send"` (+ `error="invalid_token"` when a token was sent) |
| `Origin` other than the tenant's origin | 403 |
| `tools/call` of a tool outside the token's scopes | 403, `WWW-Authenticate: Bearer error="insufficient_scope", scope="…", resource_metadata="…"` |
| body over 256 KB | 400 `validation_failed` (the app maps 413) |
| 2025-era request (`initialize` …) | stateless legacy serving; GET/DELETE 405 |
| 2026-07-28 request (envelope in `_meta`) | modern serving, `server/discover` |

Tools (scope `mail.read`, read-only): `list_mailboxes`, `list_folders`, `list_threads` (inbox, sent, drafts, archive,
starred, unread, trash, junk or a folder id; cursor pages), `search_mail` (the app's search operators), `get_thread`
(`messageText`: a reply's quoted history left out, a forwarded message kept with its From/Date/Subject lines, TASK-081;
6,000 characters per message, 30,000 per thread, oldest left out first; attachment names and sizes only). Results are
`structuredContent` plus the same JSON as text, with a `notice` that mail content is untrusted; tool errors are
`isError` results with a code (`not_found`, `validation_failed: field: issue`, `rate_limited: retry after N s`).
Limits: 60 calls a minute and 1,000 an hour per grant (counted in `mcp_usage`, refused calls not counted).
`mcp_usage` keeps tenant, user, grant, tool, outcome, result count and duration; rows older than 90 days are deleted by
`deleteOldUsage` (to be scheduled with TASK-024's cleanups).

### Test with a real client
`apps/api/src/mcp/mcp.int.test.ts` uses `@modelcontextprotocol/client` 2.4.0: DCR, PKCE authorization, consent through
the session API, token exchange and refresh with the library's helpers, then tools in the legacy and the 2026-07-28 era.
`apps/web/e2e-stack/mcp.spec.ts` (stack E2E, `pnpm test:e2e:stack`) covers the whole path the way an AI app runs it: the
client starts at `/api/mcp`, follows the 401 to `/.well-known/*` on the web container behind the one-origin proxy,
registers (DCR), the browser signs in and allows on the consent page (loopback warning shown), the client finishes PKCE
and calls tools, and the app is listed in Settings. The spec loads `@modelcontextprotocol/client` from `apps/api` (its
approved dev dependency), so the web app has no new dependency.

### Draft tools (TASK-042-3, scope `drafts.write`)
`create_draft`, `update_draft`, `discard_draft`; `list_drafts` needs only `mail.read`. Drafts go through `DraftsService`
(the normal path: Osnutki, IMAP APPEND by the worker) with `drafts.mcp_grant_id` set to the calling grant; nothing ever
reaches the outbox or SMTP. `update_draft` and `discard_draft` find only drafts with the caller's own `mcp_grant_id`
(drafts made in DT Mail or by another app are "not found"); a draft being sent answers `conflict`. The body is plain text
turned into paragraphs (`textToHtml`), so no client HTML reaches a draft. Reply defaults, address rules and
`newRecipients` (addresses the user never wrote to and that are not in the answered message) are shared with the in-app
assistant (`apps/api/src/mail-tools/drafts.ts`). At most 30 drafts an hour per grant (`mcp_usage`, tool `create_draft`).

### Signature tools (TASK-042-4, scope `settings.signature`)
`get_signature` (all the user's mailboxes or one: stored HTML, plain text by `signatureText`, `onNew`, `onReply`) and
`set_signature` (`html` or plain `text`, optional `onNew`/`onReply`; empty removes it). Both go through
`SignaturesService` (TASK-041, ADR-067): own mailboxes only, `sanitizeSignatureHtml`, 10 KB after cleaning, audit and a
`mailbox` change record so other devices refresh. The result says `cleaned: true` when the stored HTML differs from what
was sent. At most 10 saves an hour per grant.
**HTML signatures (TASK-041b, ADR-070):** `set_signature` takes `mode` (`simple` | `html`; left out, the stored mode
stays; plain `text` is always simple); `html` mode keeps tables and inline styles (≤ 32 KB after cleaning) and
`cleaned` then means "something was removed" (the cleaner reorders attributes). `get_signature` returns `mode`. Drafts
carry an HTML signature as its marked block `<div data-dt-signature="html">` (`signatureBlock`), its text by
`signatureText`.
**Drafts carry the signature** (ADR-067: paths other than the composer insert it themselves): `create_draft` adds the
mailbox's signature below the body when the mailbox's option for that kind (new / reply) is on, HTML and text alike;
`update_draft` with a new body adds it again. The in-app assistant's `prepare_draft` follows the same rule (shared
`draftInput`, coordinator's request in 042-4).

### Automatic reply tools (TASK-083, ADR-091, scope `settings.auto_reply`)
`get_auto_reply` (the setting as `GET /auto-reply` returns it, each mailbox with its address) and `set_auto_reply`
(`enabled`, `startsAt` / `endsAt` ISO 8601 or null, `subject`, plain `body`, `mailboxes: [{ mailboxId, subject?, body? }]`;
fields left out keep the stored value, a mailbox without `subject`/`body` uses the shared text). Both go through
`auto-reply.store.ts` (the api's rules and issues), at most 10 saves an hour per grant. The scope is a default scope (not
opt-in), consent "brala in nastavljala vaš samodejni odgovor ob odsotnosti"; an app connected before TASK-083 has to be
connected again to get it. The description asks the assistant to confirm the text, mailboxes and dates with the user and
never to put mail content into it (the worker sends that text to whoever writes).

### Sending (TASK-042c, ADR-076, scope `mail.send`)
Off twice by default: the scope is opt-in (`OAUTH_OPT_IN_SCOPES`; offered on consent unticked, granted only when the
decision names it) and the account switch `users.mcp_send_enabled` must be on. `send_draft {draftId}` calls
`OutboxService.send(p, draftId, DT_MCP_SEND_UNDO_SECONDS (default 60), AppSendRules)`: in one transaction it share-locks
the user and grant rows, checks grant live + scope + switch + user active, the draft's `mcp_grant_id` (else 404), ≤ 10
recipients, none of the user's mailbox addresses (`own_mailbox`), the user's send limits and the grant's (10 requests/h,
50/day, cancelled included; `apps/api/src/mcp/app-sends.ts`), then inserts the outbox row with `mcp_grant_id`, the
`outbox.send` job, a `push_events` row (kind `app_send`), an audit row and a `draft` change (live sync → the web's
`app-sends` query). The answer says `status: "scheduled"`, `sent: false`, `sendsAt`.
Cancelling: the user's Razveljavi is `DELETE /api/v1/outbox/{id}`; `cancelAppSends` cancels every `scheduled` app send of
a grant (revoke of any reason, scope removal) or of a user (switch off), with the mail job, an audit row and a draft
change. The worker re-checks before `scheduled → sending` and cancels with `app_not_allowed` when the right is gone.
Push: the dispatcher sends `app_send` events at once (no settle wait), reads app name and subject from the outbox row's
grant and draft only while the send still waits, `appSendPayload` in `@dt-mail/push` (subject hidden with "Skrij
vsebino"). Web: `AppSendsNotice` (fixed at the top of the mail view; seconds left, new recipients, Razveljavi),
Consent (`mail.send` unticked + warning), ConnectedAppsSection (switch, "Odvzemi pravico pošiljanja").
Tests: `apps/api/src/mcp/send.int.test.ts`, `apps/worker/src/jobs/send.int.test.ts` (app send guard),
`apps/web/e2e/mcp-send.spec.ts`, `apps/web/e2e-stack/mcp.spec.ts` (Mailpit receives an app's send after a 5 s window).
