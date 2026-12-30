import { autoReplyWindowOpen } from "@dt-mail/core";
import { sql, type Database, type Kysely } from "@dt-mail/db";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import type { AutoReplyDto, AutoReplyInputDto } from "./auto-reply.dto.js";

// Automatic replies (TASK-083, ADR-091): one setting per user, the mailboxes that answer, each optionally with its own
// text. The worker answers new Inbox mail by it. Shared by `/auto-reply` and the MCP tools get_auto_reply /
// set_auto_reply. Only the caller's own rows; no subject or text is logged, the audit log holds the user id.

const invalid = (field: string, issue: string) => new ApiException("validation_failed", "Invalid automatic reply", [{ field, issue }]);
const singleLine = (s: string) => !/[\r\n]/.test(s);

/** What changes the reply a sender gets: a new period starts (every sender may get one again). */
function fingerprint(s: { subject: string; body: string; mailboxes: { mailboxId: string; subject: string | null; body: string | null }[] }): string {
  return JSON.stringify([s.subject, s.body, [...s.mailboxes].sort((a, b) => (a.mailboxId < b.mailboxId ? -1 : 1)).map((m) => [m.mailboxId, m.subject, m.body])]);
}

/** The caller's automatic reply (off with empty text when never set). */
export async function readAutoReply(db: Kysely<Database>, p: Principal): Promise<AutoReplyDto> {
  const s = await db.selectFrom("auto_reply_settings").selectAll().where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).executeTakeFirst();
  const boxes = await db
    .selectFrom("auto_reply_mailboxes as am")
    .innerJoin("mailboxes as mb", (j) => j.onRef("mb.tenant_id", "=", "am.tenant_id").onRef("mb.id", "=", "am.mailbox_id"))
    .select(["am.mailbox_id", "am.subject", "am.body"])
    .where("am.tenant_id", "=", p.tenantId)
    .where("am.user_id", "=", p.userId)
    .where("mb.user_id", "=", p.userId)
    .where("mb.status", "<>", "removing")
    .orderBy("mb.created_at")
    .orderBy("am.mailbox_id")
    .execute();
  const now = (await sql<{ now: Date }>`select now()`.execute(db)).rows[0]!.now;
  const enabled = s?.enabled ?? false;
  const startsAt = s?.starts_at ?? null;
  const endsAt = s?.ends_at ?? null;
  return {
    enabled,
    startsAt: startsAt?.toISOString() ?? null,
    endsAt: endsAt?.toISOString() ?? null,
    subject: s?.subject ?? "",
    body: s?.body ?? "",
    mailboxes: boxes.map((b) => ({ mailboxId: b.mailbox_id, subject: b.subject, body: b.body })),
    active: enabled && boxes.length > 0 && autoReplyWindowOpen(startsAt, endsAt, new Date(now)),
  };
}

/**
 * Replaces the caller's automatic reply. Switching it on, or changing a text, starts a new period: every sender may get
 * one reply again. Mailboxes left out stop answering. 400 issues: `mailboxes` unknown_mailbox / duplicate / required (on
 * without a mailbox); `body` required (a mailbox that answers has no text); `subject` single_line; `mailboxes.subject`
 * single_line, `mailboxes.body` required / paired; `endsAt` before_start / past (on, already over).
 */
export async function saveAutoReply(db: Kysely<Database>, p: Principal, body: AutoReplyInputDto): Promise<AutoReplyDto> {
  if (!singleLine(body.subject)) throw invalid("subject", "single_line");
  const ids = body.mailboxes.map((m) => m.mailboxId.toLowerCase());
  if (new Set(ids).size !== ids.length) throw invalid("mailboxes", "duplicate");
  for (const m of body.mailboxes) {
    if ((m.subject === null) !== (m.body === null)) throw invalid("mailboxes.body", "paired");
    if (m.subject !== null && !singleLine(m.subject)) throw invalid("mailboxes.subject", "single_line");
    if (m.body !== null && !m.body.trim()) throw invalid("mailboxes.body", "required");
  }
  if (body.enabled && !body.mailboxes.length) throw invalid("mailboxes", "required");
  if (body.mailboxes.some((m) => m.body === null) && !body.body.trim()) throw invalid("body", "required");
  const startsAt = body.startsAt ? new Date(body.startsAt) : null;
  const endsAt = body.endsAt ? new Date(body.endsAt) : null;
  if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) throw invalid("endsAt", "before_start");
  if (body.enabled && endsAt && endsAt.getTime() <= Date.now()) throw invalid("endsAt", "past");

  return db.transaction().execute(async (trx) => {
    const own = await trx
      .selectFrom("mailboxes")
      .select("id")
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("status", "<>", "removing")
      .where("id", "in", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"])
      .execute();
    if (own.length !== ids.length) throw invalid("mailboxes", "unknown_mailbox");
    // One writer per user at a time (two tabs): the row lock orders them.
    const before = await trx.selectFrom("auto_reply_settings").selectAll().where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).forUpdate().executeTakeFirst();
    const previous = await readAutoReply(trx, p);
    const mailboxes = body.mailboxes.map((m) => ({ mailboxId: m.mailboxId.toLowerCase(), subject: m.subject === null ? null : m.subject.trim(), body: m.body }));
    const next = { subject: body.subject.trim(), body: body.body, mailboxes };
    const newPeriod = body.enabled && (!before?.enabled || fingerprint(previous) !== fingerprint(next));
    const values = {
      enabled: body.enabled,
      starts_at: startsAt,
      ends_at: endsAt,
      subject: next.subject,
      body: next.body,
      updated_at: sql<Date>`now()`,
      ...(newPeriod ? { period_started_at: sql<Date>`now()` } : {}),
    };
    await trx
      .insertInto("auto_reply_settings")
      .values({ tenant_id: p.tenantId, user_id: p.userId, ...values })
      .onConflict((oc) => oc.columns(["tenant_id", "user_id"]).doUpdateSet(values))
      .execute();
    await trx.deleteFrom("auto_reply_mailboxes").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).execute();
    if (mailboxes.length) {
      await trx
        .insertInto("auto_reply_mailboxes")
        .values(mailboxes.map((m) => ({ mailbox_id: m.mailboxId, tenant_id: p.tenantId, user_id: p.userId, subject: m.subject, body: m.body })))
        .execute();
    }
    // Switched off or the window moved: replies already queued are dropped by the worker when it re-checks them.
    await trx.insertInto("audit_log").values({ tenant_id: p.tenantId, user_id: p.userId, action: "autoreply.updated", target: `user:${p.userId}` }).execute();
    return readAutoReply(trx, p);
  });
}
