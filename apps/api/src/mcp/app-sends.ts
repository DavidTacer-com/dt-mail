import { recordChange, sql, type Database, type Kysely, type Transaction } from "@dt-mail/db";
import type { Principal } from "../auth/principal.js";
import { knownAddresses } from "../mail-tools/drafts.js";
import { outboxJobKey } from "../drafts/outbox.service.js";

// Sends a connected AI app asked for (TASK-042c, ADR-076): their limits, the longer undo window, the list the app shows
// ("Claude bo poslal: … — Razveljavi") and the sweep that cancels the ones still waiting when the user takes the right
// away (grant revoked, `mail.send` removed, account switch off). Ids and counts only in the audit log.

/** Per grant, every request counts (cancelled ones too, so an app cannot re-queue a cancelled send without end). */
export const APP_SEND_LIMITS = [
  { windowSeconds: 3600, requests: 10 },
  { windowSeconds: 86_400, requests: 50 },
] as const;
/** All recipients of one message an app sends (the app's own limit; the user's is 100). */
export const APP_SEND_MAX_RECIPIENTS = 10;
export const APP_SEND_UNDO_DEFAULT = 60;

/** The undo window of an app's send: `DT_MCP_SEND_UNDO_SECONDS` (1–600; the stack tests shorten it), default 60 s. */
export function appSendUndoSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.DT_MCP_SEND_UNDO_SECONDS;
  if (raw === undefined || raw === "") return APP_SEND_UNDO_DEFAULT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 600) throw new Error("DT_MCP_SEND_UNDO_SECONDS must be an integer from 1 to 600");
  return n;
}

export type AppSendCancelReason = "app_revoked" | "app_scope_removed" | "app_send_off";

/**
 * Cancels the app sends still waiting (state `scheduled`) of one grant or of every grant of a user, inside the caller's
 * transaction. The worker takes the same row lock and finds them cancelled. Returns how many were cancelled.
 */
export async function cancelAppSends(trx: Transaction<Database>, who: { grantId: string } | { tenantId: string; userId: string }, reason: AppSendCancelReason): Promise<number> {
  let q = trx.selectFrom("outbox").select(["id", "tenant_id", "user_id", "mailbox_id", "draft_id"]).where("state", "=", "scheduled").where("mcp_grant_id", "is not", null);
  q = "grantId" in who ? q.where("mcp_grant_id", "=", who.grantId) : q.where("tenant_id", "=", who.tenantId).where("user_id", "=", who.userId);
  const rows = await q.orderBy("id").forUpdate().execute();
  for (const r of rows) {
    await trx.updateTable("outbox").set({ state: "cancelled", last_error_code: reason, updated_at: sql`now()` }).where("id", "=", r.id).execute();
    await trx
      .updateTable("mail_jobs")
      .set({ state: "done", last_error_code: "cancelled", updated_at: sql`now()` })
      .where("mailbox_id", "=", r.mailbox_id)
      .where("dedupe_key", "=", outboxJobKey(r.id))
      .where("state", "=", "queued")
      .execute();
    await trx.insertInto("audit_log").values({ tenant_id: r.tenant_id, user_id: r.user_id, action: "mcp.send_cancelled", target: `outbox:${r.id}` }).execute();
    // The draft is editable again on every device; the in-app notice goes away.
    await recordChange(trx, { tenantId: r.tenant_id, userId: r.user_id, entity: "draft", entityId: r.draft_id, op: "upsert" });
  }
  return rows.length;
}

export interface AppSend {
  outboxId: string;
  draftId: string;
  grantId: string;
  /** Self-declared by the app, not verified. */
  clientName: string | null;
  subject: string;
  recipients: number;
  /** Addresses the user never wrote to (and not in the answered message): the app may have taken them from a mail. */
  newRecipients: string[];
  sendAt: string;
}

/** The caller's app sends still waiting, soonest first. */
export async function listAppSends(db: Kysely<Database>, p: Principal): Promise<AppSend[]> {
  const rows = await db
    .selectFrom("outbox as o")
    .innerJoin("drafts as d", "d.id", "o.draft_id")
    .innerJoin("oauth_grants as g", "g.id", "o.mcp_grant_id")
    .select(["o.id", "o.draft_id", "o.mcp_grant_id", "o.recipients", "o.send_at", "g.client_name", "d.subject", "d.to_addrs", "d.cc_addrs", "d.bcc_addrs", "d.reply_to_message_id", "d.mailbox_id"])
    .where("o.tenant_id", "=", p.tenantId)
    .where("o.user_id", "=", p.userId)
    .where("o.state", "=", "scheduled")
    .orderBy("o.send_at")
    .orderBy("o.id")
    .limit(50)
    .execute();
  const out: AppSend[] = [];
  for (const r of rows) {
    out.push({
      outboxId: r.id,
      draftId: r.draft_id,
      grantId: r.mcp_grant_id!,
      clientName: r.client_name,
      subject: r.subject,
      recipients: r.recipients,
      newRecipients: await newRecipientsOf(db, p, r),
      sendAt: new Date(r.send_at).toISOString(),
    });
  }
  return out;
}

/** The draft's recipients that are new to the user, as `create_draft` marks them. */
export async function newRecipientsOf(
  db: Kysely<Database> | Transaction<Database>,
  p: Principal,
  d: { to_addrs: { address: string }[]; cc_addrs: { address: string }[]; bcc_addrs: { address: string }[]; reply_to_message_id: string | null; mailbox_id: string },
): Promise<string[]> {
  const lower = [...new Set([...d.to_addrs, ...d.cc_addrs, ...d.bcc_addrs].map((a) => a.address.toLowerCase()))];
  const known = await knownAddresses(db, p, lower, d.reply_to_message_id, d.mailbox_id);
  return lower.filter((a) => !known.has(a));
}
