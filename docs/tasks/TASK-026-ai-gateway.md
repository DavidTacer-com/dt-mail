# TASK-026 — AI gateway foundation (backend)
Depends on: TASK-005 (vault, ADR-024), TASK-004b (api conventions, ADR-022), TASK-017 (server-sent events pattern, ADR-042)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-013, ADR-014, ADR-024, ADR-059), docs/technical/vault.md,
docs/technical/api.md, `apps/api/src/push` (module pattern), `apps/api/src/sync/sync-events.controller.ts` (SSE)

## Goal
Every later AI feature (TASK-027 settings UI, TASK-028 summary and composer assist, TASK-029 assistant) calls one gateway that
decides whether the caller may use AI, with which key and model, meters the call, keeps mail content out of the instructions
and streams the answer. No AI feature UI in this task.

Owner decisions 2026-11-30: the provider is **Anthropic**; AI is **off by default and each user turns it on** (opt-in per user,
ADR-014 privacy rule); user-facing copy is neutral and names the provider only for own-key entry (ADR-060). Prices of the managed plan are not decided: the quota is a mechanism with a configured default.

Two PRs (≤ ~1200 lines each where possible): **026-1** data, gateway, Anthropic adapter, fake adapter · **026-2** `/api/v1/ai`
endpoints, the SSE helper, usage in settings, generated client.

## Scope
### 1. Data (026-1, migration 0036, expand-only)
- `ai_settings`: one row per tenant (`user_id` null) and per user, unique `(tenant_id, user_id)` nulls not distinct. `mode`
  `off|byok|managed` (null on a user row = follow the tenant; no row = off), `provider` (`anthropic`), `credential_id` +
  `key_last4` (BYOK key in `credentials`, purpose `ai_api_key`), `managed_allowed` (platform admin flag),
  `managed_monthly_tokens` (null = config default).
- `ai_usage`: tenant, user, feature, provider, model, mode (`byok|managed`), input/output tokens, outcome
  (`pending|ok|error`), error code, timestamp. Never a prompt, a completion or mail content.
### 2. Gateway (026-1, `apps/api/src/ai`)
- Provider interface (`provider.ts`): streaming completion, token usage, key check, errors as stable codes
  (`invalid_key`, `permission`, `rate_limited`, `overloaded`, `too_large`, `bad_request`, `unavailable`, `timeout`, `network`).
- Anthropic adapter over plain `fetch` to the Messages API (`anthropic-version: 2026-10-21`), SSE parsing, key check by
  listing models (no tokens). Fake adapter for tests. OpenAI-compatible adapter: later (ADR-059).
- Model classes from config: `fast` → `DT_AI_MODEL_FAST` (default `claude-haiku-5-5`, effort low), `smart` →
  `DT_AI_MODEL_SMART` (default `claude-sonnet-5-5`, effort medium, server-side refusal fallback). Features name a class only.
- Access per request: user row first, then tenant row; default off. byok: the user's key, then the tenant's. managed:
  `managed_allowed` on the user or tenant row + the platform key file `DT_AI_ANTHROPIC_KEY_FILE` + monthly quota per user
  (UTC calendar month, `DT_AI_MANAGED_MONTHLY_TOKENS`, default 2,000,000).
- Safety: mail content only as delimited `<mail_data>` blocks in the user turn (a tag inside the data is neutralised), fixed
  gateway rules + the feature's fixed instructions as the system prompt, input cap per call (`DT_AI_MAX_INPUT_CHARS`),
  output cap (`DT_AI_MAX_OUTPUT_TOKENS`), tools bound to the signed-in user (`bindTools`; the tools are TASK-029).
- Limits: model calls per user per minute (`DT_AI_CALLS_PER_MINUTE`, 20), key checks per user per hour
  (`DT_AI_KEY_CHECKS_PER_HOUR`, 10), provider timeout (`DT_AI_TIMEOUT_MS`, 120 s).
- New error codes: `ai_off` 403, `ai_input_too_large` 413, `ai_key_invalid` 422, `ai_quota_exceeded` 429,
  `ai_provider_error` 502.
### 3. API (026-2)
- `GET /api/v1/ai/settings`: effective mode and the caller's own choice, provider, key presence + "••••last4", whether
  managed is allowed and available, usage and quota of this month. `PUT /api/v1/ai/settings`: mode and/or a new key (checked
  with the provider before it is stored) or key removal. `POST /api/v1/ai/test`: check the stored key (or a key in the body).
- One internal SSE helper for features (`event: delta`, `event: done` with usage, `event: error` with a code); a minimal
  streamed endpoint drives it end to end. Same-origin and CSRF rules as other writes; `Cache-Control: no-store`.
- A key is never returned by any endpoint and never logged; prompts and completions are never logged.
### 4. Docs
- `docs/technical/ai.md`, ADR-059, Owner step for the managed key, rules for the settings screen copy (TASK-027, ADR-060:
  neutral copy, the provider named only where a user enters their own key).

## Owner note (legal, outside the app)
- When DT Mail is offered to clients, the AI provider (Anthropic) must be listed as a sub-processor in the privacy policy and
  the DPA (GDPR). This is legal text outside the app, handled by the Owner (decision 2026-11-30, ADR-060).

## Decisions already made (do not re-decide)
- ADR-014 (gateway, modes, vault, metering, model classes, agent safety, privacy, `/api/v1/ai` streams); Owner 2026-11-30
  (Anthropic, opt-in per user); ADR-024 (vault); ADR-059 (this task's choices).

## Tests
- Unit: access resolution (every mode, user/tenant order, key order, quota order), model mapping and config errors, prompt
  assembly (data never in system, delimiters cannot be closed), tool scoping, managed key loading, Anthropic adapter against a
  local stand-in server (request shape, parsing, every error mapping, timeout, cut stream).
- Integration (real Postgres and vault, fake provider): off refuses with `ai_off`; BYOK key stored sealed, used only for its
  owner (user B cannot use A's key, even with A's credential id in B's row); usage metered without text; managed quota at the
  boundary; per-minute rate limit; input cap; failure mid-stream metered and logged by code only (captured logs grepped);
  abort metered; key checks limited. 026-2: the same over HTTP plus "never in responses or logs" and B cannot read A's settings;
  the fake adapter drives the SSE stream end to end.
- Manual, not in CI: a live smoke test against Anthropic (`pnpm test:live:ai`, needs `DT_AI_LIVE_ANTHROPIC_KEY`).

## Must not touch
`apps/web` (UI is TASK-027/028), prod, servers, secrets.

## Allowed dependencies
None new (plain `fetch`; ADR-059).

## Acceptance criteria
- `pnpm lint && pnpm typecheck && pnpm test && pnpm api:check` and `pnpm test:int` pass; CI `ci-ok` green.
- No test calls a real provider; no key, prompt or completion in any log or response.
- Feedback written (`TASK-026.feedback.md`), docs updated.
