import type { ImapFlow } from "imapflow";
import type { Database, Kysely, MailAddressInput } from "@dt-mail/db";
import { buildMessage, draftMessageId } from "@dt-mail/mime";
import type { MailboxAccount } from "../mailbox/account.js";
import { draftContent } from "./draft-content.js";

// IMAP side of composer drafts (TASK-018-2, ADR-002). `draft.append` writes the draft's current version to the
// mailbox's Drafts folder with `\Draft` and `X-DT-Draft-Id`, then deletes every other copy carrying that header;
// `draft.remove` deletes the copies in its mailbox unless the draft lives there again. Both read the current draft
// row, not the job payload, so a merged or late job still converges on the latest state.

export const DRAFT_HEADER = "X-DT-Draft-Id";
const MESSAGE_ID = /^[^\s<>@]+@[^\s<>@]+$/;

export type DraftJobOutcome = "appended" | "removed" | "skipped";

/** A failed IMAP command whose result imapflow reports as `false` instead of rejecting. Retried. */
export class ImapRefusedError extends Error {
  override name = "ImapRefusedError";
}

/** The message is larger than the job sends (memory, typical server APPEND limits). Permanent. */
export class DraftTooLargeError extends Error {
  override name = "DraftTooLargeError";
}

/** Raw message cap for APPEND (also lower when the server announces APPENDLIMIT). */
export const MAX_DRAFT_BYTES = 30 * 1024 * 1024;

/**
 * The mailbox's Drafts folder path: synced special-use folder, else the server's `\Drafts`, else a folder named
 * `Drafts`; created only when `create` (an append), never for a remove.
 */
export async function draftsFolder(db: Kysely<Database>, client: ImapFlow, mailboxId: string, create: boolean): Promise<string | null> {
  const known = await db
    .selectFrom("folders")
    .select("path")
    .where("mailbox_id", "=", mailboxId)
    .where("special_use", "=", "drafts")
    .where("missing_since", "is", null)
    .where("selectable", "=", true)
    .orderBy("path")
    .executeTakeFirst();
  if (known) return known.path;
  return findDraftsFolder(client, create);
}

/** The server side of `draftsFolder` (unit-tested with a fake client). */
export async function findDraftsFolder(client: Pick<ImapFlow, "list" | "mailboxCreate" | "mailboxSubscribe">, create: boolean): Promise<string | null> {
  const list = await client.list();
  const special = list.find((f) => f.specialUse === "\\Drafts");
  if (special) return special.path;
  // A folder named Drafts (any level), before a flat "INBOX.Drafts" (a server whose delimiter is not "."): either is the
  // mailbox's own, so no second Drafts is created at the root (TASK-069).
  const selectable = list.filter((f) => !f.flags.has("\\Noselect"));
  const named = selectable.find((f) => f.name.toLowerCase() === "drafts") ?? selectable.find((f) => /^inbox[./]drafts$/i.test(f.name));
  if (named) return named.path;
  if (!create) return null;
  // The server may add its namespace prefix: use the path it reports.
  const made = await client.mailboxCreate("Drafts");
  await client.mailboxSubscribe(made.path).catch(() => undefined);
  return made.path;
}

/**
 * UIDs of every copy of the draft in the selected folder: SEARCH narrows (it matches substrings, case-insensitively,
 * maybe from an index), then the header of each candidate is fetched and must equal the draft id exactly, and the
 * message must carry `\Draft`. A refused command throws (never "no copies").
 */
async function copiesOf(client: ImapFlow, draftId: string): Promise<number[]> {
  const found = await client.search({ header: { [DRAFT_HEADER]: draftId }, draft: true }, { uid: true, strict: true });
  if (found === false || found === undefined || !Array.isArray(found)) throw new ImapRefusedError("search refused");
  if (found.length === 0) return [];
  const exact: number[] = [];
  for await (const m of client.fetch(found.map(String).join(","), { uid: true, flags: true, headers: [DRAFT_HEADER] }, { uid: true })) {
    const value = /^x-dt-draft-id:\s*(.*?)\s*$/im.exec(m.headers?.toString("latin1").replace(/\r?\n[ \t]+/g, " ") ?? "")?.[1];
    if (value === draftId && m.flags?.has("\\Draft")) exact.push(m.uid);
  }
  return exact;
}

/**
 * Deletes exactly these UIDs. With UIDPLUS: `UID EXPUNGE` of them. Without it a plain EXPUNGE would also remove every
 * other `\Deleted` message the user left in the folder (DEVELOPMENT-RULES §17), so the copies are only flagged
 * `\Deleted` and the user's client expunges them.
 */
async function deleteUids(client: ImapFlow, uids: number[]): Promise<void> {
  if (!uids.length) return;
  const range = uids.map(String).join(",");
  const ok = client.capabilities.has("UIDPLUS")
    ? await client.messageDelete(range, { uid: true })
    : await client.messageFlagsAdd(range, ["\\Deleted"], { uid: true });
  if (!ok) throw new ImapRefusedError("delete refused");
}

/** The draft's MIME, as the user's own copy (Bcc kept), with threading headers of the replied message. */
async function draftMime(db: Kysely<Database>, draft: DraftRow): Promise<Buffer> {
  const mailbox = await db.selectFrom("mailboxes").select(["address", "display_name"]).where("id", "=", draft.mailbox_id).executeTakeFirstOrThrow();
  let inReplyTo: string | null = null;
  let references: string[] = [];
  if (draft.reply_to_message_id) {
    const orig = await db.selectFrom("messages").select(["message_id_hdr", "references"]).where("id", "=", draft.reply_to_message_id).where("tenant_id", "=", draft.tenant_id).executeTakeFirst();
    if (orig?.message_id_hdr && MESSAGE_ID.test(orig.message_id_hdr)) {
      inReplyTo = orig.message_id_hdr;
      // RFC 5322 §3.6.4: the parent's References plus its Message-ID; malformed ids are dropped, the list capped.
      references = [...orig.references.filter((r) => MESSAGE_ID.test(r)), orig.message_id_hdr].slice(-20);
    }
  }
  // Pending forwarded attachments are left out; `forward.fetch` queues another append once they are in (TASK-018d).
  const content = await draftContent(db, draft);
  return buildMessage({
    from: { name: mailbox.display_name, address: mailbox.address },
    to: draft.to_addrs,
    cc: draft.cc_addrs,
    bcc: draft.bcc_addrs,
    subject: draft.subject,
    html: content.html,
    text: content.text,
    attachments: content.attachments,
    messageId: draftMessageId(draft.id, draft.version, mailbox.address),
    inReplyTo,
    references,
    keepBcc: true,
    headers: { [DRAFT_HEADER]: draft.id },
  });
}

interface DraftRow {
  id: string;
  tenant_id: string;
  user_id: string;
  mailbox_id: string;
  version: number;
  reply_to_message_id: string | null;
  to_addrs: MailAddressInput[];
  cc_addrs: MailAddressInput[];
  bcc_addrs: MailAddressInput[];
  subject: string;
  html: string;
  text: string;
  attachment_ids: string[];
  forwarded_html: string;
  forwarded_text: string;
  deleted_at: Date | null;
}

async function loadDraft(db: Kysely<Database>, tenantId: string, draftId: unknown): Promise<DraftRow | undefined> {
  if (typeof draftId !== "string") return undefined;
  return db
    .selectFrom("drafts")
    .select(["id", "tenant_id", "user_id", "mailbox_id", "version", "reply_to_message_id", "to_addrs", "cc_addrs", "bcc_addrs", "subject", "html", "text", "attachment_ids", "forwarded_html", "forwarded_text", "deleted_at"])
    .where("id", "=", draftId)
    .where("tenant_id", "=", tenantId)
    .executeTakeFirst();
}

/**
 * Runs one draft job on an open connection of `account` (the job's mailbox). Removes copies when the draft is gone,
 * deleted or now lives in another mailbox; otherwise writes the current version and removes older copies.
 */
export async function runDraftJob(db: Kysely<Database>, client: ImapFlow, account: MailboxAccount, job: { kind: string; payload: Record<string, unknown> }): Promise<DraftJobOutcome> {
  const draft = await loadDraft(db, account.tenantId, job.payload.draftId);
  const draftId = typeof job.payload.draftId === "string" ? job.payload.draftId : null;
  if (!draftId) return "skipped";
  const live = draft && !draft.deleted_at && draft.mailbox_id === account.mailboxId;
  const folder = await draftsFolder(db, client, account.mailboxId, live === true && job.kind === "draft.append");
  if (!live) {
    if (!folder) return "removed"; // no Drafts folder: nothing to remove
    // `draft.append` for a draft that has since moved or been deleted, or a `draft.remove`: clear this mailbox.
    const lock = await client.getMailboxLock(folder);
    try {
      await deleteUids(client, await copiesOf(client, draftId));
    } finally {
      lock.release();
    }
    return "removed";
  }
  if (job.kind !== "draft.append" || !folder) return "skipped"; // a remove for a draft that is live here again: the append wins
  const raw = await draftMime(db, draft);
  const limit = client.capabilities.get("APPENDLIMIT");
  if (raw.length > Math.min(MAX_DRAFT_BYTES, typeof limit === "number" && limit > 0 ? limit : Infinity)) throw new DraftTooLargeError("draft too large");
  const appended = await client.append(folder, raw, ["\\Draft", "\\Seen"]);
  const newUid = appended && typeof appended === "object" && typeof appended.uid === "number" ? appended.uid : null;
  const lock = await client.getMailboxLock(folder);
  try {
    const uids = await copiesOf(client, draftId);
    // Without UIDPLUS the new copy has the highest UID among them (UIDs only grow). Only *older* copies go: if the
    // same job ever ran twice at once, neither run can delete the other's newer copy.
    const keep = newUid ?? (uids.length ? Math.max(...uids) : null);
    if (keep !== null) await deleteUids(client, uids.filter((u) => u < keep));
  } finally {
    lock.release();
  }
  return "appended";
}
