import type { ImapFlow } from "imapflow";
import type { Database, Kysely, MailAddressInput } from "@dt-mail/db";
import { buildMessage, draftMessageId } from "@dt-mail/mime";
import type { MailboxAccount } from "../mailbox/account.js";

// IMAP side of composer drafts (TASK-018-2, ADR-002). `draft.append` writes the draft's current version to the
// mailbox's Drafts folder with `\Draft` and `X-DT-Draft-Id`, then deletes every other copy carrying that header;
// `draft.remove` deletes the copies in its mailbox unless the draft lives there again. Both read the current draft
// row, not the job payload, so a merged or late job still converges on the latest state.

export const DRAFT_HEADER = "X-DT-Draft-Id";
const MESSAGE_ID = /^[^\s<>@]+@[^\s<>@]+$/;

export type DraftJobOutcome = "appended" | "removed" | "skipped";

/** The mailbox's Drafts folder path: synced special-use folder, else the server's `\Drafts`, else `Drafts` (created). */
export async function draftsFolder(db: Kysely<Database>, client: ImapFlow, mailboxId: string): Promise<string> {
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
  const list = await client.list();
  const special = list.find((f) => f.specialUse === "\\Drafts");
  if (special) return special.path;
  const named = list.find((f) => f.path.toLowerCase() === "drafts");
  if (named) return named.path;
  await client.mailboxCreate("Drafts");
  return "Drafts";
}

/** UIDs of every copy of the draft in the selected folder. */
async function copiesOf(client: ImapFlow, draftId: string): Promise<number[]> {
  const found = await client.search({ header: { [DRAFT_HEADER]: draftId } }, { uid: true });
  return Array.isArray(found) ? found : [];
}

async function deleteUids(client: ImapFlow, uids: number[]): Promise<void> {
  if (uids.length) await client.messageDelete(uids.map(String).join(","), { uid: true });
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
  const attachments = draft.attachment_ids.length
    ? await db.selectFrom("uploads").select(["id", "filename", "mime", "content"]).where("id", "in", draft.attachment_ids).where("tenant_id", "=", draft.tenant_id).where("user_id", "=", draft.user_id).execute()
    : [];
  const byId = new Map(attachments.map((a) => [a.id, a]));
  return buildMessage({
    from: { name: mailbox.display_name, address: mailbox.address },
    to: draft.to_addrs,
    cc: draft.cc_addrs,
    bcc: draft.bcc_addrs,
    subject: draft.subject,
    html: draft.html,
    text: draft.text,
    attachments: draft.attachment_ids.flatMap((id) => {
      const a = byId.get(id);
      return a ? [{ filename: a.filename, mime: a.mime, content: a.content }] : [];
    }),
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
  deleted_at: Date | null;
}

async function loadDraft(db: Kysely<Database>, tenantId: string, draftId: unknown): Promise<DraftRow | undefined> {
  if (typeof draftId !== "string") return undefined;
  return db
    .selectFrom("drafts")
    .select(["id", "tenant_id", "user_id", "mailbox_id", "version", "reply_to_message_id", "to_addrs", "cc_addrs", "bcc_addrs", "subject", "html", "text", "attachment_ids", "deleted_at"])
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
  const folder = await draftsFolder(db, client, account.mailboxId);
  if (!live) {
    // `draft.append` for a draft that has since moved or been deleted, or a `draft.remove`: clear this mailbox.
    const lock = await client.getMailboxLock(folder);
    try {
      await deleteUids(client, await copiesOf(client, draftId));
    } finally {
      lock.release();
    }
    return "removed";
  }
  if (job.kind !== "draft.append") return "skipped"; // a remove for a draft that is live here again: the append wins
  const raw = await draftMime(db, draft);
  const appended = await client.append(folder, raw, ["\\Draft", "\\Seen"]);
  const newUid = appended && typeof appended === "object" && typeof appended.uid === "number" ? appended.uid : null;
  const lock = await client.getMailboxLock(folder);
  try {
    const uids = await copiesOf(client, draftId);
    // Without UIDPLUS the new copy has the highest UID among them (UIDs only grow).
    const keep = newUid ?? (uids.length ? Math.max(...uids) : null);
    await deleteUids(client, uids.filter((u) => u !== keep));
  } finally {
    lock.release();
  }
  return "appended";
}
