# TASK-073 feedback

## Product decisions taken without the Owner (authorised in the brief; recorded in ADR-087)
1. **Private and local base URLs are refused.** Only https on ports 443/8443, a host name (no IP literal, no
   `localhost`/single label), every DNS answer public; checked on save and on every call, the socket pinned to the
   checked address. Reason: the api runs on a shared server whose loopback and private network hold other services; a
   user-typed URL must not reach them (same stance as manual mail servers, ADR-035). A self-hosted model needs a public
   https name. An operator allow-list for private hosts can come later by ADR if the Owner wants it.
2. **Default models:** `gpt-5.6-luna` (fast: summaries, fix) and `gpt-5.6-terra` (smart: drafts, rewrite, assistant), the
   efficient and the balanced model of OpenAI's current GPT-5.6 family. Verified 2026-12-20 by web search against
   OpenAI's own model pages, which list the ids `gpt-5.6-terra` and `gpt-5.6-luna`:
   https://developers.openai.com/api/docs/models/gpt-5.6-terra.md,
   https://developers.openai.com/api/docs/models/gpt-5.6-luna.md, and the changelog entry for the GPT-5.6 family (Sol,
   Terra, Luna): https://developers.openai.com/api/docs/changelog.md. OpenAI's GPT-5 mini page recommends GPT-5.6 Terra
   for new low-latency work (https://developers.openai.com/api/docs/models/gpt-5-mini.md). Not checked with a live key
   (no real key in this session); the search results were dated up to August 2026, so a later rename is possible. Changeable
   without a release by `DT_AI_OPENAI_MODEL_FAST` / `DT_AI_OPENAI_MODEL_SMART`, and per user in the settings form.
3. **A key belongs to its provider.** Switching provider while a key is stored requires the new key in the same request;
   the old key is replaced (one credential per row, as before). Moving a stored OpenAI-compatible key to another base URL
   re-checks it there before saving.
4. **Managed plan stays Anthropic** (brief); the provider choice only applies to own keys.
5. **No `reasoning_effort`, no server-side fallback** on OpenAI-compatible calls: not every compatible model accepts the
   parameter (a 400 for the whole feature). The model's own default applies.
6. **`max_completion_tokens` only on `api.openai.com`**, `max_tokens` elsewhere (OpenAI's reasoning models refuse
   `max_tokens`; many compatible servers only know `max_tokens`).
7. **Key label:** `OpenAI ••••last4` on the OpenAI API, `<host> ••••last4` elsewhere (ADR-060 allows naming the provider the
   user chose where the key is shown).
8. **UI copy:** provider radio "Anthropic" / "OpenAI / združljiv"; fields "Osnovni URL API-ja", "Model za hitre naloge
   (povzetki)", "Model za zahtevnejše naloge (osnutki, pomočnik)" with the defaults as placeholders; "Uredi povezavo" edits
   the endpoint of a stored key without re-entering it. Managed copy unchanged (no provider name).
9. **Known limitation accepted:** endpoints whose model list needs no key (OpenRouter's `/models` is public) accept a wrong
   key at save; it fails on the first call with the usual "key invalid" message.

## Models used (part — tier — subagent yes/no)
- Whole task (design, api, web, docs) — high — no subagent (one coherent change across gateway, settings and UI).

## Pipeline (CI duration, deploy duration, runs triggered)
See the PR; one CI run per push. No deploy (dev is not deployed).

## What I implemented
- `openai.provider.ts`: Chat Completions adapter over `fetch` (stream, `[DONE]`, usage from the last chunk, refusal,
  tool calls assembled from pieces, finish-reason mapping, conversation conversion, key check via `/models`, error codes).
- `openai-endpoint.ts`: base URL normalisation and SSRF check, pinned `guardedFetch` (reuses the image proxy's
  `target`/`oneHop`), `AI_OPENAI` provider factory per base URL. New provider error code `blocked`.
- Migration 0055 (expand-only): `ai_settings.provider` widened, `base_url`, `model_fast`, `model_smart`.
- Gateway: `route()` picks adapter and model per call from the key's row (managed → Anthropic); metering records the
  adapter's name; `checkKey` takes a target.
- Settings API: `provider`, `endpoint`, `openaiDefaults` in GET; `provider`, `baseUrl`, `modelFast`, `modelSmart` in PUT;
  `provider`, `baseUrl` in `/ai/test`. OpenAPI client regenerated.
- Web: provider choice and endpoint fields in the key form, endpoint editor for a stored key, error messages, sl + en.
- E2E mock: announcements count as closed unless a spec opts in (see Deviations).

## Files changed (path — why)
- `apps/api/src/ai/openai.provider.ts`, `openai-endpoint.ts` — adapter and guard (new).
- `apps/api/src/ai/{access,gateway,ai-settings.service,ai.dto,ai.config,ai.controller,ai.module,provider,fake.provider}.ts` — routing, settings, config, DI, fakes.
- `apps/api/src/test-app.test-util.ts` — tests never reach an OpenAI-compatible endpoint either.
- `apps/api/src/ai/openai.provider.test.ts`, `openai.int.test.ts`, `access.test.ts`, `ai.int.test.ts` — tests.
- `packages/db/src/migrations/0055_ai_openai_provider.ts`, `index.ts`, `schema.ts` — data.
- `packages/api-client/*` — generated.
- `apps/web/app/_components/AiSection.tsx`, `_lib/ai-settings.ts(+test)`, `_lib/api/fake.ts` — UI.
- `apps/web/e2e/ai-settings.spec.ts`, `mock-api.ts`, `announcements.spec.ts`, `announcements-shots.spec.ts` — e2e.
- `packages/i18n/src/{sl,en}.json` — copy.
- `docs/03-DECISIONS.md` (ADR-087), `docs/technical/ai.md`, `docs/technical/api.md`, `docs/tasks/README.md`, spec, this file.

## Deviations from the task (and why)
- **E2E mock announcements default.** The holiday greeting (TASK-052) opens on 2026-12-20, the day this ran, and its
  modal covered the Settings button, so every spec that opens Settings failed (also on `dev`). `mockApi` now treats every
  announcement as closed unless `showAnnouncements: true`; the two announcement specs opt in. Outside TASK-073's scope but
  needed for a green `ci-ok`; TASK-072 will hit the same.
- PR size is above ~1500 changed lines counting the generated OpenAPI client and docs; the code is one feature that cannot
  be split without shipping a half settings API.
- ADR-059 is not edited; ADR-087 states that it supersedes its "OpenAI-compatible adapter: later" line.

## New dependencies
None.

## How to verify
- `pnpm --filter ./apps/api exec vitest run src/ai/openai.provider.test.ts` — 15 passed.
- `pnpm test:int -- apps/api/src/ai` (Docker stack up) — all AI integration suites pass.
- `cd apps/web && npx playwright test e2e/ai-settings.spec.ts` — the OpenAI-compatible flow passes.

## Test results (real outputs, counts)
- `pnpm test` (all workspaces): `Test Files 112 passed (112)`, `Tests 1391 passed (1391)`.
- `vitest --config vitest.int.config.ts apps/api/src/ai packages/db/src/migrate.int.test.ts`: AI suites `Tests 71 passed (71)`
  (incl. `openai.int.test.ts` 10), migrate suite passed (column list with the three new columns).
- `pnpm lint`: clean. `pnpm typecheck` (api, web): clean. `pnpm api:generate`: client regenerated.
- E2E `npx playwright test e2e/ai-settings.spec.ts e2e/announcements.spec.ts` (desktop + mobile): `38 passed (37.3s)`.
  Before the mock change the ai-settings specs failed on this day: the holiday dialog "intercepts pointer events" on
  "Nastavitve" (see Deviations).

## Deliberate breaks
- Refusal stop reason: the first run of the adapter test failed (`expected reason 'refusal', got 'end'`: a later
  `finish_reason: stop` overwrote it); fixed with a separate flag, test green.

## NOT RUN
- Live call against the real OpenAI API: never with a real key in this session (rule). The Owner can try it in the UI
  with their own key.
- Full e2e suite locally (CI runs it).

## Docs updated
ADR-087, `docs/technical/ai.md` (§OpenAI-compatible own key, pieces, config, tests), `docs/technical/api.md` (§AI),
task index row, spec.

## Open questions / risks
- Privacy policy (Owner's legal text): with this change mail content of AI calls can go to an endpoint the user chose;
  the policy should say so in general terms.
- If the Owner wants a self-hosted model on the server's own network, that needs an operator allow-list (new ADR).

## Suggested commit message
`feat(api,web): own key on OpenAI or an OpenAI-compatible endpoint (TASK-073)`
