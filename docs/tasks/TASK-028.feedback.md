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

## Part 2 — web UI (PR 028-2)
Status: DONE (Built). No ADR, no migration.

### What I implemented
- `MailApi.aiStream` (live: fetch + `createSseParser`, CSRF, no Idempotency-Key; fake: synthetic text), `useAiReady`,
  `useAiStream` (one answer at a time, stop keeps what arrived, refreshes the settings query so usage updates).
- Thread view: "Povzetek" in the toolbar only when AI is ready (selected state while open); `SummaryPanel` above the
  messages: streamed bullets and the open-questions heading, stop / copy / regenerate / collapse / close, a note when the
  context cap left out older messages, a one-line disclaimer, clear error sentences with retry or a link to Settings.
- Composer: "AI" at the end of the formatting toolbar opens `AiAssist`: "Osnutek odgovora …" (replies; instruction + tone),
  rewrites of the selection or of the user's own text (before the signature and quote), translate into 15 languages. The
  answer streams into a labelled preview in the editor's type; the editor is read-only meanwhile; "Vstavi"/"Zamenjaj" inserts
  plain-text paragraphs in one transaction; one-row "Besedilo AI je vstavljeno · Razveljavi" afterwards (Ctrl+Z works too).
- AI off: no "Povzetek"; the composer panel says so and "Vklopi AI v nastavitvah" opens Settings at `#settings-ai`
  (`useSettings.show("ai")`, `SettingsSection anchor`; C23's `AiSection` given the anchor).
- API: `draft-reply` accepts `messageId` without `threadId` (a reopened reply draft knows only its message); test added.

### Deviations from the task (and why)
- The AI answer is not written into the editor while it streams: it streams into a preview the user inserts. Writing into
  the editor live would autosave half-written model text into the draft on the server and make undo ambiguous.
- With AI off the composer's "AI" button stays enabled and opens a panel with the hint and the Settings link (a disabled
  button cannot carry a link); "Povzetek" is hidden, as specified.
- A rewrite of the whole body sends and returns plain text: formatting of the rewritten part (bold, lists) is not kept.

### Design review (anthropic-skills:design-review, independent reviewer agent each round)
- Round 1 FAIL (8 changes: hierarchy of the panel, unlabelled preview, tall panel after insert, close link row, cramped
  instruction field, tap targets, summary heading/disclaimer/mobile label). All done.
- Round 2 FAIL (uppercase preview label, two ink primaries with "Pošlji", inserted state two rows, desktop orphan button,
  gutters, pressed state of "Povzetek"). All done.
- Round 3 **PASS** (scores 7–8). Two of its three Medium polish items done after the verdict (preview in the editor's serif
  and paragraph spacing; padding inside the scroll area). Not done: more editor lines above the open panel in the small
  docked composer on desktop (the docked window's size predates this task; expanding the composer gives room).
- Screenshots: `docs/tasks/TASK-028/` (desktop and mobile, light and dark: summary, menu, draft field, draft preview,
  inserted).

### Test results (this session, 2026-11-30, branch from origin/dev at aff078f)
- `pnpm lint` clean, `pnpm typecheck` clean, `pnpm api:check` current.
- `pnpm test` → `Test Files 77 passed (77)`, `Tests 943 passed (943)` (incl. `ai-assist.test.ts` 4).
- `vitest run --config vitest.int.config.ts apps/api/src/ai` → `Tests 44 passed (44)` (`assist.int.test.ts` 15).
- Playwright (desktop + mobile): `ai-assist`, `ai-settings`, `compose`, `thread-view`, `forward`, `send`, `sender-name`, `push`,
  `shell` → `157 passed` (1 skipped, existing). `ai-assist.spec.ts` 6 tests × 2 projects: summary streams above the messages
  (copy, collapse, regenerate, close), omitted note, quota and mid-stream errors (no provider name), draft inserted above the
  quote and undone, rewrite on a selection with undo and translate of the own text (editor read-only while pending), AI off
  state with the Settings link.

### Deliberate breaks
1. "Povzetek" shown without checking readiness → `× AI off › no Povzetek; …` · `1 failed | 5 passed` → restored →
   `6 passed`.

### NOT RUN
- Full e2e suite locally (the touched specs above ran); CI runs all.
- Live provider (no key in this session).

### Docs updated
`docs/technical/web.md` (§AI summary and composer assist), `docs/technical/ai.md`, `docs/technical/api.md`, the spec.
