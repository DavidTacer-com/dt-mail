# TASK-042 feedback

## Models used (part — tier — subagent yes/no)
- Design (ADR-068, spec) — high — one web-fetch subagent for Claude's connector docs.
- 042-1 OAuth server, consent, connected apps — high — no subagent.

## Pipeline (CI duration, deploy duration, runs triggered)
- Design PR #156: docs only, `ci-ok` green (path-filtered, nothing else ran).
- 042-1: see the PR's CI run.

## 042-1 — What I implemented
Split into two PRs to stay near the size rule: **042-1a** (api, migration, core, docs) and **042-1b** (web: well-known
routes, consent page, settings section, e2e). The outputs below were taken on the combined tree before the split.
- Spec re-check against the MCP specification repository (2026-07-28 and 2025-11-25), recorded as the ADR-068 amendment:
  offline_access only in AS metadata, a localhost-only warning on consent, DCR `application_type`, two transport eras on one
  endpoint (for 042-2).
- Migration `0041_oauth`: `oauth_clients`, `oauth_requests`, `oauth_grants`, `oauth_codes`, `oauth_tokens`.
- `@dt-mail/core` `oauth.ts`: scopes, origin from Host, the RFC 9728 and RFC 8414 documents, the MCP 401 challenge.
- `apps/api/src/oauth`: DCR, CIMD (through the image proxy's SSRF guard), authorize, consent API, token endpoint (PKCE
  S256, rotation with 30 s grace and theft revocation, code reuse revocation, resource binding), RFC 7009 revocation,
  `verifyAccessToken` for the MCP endpoint, connected apps list and revoke, opportunistic cleanup.
- `safe-fetch.ts`: optional request headers and the upstream `Cache-Control` (used by CIMD; image proxy unchanged).
- Web: `.well-known` route handlers, consent page (`/oauth/consent`, "Zavrni" primary and focused, Enter/Escape deny,
  loopback warning, registration date, scope checkboxes, `frame-ancestors 'none'`), Settings → Povezane aplikacije with the
  connector URL and confirmed revoke, `safeNext` accepts the consent URL, sl/en strings.

## Files changed (path — why)
- `packages/db/src/migrations/0041_oauth.ts`, `migrations/index.ts`, `schema.ts` — tables and types.
- `packages/core/src/oauth.ts` (+ test), `index.ts` — shared documents and helpers.
- `apps/api/src/oauth/*` — authorization server (service, controllers, DTOs, CIMD, redirect rules, tokens, limiter) + tests.
- `apps/api/src/app.module.ts` — module registration.
- `apps/api/src/media/safe-fetch.ts` — headers/cache-control options.
- `apps/web/app/.well-known/**`, `app/_lib/oauth/well-known.ts` (+ test) — discovery documents on the web host.
- `apps/web/app/oauth/consent/page.tsx`, `app/_components/Consent.tsx` — consent page.
- `apps/web/app/_components/ConnectedAppsSection.tsx`, `MailShell.tsx` — settings section.
- `apps/web/app/_lib/api/{types,live,fake}.ts`, `app/_lib/auth.ts` (+ test), `next.config.ts` — client, next target, headers.
- `apps/web/e2e/oauth-consent.spec.ts` — e2e.
- `packages/i18n/src/{sl,en}.json` — strings.
- `packages/api-client/*` — regenerated.
- Docs: ADR-068 amendment, task spec, `docs/technical/mcp.md`, `docs/technical/README.md`, this file.

## Deviations from the task (and why)
- OAuth endpoints under `/api/v1/oauth/` instead of `/api/oauth/` (keeps the api's global prefix; recorded in the ADR
  amendment).
- The well-known documents are web route handlers, not a rewrite to the api (a proxy may replace `Host`; decided in the
  design PR, built here).
- Cleanup of expired rows runs opportunistically from register/authorize (no scheduled job exists yet; TASK-024 owns
  scheduling).
- A DCR client without `application_type` and with loopback redirects counts as `native` (ADR-068 amendment).

## New dependencies
None.

## How to verify
- `pnpm vitest run --config vitest.int.config.ts apps/api/src/oauth` — 18 integration tests.
- `pnpm vitest run apps/api/src/oauth packages/core/src/oauth.test.ts apps/web/app/_lib/oauth apps/web/app/_lib/auth.test.ts`.
- `cd apps/web && npx playwright test e2e/oauth-consent.spec.ts --trace off` (after `pnpm build`).

## Test results (real outputs, counts)
- `pnpm lint` — exit 0; `pnpm typecheck` — exit 0; `pnpm api:check` — "openapi.json and src/schema.ts are current".
- `pnpm test` — `Test Files 82 passed (82)`, `Tests 970 passed (970)`.
- Integration `packages/db/src apps/api/src/oauth apps/api/src/auth apps/api/src/media` — `Test Files 16 passed (16)`,
  `Tests 133 passed (133)`; `oauth.int.test.ts` alone `Tests 18 passed (18)`.
- `cimd.test.ts` — `Tests 7 passed (7)`.
- Playwright `e2e/oauth-consent.spec.ts` desktop + mobile — `14 passed (12.0s)`.
- Built standalone web server with `Host: dtmail.example.com`: `/.well-known/oauth-protected-resource/api/mcp` 200
  (`"resource":"https://dtmail.example.com/api/mcp"`), `/.well-known/oauth-protected-resource` 200,
  `/.well-known/oauth-authorization-server` 200, `/.well-known/openid-configuration` 200,
  `/.well-known/oauth-protected-resource/api/v1` 404.

## Deliberate breaks
1. PKCE check removed in `redeemCode` → `× refuses a wrong verifier, redirect URI, client or resource, and an expired code`,
   `Tests 1 failed | 17 passed (18)` → restored → 18 passed.
2. Refresh-token reuse revocation removed → `× rotates refresh tokens; the old one works within 30 s, after that its use
   revokes the grant`, `Tests 1 failed | 17 passed (18)` → restored → 18 passed.
3. First e2e run: after sign-in the consent page showed "expired" (it read `window.location` during a client-side
   navigation) → switched to `useSearchParams` → 14 passed.

## NOT RUN
- Full integration suite and stack E2E — only the affected packages locally; CI runs the rest.
- A real MCP client and a real Claude connector — the MCP endpoint is 042-2; the SDK dev dependency waits for the Owner.

## Docs updated
ADR-068 amendment, `docs/tasks/TASK-042-mcp-server.md`, `docs/technical/mcp.md`, `docs/technical/README.md`.

## Open questions / risks
- Migration 0041 lands after 0039 (B11) and 0040 (C26); this branch will plain-merge dev when they are in.
- The connector URL (`/api/mcp`) is shown in settings before the endpoint exists (042-2); release 042-1 together with 042-2.

## 042-1b screenshots (coordinator's request before merging #161)
Written by `SCREENSHOTS=1 npx playwright test e2e/oauth-consent.spec.ts -g screenshots` (mocked api, synthetic fixture
account), desktop 1440×900 and phone (Pixel 7), light and dark:
- Consent: `docs/tasks/TASK-042/{desktop,mobile}-{light,dark}-consent.png`
- Consent for a loopback-only client (Claude Code style, all three scopes): `docs/tasks/TASK-042/{desktop,mobile}-{light,dark}-consent-loopback.png`
- Settings → Povezane aplikacije: `docs/tasks/TASK-042/{desktop,mobile}-{light,dark}-connected-apps.png`
Checked by eye: "Ni preverjeno" badge, redirect host large, registration date, loopback warning in the danger colour,
`mail.read` fixed, "Zavrni" primary with the focus ring (stacked on top on the phone), privacy link, connected-apps rows
with host, scopes, dates and "Prekliči dostop".

## 042-2 — MCP endpoint and read tools
Model tier: high, no subagent.

### What I implemented
- Migration `0042_mcp_usage`: `mcp_usage` (ids, tool, outcome, count, duration) and `drafts.mcp_grant_id`.
- `apps/api/src/mail-tools/read.ts`: shared read core (search, thread list, thread read with the caps, mailboxes, folders,
  input checks). `GET /threads` now calls `listThreads` (moved from the controller unchanged); the assistant uses the shared
  caps.
- `apps/api/src/mcp`: tool definitions (`tools.ts`), usage and per-grant limits (`usage.ts`), the SDK handler
  (`mcp.handler.ts`, `createMcpHandler`, legacy stateless + 2026-07-28, JSON responses), the HTTP front
  (`mcp.controller.ts`: tenant, Origin, bearer, scope challenge), module; `/api/mcp` excluded from the `/api/v1` prefix,
  256 KB JSON parser in `setup.ts`.
- Docs: ADR-068 amendment (SDK at runtime; both eras from the SDK), `docs/technical/mcp.md`, `docs/guides/connect-claude.md`.

### New dependencies
- `@modelcontextprotocol/server@2.4.0` (runtime, Apache-2.0; deps `@modelcontextprotocol/core`, `zod`) and
  `@modelcontextprotocol/client@2.4.0` (dev). Owner approved via the coordinator; the coordinator committed them
  (76454b6); the user of this session approved merging and installing them ("Odobravam … Lahko jih mergaš in poženeš pnpm
  install."). The session's permission check had refused the install twice before that approval; nothing was worked around.

### Deviations
- My earlier note that SDK 2.4.0 does not serve 2026-07-28 was wrong (I had read only the legacy version list); its
  `createMcpHandler` serves both eras, recorded in the ADR amendment.
- An oversized body answers 400 `validation_failed`, not 413: the app's error filter maps every 413 so (ADR-022).

### Test results
- `pnpm lint` exit 0; `pnpm typecheck` exit 0; `pnpm test` — `Test Files 82 passed (82)`, `Tests 970 passed (970)`;
  `pnpm api:check` current.
- Integration `apps/api/src/{mcp,oauth,mail,ai,search,drafts}` + db migrate/constraints — `Test Files 22 passed (22)`,
  `Tests 282 passed (282)`; `apps/api/src/mcp` alone `Tests 12 passed (12)` (5 real-client, 7 tools/usage).

### Deliberate breaks
1. Origin check disabled → `× answers 401 … and refuses foreign origins and other credentials`, `1 failed | 4 passed` →
   restored → passed.
2. Scope pre-check disabled → `× a tool outside the token's scopes is a 403 insufficient_scope challenge`,
   `1 failed | 4 passed` → restored → passed.

### NOT RUN
- Discovery through `/.well-known` from the client library: those documents are served by the web app, which the api
  integration test does not run; the client test takes the AS metadata from the api's `/api/v1/oauth/metadata/*` copy
  (identical by construction, unit-tested on both sides). The stack E2E is the place for the full discovery path.
- A real Claude connector: after release (Owner, guide in `docs/guides/connect-claude.md`).

## Refresh grace without a fork (coordinator's review note on #159)
Before: a refresh token replayed within the 30 s grace minted a second full pair, so the grant could have two live
chains. Now the replay first revokes every token of the grant issued since the first use (`created_at >= rotated_at`:
the first successor pair and anything issued from it), then issues one new pair. Test extended in `oauth.int.test.ts`
(the first successor's access token no longer verifies and its refresh token is `invalid_grant`; the new pair works).
Deliberate break: that revocation disabled → `× rotates refresh tokens …` → restored → 18/18.

## 042-3 — Draft tools
Model tier: high, no subagent.
- `apps/api/src/mail-tools/drafts.ts`: the assistant's reply defaults, address rules and `newRecipients` as a shared
  function (`draftInput`); `prepare_draft` uses it (assistant int tests 10/10 unchanged). `newRecipients` now also checks
  cc/bcc and never marks the user's own addresses.
- `DraftsService.create(p, input, { mcpGrantId })` stores the grant on the draft.
- MCP tools `list_drafts` (mail.read), `create_draft`, `update_draft`, `discard_draft` (drafts.write); tool context
  (db, drafts service, grant, origin); 30 drafts an hour per grant.
- Tests: `apps/api/src/mcp` 14/14 (real client: reply draft with IMAP append job and no outbox row, `newRecipients` for a
  stranger, update, app-made-only update/discard, list flag, discard, foreign message refused, hourly cap, scope 403 with a
  real mail.read-only grant and the tool not listed). Broad: `mcp, drafts, ai, oauth, mail` 250/250; unit 970/970; lint,
  typecheck, api:check clean.
- Deliberate break: ownership filter in `ownDraft` removed → `× drafts: … only the app's own drafts can change or go`,
  `1 failed | 6 passed` → restored → passed.

## Stack E2E (coordinator's request before the last MCP PR)
- `apps/web/e2e-stack/mcp.spec.ts`: real client → 401 → `/.well-known` on the web container → DCR → browser sign-in and
  consent → PKCE code exchange → `list_mailboxes`, `list_threads` → app listed in Settings.
- `STACK_E2E_RESET=1 sh infra/local/stack-e2e.sh e2e-stack/mcp.spec.ts` → `1 passed (6.2s)`; full stack suite with it
  → `14 passed`, mcp spec failed once on a leftover grant of my previous run (strict-mode locator found two apps) → the
  client name is now unique per run → `1 passed (6.1s)` with the leftovers still present.
- First runs found two spec bugs (not product bugs): the provider used a `state` field, which the client library calls
  as the optional `state()` method; fixed by renaming.
- The spec loads `@modelcontextprotocol/client` from `apps/api` via `createRequire`, so `apps/web` gets no new dependency.

## 042-4 — Signature tools (after TASK-041, #160)
Model tier: high, no subagent.
- `get_signature`, `set_signature` (scope `settings.signature`) over `SignaturesService`; 10 saves an hour per grant;
  `cleaned` flag when the stored HTML differs from the input; plain `text` accepted.
- MCP drafts get the mailbox's signature by its new/reply option (`bodyWithSignature` in `mail-tools/drafts.ts`), as
  ADR-067 asks of paths other than the composer; `update_draft` with a new body adds it again.
- The in-app assistant's `prepare_draft` follows the same rule (coordinator: include it in 042-4); new test in
  `assistant.int.test.ts` (reply option on → signature below the body in HTML and text; off → none); assistant 11/11.
  Deliberate break: flag off → that test fails → restored. Broad `ai, mcp, drafts` 103/103.
- Before it: plain-merged the updated `feat/TASK-042-oauth` (with dev, 0040) into the stacked drafts branch; one conflict
  (an import line in `apps/web/app/_lib/api/fake.ts`), resolved.
- Tests: `apps/api/src/mcp` 16/16 (real client: cleaning of script/style/http image, get = stored, REST row equal, new
  message with and reply without signature per options, text form, foreign mailbox refused, removal, 403 without the
  scope, 10/hour cap). Broad: `mcp, oauth, account, drafts, ai, mail` 310/310; unit 992/992; lint, typecheck, api:check.
- First run: three expectations of mine were wrong (the link address in the text form, the drafts path's `target`/`rel`
  on links, `<br />` serialisation); the product behaved as ADR-067 says; tests corrected.
- Deliberate break: signature step skipped in `draftInput` → `× signatures: … MCP drafts carry it …` → restored → passed.
- Docker in this container stopped twice during the session (daemon gone); restarted, IMAP container recreated (stale PID).

## Fix 2026-12-02: signature scope never offered
Owner connected Claude after release #165 and got no `get_signature`/`set_signature`. Claude asks for exactly the scopes
of the 401 challenge, which listed only `mail.read drafts.write`, so the consent page never showed the signature
permission. `OAUTH_DEFAULT_SCOPES` now holds all three scopes (the user unticks what they do not want), and an authorize
request with no known scope gets the defaults instead of `mail.read` alone. Existing grants keep their scopes: reconnect
(revoke in Povezane aplikacije, connect again) to get the signature tools.
