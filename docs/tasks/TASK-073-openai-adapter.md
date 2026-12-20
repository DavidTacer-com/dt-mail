# TASK-073 — Own key on OpenAI or an OpenAI-compatible endpoint
Depends on: TASK-026 (gateway, ADR-059), TASK-027 (AI settings UI, ADR-060), TASK-028/029 (features and tool loop)
Read first: docs/03-DECISIONS.md (ADR-014, ADR-059, ADR-060, ADR-062, ADR-035), docs/technical/ai.md,
`apps/api/src/ai/anthropic.provider.ts`, `apps/api/src/media/safe-fetch.ts`

## Goal
A user can bring their own key for OpenAI (ChatGPT models) or any OpenAI-compatible endpoint (base URL configurable:
OpenRouter, Mistral, a self-hosted server on a public https name) and use it for every AI feature (summary, draft reply,
rewrite, the assistant's tool loop, ping). The managed plan stays Anthropic. Decisions: ADR-087.

## Scope
### 1. Adapter (`apps/api/src/ai/openai.provider.ts`)
- Chat Completions over plain `fetch`, `stream: true`, `stream_options.include_usage`; `data:` chunks until `[DONE]`;
  usage from the last chunk; text and refusal deltas; tool calls assembled from argument pieces and returned in the
  gateway's block shape; finish reasons mapped (`stop`, `length`, `tool_calls`, `content_filter`).
- The gateway's conversation (text / `tool_use` / `tool_result` blocks) converted to `assistant` + `tool_calls` and
  `tool` messages.
- Key check by `GET {base}/models` (no tokens). Errors: 401/403/404/413/429/5xx and a 400 `context_length_exceeded`
  mapped to the existing codes; nothing of an error body kept but a 400's `error.code`.
### 2. Endpoint guard (`apps/api/src/ai/openai-endpoint.ts`)
- Base URL: https, ports 443/8443, host name only, no credentials/query/fragment, ≤ 300 chars, every DNS answer public;
  checked on save and on every call; socket pinned to the checked address (image proxy `target`/`oneHop`); new provider
  error code `blocked` → 400 `validation_failed` `baseUrl`/`not_allowed`. Private and local endpoints refused.
### 3. Data and gateway
- Migration **0055** (expand-only): `ai_settings.provider` allows `openai`; `base_url`, `model_fast`, `model_smart`
  (only on `openai` rows).
- Access: a BYOK key carries its row's provider target; the gateway routes each call (managed and Anthropic keys → the
  Anthropic adapter; OpenAI-compatible keys → an adapter for their base URL, with their models or
  `DT_AI_OPENAI_MODEL_FAST`/`_SMART`, defaults `gpt-5.6-luna`/`gpt-5.6-terra`). `ai_usage.provider` = `openai`.
### 4. API
- `GET /ai/settings`: `provider`, `endpoint`, `openaiDefaults`; labels `OpenAI ••••last4` / `<host> ••••last4`.
- `PUT /ai/settings`: `provider`, `baseUrl`, `modelFast`, `modelSmart`; a provider change with a stored key needs the new
  key; a stored key moved to another base URL is checked there. `POST /ai/test`: `provider`, `baseUrl` with a body key.
### 5. Web (`AiSection.tsx`)
- In own-key mode the key form offers "Ponudnik": Anthropic or "OpenAI / združljiv"; the latter shows base URL and the two
  model names (placeholders = defaults). With a stored OpenAI-compatible key: models shown and "Uredi povezavo" edits the
  endpoint without the key. Errors for a refused base URL and a missing key on a provider change. sl + en.

## Decisions already made (do not re-decide)
ADR-014 (adapters, vault, metering), ADR-059 (plain fetch, model classes), ADR-060 (provider named only where the user
enters their key), ADR-062 (tool loop), Owner brief: managed stays Anthropic, no new runtime dependency.

## Tests
- Unit: `openai.provider.test.ts` against a local stand-in through the guarded transport (request shape, stream parsing
  split mid-chunk, usage, finish reasons, refusal, tool calls in pieces and their replay, every error mapping, timeout,
  cut stream, key check, base URL rules, rebinding refused before connecting); `access.test.ts` (target per key row,
  config defaults); web `ai-settings.test.ts` (endpoint fields, error keys).
- Integration: `openai.int.test.ts` (save with defaults and with a custom endpoint, SSRF refusals, provider switch rules,
  rejected key, `/ai/test`, ping and the assistant loop routed to the endpoint and models, managed stays Anthropic, error
  mapping, logs and bodies grepped for the key); `migrate.int.test.ts` (columns).
- E2E: `ai-settings.spec.ts` OpenAI-compatible flow with the mocked api.

## Must not touch
Prod, servers, secrets, real keys. `ThreadList.tsx`, `Sidebar.tsx` (TASK-072 in parallel).

## Allowed dependencies
None new.

## Acceptance criteria
- `pnpm lint && pnpm typecheck && pnpm test && pnpm api:check`, `pnpm test:int` for the AI suites, web e2e for AI
  settings pass; CI `ci-ok` green.
- No test reaches a provider; no key in any log or response.
