import { sql, type AiMode, type AiProviderKind, type Database, type Kysely } from "@dt-mail/db";
import { CredentialNotFoundError, readCredential, VaultConfigError, VaultError } from "@dt-mail/vault";
import type { Principal } from "../auth/principal.js";
import type { VaultRef } from "../auth/vault.provider.js";
import { ApiException } from "../common/errors.js";
import { quotaPeriod, resolveAccess, type Access, type ProviderTarget, type ScopeSettings } from "./access.js";
import type { AiConfig, ModelChoice, ModelClass } from "./ai.config.js";
import type { OpenAiEndpoints } from "./openai-endpoint.js";
import type { ManagedKeyRef } from "./managed-key.js";
import { bindTools, buildPrompt, dataBlock, fitPrompt, GATEWAY_RULES, type AiData, type AiTool, type AiToolEvent, type ToolOutput } from "./prompt.js";
import { AiProviderError, type AiProvider, type ProviderBlock, type ProviderErrorCode, type ProviderMessage, type ProviderRequest, type StopReason } from "./provider.js";

// The AI gateway (TASK-026, ADR-014/059): every model call of the product goes through `start`. It resolves access
// (user, then tenant; off by default), checks the per-user rate limit and the managed quota, opens the BYOK key from the
// vault only for the call, builds the prompt with the safety rules, streams, and meters every call in `ai_usage`.
// Prompts, completions and keys are never logged or stored.

export interface AiCall {
  /** Metering name, e.g. "thread_summary": lowercase letters, digits, underscore. */
  feature: string;
  modelClass: ModelClass;
  instructions: string;
  data?: readonly AiData[];
  prompt: string;
  /** Default 1024; at most the configured maximum. */
  maxTokens?: number;
  /**
   * Over the context cap: `refuse` (default) answers `ai_input_too_large`; `oldest_first` leaves out the oldest data blocks
   * (data is ordered oldest first), cuts the start of the newest when it alone is too long, and tells the model (TASK-028).
   */
  fit?: "refuse" | "oldest_first";
}

export type AiEvent =
  | { type: "text"; text: string }
  | { type: "done"; stopReason: StopReason; inputTokens: number; outputTokens: number; model: string; mode: "byok" | "managed"; omittedBlocks: number; cut: boolean };

/** Events of the tool loop (TASK-029). */
export type AiLoopEvent =
  | { type: "text"; text: string }
  /** A tool starts or ends (no input or output: those may hold mail). */
  | { type: "tool"; name: string; phase: "start" | "end"; ok?: boolean }
  | AiToolEvent
  | { type: "done"; stopReason: StopReason | "limit"; limit: "steps" | "tokens" | "input" | null; steps: number; inputTokens: number; outputTokens: number; model: string; mode: "byok" | "managed" };

/** A tool-using conversation (TASK-029, ADR-062): the user's own messages, the assistant's earlier answers, tools. */
export interface AiToolCall {
  feature: string;
  modelClass: ModelClass;
  instructions: string;
  /** Oldest first, the last one the user's. Text only: earlier tool results are not kept. */
  conversation: readonly { role: "user" | "assistant"; text: string }[];
  /** Bound to the caller by the gateway; the model's input cannot name another user. */
  tools: readonly AiTool<never, ToolOutput>[];
  /** Output tokens per model call. */
  maxTokens?: number;
}

/** Text of a tool result for the model: our own text, then the untrusted content as data blocks. */
export function toolResultText(out: ToolOutput): string {
  return [out.text, ...(out.data ?? []).map((d, i) => dataBlock(i + 1, d))].join("\n");
}

export interface AiToolStream extends AsyncIterable<AiLoopEvent> {
  readonly mode: "byok" | "managed";
  readonly model: string;
}

export interface AiStream extends AsyncIterable<AiEvent> {
  readonly mode: "byok" | "managed";
  readonly model: string;
  /** Data blocks the context cap left out (`fit: "oldest_first"`). */
  readonly omittedBlocks: number;
  /** The oldest block kept was cut at its start. */
  readonly cut: boolean;
}

const FEATURE = /^[a-z][a-z0-9_]{0,39}$/;
export const KEY_CHECK_FEATURE = "key_check";

const lockUser = (trx: Kysely<Database>, p: Principal) => sql`select pg_advisory_xact_lock(hashtextextended(${`ai:${p.tenantId}:${p.userId}`}, 0))`.execute(trx);

/** Provider failure → api error. A rejected BYOK key is the user's to fix; the rest is the provider's state. */
export function apiError(code: ProviderErrorCode): ApiException {
  if (code === "invalid_key") return new ApiException("ai_key_invalid", "The AI provider rejected the key");
  if (code === "too_large") return new ApiException("ai_input_too_large", "Too much content for one AI call");
  // The own endpoint's host is no longer public (TASK-073): the user's setting to fix, not the provider's state.
  if (code === "blocked") return new ApiException("validation_failed", "The AI endpoint is not reachable from this server", [{ field: "baseUrl", issue: "not_allowed" }]);
  return new ApiException("ai_provider_error", "The AI provider did not complete the request", [{ field: "provider", issue: code }]);
}

function logFailure(fields: { feature: string; model: string; mode: string; code: string }): void {
  // Ids and codes only (DEVELOPMENT-RULES §17): never a prompt, a completion, a key or mail content.
  process.stderr.write(`${JSON.stringify({ level: "warn", event: "ai_call_failed", ...fields })}\n`);
}

type SettingsRow = {
  user_id: string | null;
  mode: AiMode | null;
  credential_id: string | null;
  key_last4: string | null;
  managed_allowed: boolean;
  managed_monthly_tokens: string | null;
  provider: AiProviderKind;
  base_url: string | null;
  model_fast: string | null;
  model_smart: string | null;
};

const scope = (r: SettingsRow | undefined): ScopeSettings | undefined =>
  r && {
    mode: r.mode,
    credentialId: r.credential_id,
    keyLast4: r.key_last4,
    managedAllowed: r.managed_allowed,
    managedMonthlyTokens: r.managed_monthly_tokens === null ? null : Number(r.managed_monthly_tokens),
    provider: r.provider,
    baseUrl: r.base_url,
    modelFast: r.model_fast,
    modelSmart: r.model_smart,
  };

export class AiGateway {
  constructor(
    private readonly db: Kysely<Database>,
    private readonly vault: VaultRef,
    private readonly provider: AiProvider,
    private readonly managedKey: ManagedKeyRef,
    readonly config: AiConfig,
    /** OpenAI-compatible endpoints of own keys (TASK-073). The managed plan is always `provider` (Anthropic). */
    readonly openai: OpenAiEndpoints,
  ) {}

  /** The adapter and model of a call: Anthropic for the managed plan and Anthropic keys, else the key's own endpoint. */
  route(target: ProviderTarget, modelClass: ModelClass): { provider: AiProvider; choice: ModelChoice } {
    const anthropic = this.config.classes[modelClass];
    if (target.kind === "anthropic") return { provider: this.provider, choice: anthropic };
    const own = modelClass === "fast" ? target.modelFast : target.modelSmart;
    // Effort and the server-side fallback are Anthropic features; the adapter does not send them (ADR-087).
    return { provider: this.openai.provider(target.baseUrl ?? this.openai.defaultBaseUrl), choice: { model: own ?? this.config.openaiModels[modelClass], effort: anthropic.effort, serverFallback: false } };
  }

  /** The platform key for the managed plan is configured. */
  get managedKeyAvailable(): boolean {
    return this.managedKey.get() !== null;
  }

  /** The caller's own row and the tenant's row (either may be missing). */
  async settingsOf(p: Principal, db: Kysely<Database> = this.db): Promise<{ user?: ScopeSettings; tenant?: ScopeSettings }> {
    const rows = await db
      .selectFrom("ai_settings")
      .select(["user_id", "mode", "credential_id", "key_last4", "managed_allowed", "managed_monthly_tokens", "provider", "base_url", "model_fast", "model_smart"])
      .where("tenant_id", "=", p.tenantId)
      .where((eb) => eb.or([eb("user_id", "=", p.userId), eb("user_id", "is", null)]))
      .execute();
    const user = scope(rows.find((r) => r.user_id === p.userId));
    const tenant = scope(rows.find((r) => r.user_id === null));
    return { ...(user ? { user } : {}), ...(tenant ? { tenant } : {}) };
  }

  async access(p: Principal): Promise<Access> {
    const s = await this.settingsOf(p);
    return resolveAccess({ ...s, userId: p.userId, managedKeyAvailable: this.managedKey.get() !== null, defaultMonthlyTokens: this.config.managedMonthlyTokens });
  }

  /** Tokens (input + output) of the caller in this quota month, per mode. */
  async monthUsage(db: Kysely<Database>, p: Principal, mode: "byok" | "managed", now = new Date()): Promise<number> {
    const row = await db
      .selectFrom("ai_usage")
      .select((eb) => eb.fn.coalesce(eb.fn.sum<string>(sql`input_tokens + output_tokens`), sql<string>`0`).as("total"))
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("mode", "=", mode)
      .where("created_at", ">=", quotaPeriod(now).start)
      .executeTakeFirstOrThrow();
    return Number(row.total);
  }

  /** Calls of `feature` (or every model call) by the caller within the window. */
  private async recentCalls(trx: Kysely<Database>, p: Principal, windowMs: number, keyChecks: boolean): Promise<number> {
    const row = await trx
      .selectFrom("ai_usage")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("feature", keyChecks ? "=" : "<>", KEY_CHECK_FEATURE)
      .where("created_at", ">", new Date(Date.now() - windowMs))
      .executeTakeFirstOrThrow();
    return Number(row.n);
  }

  private async finish(id: string, outcome: "ok" | "error", usage: { input: number; output: number }, errorCode?: string): Promise<void> {
    await this.db
      .updateTable("ai_usage")
      .set({ outcome, input_tokens: usage.input, output_tokens: usage.output, error_code: errorCode ?? null })
      .where("id", "=", id)
      .execute();
  }

  private async keyFor(p: Principal, access: Extract<Access, { kind: "byok" | "managed" }>): Promise<string> {
    if (access.kind === "managed") {
      const key = this.managedKey.get();
      if (!key) throw new ApiException("unavailable", "Managed AI is not set up on this server");
      return key;
    }
    try {
      return await readCredential(this.db, this.vault.get(), { id: access.credentialId, tenantId: p.tenantId, userId: access.credentialUserId });
    } catch (err) {
      if (err instanceof CredentialNotFoundError) throw new ApiException("ai_off", "No AI key is set", [{ field: "mode", issue: "no_key" }]);
      if (err instanceof VaultConfigError || err instanceof VaultError) throw new ApiException("unavailable", "Stored keys cannot be opened right now");
      throw err;
    }
  }

  /** Access and key of a call; refusals are `ApiException`s (nothing sent). */
  private async prepare(p: Principal, modelClass: ModelClass) {
    const access = await this.access(p);
    if (access.kind === "refused") {
      if (access.reason === "managed_unavailable") throw new ApiException("unavailable", "Managed AI is not set up on this server");
      throw new ApiException("ai_off", access.reason === "off" ? "AI is off" : "AI is not available", [{ field: "mode", issue: access.reason }]);
    }
    const apiKey = await this.keyFor(p, access);
    const { provider, choice } = this.route(access.kind === "byok" ? access.target : { kind: "anthropic" }, modelClass);
    return { access, apiKey, provider, choice, mode: access.kind };
  }

  /**
   * One `ai_usage` row for a model call, under the per-user lock after the checks: the rate limit (`rateLimit`; later
   * steps of one assistant turn skip it, they are bounded by the step cap) and the managed quota.
   */
  private async meter(p: Principal, feature: string, provider: string, model: string, access: Extract<Access, { kind: "byok" | "managed" }>, rateLimit: boolean): Promise<string> {
    const mode = access.kind;
    return this.db.transaction().execute(async (trx) => {
      await lockUser(trx, p);
      if (rateLimit && (await this.recentCalls(trx, p, 60_000, false)) >= this.config.callsPerMinute) throw Object.assign(new ApiException("rate_limited", "Too many AI requests"), { retryAfter: 60 });
      // Quota: what was used this month. Calls in flight are not reserved, so it can be passed by at most the calls of
      // one rate-limit window (documented in docs/technical/ai.md).
      if (access.kind === "managed" && (await this.monthUsage(trx, p, "managed")) >= access.monthlyTokens) {
        throw Object.assign(new ApiException("ai_quota_exceeded", "The monthly AI quota is used up"), { retryAfter: Math.ceil((quotaPeriod(new Date()).end.getTime() - Date.now()) / 1000) });
      }
      const row = await trx.insertInto("ai_usage").values({ tenant_id: p.tenantId, user_id: p.userId, feature, provider, model, mode }).returning("id").executeTakeFirstOrThrow();
      return row.id;
    });
  }

  /**
   * Checks everything that can be checked before a provider call (an `ApiException` here means nothing was sent), then
   * returns the stream. A failure during the stream also arrives as an `ApiException`.
   */
  async start(p: Principal, call: AiCall, signal?: AbortSignal): Promise<AiStream> {
    if (!FEATURE.test(call.feature) || call.feature === KEY_CHECK_FEATURE) throw new Error(`invalid AI feature name: ${call.feature}`);
    const maxTokens = Math.min(call.maxTokens ?? 1024, this.config.maxOutputTokens);
    const prompt = call.fit === "oldest_first" ? fitPrompt(call, this.config.maxInputChars) : { ...buildPrompt(call), omitted: 0, cut: false };
    if (prompt.chars > this.config.maxInputChars) throw new ApiException("ai_input_too_large", "Too much content for one AI call", [{ field: "input", issue: "max_chars" }]);

    const { access, apiKey, provider, choice, mode } = await this.prepare(p, call.modelClass);
    const usageId = await this.meter(p, call.feature, provider.name, choice.model, access, true);

    const timeout = AbortSignal.timeout(this.config.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const finish = this.finish.bind(this);
    const request = { apiKey, model: choice.model, system: prompt.system, content: prompt.content, maxTokens, effort: choice.effort, serverFallback: choice.serverFallback };

    async function* run(): AsyncGenerator<AiEvent> {
      const usage = { input: 0, output: 0 };
      let stop: StopReason = "other";
      let settled = false;
      try {
        for await (const ev of provider.stream(request, combined)) {
          if (ev.type === "text") yield ev;
          else if (ev.type === "usage") {
            if (ev.usage.inputTokens !== undefined) usage.input = ev.usage.inputTokens;
            if (ev.usage.outputTokens !== undefined) usage.output = ev.usage.outputTokens;
          } else if (ev.type === "stop") stop = ev.reason;
        }
        settled = true;
        await finish(usageId, "ok", usage);
        yield { type: "done", stopReason: stop, inputTokens: usage.input, outputTokens: usage.output, model: choice.model, mode, omittedBlocks: prompt.omitted, cut: prompt.cut };
      } catch (err) {
        settled = true;
        const code = err instanceof AiProviderError ? err.code : combined.aborted ? "aborted" : "internal";
        await finish(usageId, "error", usage, code);
        if (code !== "aborted") logFailure({ feature: call.feature, model: choice.model, mode, code });
        if (err instanceof AiProviderError) throw apiError(err.code);
        throw err;
      } finally {
        // The consumer stopped reading (client gone): the tokens so far still count.
        if (!settled) await finish(usageId, "error", usage, "aborted");
      }
    }
    const events = run();
    return { mode, model: choice.model, omittedBlocks: prompt.omitted, cut: prompt.cut, [Symbol.asyncIterator]: () => events };
  }

  /** One model call of a tool loop: yields its text, returns the turn to send back and the tool calls. Metered in `usageId`. */
  private async *step(provider: AiProvider, usageId: string, request: ProviderRequest, signal: AbortSignal, feature: string, mode: string) {
    const usage = { input: 0, output: 0 };
    let stop: StopReason = "other";
    let turn: ProviderBlock[] = [];
    const toolUses: { id: string; name: string; input: unknown }[] = [];
    let settled = false;
    try {
      for await (const ev of provider.stream(request, signal)) {
        if (ev.type === "text") yield ev;
        else if (ev.type === "usage") {
          if (ev.usage.inputTokens !== undefined) usage.input = ev.usage.inputTokens;
          if (ev.usage.outputTokens !== undefined) usage.output = ev.usage.outputTokens;
        } else if (ev.type === "tool_use") toolUses.push(ev);
        else if (ev.type === "turn") turn = ev.content;
        else stop = ev.reason;
      }
      settled = true;
      await this.finish(usageId, "ok", usage);
      return { stop, turn, toolUses, usage };
    } catch (err) {
      settled = true;
      const code = err instanceof AiProviderError ? err.code : signal.aborted ? "aborted" : "internal";
      await this.finish(usageId, "error", usage, code);
      if (code !== "aborted") logFailure({ feature, model: request.model, mode, code });
      if (err instanceof AiProviderError) throw apiError(err.code);
      throw err;
    } finally {
      if (!settled) await this.finish(usageId, "error", usage, "aborted");
    }
  }

  /**
   * The assistant's tool loop (TASK-029, ADR-062). Refusals before the first call are `ApiException`s, as in `start`.
   * Then: up to `assistantMaxSteps` model calls (the last one without tools), each metered as its own `ai_usage` row
   * (the quota is checked before each; the rate limit only before the first); the loop stops when the turn's tokens
   * reach `assistantMaxTurnTokens` or the conversation outgrows the input cap. Tools run bound to the caller; their
   * results go back to the model with any mail content as data blocks. Nothing a tool returns is logged.
   */
  async startTools(p: Principal, call: AiToolCall, signal?: AbortSignal): Promise<AiToolStream> {
    if (!FEATURE.test(call.feature) || call.feature === KEY_CHECK_FEATURE) throw new Error(`invalid AI feature name: ${call.feature}`);
    const cfg = this.config;
    const maxTokens = Math.min(call.maxTokens ?? 2048, cfg.maxOutputTokens);
    const system = `${GATEWAY_RULES}\n\n${call.instructions}`;
    const messages: ProviderMessage[] = call.conversation.map((m) => ({ role: m.role, content: [{ type: "text", text: m.text }] }));
    const providerTools = call.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
    const toolChars = JSON.stringify(providerTools).length;
    const size = () => system.length + toolChars + JSON.stringify(messages).length;
    if (size() > cfg.maxInputChars) throw new ApiException("ai_input_too_large", "Too much content for one AI call", [{ field: "input", issue: "max_chars" }]);

    const { access, apiKey, provider, choice, mode } = await this.prepare(p, call.modelClass);
    const first = await this.meter(p, call.feature, provider.name, choice.model, access, true);
    const timeout = AbortSignal.timeout(cfg.timeoutMs * cfg.assistantMaxSteps);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const tools = new Map(bindTools({ tenantId: p.tenantId, userId: p.userId }, call.tools).map((t) => [t.name, t]));
    const meter = this.meter.bind(this);
    const step = this.step.bind(this);

    async function runTool(name: string, input: unknown): Promise<ToolOutput> {
      const tool = tools.get(name);
      if (!tool) return { text: "Unknown tool. Only the tools you were given exist.", isError: true };
      if (input === null || typeof input !== "object" || Array.isArray(input)) return { text: "Invalid input: an object is expected.", isError: true };
      try {
        return await tool.run(input);
      } catch (err) {
        // Our own messages only (validation, not found); anything else is a bug and ends the turn.
        if (err instanceof ApiException) return { text: `Error: ${err.message}.`, isError: true };
        throw err;
      }
    }

    async function* run(): AsyncGenerator<AiLoopEvent> {
      const total = { input: 0, output: 0 };
      let usageId: string | null = first;
      let steps = 0;
      let stop: StopReason;
      let limit: "steps" | "tokens" | "input" | null = null;
      for (;;) {
        const last = steps === cfg.assistantMaxSteps - 1;
        usageId ??= await meter(p, call.feature, provider.name, choice.model, access, false);
        const request: ProviderRequest = { apiKey, model: choice.model, system, content: [], messages, tools: providerTools, toolChoice: last ? "none" : "auto", maxTokens, effort: choice.effort, serverFallback: choice.serverFallback };
        const r = yield* step(provider, usageId, request, combined, call.feature, mode);
        usageId = null;
        steps += 1;
        total.input += r.usage.input;
        total.output += r.usage.output;
        stop = r.stop;
        if (r.stop !== "tool_use" || !r.toolUses.length) break;
        if (last) {
          limit = "steps";
          break;
        }
        if (total.input + total.output >= cfg.assistantMaxTurnTokens) {
          limit = "tokens";
          break;
        }
        messages.push({ role: "assistant", content: r.turn });
        const results: ProviderBlock[] = [];
        for (const use of r.toolUses) {
          const name = tools.has(use.name) ? use.name : "unknown";
          yield { type: "tool", name, phase: "start" };
          const out = await runTool(use.name, use.input);
          for (const e of out.events ?? []) yield e;
          yield { type: "tool", name, phase: "end", ok: !out.isError };
          results.push({ type: "tool_result", tool_use_id: use.id, content: toolResultText(out), ...(out.isError ? { is_error: true } : {}) });
        }
        messages.push({ role: "user", content: results });
        if (size() > cfg.maxInputChars) {
          limit = "input";
          break;
        }
      }
      yield { type: "done", stopReason: limit ? "limit" : stop, limit, steps, inputTokens: total.input, outputTokens: total.output, model: choice.model, mode };
    }
    const events = run();
    return { mode, model: choice.model, [Symbol.asyncIterator]: () => events };
  }

  /**
   * Checks a BYOK key with the provider (no tokens used). Rate-limited per user and metered as `key_check`. Throws
   * `ai_key_invalid` for a key the provider rejects.
   */
  async checkKey(p: Principal, apiKey: string, target: ProviderTarget = { kind: "anthropic" }): Promise<void> {
    const { provider } = this.route(target, "fast");
    const usageId = await this.db.transaction().execute(async (trx) => {
      await lockUser(trx, p);
      if ((await this.recentCalls(trx, p, 3600_000, true)) >= this.config.keyChecksPerHour) throw Object.assign(new ApiException("rate_limited", "Too many key checks"), { retryAfter: 600 });
      const row = await trx
        .insertInto("ai_usage")
        .values({ tenant_id: p.tenantId, user_id: p.userId, feature: KEY_CHECK_FEATURE, provider: provider.name, model: "-", mode: "byok" })
        .returning("id")
        .executeTakeFirstOrThrow();
      return row.id;
    });
    try {
      await provider.checkKey(apiKey, AbortSignal.timeout(15_000));
    } catch (err) {
      const code = err instanceof AiProviderError ? err.code : "internal";
      await this.finish(usageId, "error", { input: 0, output: 0 }, code);
      if (err instanceof AiProviderError) throw apiError(err.code);
      throw err;
    }
    await this.finish(usageId, "ok", { input: 0, output: 0 });
  }
}
