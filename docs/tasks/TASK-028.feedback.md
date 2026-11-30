# TASK-028 feedback — thread summary and composer assist

Model tiers: stream A8 lead on the high tier, no subagents (one connected feature; reading and tests done by the lead).
Synthetic data only: `example.test` addresses, invented Slovenian text, an invented hostile message, fake keys
(`sk-ant-fake-valid-…`). No test calls a real provider.

## Part 1 — API features and prompts (PR 028-1)
Status: DONE (Built). ADR-061. No migration.

### What I implemented
- `POST /ai/summarize`, `/ai/draft-reply`, `/ai/rewrite` (`assist.controller.ts`, `assist.dto.ts`), streamed with
  `sendAiStream` through `AiGateway.start` (off / byok / managed, rate limit, quota, metering as `thread_summary`,
  `draft_reply`, `rewrite`).
- Thread content (`assist.service.ts`): the caller's own thread only (404 otherwise, before any provider call), oldest
  first, drafts left out, quoted history stripped by the new `messageText` in `@dt-mail/mail-html`; sender and date inside
  each data block; the answered message labelled `reply target`.
- Gateway: `fit: "oldest_first"` (`fitPrompt` in `prompt.ts`): oldest blocks left out first, the newest alone cut at its
  start, a fixed note to the model in the user turn; `done` (and the SSE `done` event) carries `omittedBlocks` and `cut`.
- Prompts as versioned modules `ai/prompts/summary.v1.ts`, `draft-reply.v1.ts`, `rewrite.v1.ts` + `index.ts`.
- Live smoke test (`anthropic.live.ts`) gained the summary and fix prompts with a hostile message.
- Generated client regenerated.

### Deviations from the task (and why)
- Drafts are returned as plain text (paragraphs separated by a blank line), not HTML: the web makes editor paragraphs of
  it, so no model-made markup reaches TipTap or the sent mail (ADR-061).
- `summarize` takes an optional `locale` (the web's UI language can differ from the account's stored one).
- A thread with only drafts (no message to read) is 404 `not_found` for summary and draft reply.

### New dependencies
None.

### How to verify
- `pnpm env:up` (Postgres), then `pnpm vitest run --config vitest.int.config.ts apps/api/src/ai` → 43 tests pass.
- `pnpm vitest run apps/api/src/ai/prompt.test.ts packages/mail-html/src/snippet.test.ts` → pass.

### Test results (this session, 2026-11-30)
- `pnpm lint` clean, `pnpm typecheck` clean, `pnpm api:check` current.
- `pnpm test` → `Test Files 75 passed (75)`, `Tests 934 passed (934)`.
- `vitest run --config vitest.int.config.ts apps/api/src/ai packages/db/src/migrate.int.test.ts` → `Test Files 4 passed (4)`,
  `Tests 51 passed (51)` (`assist.int.test.ts` 14, `ai.int.test.ts` 14, `gateway.int.test.ts` 15).
- `pnpm test:live:ai` without a key → `Tests 6 failed (6)`, first message "set DT_AI_LIVE_ANTHROPIC_KEY in the shell to run the
  live smoke test" (as intended). With a key: NOT RUN (no key in this session).

### Deliberate breaks
1. Thread lookup without the caller's scope (`threads` by id only) → `× user B cannot summarise A's thread …` and
   `× answers a chosen message with the thread up to it; a message of another thread is 404` · `Tests 2 failed | 12 passed (14)`
   → restored → `14 passed`.
2. Mail text appended to the summary's instructions (system prompt) and `fit` removed → `× streams a summary …`,
   `× context cap: …`, `× stays data: …` (hostile fixture) · `Tests 3 failed | 11 passed (14)` → restored → `14 passed`.

### NOT RUN
- Live call to Anthropic (no key in this session; the Owner or a session with a key runs `pnpm test:live:ai`).
- Full `pnpm test:int` locally (only Postgres pulled); CI runs it.

### Docs updated
`docs/technical/ai.md` (§Features, pieces, tests), `docs/technical/api.md` (§AI), `docs/technical/sync-engine.md`
(`messageText`), ADR-061, this spec.
