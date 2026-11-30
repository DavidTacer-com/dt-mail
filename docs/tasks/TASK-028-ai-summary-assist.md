# TASK-028 — Thread summary and composer assist
Depends on: TASK-026 (AI gateway, ADR-059, ADR-060), TASK-016 (thread view), TASK-018 (composer, ADR-030), TASK-027 / stream
C23 (Settings → AI pomočnik, built in parallel)
Read first: docs/00-MANIFEST.md, docs/03-DECISIONS.md (ADR-014, ADR-059, ADR-060, ADR-061), docs/technical/ai.md,
docs/tasks/TASK-026-ai-gateway.md and feedback, `apps/api/src/ai`, `apps/web/app/_components/ThreadView.tsx`, `Composer.tsx`

## Goal
A user who turned AI on can, on demand: get a short summary of a thread; have a reply drafted from a one-line instruction;
shorten, expand, change the tone of, correct or translate what they are writing. Every answer streams in and is a draft the
user accepts, edits or undoes. Nothing is sent, saved or moved by the AI.

Two PRs (≤ ~1200 lines each, generated client not counted): **028-1** API features and prompts · **028-2** web UI.

## Scope
### 1. API (028-1), `/api/v1/ai`, streamed with `sendAiStream`, access through the gateway (off / byok / managed), metered
- `POST /ai/summarize { threadId, locale? }` — class `fast`, feature `thread_summary`. The caller's own thread (foreign or
  unknown id → 404). Messages from the database oldest first, drafts left out, quoted history, signatures and URLs stripped
  (`messageText` in `@dt-mail/mail-html`). Summary in the UI language (`locale`, default the account's): 3–6 `- ` bullets,
  then "Odprta vprašanja / naslednji koraki:" / "Open questions / next steps:" with bullets only when relevant.
- Long threads: the gateway's context cap (`DT_AI_MAX_INPUT_CHARS`) with `fit: "oldest_first"`: oldest messages are left
  out first, the newest alone is cut at its start, the model gets a fixed note, the client gets `done.omittedBlocks` / `cut`.
- `POST /ai/draft-reply { threadId?, messageId?, instruction, tone? }` — class `smart`, feature `draft_reply`. Reply to
  `messageId` (default the newest message; one not in the thread → 404; one of the two ids required, `messageId` alone finds
  its thread — added in 028-2 because a reopened reply draft knows only its message) with the thread up to it as context, following the
  user's instruction (1–1000 characters), in the thread's language unless the instruction says otherwise. Tones `neutral`
  (default), `formal`, `friendly`, `brief`. Output: plain text, paragraphs separated by a blank line (the web makes TipTap
  paragraphs of it; no HTML from the model reaches the editor).
- `POST /ai/rewrite { text, action, targetLanguage? }` — feature `rewrite`; actions `shorten|expand|formal|friendly|fix|translate`;
  `targetLanguage` (ISO 639-1 from a fixed list) required with `translate` and refused otherwise; text 1–30,000 characters.
  Class `smart`, except `fix` on `fast`: a mechanical correction that must not change wording, where latency matters more than
  style (ADR-061).
- Safety: mail and composer text only as `<mail_data>` blocks (sender and date inside the block); the system prompt is the
  gateway's rules plus the feature's constant instructions; the task line is ours (the user's instruction quoted in it); no
  tools; outputs are drafts only. Hostile-mail fixture in the tests.
- Prompts in versioned files `apps/api/src/ai/prompts/*.v1.ts`, chosen in `prompts/index.ts`; never logged.
### 2. Web (028-2)
- Thread toolbar: "Povzetek", shown only when AI is ready (`GET /ai/settings` `ready`). A collapsible panel above the
  messages streams the summary, with "Kopiraj" and "Ponovno ustvari"; a note when older messages were left out.
- Composer toolbar: "AI" menu: "Osnutek odgovora…" (a small prompt field; the result is inserted above the quote as a block
  the user accepts or undoes), "Skrajšaj", "Razširi", "Bolj formalno", "Bolj prijazno", "Popravi slovnico", "Prevedi v…"
  on the selection or the whole body, with undo. The answer streams in.
- AI not ready: "Povzetek" is hidden; the composer's AI panel says AI is off and "Vklopi AI v nastavitvah" opens Settings →
  AI pomočnik (section anchor `ai`, element `#settings-ai`, built by stream C23).
- Errors and quota as clear messages; no provider name anywhere (ADR-060).
### 3. Metering
Every call is a row in `ai_usage` (features `thread_summary`, `draft_reply`, `rewrite`), so the settings usage (C23) shows it.

## Decisions already made (do not re-decide)
ADR-014, ADR-059 (gateway, classes, safety), ADR-060 (no provider name in the UI), ADR-061 (this task's choices).

## Tests
- Integration (fake provider, real Postgres): each endpoint streams; B cannot summarise or draft from A's thread (404, no
  provider call); off → `ai_off`; managed over quota → 429; context cap drops oldest first and stays under the cap; hostile
  fixture: system prompt and task line unchanged, the mail inside exactly one block that cannot be closed; logs carry no text.
- Unit: `fitPrompt` (keep, drop oldest, cut newest, exactly at the cap, neutralised tail); `messageText`.
- Web e2e with a mocked stream: Povzetek appears; draft inserted and undone; rewrite on a selection; AI-off state.
- Manual live smoke test with `DT_AI_LIVE_ANTHROPIC_KEY` (`pnpm test:live:ai`), never in CI: the real prompts with the
  hostile fixture.

## Must not touch
Settings → AI pomočnik (stream C23), the gateway's access rules, prod, servers, secrets.

## Allowed dependencies
None new.

## Acceptance criteria
- `pnpm lint && pnpm typecheck && pnpm test && pnpm api:check`, `pnpm test:int` (ai suites), web e2e pass; CI `ci-ok` green.
- No test calls a real provider; no prompt, completion or mail text in logs.
- Screenshots of the panel and the composer menu (light/dark, desktop/mobile), design review.
- Feedback written (`TASK-028.feedback.md`), docs updated.
