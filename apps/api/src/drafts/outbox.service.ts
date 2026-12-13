import { Inject, Injectable } from "@nestjs/common";
import { enqueueMailJob, recordChange, sql, type Database, type Kysely, type Transaction } from "@dt-mail/db";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { MAX_ATTACHMENTS_BYTES } from "./drafts.service.js";
import type { OutboxDto, ScheduledSendDto, SendResultDto } from "./outbox.dto.js";

// Send pipeline, api side (TASK-019). A send request freezes the draft (one active outbox row per draft) and queues
// `outbox.send` at `send_at` in the same transaction; DELETE cancels while `send_at` is in the future. A scheduled send
// (TASK-065, ADR-083) is the same row with a time the user chose (`scheduled`); PATCH moves that time. The worker
// takes the row from `scheduled` to `sending` under the same row lock, so a cancel and a start never both win.

export const OUTBOX_SEND = "outbox.send";
export const outboxJobKey = (id: string) => `outbox:${id}`;
/**
 * Per-user limits over a sliding window: send requests and recipients of sends that were not cancelled, and every
 * request including cancelled ones (a looser cap, so undo loops cannot grow the tables without end).
 */
export const SEND_LIMITS = [
  { windowSeconds: 3600, sends: 100, recipients: 500, requests: 300 },
  { windowSeconds: 86_400, sends: 500, recipients: 2000, requests: 1500 },
] as const;
/** All recipients of one message together. */
export const MAX_SEND_RECIPIENTS = 100;
/**
 * Scheduled send (TASK-065, ADR-083): a time up to this far ahead; one a little in the past (the device's clock, a slow
 * request) is sent at once, one further back is refused.
 */
export const SCHEDULE_MAX_DAYS = 365;
export const SCHEDULE_PAST_TOLERANCE_SECONDS = 60;
/** Načrtovano shows a failed scheduled send this long (or until the draft is sent again or deleted). */
export const SCHEDULED_FAILED_DAYS = 7;

/** When a send goes: after the undo window, or at a time the user chose (a scheduled send). */
export type SendWhen = { undoSeconds: number } | { sendAt: Date };

const NOT_FOUND = () => new ApiException("not_found", "Not found");

/**
 * A chosen send time on the database clock (ms precision, so the job's run_after equals send_at): at most
 * SCHEDULE_PAST_TOLERANCE_SECONDS in the past (then now), at most SCHEDULE_MAX_DAYS ahead; else 400 on `sendAt`.
 */
async function scheduleTime(trx: Transaction<Database>, sendAt: Date) {
  if (Number.isNaN(sendAt.getTime())) throw new ApiException("validation_failed", "Request validation failed", [{ field: "sendAt", issue: "invalid" }]);
  const r = (
    await sql<{ past: boolean; far: boolean }>`select ${sendAt}::timestamptz < now() - make_interval(secs => ${SCHEDULE_PAST_TOLERANCE_SECONDS}) as past,
      ${sendAt}::timestamptz > now() + make_interval(days => ${SCHEDULE_MAX_DAYS}) as far`.execute(trx)
  ).rows[0]!;
  if (r.past || r.far) throw new ApiException("validation_failed", "Request validation failed", [{ field: "sendAt", issue: r.past ? "past" : "too_far" }]);
  return sql<Date>`greatest(date_trunc('milliseconds', ${sendAt}::timestamptz), date_trunc('milliseconds', now()))`;
}

/** What an app's send must also pass (TASK-042c, ADR-076). */
export interface AppSendRules {
  grantId: string;
  maxRecipients: number;
  limits: readonly { windowSeconds: number; requests: number }[];
}

/** The app's grant is live and holds `mail.send`, and the account lets apps send. Share-locks both rows. */
async function assertAppMaySend(trx: Transaction<Database>, p: Principal, grantId: string): Promise<void> {
  const user = await trx.selectFrom("users").select(["mcp_send_enabled", "status"]).where("tenant_id", "=", p.tenantId).where("id", "=", p.userId).forShare().executeTakeFirst();
  if (!user || user.status !== "active") throw new ApiException("forbidden", "Forbidden");
  const grant = await trx
    .selectFrom("oauth_grants")
    .select(["scopes", "revoked_at"])
    .where("id", "=", grantId)
    .where("tenant_id", "=", p.tenantId)
    .where("user_id", "=", p.userId)
    .forShare()
    .executeTakeFirst();
  if (!grant || grant.revoked_at || !grant.scopes.includes("mail.send")) throw new ApiException("forbidden", "Forbidden", [{ field: "scope", issue: "mail.send" }]);
  if (!user.mcp_send_enabled) throw new ApiException("forbidden", "Forbidden", [{ field: "account", issue: "send_off" }]);
}

export class RateLimitedError extends ApiException {
  constructor(readonly retryAfter: number) {
    super("rate_limited", "Too many messages sent");
  }
}

/**
 * Schedules the send of a draft inside the caller's transaction (TASK-019, TASK-065; TASK-063 schedules an invitation
 * answer this way, in the transaction that makes its draft). See OutboxService.send.
 */
export async function scheduleSend(trx: Transaction<Database>, p: Principal, draftId: string, when: SendWhen, app?: AppSendRules): Promise<SendResultDto> {
  if (app) await assertAppMaySend(trx, p, app.grantId);
  // Checked first: a time out of range is refused whatever the draft holds.
  const sendAt = "sendAt" in when ? await scheduleTime(trx, when.sendAt) : sql<Date>`date_trunc('milliseconds', now() + make_interval(secs => ${when.undoSeconds}))`;
  const draft = await trx
    .selectFrom("drafts")
    .select(["id", "mailbox_id", "to_addrs", "cc_addrs", "bcc_addrs", "attachment_ids", "mcp_grant_id"])
    .where("id", "=", draftId)
    .where("tenant_id", "=", p.tenantId)
    .where("user_id", "=", p.userId)
    .where("deleted_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  // An app sends only the drafts its own grant made; any other is "not found" to it.
  if (!draft || (app && draft.mcp_grant_id !== app.grantId)) throw NOT_FOUND();
  const recipients = draft.to_addrs.length + draft.cc_addrs.length + draft.bcc_addrs.length;
  if (recipients === 0) throw new ApiException("validation_failed", "Request validation failed", [{ field: "to", issue: "required" }]);
  if (recipients > (app ? app.maxRecipients : MAX_SEND_RECIPIENTS)) throw new ApiException("validation_failed", "Request validation failed", [{ field: "to", issue: "too_many" }]);
  if (app) {
    // Never to the user's own mailboxes: an app reading one mailbox and writing to another can loop.
    const own = new Set((await trx.selectFrom("mailboxes").select("address").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).execute()).map((m) => m.address.toLowerCase()));
    if ([...draft.to_addrs, ...draft.cc_addrs, ...draft.bcc_addrs].some((a) => own.has(a.address.toLowerCase()))) {
      throw new ApiException("validation_failed", "Request validation failed", [{ field: "to", issue: "own_mailbox" }]);
    }
  }
  // Forwarded attachments (TASK-018d): all fetched, none failed, together within the cap (a forward may hold more).
  if (draft.attachment_ids.length) {
    const parts = await trx.selectFrom("uploads").select(["state", "size"]).where("id", "in", draft.attachment_ids).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).execute();
    if (parts.some((u) => u.state === "pending")) throw new ApiException("conflict", "Attachments are still being prepared", [{ field: "attachmentIds", issue: "pending" }]);
    if (parts.some((u) => u.state === "failed")) throw new ApiException("validation_failed", "Request validation failed", [{ field: "attachmentIds", issue: "failed" }]);
    if (parts.reduce((n, u) => n + u.size, 0) > MAX_ATTACHMENTS_BYTES) throw new ApiException("validation_failed", "Request validation failed", [{ field: "attachmentIds", issue: "too_large" }]);
  }
  // Scheduled, sending or already sent (the worker deletes a sent draft; until then it is never sent twice).
  const earlier = await trx.selectFrom("outbox").select("state").where("draft_id", "=", draftId).where("state", "in", ["scheduled", "sending", "sent"]).executeTakeFirst();
  if (earlier) throw new ApiException("conflict", "Draft is already being sent", [{ field: "id", issue: earlier.state === "sent" ? "sent" : "sending" }]);

  // Rate limit under a per-user lock, so parallel requests cannot each pass the check.
  await sql`select pg_advisory_xact_lock(hashtextextended(${`send:${p.userId}`}, 0))`.execute(trx);
  // Retry-After: the longest wait among the exceeded limits, on the database clock.
  let wait = 0;
  for (const limit of SEND_LIMITS) {
    const w = await trx
      .selectFrom("outbox")
      .select([
        sql<string>`count(*) filter (where state <> 'cancelled')`.as("sends"),
        sql<string>`coalesce(sum(recipients) filter (where state <> 'cancelled'), 0)`.as("rcpts"),
        sql<string>`count(*)`.as("requests"),
        sql<string>`ceil(extract(epoch from (min(created_at) + make_interval(secs => ${limit.windowSeconds}) - now())))`.as("wait"),
      ])
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("created_at", ">", sql<Date>`now() - make_interval(secs => ${limit.windowSeconds})`)
      .executeTakeFirstOrThrow();
    if (Number(w.sends) >= limit.sends || Number(w.rcpts) + recipients > limit.recipients || Number(w.requests) >= limit.requests) {
      wait = Math.max(wait, Number(w.wait) || limit.windowSeconds);
    }
  }
  if (wait > 0) throw new RateLimitedError(Math.max(1, wait));
  if (app) {
    for (const limit of app.limits) {
      const w = await trx
        .selectFrom("outbox")
        .select([sql<string>`count(*)`.as("requests"), sql<string>`ceil(extract(epoch from (min(created_at) + make_interval(secs => ${limit.windowSeconds}) - now())))`.as("wait")])
        .where("mcp_grant_id", "=", app.grantId)
        .where("created_at", ">", sql<Date>`now() - make_interval(secs => ${limit.windowSeconds})`)
        .executeTakeFirstOrThrow();
      if (Number(w.requests) >= limit.requests) wait = Math.max(wait, Number(w.wait) || limit.windowSeconds);
    }
    if (wait > 0) throw new RateLimitedError(Math.max(1, wait));
  }

  const row = await trx
    .insertInto("outbox")
    // Millisecond precision, so the job's run_after (a JS Date) equals send_at exactly.
    .values({
      tenant_id: p.tenantId,
      user_id: p.userId,
      mailbox_id: draft.mailbox_id,
      draft_id: draftId,
      recipients,
      send_at: sendAt,
      mcp_grant_id: app ? app.grantId : null,
      scheduled: "sendAt" in when,
    })
    .returning(["id", "send_at"])
    .executeTakeFirstOrThrow();
  await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId: draft.mailbox_id, kind: OUTBOX_SEND, payload: { outboxId: row.id }, dedupeKey: outboxJobKey(row.id), runAfter: new Date(row.send_at) });
  if (app) {
    // The user hears of it at once: the in-app notice (live sync of the draft) and a push notification; ids only.
    await trx.insertInto("push_events").values({ tenant_id: p.tenantId, user_id: p.userId, kind: "app_send", outbox_id: row.id }).execute();
    await trx.insertInto("audit_log").values({ tenant_id: p.tenantId, user_id: p.userId, action: "mcp.send_scheduled", target: `outbox:${row.id}` }).execute();
    await recordChange(trx, { tenantId: p.tenantId, userId: p.userId, entity: "draft", entityId: draftId, op: "upsert" });
  }
  // A scheduled draft leaves Osnutki on every device and shows in Načrtovano (ids only).
  if ("sendAt" in when) await recordChange(trx, { tenantId: p.tenantId, userId: p.userId, entity: "draft", entityId: draftId, op: "upsert" });
  return { outboxId: row.id, sendAt: new Date(row.send_at).toISOString() };
}

/**
 * Cancels a waiting send whose row the caller holds locked: the row and its job. An invitation answer's hidden draft
 * goes with it (TASK-063); any other draft is editable again.
 */
export async function cancelScheduled(trx: Transaction<Database>, row: { id: string; mailbox_id: string; draft_id: string }): Promise<void> {
  await trx.updateTable("outbox").set({ state: "cancelled", updated_at: sql`now()` }).where("id", "=", row.id).execute();
  await trx
    .updateTable("mail_jobs")
    .set({ state: "done", last_error_code: "cancelled", updated_at: sql`now()` })
    .where("mailbox_id", "=", row.mailbox_id)
    .where("dedupe_key", "=", outboxJobKey(row.id))
    .where("state", "=", "queued")
    .execute();
  await trx.updateTable("drafts").set({ deleted_at: sql`now()`, updated_at: sql`now()` }).where("id", "=", row.draft_id).where("calendar_reply", "is not", null).where("deleted_at", "is", null).execute();
}

@Injectable()
export class OutboxService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  /**
   * `app`: a connected AI app asks (TASK-042c, ADR-076). Then the draft must be its own, the grant must hold `mail.send`
   * and the account switch must be on — read under share locks, so a revoke, a scope removal or the switch turned off
   * waits for this transaction and its sweep then sees (and cancels) the new row — plus the app's own limits.
   */
  async send(p: Principal, draftId: string, when: SendWhen, app?: AppSendRules): Promise<SendResultDto> {
    return this.db.transaction().execute((trx) => scheduleSend(trx, p, draftId, when, app));
  }

  /**
   * Načrtovano (TASK-065): the caller's scheduled sends still waiting or being sent, then those that failed in the last
   * SCHEDULED_FAILED_DAYS whose draft is still there and was not sent again; soonest first. Mailboxes being removed
   * are left out.
   */
  async listScheduled(p: Principal): Promise<ScheduledSendDto[]> {
    const rows = await this.db
      .selectFrom("outbox as o")
      .innerJoin("drafts as d", "d.id", "o.draft_id")
      .innerJoin("mailboxes as mb", "mb.id", "o.mailbox_id")
      .select(["o.id", "o.draft_id", "o.mailbox_id", "o.state", "o.send_at", "o.last_error_code", "o.recipients", "d.subject", "d.to_addrs", "d.cc_addrs", "d.bcc_addrs"])
      .where("o.tenant_id", "=", p.tenantId)
      .where("o.user_id", "=", p.userId)
      .where("o.scheduled", "=", true)
      .where("d.deleted_at", "is", null)
      .where("mb.status", "<>", "removing")
      .where((eb) =>
        eb.or([
          eb("o.state", "in", ["scheduled", "sending"]),
          eb.and([
            eb("o.state", "=", "failed"),
            eb("o.updated_at", ">", sql<Date>`now() - make_interval(days => ${SCHEDULED_FAILED_DAYS})`),
            sql<boolean>`not exists (select 1 from outbox n where n.draft_id = o.draft_id and n.created_at > o.created_at)`,
          ]),
        ]),
      )
      .orderBy("o.send_at")
      .orderBy("o.id")
      .limit(200)
      .execute();
    return rows.map((r) => ({
      id: r.id,
      draftId: r.draft_id,
      mailboxId: r.mailbox_id,
      state: r.state as ScheduledSendDto["state"],
      sendAt: new Date(r.send_at).toISOString(),
      errorCode: r.state === "failed" ? r.last_error_code : null,
      subject: r.subject,
      to: [...r.to_addrs, ...r.cc_addrs, ...r.bcc_addrs].slice(0, 3).map((a) => ({ name: a.name ?? null, address: a.address })),
      recipients: r.recipients,
    }));
  }

  /**
   * Načrtovano: a new time for a scheduled send that is still waiting (`now`: send it at once, Pošlji zdaj). The queued
   * job moves with it; a job already running finds the new time (NotDueError) or the row gone from `scheduled`.
   */
  async reschedule(p: Principal, id: string, sendAt: Date | "now"): Promise<OutboxDto> {
    await this.db.transaction().execute(async (trx) => {
      const at = sendAt === "now" ? sql<Date>`date_trunc('milliseconds', now())` : await scheduleTime(trx, sendAt);
      const row = await this.lockWaiting(trx, p, id);
      if (!row.scheduled) throw new ApiException("conflict", "Not a scheduled send", [{ field: "id", issue: "not_scheduled" }]);
      const updated = await trx.updateTable("outbox").set({ send_at: at, updated_at: sql`now()` }).where("id", "=", id).returning("send_at").executeTakeFirstOrThrow();
      await trx
        .updateTable("mail_jobs")
        .set({ run_after: new Date(updated.send_at), attempts: 0, updated_at: sql`now()` })
        .where("mailbox_id", "=", row.mailbox_id)
        .where("dedupe_key", "=", outboxJobKey(id))
        .where("state", "=", "queued")
        .execute();
      await recordChange(trx, { tenantId: p.tenantId, userId: p.userId, entity: "draft", entityId: row.draft_id, op: "upsert" });
    });
    return this.get(p, id);
  }

  /** The caller's row, locked; 409 unless it is still waiting (`scheduled` and before `send_at`). */
  private async lockWaiting(trx: Transaction<Database>, p: Principal, id: string) {
    const row = await trx
      .selectFrom("outbox")
      .select(["id", "state", "mailbox_id", "draft_id", "scheduled", sql<boolean>`send_at > now()`.as("before")])
      .where("id", "=", id)
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw NOT_FOUND();
    if (row.state !== "scheduled" || !row.before) {
      // expired: the time has come (the worker may start any moment); otherwise the current state.
      const issue = row.state === "scheduled" ? "expired" : row.state;
      throw new ApiException("conflict", "Too late to change", [{ field: "id", issue }]);
    }
    return row;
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

  /** Undo, or cancelling a scheduled send: only while scheduled and before `send_at`; the draft is editable again. */
  async cancel(p: Principal, id: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const row = await this.lockWaiting(trx, p, id);
      // A scheduled draft is back in Osnutki on every device.
      if (row.scheduled) await recordChange(trx, { tenantId: p.tenantId, userId: p.userId, entity: "draft", entityId: row.draft_id, op: "upsert" });
      await cancelScheduled(trx, { id, mailbox_id: row.mailbox_id, draft_id: row.draft_id });
    });
  }
}
