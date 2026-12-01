import { sql, type Database, type Kysely } from "@dt-mail/db";
import { deleteCredential, readCredential, replaceCredential, storeCredential } from "@dt-mail/vault";
import type { Principal } from "../auth/principal.js";
import type { VaultRef } from "../auth/vault.provider.js";
import { ApiException } from "../common/errors.js";
import { effectiveMode, managedAllowed, monthlyTokens, quotaPeriod } from "./access.js";
import { deleteSummaries } from "./summaries.js";
import type { AiSettingsDto, AiTestResultDto, UpdateAiSettingsDto } from "./ai.dto.js";
import type { AiGateway } from "./gateway.js";

// `/ai/settings` and `/ai/test` (TASK-026-2): the caller's own row only. The key goes to the vault after the provider
// accepted it and is never returned (only "Anthropic ••••last4") or logged.

const label = (last4: string) => `Anthropic ••••${last4}`;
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
    const ownKey = s.user?.keyLast4 ? { label: label(s.user.keyLast4), source: "user" as const } : null;
    const tenantKey = s.tenant?.keyLast4 ? { label: label(s.tenant.keyLast4), source: "tenant" as const } : null;
    return {
      mode: effectiveMode(s),
      choice: s.user?.mode ?? null,
      ready: access.kind !== "refused",
      reason: access.kind === "refused" ? access.reason : null,
      provider: "anthropic",
      key: ownKey ?? tenantKey,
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
    // The provider sees the key before anything is stored (rate-limited per user).
    if (body.apiKey !== undefined) await this.gateway.checkKey(p, body.apiKey);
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
      await trx.updateTable("ai_settings").set({ mode, updated_at: new Date() }).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).execute();
      // AI off (chosen, or the last key removed): the stored summaries go too (TASK-028b, ADR-065).
      if (effectiveMode(await this.gateway.settingsOf(p, trx)) === "off") await deleteSummaries(trx, p);
    });
    return this.settings(p);
  }

  /** Checks a key given in the body, else the key own-key mode would use. */
  async test(p: Principal, apiKey: string | undefined): Promise<AiTestResultDto> {
    if (apiKey !== undefined) {
      await this.gateway.checkKey(p, apiKey);
      return { ok: true, label: label(apiKey.slice(-4)) };
    }
    const s = await this.gateway.settingsOf(p);
    const own = s.user?.credentialId && s.user.keyLast4 ? { id: s.user.credentialId, userId: p.userId, last4: s.user.keyLast4 } : null;
    const tenant = s.tenant?.credentialId && s.tenant.keyLast4 ? { id: s.tenant.credentialId, userId: null, last4: s.tenant.keyLast4 } : null;
    const use = own ?? tenant;
    if (!use) throw new ApiException("conflict", "No key is stored");
    const key = await readCredential(this.db, this.vault.get(), { id: use.id, tenantId: p.tenantId, userId: use.userId });
    await this.gateway.checkKey(p, key);
    return { ok: true, label: label(use.last4) };
  }
}
