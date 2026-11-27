import { Inject, Injectable } from "@nestjs/common";
import { enqueueMailJob, sql, type Database, type Kysely } from "@dt-mail/db";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import type { OutboxDto, SendResultDto } from "./outbox.dto.js";

// Send pipeline, api side (TASK-019). A send request freezes the draft (one active outbox row per draft) and queues
// `outbox.send` at `send_at` in the same transaction; DELETE cancels while `send_at` is in the future. The worker
// takes the row from `scheduled` to `sending` under the same row lock, so a cancel and a start never both win.

export const OUTBOX_SEND = "outbox.send";
export const outboxJobKey = (id: string) => `outbox:${id}`;
/** Per-user send requests (not cancelled) per hour and per day. */
export const SEND_LIMITS = [
  { windowSeconds: 3600, max: 100 },
  { windowSeconds: 86_400, max: 500 },
] as const;
/** All recipients of one message together. */
export const MAX_SEND_RECIPIENTS = 100;

const NOT_FOUND = () => new ApiException("not_found", "Not found");

export class RateLimitedError extends ApiException {
  constructor(readonly retryAfter: number) {
    super("rate_limited", "Too many messages sent");
  }
}

@Injectable()
export class OutboxService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  async send(p: Principal, draftId: string, undoSeconds: number): Promise<SendResultDto> {
    return this.db.transaction().execute(async (trx) => {
      const draft = await trx
        .selectFrom("drafts")
        .select(["id", "mailbox_id", "to_addrs", "cc_addrs", "bcc_addrs"])
        .where("id", "=", draftId)
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .where("deleted_at", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!draft) throw NOT_FOUND();
      const recipients = draft.to_addrs.length + draft.cc_addrs.length + draft.bcc_addrs.length;
      if (recipients === 0) throw new ApiException("validation_failed", "Request validation failed", [{ field: "to", issue: "required" }]);
      if (recipients > MAX_SEND_RECIPIENTS) throw new ApiException("validation_failed", "Request validation failed", [{ field: "to", issue: "too_many" }]);
      const active = await trx.selectFrom("outbox").select("id").where("draft_id", "=", draftId).where("state", "in", ["scheduled", "sending"]).executeTakeFirst();
      if (active) throw new ApiException("conflict", "Draft is already being sent", [{ field: "id", issue: "sending" }]);

      // Rate limit under a per-user lock, so parallel requests cannot each pass the check.
      await sql`select pg_advisory_xact_lock(hashtextextended(${`send:${p.userId}`}, 0))`.execute(trx);
      for (const limit of SEND_LIMITS) {
        const recent = await trx
          .selectFrom("outbox")
          .select([sql<string>`count(*)`.as("n"), sql<Date | null>`min(created_at)`.as("oldest")])
          .where("tenant_id", "=", p.tenantId)
          .where("user_id", "=", p.userId)
          .where("state", "<>", "cancelled")
          .where("created_at", ">", sql<Date>`now() - make_interval(secs => ${limit.windowSeconds})`)
          .executeTakeFirstOrThrow();
        if (Number(recent.n) >= limit.max) {
          const oldest = recent.oldest ? new Date(recent.oldest).getTime() : Date.now();
          throw new RateLimitedError(Math.max(1, Math.ceil((oldest + limit.windowSeconds * 1000 - Date.now()) / 1000)));
        }
      }

      const row = await trx
        .insertInto("outbox")
        .values({ tenant_id: p.tenantId, user_id: p.userId, mailbox_id: draft.mailbox_id, draft_id: draftId, send_at: sql<Date>`now() + make_interval(secs => ${undoSeconds})` })
        .returning(["id", "send_at"])
        .executeTakeFirstOrThrow();
      await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId: draft.mailbox_id, kind: OUTBOX_SEND, payload: { outboxId: row.id }, dedupeKey: outboxJobKey(row.id), runAfter: new Date(row.send_at) });
      return { outboxId: row.id, sendAt: new Date(row.send_at).toISOString() };
    });
  }

  async get(p: Principal, id: string): Promise<OutboxDto> {
    const row = await this.db
      .selectFrom("outbox")
      .select(["id", "draft_id", "state", "send_at", "sent_at", "last_error_code"])
      .where("id", "=", id)
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .executeTakeFirst();
    if (!row) throw NOT_FOUND();
    return {
      id: row.id,
      draftId: row.draft_id,
      state: row.state,
      sendAt: new Date(row.send_at).toISOString(),
      sentAt: row.sent_at ? new Date(row.sent_at).toISOString() : null,
      errorCode: row.state === "failed" ? row.last_error_code : null,
    };
  }

  /** Undo: only while scheduled and before `send_at`; the draft is editable again. */
  async cancel(p: Principal, id: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom("outbox")
        .select(["id", "state", "mailbox_id", sql<boolean>`send_at > now()`.as("before")])
        .where("id", "=", id)
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .forUpdate()
        .executeTakeFirst();
      if (!row) throw NOT_FOUND();
      if (row.state !== "scheduled" || !row.before) throw new ApiException("conflict", "Too late to cancel", [{ field: "id", issue: row.state === "cancelled" ? "cancelled" : "sending" }]);
      await trx.updateTable("outbox").set({ state: "cancelled", updated_at: sql`now()` }).where("id", "=", id).execute();
      await trx
        .updateTable("mail_jobs")
        .set({ state: "done", last_error_code: "cancelled", updated_at: sql`now()` })
        .where("mailbox_id", "=", row.mailbox_id)
        .where("dedupe_key", "=", outboxJobKey(id))
        .where("state", "=", "queued")
        .execute();
    });
  }
}
