# TASK-026 feedback — AI gateway foundation

Model tiers: stream A7 lead on the high tier, no subagents (the gateway is one connected piece; reading and tests done by the
lead). Synthetic data only: `example.test` addresses, invented bodies, fake keys (`sk-ant-fake-valid-…`, `sk-ant-test-0000`).
No test calls a real provider.

## Part 1 — data, gateway, Anthropic adapter, fake (PR 026-1)
Status: DONE (Built). Migration 0036, ADR-059.

### What I implemented
- Migration `0036_ai`: `ai_settings`, `ai_usage` (expand-only), schema types and column list.
- `apps/api/src/ai`: config (model classes from env), provider interface, Anthropic adapter (plain `fetch`, SSE parser,
  error mapping, key check by listing models), fake adapter, pure access resolution, prompt safety (`<mail_data>` blocks,
  neutralised tags, gateway rules, `bindTools`), managed key file loader, `AiGateway` (access, vault, rate limits, quota,
  metering, streaming, abort/failure handling, one log line by code), `AiModule` registered in the app.
- Error codes `ai_off`, `ai_input_too_large`, `ai_key_invalid`, `ai_quota_exceeded`, `ai_provider_error`; generated client
  regenerated (the error code enum).
- The shared test app replaces the provider with the fake for every api test.

### Deviations from the task (and why)
- PR size ~1,900 lines (code ~1,000, tests ~560, docs ~330) against the ~1,200 asked for. Splitting the adapter or the tests from
  the gateway would leave a part without its proof; the HTTP part (026-2) stays separate as planned.
- OpenAI-compatible adapter not built (listed as later in ADR-059): not cheap (different stream and usage format), not needed.
- Anthropic SDK not used: plain `fetch` (ADR-059) because a new dependency needs the Owner's approval and the surface is two
  endpoints.

### New dependencies
None.

### How to verify
- `pnpm vitest run apps/api/src/ai` → 3 files, 27 tests pass.
- `pnpm env:up` (Postgres), then `pnpm vitest run --config vitest.int.config.ts apps/api/src/ai` → 15 tests pass.

### Test results (this session, 2026-11-30)
- `pnpm lint` → clean. `pnpm typecheck` → clean. `pnpm test` → `Test Files 74 passed (74)`, `Tests 924 passed (924)`.
- `vitest run apps/api/src/ai` → `Tests 27 passed (27)`.
- `vitest run --config vitest.int.config.ts apps/api/src/ai` → `Tests 15 passed (15)`.
- `vitest run --config vitest.int.config.ts packages/db/src/{migrate,constraints,client}.int.test.ts` → `Tests 22 passed (22)`
  (migrations from zero including 0036, column list).
- `pnpm api:check` after `pnpm api:generate` → clean.

### Deliberate breaks
1. Credential read without the owner check (`readCredential` without `userId`) →
   `× user B cannot use A's key, even with A's credential id written into B's row` · `Tests 1 failed | 13 passed (14)` →
   restored → `Tests 14 passed (14)`.
2. Quota check removed → `× enforces the monthly quota: calls run until the month's tokens reach it, then ai_quota_exceeded`
   · `Tests 1 failed | 13 passed (14)` → restored → passing.
3. Data appended to the system prompt → unit `× keeps data out of the system prompt …` (`1 failed | 26 passed (27)`) and
   integration `× opens the stored key for the call only; data reaches the provider as a delimited block in the user turn`
   (`1 failed | 13 passed (14)`) → restored → `27 passed`, `14 passed`.

### NOT RUN
- Live call to Anthropic — no key in this session (never requested); the manual smoke test comes with 026-2.
- Full `pnpm test:int` — only Postgres could be pulled (Docker Hub 429 for the other images; Postgres from `mirror.gcr.io`).
  The ai and db suites above ran; CI runs the rest.

### Docs updated
`docs/technical/ai.md` (new), `docs/technical/database.md` (0036), `docs/technical/README.md` (map), ADR-059,
`.env.example`, this spec.

### Open questions / risks
- Managed plan price and quota (Owner action 3 in HANDOFF): the default 2,000,000 tokens per user per month is a placeholder
  in config, not a product decision.
- Quota is not reserved for calls in flight (bounded overshoot, documented).
