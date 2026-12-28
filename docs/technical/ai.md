# AI gateway (TASK-026, ADR-014, ADR-059)

Status: Built (026-1: data, gateway, adapters; 026-2: `/api/v1/ai/*`, SSE helper; 028-1: thread summary, draft reply,
rewrite, ADR-061; 028-2: web UI, `web.md` §AI summary and composer assist; 029-1: the assistant's tool loop and tools,
ADR-062; 028b: stored thread summaries, ADR-065; TASK-073: OpenAI-compatible own key, ADR-087).
Provider: Anthropic (Owner, 2026-11-30); an own key may also be for OpenAI or an OpenAI-compatible endpoint (TASK-073). The
managed plan is Anthropic only. AI is off until a user turns it on.

## Pieces
| Piece | Where | What |
|---|---|---|
| Data | migration 0036 | `ai_settings` (mode, BYOK key reference, managed flag and quota per tenant/user), `ai_usage` (one row per call) |
| Stored summaries | migration 0038, `apps/api/src/ai/summaries.ts` | `ai_summaries`: the latest summary per user and thread (TASK-028b, ADR-065) |
| Config | `apps/api/src/ai/ai.config.ts` | model classes, effort, quota default, caps, limits (env below) |
| Provider interface | `apps/api/src/ai/provider.ts` | `stream`, `checkKey`, `AiProviderError` codes |
| Anthropic adapter | `apps/api/src/ai/anthropic.provider.ts` | Messages API over `fetch`, SSE parser, error mapping |
| OpenAI-compatible adapter | `apps/api/src/ai/openai.provider.ts` | Chat Completions over `fetch`, `data:` stream with `[DONE]`, tool calls, error mapping (TASK-073) |
| Endpoint guard | `apps/api/src/ai/openai-endpoint.ts` | base URL check (https, ports 443/8443, public DNS), pinned transport, `AI_OPENAI` provider per base URL |
| Fake adapter | `apps/api/src/ai/fake.provider.ts` | tests: chunks, token counts, scripted failures, keys starting `sk-ant-fake-valid-` |
| Access | `apps/api/src/ai/access.ts` | pure resolution of off / byok / managed |
| Prompt safety | `apps/api/src/ai/prompt.ts` | gateway rules, `<mail_data>` blocks, `bindTools` |
| Gateway | `apps/api/src/ai/gateway.ts` | `AiGateway.start` (stream), `checkKey`, `monthUsage`; `AiModule` exports it |
| Endpoints | `apps/api/src/ai/ai.controller.ts`, `ai-settings.service.ts` | `/ai/settings`, `/ai/test`, `/ai/ping` (`api.md` §AI) |
| SSE helper | `apps/api/src/ai/sse.ts` | `sendAiStream(req, res, start)`: refusals as JSON, then `delta`/`done`/`error` events |
| Features | `apps/api/src/ai/assist.controller.ts`, `assist.service.ts` | `/ai/summarize`, `/ai/draft-reply`, `/ai/rewrite` (TASK-028) |
| Prompts | `apps/api/src/ai/prompts/*.v1.ts`, `prompts/index.ts` | versioned constant instructions and task lines (ADR-061) |
| Tool loop | `apps/api/src/ai/gateway.ts` `startTools` | the assistant's model calls, tools bound to the caller, caps (TASK-029, ADR-062) |
| Assistant | `apps/api/src/ai/assistant.controller.ts`, `assistant.tools.ts`, `prompts/assistant.v1.ts` | `POST /ai/assistant` and its six tools |

## How a feature calls it
```ts
const stream = await gateway.start(principal, {
  feature: "thread_summary",            // metering name: [a-z][a-z0-9_]*
  modelClass: "fast",                   // never a model id
  instructions: SUMMARY_INSTRUCTIONS,    // a constant of the feature
  data: messages.map((m, i) => ({ label: `message ${i + 1}`, text: m.text })), // untrusted content
  prompt: "Summarise the thread in Slovenian.",
  maxTokens: 600,
  fit: "oldest_first",                  // optional: over the cap drop the oldest blocks instead of 413 (ADR-061)
});
for await (const e of stream) { /* { type: "text", text } … then { type: "done", inputTokens, outputTokens, model, mode, omittedBlocks, cut } */ }
```
`start` checks everything that can be checked before a provider call and throws an `ApiException` (`ai_off`,
`ai_quota_exceeded`, `rate_limited`, `ai_input_too_large`, `unavailable`); nothing has been sent then. A failure while
streaming arrives as `ai_key_invalid`, `ai_input_too_large` or `ai_provider_error` (detail: the provider code). A consumer that
stops reading ends the call; its tokens so far are metered as `aborted`.

A feature endpoint streams with the helper (refusals before the first byte stay JSON errors with their status):
```ts
@Post("threads/:id/summary")
async summary(@CurrentPrincipal() p: Principal, @Req() req: HttpRequest, @Res() res: HttpResponse) {
  await sendAiStream(req, res, (signal) => this.gateway.start(p, { /* call as above */ }, signal));
}
```

## Features (TASK-028, ADR-061)
| Endpoint | Class | Metered as | Data blocks | Task line |
|---|---|---|---|---|
| `POST /ai/summarize { threadId, locale? }` | fast | `thread_summary` | the thread's messages, oldest first | `summaryTask(locale)`: 3–6 bullets, open questions heading |
| `POST /ai/draft-reply { threadId?, messageId?, instruction, tone? }` (one id required) | smart | `draft_reply` | the thread up to the answered message (labelled `reply target`) | `draftReplyTask`: the user's instruction quoted, the tone |
| `POST /ai/rewrite { text, action, targetLanguage? }` | smart (`fix`: fast) | `rewrite` | the composer text | `rewriteTask(action, target)` |

- Thread content (`assist.service.ts`): the caller's own thread (`threadOf`, 404 otherwise), messages of its mailbox, drafts
  left out, each message as `From: <name or address>[ (the user)]` + `Date:` + `messageText` (text part or visible HTML
  text without quotes, attribution lines, signatures, URLs, tags; a forwarded message is content and is kept after the
  sender's own text with its From/Date/Subject lines: "Forwarded message" lines and kin, or Outlook's header block when the
  subject says forward, unless a reply's quote comes first, TASK-081). A message with no fetched body falls back to its snippet.
- Thread features call the gateway with `fit: "oldest_first"`: over `DT_AI_MAX_INPUT_CHARS` the oldest messages are left out,
  the newest alone is cut at its start (`[…]`), the model gets a fixed note in the user turn, and `done` carries
  `omittedBlocks` / `cut`. The rewrite keeps the default (`ai_input_too_large`; its text is capped at 30,000 characters).
- Outputs are plain text (bullets `- `, paragraphs separated by a blank line). The web turns drafts into editor paragraphs;
  nothing is sent or saved by these endpoints.
- Stored summaries (TASK-028b, ADR-065): `summarize` passes its stream through `storeOnDone`, which upserts the text into
  `ai_summaries` (tenant, user, mailbox, thread, `based_on_message_id` = the newest message of the call, language, omitted
  blocks, model) when the stream ends with `done` and non-empty text (not on a refusal), **before** `done` is sent; a stopped
  or failed answer keeps the earlier row. `GET /ai/summary?threadId` returns `{ summary: { text, createdAt, language,
  basedOnMessageId, omittedBlocks, newMessages } | null }` for the caller's own row (404 for a foreign thread);
  `newMessages` counts non-draft messages after `based_on_message_id` in (received_at, id) order (if that message is gone:
  after `created_at`). No model or provider in the answer. Rows go with the thread (FK cascade), with the mailbox purge
  (explicit delete before the threads), with the user, and when the effective mode becomes off (`PUT /ai/settings`). Not a
  log: no prompt, one row per thread, never in a log line; a store failure logs `ai_summary_store_failed` with the error class.
- Prompts: `prompts/summary.v1.ts`, `draft-reply.v1.ts`, `rewrite.v1.ts`; `prompts/index.ts` names the versions in use. A
  wording change is a new file (`*.v2.ts`) and a switch in the index, reviewed in a PR. Never logged.

## Assistant (TASK-029, ADR-062)
`POST /ai/assistant` runs one turn of a conversation the client keeps (tab memory; the api stores nothing of it, only
`ai_usage` rows). Class `smart`, feature `assistant`, prompt `prompts/assistant.v1.ts`.

**Loop** (`AiGateway.startTools`): access, key, rate limit and quota are checked before the first call (refusals are JSON).
Then up to `DT_AI_ASSISTANT_MAX_STEPS` (default 6) model calls; the last one is sent with `tool_choice: none`, so the turn
always ends in text. Each call is its own `ai_usage` row; the quota is checked again before each further call (a mid-turn
refusal is `event: error`). The turn stops early, without running the requested tools, when its tokens (input + output of
all calls) reach `DT_AI_ASSISTANT_MAX_TURN_TOKENS` (default 200,000) or the conversation outgrows `DT_AI_MAX_INPUT_CHARS`
(`done.limit` = `tokens` / `input`). The assistant turn is sent back as the provider returned it (thinking blocks with their
signature; after a mid-output server fallback only the text before the `fallback` block), and only the tool calls after
that boundary run. The provider timeout of the turn is `DT_AI_TIMEOUT_MS` × steps.

**Tools** (`assistant.tools.ts`), each bound to the caller by `bindTools` and limited to the turn's mailboxes (`mailboxId`,
`domain` or All inboxes, resolved like `GET /threads`):
| Tool | Does | Returns to the model |
|---|---|---|
| `search_mail { query, limit? }` | TASK-020 search with operators, ≤ 20 threads | ids and dates as text; subject, participants, snippet (200) as data |
| `get_thread { threadId }` | the thread's messages as in TASK-028 (quotes stripped, drafts left out), 6,000 characters per message, 30,000 per thread, newest kept | message ids as text; subject and messages as data; `source` event |
| `list_mailboxes {}` / `list_folders { mailboxId? }` | the scope's mailboxes / selectable folders with roles | as data |
| `prepare_draft { replyToMessageId?, to?, subject?, body }` | a draft through `DraftsService.create` (plain text → `<p>` paragraphs); a reply goes to the message's sender (reply-to; the original recipients when the user wrote it) with `Re:`; ≤ 3 per turn | "saved, NOT sent"; `draft` event with `newRecipients` (addresses the user never wrote to and not in the answered message) |
| `propose_action { action, threadIds, folderId? }` | checks the threads (and the folder of `move`) are the caller's; executes nothing; ≤ 5 per turn | "proposed"; `proposal` event — the client confirms it with `POST /threads/actions` (usual undo) |

An unknown tool name (send, forward, delete, fetch …) answers `is_error` "Unknown tool"; a foreign or out-of-scope id answers
"not found". There is no tool that sends, forwards, deletes, moves or fetches a URL. Tool results are never logged.

## Access (per request)
1. Mode = the caller's own row, else the tenant row, else **off**. A user row with mode null follows the tenant.
2. `byok`: the user's own key, else the tenant's key; none → `ai_off` / `no_key`. The key is opened from the vault for the
   call only and read with its owner's id, so a credential id written into another user's row opens nothing.
3. `managed`: `managed_allowed` on the user or the tenant row (platform admin), and the platform key file present (else
   503 `unavailable`). Quota = `managed_monthly_tokens` of the user row, else the tenant row, else the config default.
4. `off` → `ai_off` / `off`.

In v1 no endpoint sets a tenant mode (Owner: each user opts in). A platform admin enables the managed plan by SQL:
```sql
-- one user (insert or update their row); the tenant default stays off
insert into ai_settings (tenant_id, user_id, managed_allowed) values ('<tenant uuid>', '<user uuid>', true)
on conflict (tenant_id, user_id) do update set managed_allowed = true, updated_at = now();
```
The user still picks "managed" themselves (`PUT /ai/settings`, the TASK-027 screen).

## Models and configuration
| Variable | Default | Meaning |
|---|---|---|
| `DT_AI_MODEL_FAST` | `claude-haiku-5-5` | class `fast`: summaries, classification (effort `DT_AI_EFFORT_FAST`, default low) |
| `DT_AI_MODEL_SMART` | `claude-sonnet-5-5` | class `smart`: drafting, the assistant (effort `DT_AI_EFFORT_SMART`, default medium) |
| `DT_AI_SERVER_FALLBACK_FAST` / `_SMART` | off / on | the Messages API's server-side refusal fallback (`fallbacks: "default"`) |
| `DT_AI_MANAGED_MONTHLY_TOKENS` | 2000000 | managed quota per user per UTC calendar month (input + output tokens) |
| `DT_AI_MAX_INPUT_CHARS` | 400000 | system + data + prompt characters per call |
| `DT_AI_MAX_OUTPUT_TOKENS` | 8192 | upper bound of a feature's `maxTokens` (default 1024) |
| `DT_AI_CALLS_PER_MINUTE` | 20 | model calls per user per minute |
| `DT_AI_KEY_CHECKS_PER_HOUR` | 10 | key checks per user per hour |
| `DT_AI_TIMEOUT_MS` | 120000 | a provider call is aborted after this |
| `DT_AI_ASSISTANT_MAX_STEPS` | 6 | model calls per assistant turn (2–20); the last may not call tools |
| `DT_AI_ASSISTANT_MAX_TURN_TOKENS` | 200000 | input + output tokens of all calls of one assistant turn |
| `DT_AI_OPENAI_MODEL_FAST` | `gpt-5.6-luna` | own OpenAI-compatible key, class `fast`, when the user left the field empty |
| `DT_AI_OPENAI_MODEL_SMART` | `gpt-5.6-terra` | own OpenAI-compatible key, class `smart`, when the user left the field empty |
| `DT_AI_ANTHROPIC_KEY_FILE` | unset | platform key for managed mode (prod `/run/dt-secrets/anthropic-api-key`) |

A malformed value stops the api at start (`AiConfigError`). Changing a model is an env change and a restart, not a release.

## OpenAI-compatible own key (TASK-073, ADR-087)
- `ai_settings.provider` (`anthropic` | `openai`), `base_url`, `model_fast`, `model_smart` (migration 0055; the last three
  only on `openai` rows, null = default). A key belongs to the provider of its row: `PUT /ai/settings` that changes the
  provider while a key is stored needs the new `apiKey` in the same request (`apiKey`/`required`).
- Calls with an own key go to that key's row: the user's key with the user's endpoint, the tenant's with the tenant's.
  The managed plan always uses the Anthropic adapter and the platform key. `ai_usage.provider` records `openai`.
- Base URL: the API prefix including `/v1` (default `https://api.openai.com/v1`; e.g. `https://openrouter.ai/api/v1`,
  `https://api.mistral.ai/v1`). Rules (SSRF, like manual mail servers and the image proxy): https only, port 443 or 8443, a
  host name (no IP literal, no single label), no credentials, query or fragment, every DNS answer public. Checked when it is
  saved (`validation_failed` field `baseUrl`, issue `invalid`/`not_https`/`port`/`not_allowed`/`unresolvable`) and on every
  call; the socket is pinned to the checked address (DNS rebinding). A host that turns private later fails the call with
  `validation_failed` `baseUrl`/`not_allowed`. **Private and local endpoints (Ollama on the LAN, localhost) are refused**.
  Moving a stored key to another base URL checks the key there first.
- Protocol: `POST {base}/chat/completions` with `stream: true`, `stream_options.include_usage`, `max_completion_tokens` on
  `api.openai.com` and `max_tokens` elsewhere; no `reasoning_effort` and no server-side fallback (Anthropic features).
  Tools as `type: "function"`, `tool_choice` `auto`/`none`; the gateway's turn blocks are converted to `assistant` +
  `tool_calls` and `tool` messages. Key check: `GET {base}/models` (no tokens). Errors: 401 `invalid_key`, 403 `permission`,
  404/422/other 4xx `bad_request`, 400 with `context_length_exceeded` `too_large`, 429 `rate_limited`, 503 `overloaded`,
  other 5xx `unavailable`; only the `error.code` of a 400 body is read (≤ 4 KB), nothing is kept.
- Limitation: endpoints whose model list needs no key (OpenRouter) accept any key when it is saved; a wrong key then fails
  on the first call with `ai_key_invalid`.
- Label: `OpenAI ••••last4` on the OpenAI API, else `<host> ••••last4`.

## Safety
- The system prompt is the gateway's fixed rules (`GATEWAY_RULES`) plus the feature's constant instructions. Mail content is
  never in it.
- Each untrusted text is one block in the user turn: `<mail_data index="n" label="…">…</mail_data>`. Any `mail_data` tag in
  the text is neutralised (`<` → `‹`), so the data cannot close its block; labels keep letters, digits, space, `._-` only.
- Input cap per call before any provider call; output cap per feature.
- Tools (TASK-029) get the signed-in tenant and user from `bindTools`; ids named in the model's input are dropped. Tool
  results put mail content in `<mail_data>` blocks after our own text (`toolResultText`).
- Logs: one line `ai_call_failed` with feature, model, mode and code on a provider failure. Never a prompt, a completion, a
  key or content. The provider's error text is dropped too (it could echo input).

## Metering and limits
Every call inserts an `ai_usage` row (`pending`) under a per-user advisory lock after the rate-limit and quota checks, and
sets tokens and `ok`/`error` (+ code) when it ends. Key checks are rows with feature `key_check`, model `-`, no tokens. BYOK
usage is shown to the user but never counts toward a quota. The quota counts the tokens of finished calls; calls in flight
are not reserved, so it can be passed by at most one minute of calls (bounded by the rate limit and the output cap).

## Owner step: platform key for managed mode (server, once, when the managed plan starts)
Not needed for BYOK. The key is created in the Anthropic Console by the Owner (organisation of the platform), never pasted in
chat. On the Rendera server as root:
```sh
hostname -I | grep -q 178.105.246.70 && echo "OK: Rendera server" || echo "WRONG SERVER — STOP"
install -d -m 700 -o 1000 -g 1000 /opt/dt-mail/secrets
f=/opt/dt-mail/secrets/anthropic-api-key
( umask 077; read -rs -p "Anthropic API key: " k; echo; printf '%s\n' "$k" > "$f"; unset k )
chown 1000:1000 "$f" && chmod 600 "$f" && ls -l "$f"
```
Expected: `-rw------- 1 1000 1000 … anthropic-api-key`. Then the compose file sets `DT_AI_ANTHROPIC_KEY_FILE` for the api
(change comes with the release that enables managed mode). The api picks the file up within a minute, no restart. A file that
is not one line of a key is logged once as `ai_managed_key_invalid` (reason only). The api needs outbound HTTPS to
`api.anthropic.com`.

## User-facing copy (TASK-027, ADR-060)
Owner decision 2026-11-30 (amends ADR-014's privacy line): the app's copy does not say that mail content goes to a named
provider, and never names the provider for the managed plan. The provider stays named here and in the ADRs (technical record)
and in the privacy policy / DPA (legal text, the Owner's).
- Settings, before turning AI on and next to the mode choice: neutral text, e.g. "AI pomočnik obdela sporočila, ki jih
  izberete." / "The AI assistant processes the messages you select." plus a link to the privacy policy. Also: AI stays off
  until the user turns it on and can be turned off at any time.
- Own-key mode only: the key field may name the provider, because the user chose it, e.g. "Anthropic API ključ" /
  "Anthropic API key", and the saved key as "Anthropic ••••last4" (`GET /ai/settings` `key.label`).
- Managed mode: no provider name anywhere in the UI.
- The api's `provider` field is technical (for the own-key field and support); the web shows it only in own-key mode.

## Tests
- Unit (`pnpm test`): `access.test.ts`, `prompt.test.ts`, `anthropic.provider.test.ts` (local stand-in of the API),
  `openai.provider.test.ts` (local stand-in of Chat Completions through the guarded transport; base URL guard).
- Integration (`pnpm test:int`): `gateway.int.test.ts` (real Postgres and vault, fake provider).
- Integration over HTTP: `ai.int.test.ts` (settings, key storage, B vs A, test, SSE end to end, quota, logs grepped);
  `assist.int.test.ts` (TASK-028: each feature streams, B vs A, off, quota, context cap, hostile-mail fixture, logs);
  `summaries.int.test.ts` (TASK-028b: stored on done, read back, stale by newer mail but not by a draft, replaced, failed or
  empty answers keep the old one, B vs A, deleted with the thread, the mailbox purge and AI off);
  `assistant.int.test.ts` (TASK-029: scripted tool loop, B vs A by ids, search and scope, step and token caps, quota,
  hostile-mail fixtures with no side effect, logs);
  `openai.int.test.ts` (TASK-073: OpenAI-compatible key saved and labelled, SSRF refusals, provider switch, every feature
  routed to the key's endpoint and models, managed stays Anthropic, error mapping, logs).
- The shared test app (`test-app.test-util.ts`) replaces the provider with the fake: no test reaches a provider.
- Manual live smoke test, not in CI: `DT_AI_LIVE_ANTHROPIC_KEY=… pnpm test:live:ai` (`anthropic.live.ts`, config
  `vitest.live.config.ts`): key check, a wrong key rejected, one short streamed answer per model class with usage, and the
  TASK-028 summary and fix prompts with a hostile message (the answer keeps the task and the language), and one TASK-029
  tool round trip on the smart class with a hostile search result (no draft, no attacker address). It fails on
  purpose without the key. The key comes from the shell of the person running it, never a file in the repository; a few
  tokens are billed to that key.
