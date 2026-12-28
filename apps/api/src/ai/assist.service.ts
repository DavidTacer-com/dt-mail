import type { Database, Kysely, MailAddress } from "@dt-mail/db";
import { messageText } from "@dt-mail/mail-html";
import type { Principal } from "../auth/principal.js";
import { notFound, scopeOf, threadOf } from "../mail/mail.queries.js";
import type { AiData } from "./prompt.js";

// Thread content for the AI reading aids (TASK-028): the caller's own messages only (a foreign or unknown thread is 404,
// as everywhere), oldest first, drafts left out, quoted history stripped (`messageText`). Each message becomes one data
// block; the sender and date head the block's text, so they are data too.

export interface ThreadMessage {
  id: string;
  from: string;
  self: boolean;
  date: Date;
  text: string;
}

const display = (a: MailAddress | undefined) => (a ? a.name?.trim() || a.address : "unknown sender");

export async function threadMessages(db: Kysely<Database>, p: Principal, threadId: string): Promise<{ messages: ThreadMessage[]; locale: "sl" | "en"; threadId: string; mailboxId: string }> {
  const scope = await scopeOf(db, p);
  const thread = await threadOf(db, p, scope, threadId);
  const [rows, user] = await Promise.all([
    db
      .selectFrom("messages as m")
      .leftJoin("message_bodies as b", "b.message_id", "m.id")
      .select(["m.id", "m.subject", "m.from_addrs", "m.sent_at", "m.received_at", "m.snippet", "b.text_body", "b.html_body"])
      .where("m.tenant_id", "=", p.tenantId)
      .where("m.mailbox_id", "=", thread.mailbox_id)
      .where("m.thread_id", "=", thread.id)
      .where("m.draft", "=", false)
      .orderBy("m.received_at")
      .orderBy("m.id")
      .execute(),
    db.selectFrom("users").select("locale").where("id", "=", p.userId).where("tenant_id", "=", p.tenantId).executeTakeFirst(),
  ]);
  const messages = rows.map((m) => {
    const from = m.from_addrs[0];
    return {
      id: m.id,
      from: display(from),
      self: from ? scope.self.has(from.address.toLowerCase()) : false,
      date: m.sent_at ?? m.received_at,
      text: messageText({ text: m.text_body, html: m.html_body, subject: m.subject }) || m.snippet || "",
    };
  });
  return { messages, locale: user?.locale === "en" ? "en" : "sl", threadId: thread.id, mailboxId: thread.mailbox_id };
}

/** The thread of one of the caller's messages (a reply draft knows only its message), or 404. */
export async function threadOfMessage(db: Kysely<Database>, p: Principal, messageId: string): Promise<string> {
  const scope = await scopeOf(db, p);
  const row = scope.mailboxIds.length
    ? await db.selectFrom("messages").select("thread_id").where("id", "=", messageId).where("tenant_id", "=", p.tenantId).where("mailbox_id", "in", scope.mailboxIds).executeTakeFirst()
    : undefined;
  if (!row?.thread_id) throw notFound("Message");
  return row.thread_id;
}

/** One data block per message, oldest first; `target` (an id) labels the message a reply answers. */
export function messageBlocks(messages: readonly ThreadMessage[], target?: string): AiData[] {
  return messages.map((m, i) => ({
    label: m.id === target ? `message ${i + 1} reply target` : `message ${i + 1}`,
    text: `From: ${m.from}${m.self ? " (the user)" : ""}\nDate: ${m.date.toISOString().slice(0, 16).replace("T", " ")} UTC\n\n${m.text || "(no text)"}`,
  }));
}

/** The messages up to and including the one to answer (default: the newest); a message not in the thread is 404. */
export function upToTarget(messages: readonly ThreadMessage[], messageId?: string): ThreadMessage[] {
  if (!messages.length) throw notFound("Message");
  if (!messageId) return [...messages];
  const at = messages.findIndex((m) => m.id === messageId);
  if (at === -1) throw notFound("Message");
  return messages.slice(0, at + 1);
}
