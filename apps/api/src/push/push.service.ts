import { sql, type Database, type Kysely } from "@dt-mail/db";
import { allowedEndpoint, decodeKeys, extraHosts, PushKeyError, type VapidKey } from "@dt-mail/push";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import { deviceLabel } from "./device-label.js";
import type { PushSettingsDto, PushTargetDto, SubscribeDto, UpdatePushSettingsDto } from "./push.dto.js";

/** Devices per user: the least recently used one gives way to a new one (TASK-022-2). */
export const MAX_TARGETS = 20;
/** Subscribe calls (new or refreshed device) per user per hour. */
export const SUBSCRIBE_LIMIT = { count: 30, windowMs: 3600_000 } as const;
/** Test notifications per user per 10 minutes. */
export const TEST_LIMIT = { count: 5, windowMs: 600_000 } as const;

const limited = (retryAfter: number, what: string) => Object.assign(new ApiException("rate_limited", what), { retryAfter: Math.max(1, retryAfter) });

/** `times` newest first (at most `count`): seconds until the oldest of them leaves the window, or 0 under the limit. */
function wait(times: Date[], limit: { count: number; windowMs: number }): number {
  if (times.length < limit.count) return 0;
  return Math.ceil((times[limit.count - 1]!.getTime() + limit.windowMs - Date.now()) / 1000);
}

const lockUser = (trx: Kysely<Database>, p: Principal) => sql`select pg_advisory_xact_lock(hashtextextended(${`push:${p.tenantId}:${p.userId}`}, 0))`.execute(trx);

/** Web Push settings and devices of the caller only (every query filters by tenant and user). */
export class PushService {
  constructor(
    private readonly db: Kysely<Database>,
    private readonly vapid: () => VapidKey | null,
  ) {}

  /**
   * Counts the caller's recent calls of `action` (under the per-user lock): over the limit → seconds to wait; else the
   * call is recorded and 0 comes back. Rows older than a day go on the way.
   */
  private async reserve(trx: Kysely<Database>, p: Principal, action: "subscribe" | "test", limit: { count: number; windowMs: number }): Promise<number> {
    await trx.deleteFrom("push_requests").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("at", "<", new Date(Date.now() - 86_400_000)).execute();
    const recent = await trx
      .selectFrom("push_requests")
      .select("at")
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("action", "=", action)
      .where("at", ">", new Date(Date.now() - limit.windowMs))
      .orderBy("at", "desc")
      .limit(limit.count)
      .execute();
    const retry = wait(recent.map((r) => r.at), limit);
    if (retry === 0) await trx.insertInto("push_requests").values({ tenant_id: p.tenantId, user_id: p.userId, action }).execute();
    return retry;
  }

  async settings(p: Principal): Promise<PushSettingsDto> {
    const user = await this.db.selectFrom("users").select("push_hide_content").where("tenant_id", "=", p.tenantId).where("id", "=", p.userId).executeTakeFirstOrThrow();
    const mailboxes = await this.db
      .selectFrom("mailboxes")
      .select(["id", "address", "push_new_mail"])
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("status", "<>", "removing")
      .orderBy("created_at")
      .execute();
    return {
      publicKey: this.vapid()?.publicKey ?? null,
      hideContent: user.push_hide_content,
      mailboxes: mailboxes.map((m) => ({ mailboxId: m.id, address: m.address, enabled: m.push_new_mail })),
    };
  }

  async updateSettings(p: Principal, body: UpdatePushSettingsDto): Promise<PushSettingsDto> {
    await this.db.transaction().execute(async (trx) => {
      if (body.hideContent !== undefined) {
        await trx.updateTable("users").set({ push_hide_content: body.hideContent, updated_at: new Date() }).where("tenant_id", "=", p.tenantId).where("id", "=", p.userId).execute();
      }
      for (const m of body.mailboxes ?? []) {
        const r = await trx
          .updateTable("mailboxes")
          .set({ push_new_mail: m.enabled })
          .where("tenant_id", "=", p.tenantId)
          .where("user_id", "=", p.userId)
          .where("id", "=", m.mailboxId)
          .where("status", "<>", "removing")
          .executeTakeFirst();
        // Another user's mailbox looks like no mailbox; nothing of the request is kept.
        if (Number(r.numUpdatedRows) === 0) throw new ApiException("not_found", "Mailbox not found");
      }
    });
    return this.settings(p);
  }

  async targets(p: Principal): Promise<PushTargetDto[]> {
    const current = this.vapid()?.publicKey ?? null;
    const rows = await this.db
      .selectFrom("push_targets")
      .select(["id", "kind", "label", "created_at", "last_success_at", "failure_count", "vapid_key"])
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .orderBy("created_at", "desc")
      .execute();
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      label: r.label,
      createdAt: r.created_at.toISOString(),
      lastSuccessAt: r.last_success_at?.toISOString() ?? null,
      failing: r.failure_count > 0,
      stale: r.kind === "webpush" && current !== null && r.vapid_key !== current,
    }));
  }

  /**
   * Subscribe or refresh: one row per endpoint. An endpoint already stored for anyone is taken over by the caller (a
   * browser that now signs in as another user; the endpoint is the push service's capability URL, known only to that
   * browser and us). Failures and backoff start over.
   */
  async subscribe(p: Principal, body: SubscribeDto, userAgent: string | undefined): Promise<PushTargetDto> {
    const key = this.vapid();
    if (!key) throw new ApiException("unavailable", "Push notifications are not set up on this server");
    const endpoint = allowedEndpoint(body.endpoint, extraHosts());
    if (!endpoint) throw new ApiException("validation_failed", "Not a known push service", [{ field: "endpoint", issue: "not_allowed" }]);
    try {
      decodeKeys(body.keys);
    } catch (err) {
      if (err instanceof PushKeyError) throw new ApiException("validation_failed", "Invalid subscription keys", [{ field: "keys", issue: "invalid" }]);
      throw err;
    }
    const id = await this.db.transaction().execute(async (trx) => {
      await lockUser(trx, p);
      const retry = await this.reserve(trx, p, "subscribe", SUBSCRIBE_LIMIT);
      if (retry > 0) throw limited(retry, "Too many subscriptions");
      // Another user's row of this endpoint goes first (a new row for the caller, not a changed owner of an old one).
      await trx.deleteFrom("push_targets").where("endpoint", "=", endpoint).where((eb) => eb.or([eb("tenant_id", "<>", p.tenantId), eb("user_id", "<>", p.userId)])).execute();
      const row = await trx
        .insertInto("push_targets")
        .values({ tenant_id: p.tenantId, user_id: p.userId, kind: "webpush", endpoint, p256dh: body.keys.p256dh, auth: body.keys.auth, vapid_key: key.publicKey, label: deviceLabel(userAgent) })
        .onConflict((oc) =>
          oc.column("endpoint").doUpdateSet({
            p256dh: body.keys.p256dh,
            auth: body.keys.auth,
            vapid_key: key.publicKey,
            label: deviceLabel(userAgent),
            updated_at: sql`clock_timestamp()`,
            failure_count: 0,
            retry_after: null,
            last_status: null,
          }).where("push_targets.tenant_id", "=", p.tenantId).where("push_targets.user_id", "=", p.userId),
        )
        .returning("id")
        .executeTakeFirst();
      // Another user stored the same endpoint at this very moment: theirs stays, never changed by this request.
      if (!row) throw new ApiException("conflict", "This device was just registered by another account");
      // Over the limit: the least recently used other devices go.
      const keep = await trx
        .selectFrom("push_targets")
        .select("id")
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .orderBy(sql`id = ${row.id}::uuid`, "desc")
        .orderBy(sql`coalesce(last_success_at, updated_at)`, "desc")
        .limit(MAX_TARGETS)
        .execute();
      await trx
        .deleteFrom("push_targets")
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .where("id", "not in", keep.map((k) => k.id))
        .execute();
      return row.id;
    });
    return (await this.targets(p)).find((t) => t.id === id)!;
  }

  async remove(p: Principal, id: string): Promise<void> {
    const r = await this.db.deleteFrom("push_targets").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("id", "=", id).executeTakeFirst();
    if (Number(r.numDeletedRows) === 0) throw new ApiException("not_found", "Device not found");
  }

  /** Queues a test notification to all of the caller's devices; the worker sends it within seconds. */
  async test(p: Principal): Promise<void> {
    if (!this.vapid()) throw new ApiException("unavailable", "Push notifications are not set up on this server");
    await this.db.transaction().execute(async (trx) => {
      await lockUser(trx, p);
      const devices = await trx.selectFrom("push_targets").select("id").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).limit(1).execute();
      if (devices.length === 0) throw new ApiException("conflict", "No device has notifications on", [{ field: "devices", issue: "none" }]);
      const retry = await this.reserve(trx, p, "test", TEST_LIMIT);
      if (retry > 0) throw limited(retry, "Too many test notifications");
      await trx.insertInto("push_events").values({ tenant_id: p.tenantId, user_id: p.userId, kind: "test", created_at: sql`clock_timestamp()` }).execute();
    });
  }
}
