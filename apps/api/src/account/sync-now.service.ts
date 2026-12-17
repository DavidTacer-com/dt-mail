import { Inject, Injectable } from "@nestjs/common";
import { requestSyncNow, sql, type Database, type Kysely } from "@dt-mail/db";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import type { SyncNowDto } from "./account.dto.js";

// TASK-071 (ADR-086): "Preveri novo pošto". The api asks the worker over Postgres NOTIFY (`dt_sync_now`) to run a sync
// cycle of the caller's mailboxes now. At most one notice per user per window: a request within the window of the
// user's last one sends nothing and gets the earlier answer (`coalesced`), so repeated clicks, two tabs or a script
// cannot keep the worker busy. The window is per api process (one on prod), as the stream cap of ADR-042.

export const SYNC_NOW_WINDOW = Symbol("SYNC_NOW_WINDOW");
export const SYNC_NOW_WINDOW_MS = 10_000;

type Entry = { at: number; answer: Promise<Omit<SyncNowDto, "coalesced">> };

@Injectable()
export class SyncNowService {
  private readonly last = new Map<string, Entry>();

  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(SYNC_NOW_WINDOW) private readonly windowMs: number,
  ) {}

  async request(p: Principal, mailboxId?: string): Promise<SyncNowDto> {
    // Another user's, a removed or an unknown mailbox: 404, before anything else (nothing to tell apart).
    if (mailboxId) {
      const own = await this.db
        .selectFrom("mailboxes")
        .select("id")
        .where("id", "=", mailboxId)
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .where("status", "<>", "removing")
        .executeTakeFirst();
      if (!own) throw new ApiException("not_found", "Mailbox not found");
    }
    const key = `${p.tenantId}:${p.userId}`;
    const now = Date.now();
    const earlier = this.last.get(key);
    if (earlier && now - earlier.at < this.windowMs) {
      // Also while the earlier one is still in flight (a double click): one notice.
      const answer = await earlier.answer;
      return { ...answer, coalesced: true };
    }
    this.prune(now);
    const answer = this.send(p, mailboxId);
    this.last.set(key, { at: now, answer });
    try {
      return { ...(await answer), coalesced: false };
    } catch (error) {
      // Nothing was sent: the next click tries again.
      if (this.last.get(key)?.answer === answer) this.last.delete(key);
      throw error;
    }
  }

  private async send(p: Principal, mailboxId: string | undefined): Promise<Omit<SyncNowDto, "coalesced">> {
    let q = this.db
      .selectFrom("mailboxes")
      .select(["id", "status", sql<Date>`now()`.as("now")])
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("status", "in", ["active", "auth_failed"])
      .orderBy("created_at")
      .orderBy("id");
    if (mailboxId) q = q.where("id", "=", mailboxId);
    const rows = await q.execute();
    const active = rows.filter((r) => r.status === "active").map((r) => r.id);
    const paused = rows.filter((r) => r.status === "auth_failed").map((r) => r.id);
    // The database's clock, the one that stamps `folders.last_synced_at`.
    const requestedAt = rows[0]?.now ?? (await sql<{ now: Date }>`select now() as now`.execute(this.db)).rows[0]!.now;
    await requestSyncNow(this.db, active);
    return { requestedAt: new Date(requestedAt).toISOString(), mailboxIds: active, paused };
  }

  private prune(now: number): void {
    if (this.last.size < 1_000) return;
    for (const [key, e] of this.last) if (now - e.at >= this.windowMs) this.last.delete(key);
  }
}
