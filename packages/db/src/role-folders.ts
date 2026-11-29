import { sql, type Kysely } from "kysely";
import type { MailboxRef } from "./mail-state.js";
import type { Database } from "./schema.js";

// Missing role folders (ADR-047): a mailbox with no Trash, Archive or Junk folder gets one on first use, as in Gmail and
// Outlook. The api creates the row at once (`server_create = 'pending'`) so the move is local and instant; the worker
// creates the folder on the server before its MOVE (apps/worker/src/jobs/role-folders.ts).

export type CreatableRole = "trash" | "archive" | "junk";
export const CREATABLE_ROLES: readonly CreatableRole[] = ["trash", "archive", "junk"];

/** A refused CREATE answers the next actions with a specific error for this long; then an action tries again. */
export const REFUSED_FOR_MS = 10 * 60_000;

/**
 * Names a server may use for a role, the first one ours when nothing else is known. All are names imapflow's LIST maps
 * to the role, so a folder created under one keeps its role on a server without SPECIAL-USE. Only these are ever taken
 * from other mailboxes: a folder name a user chose stays theirs.
 */
export const ROLE_FOLDER_NAMES: Readonly<Record<CreatableRole, readonly string[]>> = {
  trash: ["Trash", "Deleted Items", "Deleted Messages", "Deleted"],
  archive: ["Archive", "Archives"],
  junk: ["Junk", "Junk Email", "Junk E-mail", "Spam"],
};

/**
 * `changed`: the row was created or changed here; the caller records its label change (after its thread locks).
 * `inserted`: the row is new in this transaction (the caller may drop it again if nothing moved into it).
 */
export type RoleFolder = { kind: "folder"; folderId: string; changed: boolean; inserted: boolean } | { kind: "refused" } | { kind: "none" };

/** The `folders` advisory lock of a mailbox, the one folder discovery (`saveFolders`) takes. */
export async function lockMailboxFolders(trx: Kysely<Database>, mailboxId: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`folders:${mailboxId}`}, 0))`.execute(trx);
}

/**
 * The mailbox's folder for `role`, created locally when it has none (inside the caller's transaction). Serialised per
 * mailbox by the folders lock, so two concurrent actions — and folder discovery — never make two rows: the second one
 * finds the first's. `refused`: the server refused to create it less than `REFUSED_FOR_MS` ago. `none`: the name we
 * would use is taken by a folder that cannot be the role's (another role, not selectable, gone from the server).
 * Records no change itself: change records take the user's lock, which must come after the caller's thread locks.
 */
export async function ensureRoleFolder(trx: Kysely<Database>, mailbox: MailboxRef, role: CreatableRole, now = new Date()): Promise<RoleFolder> {
  await lockMailboxFolders(trx, mailbox.mailboxId);
  const rows = await trx
    .selectFrom("folders")
    .select(["id", "path", "special_use", "selectable", "missing_since", "server_create", "server_create_at", "delimiter"])
    .where("tenant_id", "=", mailbox.tenantId)
    .where("mailbox_id", "=", mailbox.mailboxId)
    .execute();
  const recent = (at: Date | null) => at !== null && now.getTime() - at.getTime() < REFUSED_FOR_MS;
  const pending = { server_create: "pending" as const, server_create_at: now, updated_at: sql<Date>`now()` };
  const held = rows.find((r) => r.special_use === role);
  if (held) {
    if (held.server_create !== "refused") return { kind: "folder", folderId: held.id, changed: false, inserted: false };
    if (recent(held.server_create_at)) return { kind: "refused" };
    await trx.updateTable("folders").set(pending).where("id", "=", held.id).execute();
    return { kind: "folder", folderId: held.id, changed: true, inserted: false };
  }
  const name = await conventionName(trx, mailbox, role);
  const taken = rows.find((r) => r.path === name);
  let folderId: string;
  let inserted = false;
  if (taken?.server_create === "refused") {
    // Refused earlier; folder discovery may have taken its role since (it is not on the server).
    if (recent(taken.server_create_at)) return { kind: "refused" };
    await trx
      .updateTable("folders")
      .set({ ...pending, special_use: role, special_use_source: "name", selectable: true, missing_since: null })
      .where("id", "=", taken.id)
      .execute();
    folderId = taken.id;
  } else if (taken) {
    // A folder of that name the listing gave no role (e.g. not at the top level): ours is that one.
    if (taken.special_use !== null || !taken.selectable || taken.missing_since !== null) return { kind: "none" };
    await trx.updateTable("folders").set({ special_use: role, special_use_source: "name", updated_at: sql<Date>`now()` }).where("id", "=", taken.id).execute();
    folderId = taken.id;
  } else {
    const inbox = rows.find((r) => r.special_use === "inbox");
    const row = await trx
      .insertInto("folders")
      .values({
        tenant_id: mailbox.tenantId,
        mailbox_id: mailbox.mailboxId,
        // The worker adds the server's personal namespace prefix, if any, when it creates the folder.
        path: name,
        name,
        parent_path: null,
        delimiter: inbox?.delimiter ?? null,
        special_use: role,
        special_use_source: "name",
        subscribed: true,
        selectable: true,
        ...pending,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    folderId = row.id;
    inserted = true;
  }
  return { kind: "folder", folderId, changed: true, inserted };
}

/**
 * The name for a new role folder: the server's convention when other mailboxes on the same server show one (the most
 * common known name for the role among their top-level role folders, e.g. "Deleted Items" on an Exchange-style server),
 * else our default.
 */
async function conventionName(trx: Kysely<Database>, mailbox: MailboxRef, role: CreatableRole): Promise<string> {
  const known = ROLE_FOLDER_NAMES[role];
  const rows = await trx
    .selectFrom("folders as f")
    .innerJoin("mailboxes as m", "m.id", "f.mailbox_id")
    .innerJoin("mailboxes as self", (j) => j.onRef("self.mail_server_id", "=", "m.mail_server_id").onRef("self.tenant_id", "=", "m.tenant_id"))
    .select(["f.name", sql<string>`count(*)`.as("n")])
    .where("self.id", "=", mailbox.mailboxId)
    .where("m.tenant_id", "=", mailbox.tenantId)
    .where("m.id", "!=", mailbox.mailboxId)
    .where("f.special_use", "=", role)
    .where("f.server_create", "is", null)
    .where("f.name", "in", [...known])
    .groupBy("f.name")
    .execute();
  rows.sort((a, b) => Number(b.n) - Number(a.n) || known.indexOf(a.name) - known.indexOf(b.name));
  return rows[0]?.name ?? known[0]!;
}
