import { randomUUID } from "node:crypto";
import type { ImapFlow } from "imapflow";
import { createTransport } from "nodemailer";
import { enqueueMailJob, LOCAL_UID_BASE, recordChange, sql, type Database, type Kysely, type MailAddressInput, type Transaction } from "@dt-mail/db";
import { type Endpoint, getServerProfile, pinProfile, type PinOptions, ServerNotAllowedError } from "@dt-mail/mail-servers";
import { buildMessage } from "@dt-mail/mime";
import type { MailboxAccount } from "../mailbox/account.js";
import { recordSendContacts } from "../contacts/send.js";
import { sentFolders } from "../folders/discover.js";
import { draftContent } from "./draft-content.js";
import { DraftTooLargeError, MAX_DRAFT_BYTES } from "./drafts.js";

// The send step of TASK-019-2. `outbox.send` takes the outbox row from `scheduled` to `sending` under its row lock
// (an undo holds the same lock) and submits the message at most once over SMTP:
// - `submit_started_at` is set right before the submission and cleared only on a definite refusal (an SMTP reply,
//   or no connection at all); a retry that finds it set without `smtp_accepted_at` cannot know whether the server took
//   the message and ends the send as `failed` (`smtp_unknown`) instead of submitting again;
// - `smtp_accepted_at` is written right after the server accepted it.
// Then it files the Sent copy, marks the replied message `\Answered`, and in one transaction sets `sent`, deletes the
// draft and queues the removal of its Drafts copy. Every write names `state = 'sending'`: a run that lost its claim
// (lease expired) changes nothing. The wire message has no Bcc header and no `X-DT-Draft-Id` (stream B links draft
// copies by it) and a random Message-ID (draft ids never reach recipients).

const MESSAGE_ID = /^[^\s<>@]+@[^\s<>@]+$/;

/** The job ran before `send_at` (queued for `send_at`; clock skew between api and worker). */
export class NotDueError extends Error {
  override name = "NotDueError";
  constructor(readonly delayMs: number) {
    super("send not due yet");
  }
}
/** The server refused the login: the mailbox is paused (ADR-012) and this send fails (`smtp_auth`). */
export class SmtpAuthError extends Error {
  override name = "SmtpAuthError";
}
/** A permanent refusal (5xx, or plain SMTP in production): the same message will not go through on a retry. */
export class SmtpRejectedError extends Error {
  override name = "SmtpRejectedError";
}
/** Temporary (4xx, no connection): retried with backoff. */
export class SmtpTemporaryError extends Error {
  override name = "SmtpTemporaryError";
}
/** An earlier submission may or may not have been accepted: never submitted again. Permanent. */
export class SmtpUnknownError extends Error {
  override name = "SmtpUnknownError";
}
/** The draft or one of its attachments is gone. Permanent. */
export class SendInvalidError extends Error {
  override name = "SendInvalidError";
}
/** The run lost its claim on the outbox row (lease expired, another run owns it): stop without side effects. */
export class ClaimLostError extends Error {
  override name = "ClaimLostError";
}

export interface SmtpSubmission {
  endpoint: Endpoint;
  username: string;
  password: string;
  /** EHLO name: the sender's domain, so the worker's host name does not leave. */
  ehloName: string;
  envelope: { from: string; to: string[] };
  raw: Buffer;
}
export interface SmtpResult {
  /** Recipients the server refused while accepting the message for the others. */
  rejected: number;
}
/** Injection point for tests; the default talks SMTP with nodemailer (logger off: it would log addresses). */
export type SmtpSubmit = (s: SmtpSubmission) => Promise<SmtpResult>;

/** Error classes the submission throws; `definite` = the server certainly did not take the message. */
type Classified = (SmtpAuthError | SmtpRejectedError | SmtpTemporaryError) & { definite: boolean };

const NO_CONNECTION = new Set(["ECONNECTION", "EDNS", "ETLS", "ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH"]);

/** Only the class leaves: nodemailer errors carry the server response, which can echo addresses. */
export function classifySmtpError(error: unknown): Classified {
  const e = (error ?? {}) as { code?: unknown; responseCode?: unknown };
  const status = typeof e.responseCode === "number" ? e.responseCode : 0;
  const code = typeof e.code === "string" ? e.code : "";
  // Any SMTP reply before the message was accepted, or no connection at all: the message was not taken.
  const definite = status > 0 || NO_CONNECTION.has(code) || code === "EAUTH";
  let out: SmtpAuthError | SmtpRejectedError | SmtpTemporaryError;
  if (code === "EAUTH") out = new SmtpAuthError("smtp auth failed");
  else if (status >= 500) out = new SmtpRejectedError(`smtp rejected (${status})`);
  else out = new SmtpTemporaryError(`smtp temporary (${status || code || "unknown"})`);
  return Object.assign(out, { definite });
}

export const nodemailerSubmit: SmtpSubmit = async (s) => {
  if (s.endpoint.tls === "none" && process.env.NODE_ENV === "production") throw Object.assign(new SmtpRejectedError("plain SMTP refused in production"), { definite: true });
  const transport = createTransport({
    host: s.endpoint.host,
    port: s.endpoint.port,
    name: s.ehloName,
    secure: s.endpoint.tls === "implicit",
    requireTLS: s.endpoint.tls === "starttls",
    ignoreTLS: s.endpoint.tls === "none",
    tls: { minVersion: "TLSv1.2", ...(s.endpoint.servername ? { servername: s.endpoint.servername } : {}) },
    ...(s.endpoint.servername ? { servername: s.endpoint.servername } : {}),
    auth: { user: s.username, pass: s.password },
    logger: false,
    debug: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
  try {
    const info = await transport.sendMail({ envelope: s.envelope, raw: s.raw });
    return { rejected: Array.isArray(info.rejected) ? info.rejected.length : 0 };
  } catch (error) {
    throw classifySmtpError(error);
  } finally {
    transport.close();
  }
};

export type SendOutcome = "sent" | "skipped";

/** Envelope recipients, deduplicated without regard to case. */
function recipients(d: { to_addrs: MailAddressInput[]; cc_addrs: MailAddressInput[]; bcc_addrs: MailAddressInput[] }): string[] {
  const seen = new Map<string, string>();
  for (const a of [...d.to_addrs, ...d.cc_addrs, ...d.bcc_addrs]) if (!seen.has(a.address.toLowerCase())) seen.set(a.address.toLowerCase(), a.address);
  return [...seen.values()];
}

/**
 * The Sent folder: the synced main Sent folder (never a secondary one, ADR-075), else the main Sent folder of the
 * server's listing by the same rule as discovery, else a folder named `Sent` (created).
 */
async function sentFolder(db: Kysely<Database>, client: ImapFlow, mailboxId: string): Promise<string> {
  const known = await db
    .selectFrom("folders")
    .select("path")
    .where("mailbox_id", "=", mailboxId)
    .where("special_use", "=", "sent")
    .where("special_use_secondary", "=", false)
    .where("missing_since", "is", null)
    .where("selectable", "=", true)
    .orderBy("path")
    .executeTakeFirst();
  if (known) return known.path;
  const list = await client.list();
  const found = sentFolders(list, (client.namespace?.prefix ?? "").replace(/[^A-Za-z0-9]$/, "")).main;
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

/** `\Answered` on every location of the replied message in this mailbox; only where UIDVALIDITY is known and equal. */
async function markAnswered(db: Kysely<Database>, client: ImapFlow, mailboxId: string, messageId: string): Promise<void> {
  const locations = await db
    .selectFrom("message_locations as l")
    .innerJoin("folders as f", "f.id", "l.folder_id")
    .select(["f.path", "f.uidvalidity", "l.uid"])
    .where("l.message_id", "=", messageId)
    .where("f.mailbox_id", "=", mailboxId)
    .where("f.missing_since", "is", null)
    .where("f.uidvalidity", "is not", null)
    // A move not on the server yet has no IMAP UID: that copy misses \Answered (rare; the move job runs within seconds).
    .where("l.uid", "<", String(LOCAL_UID_BASE))
    .execute();
  for (const loc of locations) {
    let lock;
    try {
      lock = await client.getMailboxLock(loc.path);
    } catch (error) {
      if (!client.usable) throw error; // the connection dropped: retried
      continue; // the folder is gone on the server: the sync will notice
    }
    try {
      if (String(client.mailbox && client.mailbox.uidValidity) !== loc.uidvalidity) continue;
      await client.messageFlagsAdd(String(loc.uid), ["\\Answered"], { uid: true });
    } finally {
      lock.release();
    }
  }
}

/** Updates the row only while this run still owns it (`sending`); otherwise the run stops. */
async function whileSending(db: Kysely<Database> | Transaction<Database>, outboxId: string, set: Record<string, unknown>): Promise<void> {
  const r = await db.updateTable("outbox").set({ ...set, updated_at: sql`now()` }).where("id", "=", outboxId).where("state", "=", "sending").executeTakeFirst();
  if (Number(r.numUpdatedRows) === 0) throw new ClaimLostError("outbox row not sending");
}

/** The final step of a sent message: row `sent`, recipients counted as contacts, draft deleted, its Drafts copy queued for removal. */
async function markSent(trx: Transaction<Database>, outboxId: string, code: string | null): Promise<void> {
  const row = await trx
    .updateTable("outbox")
    .set({ state: "sent", sent_at: sql`coalesce(sent_at, now())`, last_error_code: code, updated_at: sql`now()` })
    .where("id", "=", outboxId)
    .where("state", "in", ["scheduled", "sending"])
    .returning(["tenant_id", "user_id", "mailbox_id", "draft_id", "message_id"])
    .executeTakeFirst();
  if (!row) return;
  // The recipients are suggested from now on (TASK-039); the draft row is still there.
  await recordSendContacts(trx, row);
  const gone = await trx
    .updateTable("drafts")
    .set({ deleted_at: sql`now()`, updated_at: sql`now()` })
    .where("id", "=", row.draft_id)
    .where("deleted_at", "is", null)
    .returning(["tenant_id", "user_id", "calendar_reply"])
    .executeTakeFirst();
  // The draft is gone from Osnutki on every device (TASK-038); ids only.
  if (gone) await recordChange(trx, { tenantId: gone.tenant_id, userId: gone.user_id, entity: "draft", entityId: row.draft_id, op: "delete" });
  // An invitation answer's draft was never saved to the Drafts folder (TASK-063): nothing to remove there.
  if (gone?.calendar_reply) return;
  await enqueueMailJob(trx, { tenantId: row.tenant_id, mailboxId: row.mailbox_id, kind: "draft.remove", payload: { draftId: row.draft_id, mailboxId: row.mailbox_id }, dedupeKey: `draft:${row.draft_id}` });
}

/** The app's grant is live and holds `mail.send`, and the user is active with the account switch on (ADR-076). */
async function appMaySend(trx: Transaction<Database>, tenantId: string, userId: string, grantId: string): Promise<boolean> {
  const r = await trx
    .selectFrom("oauth_grants as g")
    .innerJoin("users as u", (j) => j.onRef("u.id", "=", "g.user_id").onRef("u.tenant_id", "=", "g.tenant_id"))
    .select(["g.scopes", "g.revoked_at", "u.status", "u.mcp_send_enabled"])
    .where("g.id", "=", grantId)
    .where("g.tenant_id", "=", tenantId)
    .where("g.user_id", "=", userId)
    .executeTakeFirst();
  return !!r && !r.revoked_at && r.scopes.includes("mail.send") && r.status === "active" && r.mcp_send_enabled;
}

export interface SendDeps {
  db: Kysely<Database>;
  submit: SmtpSubmit;
  /** DNS and address rules for manual servers (tests replace them). */
  pin?: PinOptions;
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
      .select(["id", "draft_id", "state", "message_id", "smtp_accepted_at", "submit_started_at", "created_at", "send_at", "scheduled", "mcp_grant_id", "user_id", sql<number>`extract(epoch from (send_at - now())) * 1000`.as("due_in")])
      .where("id", "=", outboxId)
      .where("tenant_id", "=", account.tenantId)
      .where("mailbox_id", "=", account.mailboxId)
      .forUpdate()
      .executeTakeFirst();
    if (!row) return null;
    if (row.state === "scheduled") {
      if (Number(row.due_in) > 0) throw new NotDueError(Math.ceil(Number(row.due_in)));
      // A connected app's send (ADR-076): the api cancels it when the right goes, this is the last check before it leaves.
      if (row.mcp_grant_id && !(await appMaySend(trx, account.tenantId, row.user_id, row.mcp_grant_id))) {
        await trx.updateTable("outbox").set({ state: "cancelled", last_error_code: "app_not_allowed", updated_at: sql`now()` }).where("id", "=", outboxId).execute();
        await recordChange(trx, { tenantId: account.tenantId, userId: row.user_id, entity: "draft", entityId: row.draft_id, op: "upsert" });
        return null;
      }
      await trx.updateTable("outbox").set({ state: "sending", updated_at: sql`now()` }).where("id", "=", outboxId).execute();
    } else if (row.state !== "sending") return null; // cancelled, sent or failed meanwhile
    return row;
  });
  if (!started) return "skipped";
  // An earlier run started a submission and never learned the outcome: the message may be out. Never twice.
  if (started.submit_started_at && !started.smtp_accepted_at) throw new SmtpUnknownError("earlier submission outcome unknown");

  const draft = await db
    .selectFrom("drafts")
    .select(["id", "tenant_id", "user_id", "reply_to_message_id", "to_addrs", "cc_addrs", "bcc_addrs", "subject", "html", "text", "attachment_ids", "forwarded_html", "forwarded_text", "calendar_reply"])
    .where("id", "=", started.draft_id)
    .where("tenant_id", "=", account.tenantId)
    .where("mailbox_id", "=", account.mailboxId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!draft) throw new SendInvalidError("draft gone");
  const mailbox = await db.selectFrom("mailboxes").select(["address", "display_name", "mail_server_id"]).where("id", "=", account.mailboxId).executeTakeFirstOrThrow();
  const domain = mailbox.address.slice(mailbox.address.lastIndexOf("@") + 1);

  // 2. A Message-ID fixed before the submission, so the Sent copy of a retry is recognised.
  let messageId = started.message_id;
  if (!messageId) {
    messageId = `${randomUUID()}@${domain}`;
    await whileSending(db, outboxId, { message_id: messageId });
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
  const content = await draftContent(db, draft);
  // A message never goes out without an attachment the user added (or a forwarded one not fetched: the api refuses).
  if (content.missing > 0) throw new SendInvalidError("attachment gone");
  const base = {
    from: { name: mailbox.display_name, address: mailbox.address },
    to: draft.to_addrs,
    cc: draft.cc_addrs,
    bcc: draft.bcc_addrs,
    subject: draft.subject,
    html: content.html,
    text: content.text,
    attachments: content.attachments,
    messageId,
    inReplyTo,
    references,
    // One Date for both copies and for every retry: when the user pressed Pošlji, or the time a scheduled send was due.
    date: new Date(started.scheduled ? started.send_at : started.created_at),
    // An invitation answer (TASK-063, ADR-081): the iMIP REPLY goes with it.
    calendar: draft.calendar_reply ? { method: "REPLY" as const, content: draft.calendar_reply } : null,
  };
  // On the wire Bcc recipients are envelope recipients only; the user's Sent copy keeps the Bcc header (as other
  // clients do), so the user still sees whom they sent a blind copy to.
  const raw = await buildMessage({ ...base, keepBcc: false });
  if (raw.length > MAX_DRAFT_BYTES) throw new DraftTooLargeError("message too large");
  const sentCopy = await buildMessage({ ...base, keepBcc: true });

  // 3. Submit at most once.
  let partial: string | null = null;
  if (!started.smtp_accepted_at) {
    const stored = await getServerProfile(db, { id: mailbox.mail_server_id, tenantId: account.tenantId });
    if (!stored) throw new SmtpTemporaryError("server profile unavailable");
    // A manual server (TASK-007b): checked again and connected by its checked address; nothing was submitted yet.
    const profile = await pinProfile(stored, deps.pin).catch((error: unknown) => {
      if (error instanceof ServerNotAllowedError) throw error.issue === "unresolvable" ? new SmtpTemporaryError("smtp server unresolvable") : new SmtpRejectedError("smtp server not allowed");
      throw error;
    });
    await whileSending(db, outboxId, { submit_started_at: sql`now()` });
    let result: SmtpResult;
    try {
      result = await deps.submit({ endpoint: profile.smtp, username: account.username, password: account.password, ehloName: domain, envelope: { from: mailbox.address, to: recipients(draft) }, raw });
    } catch (error) {
      // A definite refusal clears the marker (a retry may submit again); anything else leaves it (outcome unknown).
      if ((error as { definite?: boolean }).definite) await db.updateTable("outbox").set({ submit_started_at: null, updated_at: sql`now()` }).where("id", "=", outboxId).where("state", "=", "sending").execute();
      throw error;
    }
    if (result.rejected > 0) partial = "partial_rejected";
    // Recorded with retries: losing this write is what could make a later run believe nothing was sent.
    for (let attempt = 0; ; attempt++) {
      try {
        await whileSending(db, outboxId, { smtp_accepted_at: sql`now()`, last_error_code: partial });
        break;
      } catch (error) {
        if (error instanceof ClaimLostError || attempt === 2) throw error;
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      }
    }
  }

  // 4. Server-side bookkeeping (each step safe to repeat), then done.
  await fileSentCopy(db, client, account.mailboxId, messageId, sentCopy);
  if (draft.reply_to_message_id) await markAnswered(db, client, account.mailboxId, draft.reply_to_message_id);
  await db.transaction().execute(async (trx) => {
    const current = await trx.selectFrom("outbox").select(["state", "last_error_code"]).where("id", "=", outboxId).forUpdate().executeTakeFirstOrThrow();
    if (current.state !== "sending") throw new ClaimLostError("outbox row not sending");
    await markSent(trx, outboxId, partial ?? current.last_error_code);
  });
  return "sent";
}

/**
 * The send job ended for good (retries used up, a permanent error, an expired lease with no attempts left): the
 * outbox row must not stay `sending` (the draft would stay frozen). Accepted by SMTP → `sent` with the draft deleted
 * and its Drafts copy queued for removal (the mail went out; only bookkeeping is missing, code kept); otherwise
 * `failed` (the draft is editable and can be sent again).
 */
export async function finishFailedSend(db: Kysely<Database>, outboxId: unknown, code: string): Promise<void> {
  if (typeof outboxId !== "string") return;
  const run = async (trx: Transaction<Database>) => {
    const row = await trx.selectFrom("outbox").select(["state", "smtp_accepted_at", "tenant_id", "user_id", "draft_id"]).where("id", "=", outboxId).where("state", "in", ["scheduled", "sending"]).forUpdate().executeTakeFirst();
    if (!row) return;
    if (row.smtp_accepted_at) await markSent(trx, outboxId, code.slice(0, 100));
    else {
      await trx.updateTable("outbox").set({ state: "failed", last_error_code: code.slice(0, 100), updated_at: sql`now()` }).where("id", "=", outboxId).execute();
      // The draft is back in Osnutki and Načrtovano shows the failure on every device (TASK-065); ids only.
      await recordChange(trx, { tenantId: row.tenant_id, userId: row.user_id, entity: "draft", entityId: row.draft_id, op: "upsert" });
    }
  };
  if (db.isTransaction) await run(db as Transaction<Database>);
  else await db.transaction().execute(run);
}

/**
 * Scheduled sends (TASK-065, ADR-083) that are due while their mailbox is paused for a refused password (ADR-012): the
 * sync runner holds no lease on such a mailbox, so its jobs would wait for a sign-in and the message would leave hours
 * or days late. They fail now (`mailbox_paused`, the draft back in Osnutki, the failure in Načrtovano). An undo-window
 * send keeps waiting, as before. Returns how many failed.
 */
export async function failPausedScheduledSends(db: Kysely<Database>, max = 50): Promise<string[]> {
  const due = await db
    .selectFrom("outbox as o")
    .innerJoin("mailboxes as m", "m.id", "o.mailbox_id")
    .select(["o.id", "o.mailbox_id"])
    .where("o.scheduled", "=", true)
    .where("o.state", "=", "scheduled")
    .where("o.send_at", "<=", sql<Date>`now()`)
    .where("m.status", "=", "auth_failed")
    .orderBy("o.send_at")
    .limit(max)
    .execute();
  const failed: string[] = [];
  for (const row of due) {
    await db.transaction().execute(async (trx) => {
      // The same row lock as a cancel or a worker start; a row no longer `scheduled` is left alone.
      const locked = await trx.selectFrom("outbox").select("id").where("id", "=", row.id).where("state", "=", "scheduled").forUpdate().executeTakeFirst();
      if (!locked) return;
      await finishFailedSend(trx, row.id, "mailbox_paused");
      await trx.updateTable("mail_jobs").set({ state: "done", last_error_code: "mailbox_paused", updated_at: sql`now()` }).where("mailbox_id", "=", row.mailbox_id).where("dedupe_key", "=", `outbox:${row.id}`).where("state", "=", "queued").execute();
      failed.push(row.id);
    });
  }
  return failed;
}
