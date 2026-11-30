import type { Readable } from "node:stream";
import type { ImapFlow } from "imapflow";
import { enqueueMailJob, LOCAL_UID_BASE, sql, type Database, type Kysely } from "@dt-mail/db";
import type { MailboxAccount } from "../mailbox/account.js";

// `forward.fetch` (TASK-018d, ADR-054): the api made a forward draft whose attachments are `pending` copies of the
// original's parts (attachment content is never cached, ADR-011). This job runs on the original's mailbox, downloads
// each part over IMAP (read-only EXAMINE, UIDVALIDITY checked) and stores the bytes in the copy (`ready`), or marks it
// `failed` with a code (`too_large`, `unavailable`). Then the draft's Drafts copy is written again with them. A
// connection or command error is retried by the runner; parts already in stay in. Logs carry ids and codes only.

export const FORWARD_FETCH = "forward.fetch";
/** The api's per-file cap for uploads (bytes after the transfer encoding is removed). */
export const MAX_PART_BYTES = 25 * 1024 * 1024;
/** A part whose encoded size on the server is above this cannot decode to ≤ 25 MB (base64: 4 bytes per 3, + line ends). */
const MAX_ENCODED_BYTES = Math.ceil((MAX_PART_BYTES * 4) / 3 + (MAX_PART_BYTES * 4) / 3 / 76 * 2) + 1024;

export type ForwardOutcome = "fetched" | "skipped";

class TooLarge extends Error {}

/** Reads a stream up to `limit` bytes; more → TooLarge (the stream is destroyed). */
async function readCapped(stream: Readable, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += b.length;
    if (total > limit) {
      stream.destroy();
      throw new TooLarge();
    }
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

async function fail(db: Kysely<Database>, ids: string[], code: string): Promise<void> {
  if (!ids.length) return;
  await db.updateTable("uploads").set({ state: "failed", error_code: code }).where("id", "in", ids).where("state", "=", "pending").execute();
}

/** Queues the draft's Drafts copy again (merged with a queued one), now with the fetched parts. */
async function reappend(db: Kysely<Database>, tenantId: string, draftId: string): Promise<void> {
  const d = await db.selectFrom("drafts").select(["mailbox_id", "version"]).where("id", "=", draftId).where("tenant_id", "=", tenantId).where("deleted_at", "is", null).executeTakeFirst();
  if (!d) return;
  await enqueueMailJob(db, { tenantId, mailboxId: d.mailbox_id, kind: "draft.append", payload: { draftId, version: d.version }, dedupeKey: `draft:${draftId}` });
}

/** The draft's pending copies with where to fetch them from. */
async function pendingCopies(db: Kysely<Database>, tenantId: string, draftId: string) {
  return db
    .selectFrom("drafts as d")
    .innerJoin("uploads as u", (j) => j.on(sql<boolean>`u.id = any(d.attachment_ids)`).onRef("u.tenant_id", "=", "d.tenant_id").onRef("u.user_id", "=", "d.user_id"))
    .leftJoin("attachments as a", "a.id", "u.source_attachment_id")
    .leftJoin("messages as m", "m.id", "a.message_id")
    .select(["u.id", "a.part_id", "a.message_id", "a.size", "m.mailbox_id"])
    .where("d.id", "=", draftId)
    .where("d.tenant_id", "=", tenantId)
    .where("d.deleted_at", "is", null)
    .where("u.state", "=", "pending")
    .execute();
}

/**
 * Runs one `forward.fetch` for `account` (the original's mailbox) on an open connection. Idempotent: only `pending`
 * copies are looked at, and a copy is written only while it is still pending.
 */
export async function runForwardJob(db: Kysely<Database>, client: ImapFlow, account: MailboxAccount, job: { payload: Record<string, unknown> }): Promise<ForwardOutcome> {
  const draftId = typeof job.payload.draftId === "string" ? job.payload.draftId : null;
  if (!draftId) return "skipped";
  const copies = await pendingCopies(db, account.tenantId, draftId);
  if (!copies.length) return "skipped";

  // Not fetchable from here: the original is gone or lives in another mailbox now; or too large for any upload.
  await fail(db, copies.filter((c) => !c.message_id || c.mailbox_id !== account.mailboxId).map((c) => c.id), "unavailable");
  const fetchable = copies.filter((c) => c.message_id && c.mailbox_id === account.mailboxId);
  await fail(db, fetchable.filter((c) => Number(c.size) > MAX_ENCODED_BYTES).map((c) => c.id), "too_large");

  const byMessage = new Map<string, typeof fetchable>();
  for (const c of fetchable.filter((x) => Number(x.size) <= MAX_ENCODED_BYTES)) byMessage.set(c.message_id!, [...(byMessage.get(c.message_id!) ?? []), c]);

  for (const [messageId, parts] of byMessage) {
    const locations = await db
      .selectFrom("message_locations as l")
      .innerJoin("folders as f", "f.id", "l.folder_id")
      .select(["f.path", "f.uidvalidity", "l.uid"])
      .where("l.message_id", "=", messageId)
      .where("f.mailbox_id", "=", account.mailboxId)
      .where("f.missing_since", "is", null)
      .where("f.selectable", "=", true)
      .where("f.uidvalidity", "is not", null)
      // A move not on the server yet has no IMAP UID.
      .where("l.uid", "<", String(LOCAL_UID_BASE))
      .orderBy("f.path")
      .execute();
    let done = false;
    for (const loc of locations) {
      let lock;
      try {
        lock = await client.getMailboxLock(loc.path, { readOnly: true });
      } catch (error) {
        if (!client.usable) throw error; // the connection dropped: retried
        continue; // the folder is gone on the server: try the next copy
      }
      try {
        if (String(client.mailbox && client.mailbox.uidValidity) !== loc.uidvalidity) continue;
        for (const part of parts) {
          const download = await client.download(String(loc.uid), part.part_id!, { uid: true, decodeText: false }).catch((error: unknown) => {
            if (!client.usable) throw error;
            return null; // the message or part is not there (expunged meanwhile)
          });
          if (!download?.content) {
            await fail(db, [part.id], "unavailable");
            continue;
          }
          try {
            const bytes = await readCapped(download.content, MAX_PART_BYTES);
            await db.updateTable("uploads").set({ state: "ready", content: bytes, size: bytes.length, error_code: null }).where("id", "=", part.id).where("state", "=", "pending").execute();
          } catch (error) {
            if (!(error instanceof TooLarge)) throw error;
            await fail(db, [part.id], "too_large");
          }
        }
        done = true;
      } finally {
        lock.release();
      }
      if (done) break;
    }
    if (!done) await fail(db, parts.map((p) => p.id), "unavailable"); // no copy of the original on the server
  }
  await reappend(db, account.tenantId, draftId);
  return "fetched";
}

/** The job ended for good: what is still pending fails (never left "preparing" forever), the draft is re-appended. */
export async function failForwardCopies(db: Kysely<Database>, tenantId: string, draftId: unknown): Promise<void> {
  if (typeof draftId !== "string") return;
  const copies = await pendingCopies(db, tenantId, draftId);
  await fail(db, copies.map((c) => c.id), "unavailable");
  await reappend(db, tenantId, draftId);
}
