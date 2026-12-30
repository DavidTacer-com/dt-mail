import { randomUUID } from "node:crypto";
import { AUTO_REPLY_DAILY_MAX, AUTO_REPLY_INTERVAL_DAYS, autoReplySubject } from "@dt-mail/core";
import { sql, type Database, type Kysely, type MailAddress } from "@dt-mail/db";
import { getServerProfile, pinProfile, type PinOptions, ServerNotAllowedError } from "@dt-mail/mail-servers";
import { buildMessage } from "@dt-mail/mime";
import type { MailboxAccount } from "../mailbox/account.js";
import { SmtpAuthError, SmtpRejectedError, SmtpTemporaryError, type SmtpSubmit } from "../jobs/send.js";
import { activeAutoReply } from "./queue.js";

// Automatic replies (TASK-083, ADR-091), part two: the `autoreply.send` job sends a mailbox's queued replies over SMTP.
// At most once per queued message: `started_at` is set before the submission and a row found with it set is dropped
// (the outcome is unknown). At most one reply per sender and mailbox within AUTO_REPLY_INTERVAL_DAYS (and per period:
// switching the reply on again or changing its text starts a new one), and at most AUTO_REPLY_DAILY_MAX per mailbox and
// day. The reply is plain text, `Auto-Submitted: auto-replied` (RFC 3834), threaded to the message it answers, and is
// not filed in Sent (like a server's vacation reply). Logs carry counts only.

const MESSAGE_ID = /^[^\s<>@]+@[^\s<>@]+$/;
/** Replies sent per job run; the rest waits for the next run (queued again at once). */
const RUN_MAX = 50;

export interface AutoReplyDeps {
  db: Kysely<Database>;
  submit: SmtpSubmit;
  pin?: PinOptions;
}

export interface AutoReplyResult {
  sent: number;
  skipped: number;
  failed: number;
  more: boolean;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The reply's HTML part: the text, escaped, paragraphs and line breaks kept. */
export function autoReplyHtml(text: string): string {
  const paragraphs = text.replace(/\r\n?/g, "\n").trim().split(/\n{2,}/);
  return `<div>${paragraphs.map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("")}</div>`;
}

type Claim =
  | { kind: "none" }
  | { kind: "skip" }
  | { kind: "send"; messageId: string; to: MailAddress; subject: string | null; messageIdHdr: string | null; references: string[]; replySubject: string; replyBody: string };

/** Takes the next queued message of the mailbox and decides it; a message to answer is marked started and its sender recorded. */
async function claimNext(db: Kysely<Database>, account: MailboxAccount): Promise<Claim> {
  return db.transaction().execute(async (trx): Promise<Claim> => {
    const row = await trx
      .selectFrom("auto_reply_queue")
      .select(["message_id", "started_at"])
      .where("tenant_id", "=", account.tenantId)
      .where("mailbox_id", "=", account.mailboxId)
      .orderBy("created_at")
      .orderBy("message_id")
      .limit(1)
      .forUpdate()
      .skipLocked()
      .executeTakeFirst();
    if (!row) return { kind: "none" };
    const drop = async () => void (await trx.deleteFrom("auto_reply_queue").where("message_id", "=", row.message_id).execute());
    // A submission started and its outcome was never recorded: it may have gone out. Never a second time.
    if (row.started_at) return drop().then(() => ({ kind: "skip" }));
    const reply = await activeAutoReply(trx, account);
    const message = await trx
      .selectFrom("messages")
      .select(["from_addrs", "subject", "message_id_hdr", "references"])
      .where("id", "=", row.message_id)
      .where("tenant_id", "=", account.tenantId)
      .executeTakeFirst();
    const from = message?.from_addrs?.[0];
    const address = from?.address?.trim().toLowerCase();
    // Switched off (or the window closed, or the mailbox no longer answers) since the mail arrived: no reply.
    if (!reply || !message || !address || !address.includes("@")) return drop().then(() => ({ kind: "skip" }));
    const today = await trx
      .selectFrom("auto_reply_sent")
      .select(sql<number>`count(*)::int`.as("n"))
      .where("mailbox_id", "=", account.mailboxId)
      .where("sent_at", ">", sql<Date>`now() - interval '1 day'`)
      .executeTakeFirstOrThrow();
    if (Number(today.n) >= AUTO_REPLY_DAILY_MAX) return drop().then(() => ({ kind: "skip" }));
    // One reply per sender per interval and per period: the row is taken only when the last reply is older than both.
    const recorded = await trx
      .insertInto("auto_reply_sent")
      .values({ mailbox_id: account.mailboxId, address, tenant_id: account.tenantId })
      .onConflict((oc) =>
        oc
          .columns(["mailbox_id", "address"])
          .doUpdateSet({ sent_at: sql<Date>`now()` })
          .where("auto_reply_sent.sent_at", "<", sql<Date>`greatest(now() - make_interval(days => ${AUTO_REPLY_INTERVAL_DAYS}), ${reply.since}::timestamptz)`),
      )
      .returning("sent_at")
      .executeTakeFirst();
    if (!recorded) return drop().then(() => ({ kind: "skip" }));
    await trx.updateTable("auto_reply_queue").set({ started_at: sql<Date>`now()` }).where("message_id", "=", row.message_id).execute();
    return {
      kind: "send",
      messageId: row.message_id,
      to: { name: from?.name ?? "", address },
      subject: message.subject,
      messageIdHdr: message.message_id_hdr,
      references: message.references ?? [],
      replySubject: reply.subject,
      replyBody: reply.body,
    };
  });
}

/** A definite refusal: nothing went out, so the sender may get a reply later (the record goes); the row ends or retries. */
async function release(db: Kysely<Database>, account: MailboxAccount, claim: Extract<Claim, { kind: "send" }>, retry: boolean): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom("auto_reply_sent").where("mailbox_id", "=", account.mailboxId).where("address", "=", claim.to.address).execute();
    if (retry) await trx.updateTable("auto_reply_queue").set({ started_at: null }).where("message_id", "=", claim.messageId).execute();
    else await trx.deleteFrom("auto_reply_queue").where("message_id", "=", claim.messageId).execute();
  });
}

/** Runs one `autoreply.send` job for `account` (credentials only, no IMAP connection). */
export async function runAutoReplyJob(deps: AutoReplyDeps, account: MailboxAccount): Promise<AutoReplyResult> {
  const { db } = deps;
  const result: AutoReplyResult = { sent: 0, skipped: 0, failed: 0, more: false };
  const mailbox = await db.selectFrom("mailboxes").select(["address", "display_name", "mail_server_id"]).where("id", "=", account.mailboxId).where("tenant_id", "=", account.tenantId).executeTakeFirst();
  if (!mailbox) return result;
  const domain = mailbox.address.slice(mailbox.address.lastIndexOf("@") + 1);
  let endpoint: Awaited<ReturnType<typeof pinProfile>>["smtp"] | null = null;
  for (let n = 0; n < RUN_MAX; n++) {
    const claim = await claimNext(db, account);
    if (claim.kind === "none") return result;
    if (claim.kind === "skip") {
      result.skipped++;
      continue;
    }
    try {
      if (!endpoint) {
        const stored = await getServerProfile(db, { id: mailbox.mail_server_id, tenantId: account.tenantId });
        if (!stored) throw Object.assign(new SmtpTemporaryError("server profile unavailable"), { definite: true });
        endpoint = (
          await pinProfile(stored, deps.pin).catch((error: unknown) => {
            if (error instanceof ServerNotAllowedError) throw Object.assign(error.issue === "unresolvable" ? new SmtpTemporaryError("smtp server unresolvable") : new SmtpRejectedError("smtp server not allowed"), { definite: true });
            throw Object.assign(error instanceof Error ? error : new Error("pin failed"), { definite: true });
          })
        ).smtp;
      }
      const inReplyTo = claim.messageIdHdr && MESSAGE_ID.test(claim.messageIdHdr) ? claim.messageIdHdr : null;
      const raw = await buildMessage({
        from: { name: mailbox.display_name, address: mailbox.address },
        to: [{ name: claim.to.name || null, address: claim.to.address }],
        cc: [],
        bcc: [],
        subject: autoReplySubject(claim.replySubject, claim.subject),
        html: autoReplyHtml(claim.replyBody),
        text: claim.replyBody,
        attachments: [],
        messageId: `${randomUUID()}@${domain}`,
        inReplyTo,
        references: inReplyTo ? [...claim.references.filter((r) => MESSAGE_ID.test(r)), inReplyTo].slice(-20) : [],
        keepBcc: false,
        // RFC 3834 §5: marks the answer automatic; Exchange-style suppression so other responders do not answer it.
        headers: { "Auto-Submitted": "auto-replied", "X-Auto-Response-Suppress": "All" },
      }).catch((error: unknown) => {
        throw Object.assign(error instanceof Error ? error : new Error("build failed"), { definite: true, permanent: true });
      });
      await deps.submit({ endpoint, username: account.username, password: account.password, ehloName: domain, envelope: { from: mailbox.address, to: [claim.to.address] }, raw });
      await db.deleteFrom("auto_reply_queue").where("message_id", "=", claim.messageId).execute();
      result.sent++;
    } catch (error) {
      const e = error as { definite?: boolean; permanent?: boolean };
      if (!e.definite) {
        // Maybe accepted: the row goes (never twice), the sender stays recorded. The rest waits for a retry.
        await db.deleteFrom("auto_reply_queue").where("message_id", "=", claim.messageId).execute();
        throw error;
      }
      // A refused recipient or message (5xx, a message that cannot be built, a server not allowed) drops only this
      // reply; a refused login or a temporary failure stops the run and the job retries (the row waits).
      const dropOnly = e.permanent === true || error instanceof SmtpRejectedError;
      await release(db, account, claim, !dropOnly);
      if (dropOnly) {
        result.failed++;
        continue;
      }
      throw error instanceof SmtpAuthError || error instanceof SmtpTemporaryError ? error : new SmtpTemporaryError("auto reply step");
    }
  }
  result.more = true;
  return result;
}
