import { randomUUID } from "node:crypto";
import type { ImapFlow } from "imapflow";
import { createTransport } from "nodemailer";
import { enqueueMailJob, sql, type Database, type Kysely, type MailAddressInput } from "@dt-mail/db";
import { type Endpoint, getServerProfile } from "@dt-mail/mail-servers";
import { buildMessage } from "@dt-mail/mime";
import type { MailboxAccount } from "../mailbox/account.js";

// The send step of TASK-019-2. `outbox.send` takes the outbox row from `scheduled` to `sending` under its row lock
// (an undo holds the same lock), submits the message once over SMTP (`smtp_accepted_at` is written right after the
// server accepted it, so a retry never submits again), files the Sent copy, marks the replied message `\Answered`,
// and finally sets `sent`, deletes the draft and queues the removal of its Drafts copy, all in one transaction.
// The sent message carries no Bcc header and no `X-DT-Draft-Id` (stream B links draft copies by it), and gets a
// random Message-ID (draft ids never reach recipients).

const MESSAGE_ID = /^[^\s<>@]+@[^\s<>@]+$/;

/** The job ran before `send_at` (it is queued for `send_at`; a clock skew between api and worker). */
export class NotDueError extends Error {
  override name = "NotDueError";
  constructor(readonly delayMs: number) {
    super("send not due yet");
  }
}
/** The server refused the login: the mailbox is paused, like an IMAP auth failure. */
export class SmtpAuthError extends Error {
  override name = "SmtpAuthError";
}
/** A permanent SMTP answer (5xx): the same message will not be accepted on a retry. */
export class SmtpRejectedError extends Error {
  override name = "SmtpRejectedError";
}
/** Temporary (4xx, network, timeout): retried with backoff. */
export class SmtpTemporaryError extends Error {
  override name = "SmtpTemporaryError";
}
/** The outbox row or its draft cannot be sent (draft gone). Permanent. */
export class SendInvalidError extends Error {
  override name = "SendInvalidError";
}

export interface SmtpSubmission {
  endpoint: Endpoint;
  username: string;
  password: string;
  envelope: { from: string; to: string[] };
  raw: Buffer;
}
/** Injection point for tests; the default talks SMTP with nodemailer (logger off: it would log addresses). */
export type SmtpSubmit = (s: SmtpSubmission) => Promise<void>;

export const nodemailerSubmit: SmtpSubmit = async (s) => {
  if (s.endpoint.tls === "none" && process.env.NODE_ENV === "production") throw new SmtpTemporaryError("plain SMTP refused in production");
  const transport = createTransport({
    host: s.endpoint.host,
    port: s.endpoint.port,
    secure: s.endpoint.tls === "implicit",
    requireTLS: s.endpoint.tls === "starttls",
    ignoreTLS: s.endpoint.tls === "none",
    auth: { user: s.username, pass: s.password },
    logger: false,
    debug: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
  try {
    await transport.sendMail({ envelope: s.envelope, raw: s.raw });
  } catch (error) {
    throw classifySmtpError(error);
  } finally {
    transport.close();
  }
};

/** Only the class leaves: nodemailer errors carry the server response, which can echo addresses. */
export function classifySmtpError(error: unknown): Error {
  const e = (error ?? {}) as { code?: unknown; responseCode?: unknown };
  if (e.code === "EAUTH") return new SmtpAuthError("smtp auth failed");
  const status = typeof e.responseCode === "number" ? e.responseCode : 0;
  if (status >= 500) return new SmtpRejectedError(`smtp rejected (${status})`);
  return new SmtpTemporaryError(`smtp temporary (${status || (typeof e.code === "string" ? e.code : "unknown")})`);
}

export type SendOutcome = "sent" | "skipped";

const all = (d: { to_addrs: MailAddressInput[]; cc_addrs: MailAddressInput[]; bcc_addrs: MailAddressInput[] }) => [...d.to_addrs, ...d.cc_addrs, ...d.bcc_addrs].map((a) => a.address);

/** The Sent folder: synced special-use folder, else the server's `\Sent`, else a folder named `Sent` (created). */
async function sentFolder(db: Kysely<Database>, client: ImapFlow, mailboxId: string): Promise<string> {
  const known = await db.selectFrom("folders").select("path").where("mailbox_id", "=", mailboxId).where("special_use", "=", "sent").where("missing_since", "is", null).where("selectable", "=", true).orderBy("path").executeTakeFirst();
  if (known) return known.path;
  const list = await client.list();
  const found = list.find((f) => f.specialUse === "\\Sent") ?? list.find((f) => f.name.toLowerCase() === "sent" && !f.flags.has("\\Noselect"));
  if (found) return found.path;
  const made = await client.mailboxCreate("Sent");
  await client.mailboxSubscribe(made.path).catch(() => undefined);
  return made.path;
}

/** Files the sent copy unless a copy with this Message-ID is already there (a retry after the APPEND). */
async function fileSentCopy(db: Kysely<Database>, client: ImapFlow, mailboxId: string, messageId: string, raw: Buffer): Promise<void> {
  const folder = await sentFolder(db, client, mailboxId);
  const lock = await client.getMailboxLock(folder);
  try {
    const found = await client.search({ header: { "Message-ID": `<${messageId}>` } }, { uid: true, strict: true });
    if (found === false || found === undefined) throw new SmtpTemporaryError("sent search refused");
    if (found.length > 0) return;
  } finally {
    lock.release();
  }
  const ok = await client.append(folder, raw, ["\\Seen"]);
  if (!ok) throw new SmtpTemporaryError("sent append refused");
}

/** `\Answered` on every location of the replied message in this mailbox (UIDVALIDITY checked; gone folders skipped). */
async function markAnswered(db: Kysely<Database>, client: ImapFlow, mailboxId: string, messageId: string): Promise<void> {
  const locations = await db
    .selectFrom("message_locations as l")
    .innerJoin("folders as f", "f.id", "l.folder_id")
    .select(["f.path", "f.uidvalidity", "l.uid"])
    .where("l.message_id", "=", messageId)
    .where("f.mailbox_id", "=", mailboxId)
    .where("f.missing_since", "is", null)
    .execute();
  for (const loc of locations) {
    let lock;
    try {
      lock = await client.getMailboxLock(loc.path);
    } catch {
      continue; // folder gone on the server: the sync will notice
    }
    try {
      if (loc.uidvalidity !== null && String(client.mailbox && client.mailbox.uidValidity) !== loc.uidvalidity) continue;
      await client.messageFlagsAdd(String(loc.uid), ["\\Answered"], { uid: true });
    } finally {
      lock.release();
    }
  }
}

export interface SendDeps {
  db: Kysely<Database>;
  submit: SmtpSubmit;
}

/** Runs one `outbox.send` job for `account` (the job's mailbox) on an open IMAP connection. */
export async function runSendJob(deps: SendDeps, client: ImapFlow, account: MailboxAccount, job: { payload: Record<string, unknown> }): Promise<SendOutcome> {
  const { db } = deps;
  const outboxId = typeof job.payload.outboxId === "string" ? job.payload.outboxId : null;
  if (!outboxId) return "skipped";

  // 1. scheduled → sending, under the row lock an undo also takes.
  const started = await db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("outbox")
      .select(["id", "draft_id", "state", "message_id", "smtp_accepted_at", sql<number>`extract(epoch from (send_at - now())) * 1000`.as("due_in")])
      .where("id", "=", outboxId)
      .where("tenant_id", "=", account.tenantId)
      .where("mailbox_id", "=", account.mailboxId)
      .forUpdate()
      .executeTakeFirst();
    if (!row) return null;
    if (row.state === "scheduled") {
      if (Number(row.due_in) > 0) throw new NotDueError(Math.ceil(Number(row.due_in)));
      await trx.updateTable("outbox").set({ state: "sending", updated_at: sql`now()` }).where("id", "=", outboxId).execute();
    } else if (row.state !== "sending") return null; // cancelled, sent or failed meanwhile
    return row;
  });
  if (!started) return "skipped";

  const draft = await db
    .selectFrom("drafts")
    .select(["id", "tenant_id", "user_id", "reply_to_message_id", "to_addrs", "cc_addrs", "bcc_addrs", "subject", "html", "text", "attachment_ids"])
    .where("id", "=", started.draft_id)
    .where("tenant_id", "=", account.tenantId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!draft) throw new SendInvalidError("draft gone");
  const mailbox = await db.selectFrom("mailboxes").select(["address", "display_name", "mail_server_id"]).where("id", "=", account.mailboxId).executeTakeFirstOrThrow();

  // 2. A Message-ID fixed before the submission, so the Sent copy of a retry is recognised.
  let messageId = started.message_id;
  if (!messageId) {
    const domain = mailbox.address.slice(mailbox.address.lastIndexOf("@") + 1);
    messageId = `${randomUUID()}@${domain}`;
    await db.updateTable("outbox").set({ message_id: messageId, updated_at: sql`now()` }).where("id", "=", outboxId).execute();
  }
  let inReplyTo: string | null = null;
  let references: string[] = [];
  if (draft.reply_to_message_id) {
    const orig = await db.selectFrom("messages").select(["message_id_hdr", "references"]).where("id", "=", draft.reply_to_message_id).where("tenant_id", "=", draft.tenant_id).executeTakeFirst();
    if (orig?.message_id_hdr && MESSAGE_ID.test(orig.message_id_hdr)) {
      inReplyTo = orig.message_id_hdr;
      references = [...orig.references.filter((r) => MESSAGE_ID.test(r)), orig.message_id_hdr].slice(-20);
    }
  }
  const uploads = draft.attachment_ids.length
    ? await db.selectFrom("uploads").select(["id", "filename", "mime", "content"]).where("id", "in", draft.attachment_ids).where("tenant_id", "=", draft.tenant_id).where("user_id", "=", draft.user_id).execute()
    : [];
  const byId = new Map(uploads.map((u) => [u.id, u]));
  const base = {
    from: { name: mailbox.display_name, address: mailbox.address },
    to: draft.to_addrs,
    cc: draft.cc_addrs,
    bcc: draft.bcc_addrs,
    subject: draft.subject,
    html: draft.html,
    text: draft.text,
    attachments: draft.attachment_ids.flatMap((id) => {
      const u = byId.get(id);
      return u ? [{ filename: u.filename, mime: u.mime, content: u.content }] : [];
    }),
    messageId,
    inReplyTo,
    references,
    date: started.smtp_accepted_at ? new Date(started.smtp_accepted_at) : new Date(),
  };
  // On the wire Bcc recipients are envelope recipients only; the user's Sent copy keeps the Bcc header (as other
  // clients do), so the user still sees whom they sent a blind copy to.
  const raw = await buildMessage({ ...base, keepBcc: false });
  const sentCopy = await buildMessage({ ...base, keepBcc: true });

  // 3. Submit once.
  if (!started.smtp_accepted_at) {
    const profile = await getServerProfile(db, { id: mailbox.mail_server_id, tenantId: account.tenantId });
    if (!profile) throw new SmtpTemporaryError("server profile unavailable");
    await deps.submit({ endpoint: profile.smtp, username: account.username, password: account.password, envelope: { from: mailbox.address, to: [...new Set(all(draft))] }, raw });
    await db.updateTable("outbox").set({ smtp_accepted_at: sql`now()`, updated_at: sql`now()` }).where("id", "=", outboxId).execute();
  }

  // 4. Server-side bookkeeping (each step safe to repeat), then done.
  await fileSentCopy(db, client, account.mailboxId, messageId, sentCopy);
  if (draft.reply_to_message_id) await markAnswered(db, client, account.mailboxId, draft.reply_to_message_id);
  await db.transaction().execute(async (trx) => {
    await trx.updateTable("outbox").set({ state: "sent", sent_at: sql`now()`, last_error_code: null, updated_at: sql`now()` }).where("id", "=", outboxId).where("state", "=", "sending").execute();
    await trx.updateTable("drafts").set({ deleted_at: sql`now()`, updated_at: sql`now()` }).where("id", "=", draft.id).where("deleted_at", "is", null).execute();
    await enqueueMailJob(trx, { tenantId: account.tenantId, mailboxId: account.mailboxId, kind: "draft.remove", payload: { draftId: draft.id, mailboxId: account.mailboxId }, dedupeKey: `draft:${draft.id}` });
  });
  return "sent";
}

/**
 * The send job ended for good (retries used up, a permanent error, an expired lease with no attempts left): the
 * outbox row must not stay `sending` (the draft would stay frozen). Accepted by SMTP → `sent` (the mail went out;
 * only the bookkeeping is missing, code kept); otherwise `failed` (the draft is editable and can be sent again).
 */
export async function finishFailedSend(db: Kysely<Database>, outboxId: unknown, code: string): Promise<void> {
  if (typeof outboxId !== "string") return;
  await db
    .updateTable("outbox")
    .set({
      state: sql`case when smtp_accepted_at is not null then 'sent' else 'failed' end`,
      sent_at: sql`case when smtp_accepted_at is not null then coalesce(sent_at, smtp_accepted_at) else sent_at end`,
      last_error_code: code.slice(0, 100),
      updated_at: sql`now()`,
    })
    .where("id", "=", outboxId)
    .where("state", "in", ["scheduled", "sending"])
    .execute();
}
