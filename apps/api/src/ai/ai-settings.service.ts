import { sql, type Database, type Kysely } from "@dt-mail/db";
import { deleteCredential, readCredential, replaceCredential, storeCredential } from "@dt-mail/vault";
import type { Principal } from "../auth/principal.js";
import type { VaultRef } from "../auth/vault.provider.js";
import { ApiException } from "../common/errors.js";
import { effectiveMode, managedAllowed, monthlyTokens, quotaPeriod, targetOf, type ProviderTarget, type ScopeSettings } from "./access.js";
import { deleteSummaries } from "./summaries.js";
import type { AiSettingsDto, AiTestResultDto, UpdateAiSettingsDto } from "./ai.dto.js";
import type { AiGateway } from "./gateway.js";

// `/ai/settings` and `/ai/test` (TASK-026-2): the caller's own row only. The key goes to the vault after the provider
// accepted it and is never returned (only "Anthropic ••••last4") or logged.

/**
 * "Provider ••••last4": the provider the user chose for the key (ADR-060 allows naming it here). An OpenAI-compatible
 * key on its own endpoint is labelled with that endpoint's host.
 */
export function keyLabel(target: ProviderTarget, last4: string, defaultBaseUrl: string): string {
  if (target.kind === "anthropic") return `Anthropic ••••${last4}`;
  const host = new URL(target.baseUrl ?? defaultBaseUrl).hostname;
  return `${host === "api.openai.com" ? "OpenAI" : host} ••••${last4}`;
}

const blank = (v: string | null | undefined) => (v === undefined ? undefined : v === null || v.trim() === "" ? null : v.trim());
const lockUser = (trx: Kysely<Database>, p: Principal) => sql`select pg_advisory_xact_lock(hashtextextended(${`ai-settings:${p.tenantId}:${p.userId}`}, 0))`.execute(trx);

export class AiSettingsService {
  constructor(
    private readonly db: Kysely<Database>,
    private readonly vault: VaultRef,
    private readonly gateway: AiGateway,
  ) {}

  async settings(p: Principal): Promise<AiSettingsDto> {
    const s = await this.gateway.settingsOf(p);
    const access = await this.gateway.access(p);
    const allowed = managedAllowed(s);
    const period = quotaPeriod(new Date());
    const base = this.gateway.openai.defaultBaseUrl;
    const ownKey = s.user?.keyLast4 ? { label: keyLabel(targetOf(s.user), s.user.keyLast4, base), source: "user" as const } : null;
    const tenantKey = s.tenant?.keyLast4 ? { label: keyLabel(targetOf(s.tenant), s.tenant.keyLast4, base), source: "tenant" as const } : null;
    const keyRow: ScopeSettings | undefined = ownKey ? s.user : tenantKey ? s.tenant : s.user;
    const provider = keyRow?.provider ?? "anthropic";
    const models = this.gateway.config.openaiModels;
    return {
      mode: effectiveMode(s),
      choice: s.user?.mode ?? null,
      ready: access.kind !== "refused",
      reason: access.kind === "refused" ? access.reason : null,
      provider,
      key: ownKey ?? tenantKey,
      endpoint: s.user?.provider === "openai" ? { baseUrl: s.user.baseUrl ?? null, modelFast: s.user.modelFast ?? null, modelSmart: s.user.modelSmart ?? null } : null,
      openaiDefaults: { baseUrl: base, modelFast: models.fast, modelSmart: models.smart },
      managedAllowed: allowed,
      managedAvailable: this.gateway.managedKeyAvailable,
      usage: {
        periodStart: period.start.toISOString(),
        periodEnd: period.end.toISOString(),
        byokTokens: await this.gateway.monthUsage(this.db, p, "byok"),
        managedTokens: await this.gateway.monthUsage(this.db, p, "managed"),
        managedQuota: allowed ? monthlyTokens({ ...s, defaultMonthlyTokens: this.gateway.config.managedMonthlyTokens }) : null,
      },
    };
  }

  async update(p: Principal, body: UpdateAiSettingsDto): Promise<AiSettingsDto> {
    if (body.apiKey !== undefined && body.removeKey) throw new ApiException("validation_failed", "Either a new key or removeKey", [{ field: "removeKey", issue: "conflict" }]);
    const endpoint = await this.endpointOf(p, body);
    // The provider sees the key before anything is stored (rate-limited per user); a stored OpenAI-compatible key is
    // checked again at a new base URL, so a wrong endpoint is refused when it is saved, not on the first use.
    if (body.apiKey !== undefined) await this.gateway.checkKey(p, body.apiKey, endpoint.target);
    else if (endpoint.recheck) await this.gateway.checkKey(p, await readCredential(this.db, this.vault.get(), endpoint.recheck), endpoint.target);
    const vault = body.apiKey !== undefined ? this.vault.get() : undefined;
    await this.db.transaction().execute(async (trx) => {
      await lockUser(trx, p);
      await trx.insertInto("ai_settings").values({ tenant_id: p.tenantId, user_id: p.userId }).onConflict((oc) => oc.columns(["tenant_id", "user_id"]).doNothing()).execute();
      const row = await trx
        .selectFrom("ai_settings")
        .select(["mode", "credential_id"])
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .executeTakeFirstOrThrow();
      let credentialId = row.credential_id;
      let mode = body.mode === undefined ? row.mode : body.mode;

      if (body.apiKey !== undefined) {
        const ref = { tenantId: p.tenantId, userId: p.userId };
        if (credentialId) await replaceCredential(trx, vault!, { id: credentialId, ...ref }, body.apiKey);
        else credentialId = await storeCredential(trx, vault!, { ...ref, purpose: "ai_api_key", secret: body.apiKey });
        await trx.updateTable("ai_settings").set({ credential_id: credentialId, key_last4: body.apiKey.slice(-4), updated_at: new Date() }).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).execute();
      }
      if (body.removeKey && credentialId) {
        await trx.updateTable("ai_settings").set({ credential_id: null, key_last4: null, updated_at: new Date() }).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).execute();
        await deleteCredential(trx, { id: credentialId, tenantId: p.tenantId, userId: p.userId });
        credentialId = null;
      }

      const s = await this.gateway.settingsOf(p, trx);
      const hasKey = !!credentialId || !!s.tenant?.credentialId;
      if (mode === "byok" && !hasKey) {
        // Removing the last key turns own-key mode off; choosing it without any key is refused.
        if (body.removeKey && body.mode === undefined) mode = "off";
        else throw new ApiException("validation_failed", "Own-key mode needs a key", [{ field: "mode", issue: "no_key" }]);
      }
      if (mode === "managed" && body.mode === "managed" && !managedAllowed(s)) throw new ApiException("validation_failed", "The managed plan is not enabled", [{ field: "mode", issue: "managed_not_allowed" }]);
      const t = endpoint.target;
      await trx
        .updateTable("ai_settings")
        .set({
          mode,
          provider: t.kind,
          base_url: t.kind === "openai" ? t.baseUrl : null,
          model_fast: t.kind === "openai" ? t.modelFast : null,
          model_smart: t.kind === "openai" ? t.modelSmart : null,
          updated_at: new Date(),
        })
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .execute();
      // AI off (chosen, or the last key removed): the stored summaries go too (TASK-028b, ADR-065).
      if (effectiveMode(await this.gateway.settingsOf(p, trx)) === "off") await deleteSummaries(trx, p);
    });
    return this.settings(p);
  }

  /**
   * Provider, endpoint and models after this update (TASK-073). A key belongs to its provider: changing the provider
   * while a key is stored needs the new key in the same request. Endpoint fields are for `openai` only; a base URL must
   * pass the SSRF guard. `recheck`: the stored key, to be checked at a new base URL.
   */
  private async endpointOf(p: Principal, body: UpdateAiSettingsDto): Promise<{ target: ProviderTarget; recheck: { id: string; tenantId: string; userId: string } | null }> {
    const cur = (await this.gateway.settingsOf(p)).user;
    const was = cur ? targetOf(cur) : ({ kind: "anthropic" } as const);
    const provider = body.provider ?? was.kind;
    const changed = provider !== was.kind;
    const fields = { baseUrl: blank(body.baseUrl), modelFast: blank(body.modelFast), modelSmart: blank(body.modelSmart) };
    if (provider === "anthropic") {
      const extra = (Object.keys(fields) as (keyof typeof fields)[]).find((k) => fields[k] != null);
      if (extra) throw new ApiException("validation_failed", "Only an OpenAI-compatible key has an endpoint and models", [{ field: extra, issue: "openai_only" }]);
    }
    if (changed && cur?.credentialId && body.apiKey === undefined && !body.removeKey) {
      throw new ApiException("validation_failed", "A new provider needs its own key", [{ field: "apiKey", issue: "required" }]);
    }
    if (provider === "anthropic") return { target: { kind: "anthropic" }, recheck: null };
    const old = was.kind === "openai" ? was : { baseUrl: null, modelFast: null, modelSmart: null };
    let baseUrl = fields.baseUrl === undefined ? old.baseUrl : fields.baseUrl;
    if (baseUrl !== null) {
      const check = await this.gateway.openai.checkBaseUrl(baseUrl);
      if (!check.ok) throw new ApiException("validation_failed", "The AI endpoint cannot be used", [{ field: "baseUrl", issue: check.issue }]);
      // The default written out is stored as the default.
      baseUrl = check.url === this.gateway.openai.defaultBaseUrl ? null : check.url;
    }
    const target: ProviderTarget = {
      kind: "openai",
      baseUrl,
      modelFast: fields.modelFast === undefined ? old.modelFast : fields.modelFast,
      modelSmart: fields.modelSmart === undefined ? old.modelSmart : fields.modelSmart,
    };
    const moved = !changed && baseUrl !== old.baseUrl;
    const recheck = moved && cur?.credentialId && body.apiKey === undefined && !body.removeKey ? { id: cur.credentialId, tenantId: p.tenantId, userId: p.userId } : null;
    return { target, recheck };
  }

  /** Checks a key given in the body (at the provider and endpoint named, else the caller's), else the key own-key mode would use. */
  async test(p: Principal, apiKey: string | undefined, choice: { provider?: "anthropic" | "openai"; baseUrl?: string } = {}): Promise<AiTestResultDto> {
    const base = this.gateway.openai.defaultBaseUrl;
    if (apiKey !== undefined) {
      const cur = (await this.gateway.settingsOf(p)).user;
      const was = cur ? targetOf(cur) : ({ kind: "anthropic" } as const);
      let target: ProviderTarget = was;
      if (choice.provider === "anthropic") target = { kind: "anthropic" };
      else if (choice.provider === "openai" || choice.baseUrl !== undefined) {
        const old = was.kind === "openai" ? was : { baseUrl: null, modelFast: null, modelSmart: null };
        let baseUrl = choice.baseUrl === undefined ? old.baseUrl : blank(choice.baseUrl) ?? null;
        if (baseUrl !== null) {
          const check = await this.gateway.openai.checkBaseUrl(baseUrl);
          if (!check.ok) throw new ApiException("validation_failed", "The AI endpoint cannot be used", [{ field: "baseUrl", issue: check.issue }]);
          baseUrl = check.url;
        }
        target = { ...old, kind: "openai", baseUrl };
      }
      await this.gateway.checkKey(p, apiKey, target);
      return { ok: true, label: keyLabel(target, apiKey.slice(-4), base) };
    }
    const s = await this.gateway.settingsOf(p);
    const own = s.user?.credentialId && s.user.keyLast4 ? { id: s.user.credentialId, userId: p.userId, last4: s.user.keyLast4, target: targetOf(s.user) } : null;
    const tenant = s.tenant?.credentialId && s.tenant.keyLast4 ? { id: s.tenant.credentialId, userId: null, last4: s.tenant.keyLast4, target: targetOf(s.tenant) } : null;
    const use = own ?? tenant;
    if (!use) throw new ApiException("conflict", "No key is stored");
    const key = await readCredential(this.db, this.vault.get(), { id: use.id, tenantId: p.tenantId, userId: use.userId });
    await this.gateway.checkKey(p, key, use.target);
    return { ok: true, label: keyLabel(use.target, use.last4, base) };
  }
}
