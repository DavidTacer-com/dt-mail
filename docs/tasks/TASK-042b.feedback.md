# TASK-042b feedback — ChatGPT connects: private_key_jwt for CIMD clients

## Models used (part — tier — subagent yes/no)
- Whole task (design, code, tests, docs) — high — no subagent (auth/security-critical, one coherent change).

## Pipeline (CI duration, deploy duration, runs triggered)
- One PR into `dev`; `ci-ok` result in the PR. No deploy (dev is not deployed, ADR-019).

## What I implemented
- `cimd.ts`: documents may name `private_key_jwt` with a `jwks_uri` on the client_id's own host and an optional
  RS256/ES256 alg; `client_secret` in a document, `client_secret_*` and other methods refused; unknown grants (ChatGPT's
  jwt-bearer) ignored. `CimdError` now carries which check failed (fetch with HTTP status class, too large, not JSON,
  client_id mismatch, redirect URIs, secret, auth method, jwks_uri, alg, grant types). Cap 5 KB → 16 KB. `fetchJwks`
  (same SSRF guard, ≤ 32 KB) and an injectable `JWKS_FETCHER`.
- `client-auth.ts` (new): assertion parsing (RS256/ES256 only, `crit` refused, size cap), JWK selection (RSA ≥ 2048,
  P-256, `use` sig), signature via `node:crypto`, RFC 7523 claim checks, and `JwksCache` (5 min TTL, 30 s for failures,
  one forced refetch on unknown kid, ≤ 6 per minute per URI, shared in-flight fetch).
- `oauth.service.ts`: `authenticatedClient` used by both token grants before the code/refresh token is touched; jti
  stored hashed in `oauth_assertion_jtis`; client rows carry method, jwks_uri, alg; refusals logged as one JSON line with
  tenant, CIMD client_id and reason; cleanup of expired jtis.
- `safe-fetch.ts`: `ImageFetchError` keeps the upstream HTTP status (diagnostics only).
- `@dt-mail/core` AS metadata: `token_endpoint_auth_methods_supported: ["none", "private_key_jwt"]`,
  `token_endpoint_auth_signing_alg_values_supported: ["RS256", "ES256"]`.
- Migration 0044 (`oauth_clients` three columns + check; `oauth_assertion_jtis`). ADR-071. Docs.

## Files changed (path — why)
- `packages/db/src/migrations/0044_oauth_private_key_jwt.ts`, `index.ts`, `schema.ts` — columns, jti table, expected columns.
- `packages/core/src/oauth.ts`, `oauth.test.ts` — metadata advertises private_key_jwt and algs.
- `apps/api/src/media/safe-fetch.ts` — status on the fetch error.
- `apps/api/src/oauth/cimd.ts`, `cimd.test.ts` — document rules, reasons, JWKS fetch; tests.
- `apps/api/src/oauth/client-auth.ts`, `client-auth.test.ts` — assertion verification and cache; unit tests.
- `apps/api/src/oauth/oauth.service.ts`, `oauth.module.ts` — client authentication at the token endpoint; provider.
- `apps/api/src/oauth/oauth.int.test.ts` — fixture updated to the new `ClientMetadata` shape and reasons only.
- `apps/api/src/oauth/private-key-jwt.int.test.ts` — the ChatGPT flow and every refusal over HTTP.
- `docs/03-DECISIONS.md` (ADR-071), `docs/technical/mcp.md`, `docs/tasks/TASK-042-mcp-server.md` (§4b),
  `docs/guides/connect-claude.md` (ChatGPT section), this file.

## Deviations from the task (and why)
- `aud` as an array is accepted only when every value is our token endpoint or issuer (stricter than "contains"):
  a foreign audience next to ours is the 2025 audience-injection pattern.
- A public client that sends a client assertion is refused (`invalid_client`) rather than the assertion being ignored.
- Without `client_id` in the token request, the assertion's `sub` names the client (RFC 7523 §3 allows omitting it);
  a given `client_id` must equal `iss`/`sub`.
- Inline `jwks` in a document is not supported (only `jwks_uri`); ChatGPT does not use it.

## New dependencies
None (node:crypto only).

## How to verify (command — expected result)
- `pnpm lint && pnpm typecheck && pnpm test` — green.
- `docker compose up -d --wait postgres && npx vitest run --config vitest.int.config.ts apps/api/src/oauth apps/api/src/mcp packages/db` — green.

## Test results (real outputs, this session, 2026-12-03)
- `pnpm lint` → exit 0; `pnpm typecheck` → exit 0.
- `pnpm test` → `Test Files  87 passed (87)`, `Tests  1076 passed (1076)`.
- `vitest run src/oauth/cimd.test.ts` → `Tests  10 passed (10)`; `src/oauth/client-auth.test.ts` → `Tests  11 passed (11)`.
- Integration `apps/api/src/oauth` → `Test Files  2 passed (2)`, `Tests  27 passed (27)` (19 existing + 8 new).
- Integration `apps/api/src/oauth apps/api/src/mcp packages/db` (incl. migrations up/down and expected columns) →
  `Test Files  16 passed (16)`, `Tests  122 passed (122)`.

## Deliberate breaks (what was broken → failing output → restored → passing output)
Each break was applied to the committed code, `private-key-jwt.int.test.ts` run, then the file restored with
`git checkout`; after all restores the oauth integration suite ran green again (`Tests  27 passed (27)`).
1. Signature not checked → `× refuses a bad client assertion …` `AssertionError: signature: expected 200 to be 401`.
2. jti stored with upsert, replay not refused → `× an assertion is single use (jti) …` `AssertionError: expected 200 to be 401`.
3. private_key_jwt client treated as public when it sends no assertion → `AssertionError: assertion_missing: expected 200 to be 401`.
4. Any `aud` accepted → `AssertionError: aud: expected 200 to be 401`.
5. jwks_uri on any host → `× shows which check failed … JWKS on another host` `AssertionError: jwks_uri: expected 302 to be 400`.
6. No refetch on unknown kid → `× fetches the JWK Set again once for an unknown kid …` `AssertionError: expected 401 to be 200`.
7. jwt-bearer grant routed to the code grant → `× refuses the jwt-bearer grant …` `expected 'invalid_grant' to be 'unsupported_grant_type'`.
8. Expired assertion accepted → `AssertionError: exp: expected 200 to be 401`.
Each run otherwise: `Tests  1 failed | 7 passed (8)`.

## NOT RUN
- Live connection from ChatGPT to prod — needs a release; the Owner retries after it ships.
- Full `pnpm test:int` (mail-server suites) — Docker Hub rate limit (429) for dovecot/redis/mailpit images in this
  session; Postgres came from a mirror. CI runs the full integration shards.
- Real fetch of `https://chatgpt.com/oauth/jwks.json` — tests never reach real hosts (stand-in fetchers).

## Docs updated
ADR-071, `docs/technical/mcp.md`, TASK-042 §4b, `docs/guides/connect-claude.md`, this file. HANDOFF and the task index
stay with the coordinator.

## Open questions / risks
- If ChatGPT ever publishes keys on another host (e.g. a CDN), its document is refused with `jwks_uri`; that would need a
  new decision.
- The JWKS cache is per api process (one process today); several replicas would each fetch once per 5 min.
- ChatGPT's real assertion `aud` is unknown until it connects; if it is neither the token endpoint URL nor the issuer the
  refusal will say `(aud)` in its error and our log.
