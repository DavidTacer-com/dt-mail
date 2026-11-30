import { sql, type AiMode, type Database, type Kysely } from "@dt-mail/db";
import { CredentialNotFoundError, readCredential, VaultConfigError, VaultError } from "@dt-mail/vault";
import type { Principal } from "../auth/principal.js";
import type { VaultRef } from "../auth/vault.provider.js";
import { ApiException } from "../common/errors.js";
import { quotaPeriod, resolveAccess, type Access, type ScopeSettings } from "./access.js";
import type { AiConfig, ModelClass } from "./ai.config.js";
import type { ManagedKeyRef } from "./managed-key.js";
import { buildPrompt, fitPrompt, type AiData } from "./prompt.js";
import { AiProviderError, type AiProvider, type ProviderErrorCode, type StopReason } from "./provider.js";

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
  return new ApiException("ai_provider_error", "The AI provider did not complete the request", [{ field: "provider", issue: code }]);
}

function logFailure(fields: { feature: string; model: string; mode: string; code: string }): void {
  // Ids and codes only (DEVELOPMENT-RULES §17): never a prompt, a completion, a key or mail content.
  process.stderr.write(`${JSON.stringify({ level: "warn", event: "ai_call_failed", ...fields })}\n`);
}

type SettingsRow = { user_id: string | null; mode: AiMode | null; credential_id: string | null; key_last4: string | null; managed_allowed: boolean; managed_monthly_tokens: string | null };

const scope = (r: SettingsRow | undefined): ScopeSettings | undefined =>
  r && { mode: r.mode, credentialId: r.credential_id, keyLast4: r.key_last4, managedAllowed: r.managed_allowed, managedMonthlyTokens: r.managed_monthly_tokens === null ? null : Number(r.managed_monthly_tokens) };

export class AiGateway {
  constructor(
    private readonly db: Kysely<Database>,
    private readonly vault: VaultRef,
    private readonly provider: AiProvider,
    private readonly managedKey: ManagedKeyRef,
    readonly config: AiConfig,
  ) {}

  get providerName(): string {
    return this.provider.name;
  }

  /** The platform key for the managed plan is configured. */
  get managedKeyAvailable(): boolean {
    return this.managedKey.get() !== null;
  }

  /** The caller's own row and the tenant's row (either may be missing). */
  async settingsOf(p: Principal, db: Kysely<Database> = this.db): Promise<{ user?: ScopeSettings; tenant?: ScopeSettings }> {
    const rows = await db
      .selectFrom("ai_settings")
      .select(["user_id", "mode", "credential_id", "key_last4", "managed_allowed", "managed_monthly_tokens"])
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

  /**
   * Checks everything that can be checked before a provider call (an `ApiException` here means nothing was sent), then
   * returns the stream. A failure during the stream also arrives as an `ApiException`.
   */
  async start(p: Principal, call: AiCall, signal?: AbortSignal): Promise<AiStream> {
    if (!FEATURE.test(call.feature) || call.feature === KEY_CHECK_FEATURE) throw new Error(`invalid AI feature name: ${call.feature}`);
    const maxTokens = Math.min(call.maxTokens ?? 1024, this.config.maxOutputTokens);
    const prompt = call.fit === "oldest_first" ? fitPrompt(call, this.config.maxInputChars) : { ...buildPrompt(call), omitted: 0, cut: false };
    if (prompt.chars > this.config.maxInputChars) throw new ApiException("ai_input_too_large", "Too much content for one AI call", [{ field: "input", issue: "max_chars" }]);

    const access = await this.access(p);
    if (access.kind === "refused") {
      if (access.reason === "managed_unavailable") throw new ApiException("unavailable", "Managed AI is not set up on this server");
      throw new ApiException("ai_off", access.reason === "off" ? "AI is off" : "AI is not available", [{ field: "mode", issue: access.reason }]);
    }
    const apiKey = await this.keyFor(p, access);
    const choice = this.config.classes[call.modelClass];
    const mode = access.kind;

    const usageId = await this.db.transaction().execute(async (trx) => {
      await lockUser(trx, p);
      if ((await this.recentCalls(trx, p, 60_000, false)) >= this.config.callsPerMinute) throw Object.assign(new ApiException("rate_limited", "Too many AI requests"), { retryAfter: 60 });
      // Quota: what was used this month. Calls in flight are not reserved, so it can be passed by at most the calls of
      // one rate-limit window (documented in docs/technical/ai.md).
      if (access.kind === "managed" && (await this.monthUsage(trx, p, "managed")) >= access.monthlyTokens) {
        throw Object.assign(new ApiException("ai_quota_exceeded", "The monthly AI quota is used up"), { retryAfter: Math.ceil((quotaPeriod(new Date()).end.getTime() - Date.now()) / 1000) });
      }
      const row = await trx
        .insertInto("ai_usage")
        .values({ tenant_id: p.tenantId, user_id: p.userId, feature: call.feature, provider: this.provider.name, model: choice.model, mode })
        .returning("id")
        .executeTakeFirstOrThrow();
      return row.id;
    });

    const timeout = AbortSignal.timeout(this.config.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const provider = this.provider;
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
          } else stop = ev.reason;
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

  /**
   * Checks a BYOK key with the provider (no tokens used). Rate-limited per user and metered as `key_check`. Throws
   * `ai_key_invalid` for a key the provider rejects.
   */
  async checkKey(p: Principal, apiKey: string): Promise<void> {
    const usageId = await this.db.transaction().execute(async (trx) => {
      await lockUser(trx, p);
      if ((await this.recentCalls(trx, p, 3600_000, true)) >= this.config.keyChecksPerHour) throw Object.assign(new ApiException("rate_limited", "Too many key checks"), { retryAfter: 600 });
      const row = await trx
        .insertInto("ai_usage")
        .values({ tenant_id: p.tenantId, user_id: p.userId, feature: KEY_CHECK_FEATURE, provider: this.provider.name, model: "-", mode: "byok" })
        .returning("id")
        .executeTakeFirstOrThrow();
      return row.id;
    });
    try {
      await this.provider.checkKey(apiKey, AbortSignal.timeout(15_000));
    } catch (err) {
      const code = err instanceof AiProviderError ? err.code : "internal";
      await this.finish(usageId, "error", { input: 0, output: 0 }, code);
      if (err instanceof AiProviderError) throw apiError(err.code);
      throw err;
    }
    await this.finish(usageId, "ok", { input: 0, output: 0 });
  }
}
