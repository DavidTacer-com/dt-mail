import { decodeMutf7, folderDisplayName } from "@dt-mail/core";
import { snoozedInboxCounts, sql, type Database, type Kysely } from "@dt-mail/db";
import type { Principal } from "../auth/principal.js";
import type { FolderDto } from "./account.dto.js";

/**
 * The caller's folders as `GET /folders` lists them (TASK-030), optionally one mailbox's or one folder: listed on the
 * server (or a role folder still being created, ADR-044), selectable, of a mailbox that is not being removed, with counts.
 * `manageable`: a user folder (no role, not INBOX) that can be renamed and deleted (TASK-067).
 */
export async function folderDtos(db: Kysely<Database>, p: Principal, filter: { mailboxId?: string; folderId?: string } = {}): Promise<FolderDto[]> {
  let q = db
    .selectFrom("folders as f")
    .innerJoin("mailboxes as m", "m.id", "f.mailbox_id")
    .leftJoin("message_locations as l", "l.folder_id", "f.id")
    .select([
      "f.id",
      "f.mailbox_id",
      "f.name",
      "f.path",
      "f.parent_path",
      "f.delimiter",
      "f.special_use",
      "f.server_create",
      sql<string>`count(l.uid)`.as("total"),
      sql<string>`count(l.uid) filter (where not l.seen)`.as("unread"),
    ])
    .where("f.tenant_id", "=", p.tenantId)
    .where("m.tenant_id", "=", p.tenantId)
    .where("m.user_id", "=", p.userId)
    .where("m.status", "<>", "removing")
    .where("f.missing_since", "is", null)
    .where("f.selectable", "=", true)
    // A role folder the server refused to create is not shown; one still being created is (ADR-044).
    .where((eb) => eb.or([eb("f.server_create", "is", null), eb("f.server_create", "=", "pending")]))
    .groupBy(["f.id", "f.mailbox_id", "f.name", "f.path", "f.parent_path", "f.delimiter", "f.special_use", "f.server_create"])
    .orderBy("f.mailbox_id")
    .orderBy("f.path");
  if (filter.mailboxId) q = q.where("f.mailbox_id", "=", filter.mailboxId);
  if (filter.folderId) q = q.where("f.id", "=", filter.folderId);
  const rows = await q.execute();
  // A snoozed conversation is not in the Inbox list, so its mail is not in the Inbox's counts either (TASK-059).
  const snoozed = await snoozedInboxCounts(db, p.tenantId, p.userId);
  return rows.map((r) => ({
    id: r.id,
    mailboxId: r.mailbox_id,
    // A server may list names in modified UTF-7 (Dovecot 2.4 with UTF8=ACCEPT): shown decoded; `path` stays as listed.
    // A flat "INBOX.Drafts" name is shown as its leaf, like a real child of INBOX (TASK-069).
    name: folderDisplayName(decodeMutf7(r.name), r.parent_path, r.delimiter),
    path: r.path,
    parentPath: r.parent_path,
    delimiter: r.delimiter,
    specialUse: r.special_use,
    manageable: isManageable(r),
    unreadCount: Math.max(0, Number(r.unread) - (snoozed.get(r.id)?.unread ?? 0)),
    totalCount: Math.max(0, Number(r.total) - (snoozed.get(r.id)?.total ?? 0)),
  }));
}

/** A user folder: no role (Inbox, Sent — also other clients' Sent —, Drafts, Trash, Junk, Archive …), not INBOX by name. */
export const isManageable = (f: { path: string; special_use: string | null; server_create: string | null }): boolean =>
  f.special_use === null && f.server_create === null && f.path.toUpperCase() !== "INBOX";
