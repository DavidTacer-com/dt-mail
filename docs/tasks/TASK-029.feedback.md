# TASK-029 feedback

## Models used (part — tier — subagent yes/no)
- 029-1 plan, tool loop, tools, tests, docs — high — no

## Pipeline (CI duration, deploy duration, runs triggered)
- 029-1: see the PR's CI run (`ci-ok`).

## What I implemented
029-1 (API):
- Provider interface: conversations (`messages`), `tools`, `toolChoice`; events `tool_use` and `turn`; stop reason
  `tool_use`. The Anthropic adapter rebuilds every block of the turn (text, thinking with its signature, tool calls with
  their streamed JSON input) and sends tools as `input_schema`; `replayTurn` applies the server-fallback replay rule.
- Gateway: `prepare` and `meter` extracted from `start`; `startTools` runs the capped loop (ADR-062): first-call checks as
  JSON refusals, one `ai_usage` row per call, quota before each further call, step cap with `tool_choice: none` on the last
  step, token and input caps, tools bound to the caller, unknown tools answered as errors, results via `toolResultText`
  (our text + `<mail_data>` blocks).
- `POST /ai/assistant` (`assistant.controller.ts`, DTO), scope `mailboxId` / `domain` / All inboxes.
- Tools (`assistant.tools.ts`): `search_mail`, `get_thread`, `list_mailboxes`, `list_folders`, `prepare_draft`
  (`DraftsService.create`, never sent; `newRecipients`), `propose_action` (event only).
- Prompt `prompts/assistant.v1.ts`. `sendAiStream` now writes any event type (`delta` for text).
- Fake provider: scripted turns with tool calls (`options.script`).
- Live smoke test: one real tool round trip on the smart class with a hostile search result.

## Files changed (path — why)
- `apps/api/src/ai/provider.ts`, `anthropic.provider.ts`, `fake.provider.ts` — tool use in the provider layer.
- `apps/api/src/ai/gateway.ts`, `prompt.ts`, `sse.ts`, `ai.config.ts`, `ai.module.ts` — the loop, tool output type, events,
  caps, wiring.
- `apps/api/src/ai/assistant.controller.ts`, `assistant.dto.ts`, `assistant.tools.ts`, `prompts/assistant.v1.ts`,
  `prompts/index.ts` — the endpoint and its tools.
- `apps/api/src/drafts/drafts.module.ts` — exports `DraftsService`.
- Tests: `assistant.int.test.ts` (new), `anthropic.provider.test.ts`, `prompt.test.ts`, `anthropic.live.ts`.
- `packages/api-client/*` — regenerated.
- Docs: `docs/tasks/TASK-029-assistant.md`, ADR-062, `docs/technical/ai.md`, `docs/technical/api.md`, `.env.example`.

## Deviations from the task (and why)
- `list_labels` → `list_mailboxes` + `list_folders` (there are no labels; the brief asked for this).
- Suggested actions are a sixth tool, `propose_action`, which only emits an event; executing stays with the web's "Potrdi"
  and the normal action API (029-2).
- 029-1 is ~1,400 changed lines without the generated client (≈330 of them tests, ≈150 docs), a little over the ~1200 aim:
  the tool loop, tools and their security tests belong together.

## New dependencies
None.

## How to verify
- `pnpm vitest run --config vitest.int.config.ts apps/api/src/ai/assistant` — 10 passed.
- `pnpm vitest run apps/api/src/ai` — unit tests incl. adapter tool use and `replayTurn`.
- Live (manual, never CI): `DT_AI_LIVE_ANTHROPIC_KEY=… pnpm test:live:ai`.

## Test results (real outputs, counts)
- `pnpm lint` — clean. `pnpm typecheck` — all packages done. `pnpm api:check` after `pnpm api:generate` — current.
- `pnpm test` — `Test Files 77 passed (77)`, `Tests 945 passed (945)`.
- `pnpm vitest run --config vitest.int.config.ts apps/api/src/ai/assistant` — `Tests 10 passed (10)`.
- `pnpm test:int` — `Test Files 64 passed (64)`, `Tests 589 passed (589)`.

## Deliberate breaks
1. `get_thread` without the turn's mailbox filter (`ownThread`) →
   `× direct ids, search and scope` · `Tests 1 failed | 9 passed (10)` → restored → `Tests 10 passed (10)`.
2. The last step may call tools (`toolChoice: "auto"` always) →
   `× step cap: the last allowed call may not use tools` · `Tests 1 failed | 9 passed (10)` → restored → 10 passed.
3. Tool results without data blocks (`toolResultText` joins raw text) →
   `× cause no side effect: … flagged as new` · `Tests 1 failed | 9 passed (10)` → restored → 10 passed.

## NOT RUN
- Live smoke test (`pnpm test:live:ai`) — needs the Owner's key in the shell; never in CI.
- Web parts — 029-2.

## Docs updated
`docs/technical/ai.md` (§Assistant, config, safety, tests), `docs/technical/api.md` (§AI), ADR-062, `.env.example`, spec.

## Open questions / risks
- Prompt caching across the steps of one turn would cut input cost (each step resends the conversation); a later change.
- A follow-up question re-searches (tool results are not kept in the client's conversation) — by design (ADR-062).

## Suggested commit message
`feat(api): assistant with tools — capped tool loop in the gateway, scoped tools, drafts and proposals (TASK-029-1)`

---

# 029-2 — web panel and confirmation UI

## Models used (part — tier — subagent yes/no)
- 029-2 panel, store, e2e, docs — high — no
- Design review rounds 1–3 — high — yes (a fresh independent reviewer agent each round, screenshots and brief only)

## What I implemented
- `MailApi.assistant` (live: one shared SSE reader `stream()` for `aiStream` and the assistant; fake: a synthetic turn),
  `MailApi.moveThreads` (`move` proposals).
- `_lib/assistant.ts`: Zustand store (tab memory only), `applyEvent` (stream events → answer state), `conversation()`
  (answers + questions → request, ≤ 30, starts with a question), `stepKey` (running / done labels).
- `_components/AssistantPanel.tsx`: header button (only when AI is ready; pressed state), side panel on desktop (the mail
  panes make room, `md:pr-[400px]`) and full-screen sheet on phones; streaming answer, live step lines folded into
  "Koraki: N" when the turn ends (failed steps marked), sources with sender and date, draft card (subject, recipients with an
  inline "nov naslov" tag, warning row, Literata excerpt, "Odpri osnutek"), proposal card (action, target threads,
  "Nič se ne zgodi, dokler ne potrdite.", Potrdi / Prekliči; resolved states in the label row), errors with Settings link or
  retry, stop, new conversation, Escape to close.
- API additions from the design review (029-1 events): `source.from/date`, `proposal.threads [{threadId, subject, from}]`,
  `draft.excerpt` (first 300 characters of the model's draft text).
- i18n sl/en (`assistant.*`), no provider name.

## Deviations from the task (and why)
- The citation and draft links close the phone sheet (the thread or the composer needs the screen); on desktop the panel stays.
- The "waiting" screenshot shows the state before the first event: Playwright route mocks fulfil a stream at once, so live
  step lines are proven by the e2e suite and the unit tests, not by a still.
- Not done from review round 3 (Medium, non-blocking): offsetting the app's global undo toast above the sheet's composer on
  phones (the toast is shared app-wide; a follow-up).

## Test results (real outputs, this session)
- `pnpm lint` clean · `pnpm typecheck` done · `pnpm test` → `Test Files 78 passed (78)`, `Tests 950 passed (950)` (incl.
  `assistant.test.ts` 5) · `pnpm api:check` current.
- `pnpm vitest run --config vitest.int.config.ts apps/api/src/ai` → `Test Files 4 passed (4)`, `Tests 54 passed (54)`.
- `playwright test e2e/assistant.spec.ts` (desktop + mobile) → `12 passed`: ask with steps, answer, citation, follow-up
  conversation, new conversation, close; draft card with new recipient and excerpt opens in the composer, nothing sent;
  Prekliči runs nothing, Potrdi posts the action and offers undo (restore posted); AI off → no button; quota → message;
  phone sheet fills the screen, controls ≥ 44 × 44 px, gives way to the cited thread.
- Full local e2e before the review fixes (both projects): `597 passed`, 1 failed (this spec's desktop-only assertion on the
  mobile project, fixed), 248 skipped (existing screenshot/opt-in specs).

## Deliberate breaks
1. A proposal runs as soon as it is shown (auto-confirm) → `✘ a proposed action runs only after Potrdi; Prekliči leaves the
   mail alone` (and the phone test) · `2 failed | 4 passed` → restored → `12 passed`.

## Design review (anthropic-skills:design-review, independent reviewer agent each round)
- Round 1 FAIL (8 changes: proposal targets, missing states, steps looked unfinished, nested warning box, sources order,
  one card pattern, suggestion chips, hit areas). All done.
- Round 2 FAIL (staging of the cancelled capture, toast over outcome, duplicate second turn, error-turn ✓, dark card edges,
  resolved-state labels, draft excerpt). All done.
- Round 3 **PASS** (scores 7–8). Of its three Medium items, the fixture consistency fixes are done; the toast offset over
  the phone sheet is a follow-up.
- Screenshots: `docs/tasks/TASK-029/` (desktop and mobile, light and dark: empty, waiting, error, answer, steps, confirmed,
  cancelled).

## NOT RUN
- Live smoke test with a real key (Owner's key; never CI).
- Full local e2e after the review fixes (assistant and screenshot specs ran; CI runs all).
