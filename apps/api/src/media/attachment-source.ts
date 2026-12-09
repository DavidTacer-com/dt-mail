import { LOCAL_UID_BASE, type Database, type Kysely } from "@dt-mail/db";
import { getServerProfile, pinProfile, type Endpoint } from "@dt-mail/mail-servers";
import { readCredential, type Vault } from "@dt-mail/vault";
import { ApiException } from "../common/errors.js";
import { KeyedLimiter } from "./limiter.js";
import type { OpenPart, PartOptions, PartStream } from "./imap-part.js";
import { NOT_FOUND } from "./owner.js";

// Where an attachment's bytes are, for the download (TASK-030c) and the preview (TASK-053) endpoints: one lookup, so
// both scope the same way — the attachment's message is in a mailbox of that tenant and user that is not being removed.

/**
 * One limiter for every IMAP part fetch of the api, per mailbox: IMAP servers limit connections per user (Dovecot: 10
 * per user and IP by default), and the sync holds some of them.
 */
export const PART_LIMITER = Symbol("PART_LIMITER");
export const newPartLimiter = () => new KeyedLimiter(3, 50);

export interface LocatedAttachment {
  attachmentId: string;
  tenantId: string;
  userId: string;
  mailboxId: string;
  partId: string;
  filename: string | null;
  mime: string;
  size: number;
  username: string;
  credentialId: string;
  folderPath: string;
  uid: string;
  uidvalidity: string | null;
  imap: Endpoint;
}

/** The attachment of that user, ready to fetch, or 404 / 503 (paused mailbox, server profile missing or refused). */
export async function locateAttachment(db: Kysely<Database>, who: { tenantId: string; userId: string }, attachmentId: string): Promise<LocatedAttachment> {
  const row = await db
    .selectFrom("attachments as a")
    .innerJoin("messages as m", (j) => j.onRef("m.id", "=", "a.message_id").onRef("m.tenant_id", "=", "a.tenant_id"))
    .innerJoin("mailboxes as mb", (j) => j.onRef("mb.id", "=", "m.mailbox_id").on("mb.status", "<>", "removing"))
    .select(["a.message_id", "a.part_id", "a.filename", "a.mime", "a.size", "mb.id as mailbox_id", "mb.mail_server_id", "mb.username", "mb.credential_id", "mb.status"])
    .where("a.id", "=", attachmentId)
    .where("a.tenant_id", "=", who.tenantId)
    .where("mb.tenant_id", "=", who.tenantId)
    .where("mb.user_id", "=", who.userId)
    .executeTakeFirst();
  if (!row) throw NOT_FOUND();
  // A password the server already refused is not tried again on every click (fail2ban would ban the api's address).
  if (row.status !== "active" || !row.credential_id) throw new ApiException("unavailable", "Service unavailable");
  const location = await db
    .selectFrom("message_locations as l")
    .innerJoin("folders as f", "f.id", "l.folder_id")
    .select(["f.path", "f.uidvalidity", "l.uid"])
    .where("l.message_id", "=", row.message_id)
    .where("l.tenant_id", "=", who.tenantId)
    .where("f.mailbox_id", "=", row.mailbox_id)
    .where("f.missing_since", "is", null)
    .where("f.selectable", "=", true)
    // A placeholder of a move not on the server yet has no IMAP UID (TASK-013-2): another location, or 404 until moved.
    .where("l.uid", "<", String(LOCAL_UID_BASE))
    .orderBy("f.path")
    .executeTakeFirst();
  if (!location) throw NOT_FOUND();
  const stored = await getServerProfile(db, { id: row.mail_server_id, tenantId: who.tenantId });
  if (!stored) throw new ApiException("unavailable", "Service unavailable");
  // A manual server (TASK-007b): checked again and connected by its checked address (no DNS rebinding).
  const profile = await pinProfile(stored).catch(() => {
    throw new ApiException("unavailable", "Service unavailable");
  });
  return {
    attachmentId,
    tenantId: who.tenantId,
    userId: who.userId,
    mailboxId: row.mailbox_id,
    partId: row.part_id,
    filename: row.filename,
    mime: row.mime,
    size: Number(row.size),
    username: row.username,
    credentialId: row.credential_id,
    folderPath: location.path,
    uid: String(location.uid),
    uidvalidity: location.uidvalidity,
    imap: profile.imap,
  };
}

/** Opens the part over IMAP: 503 when the server cannot be reached or refuses, 404 when the part is not there any more. */
export async function openAttachment(db: Kysely<Database>, vault: { get(): Vault }, openPart: OpenPart, a: LocatedAttachment, options?: PartOptions): Promise<PartStream> {
  let part: PartStream | null;
  try {
    const password = await readCredential(db, vault.get(), { id: a.credentialId, tenantId: a.tenantId, userId: a.userId });
    part = await openPart(a.imap, a.username, password, { folderPath: a.folderPath, uid: a.uid, uidvalidity: a.uidvalidity, partId: a.partId }, options);
  } catch {
    throw new ApiException("unavailable", "Service unavailable");
  }
  if (!part) throw NOT_FOUND();
  return part;
}
