import { Inject, Injectable } from "@nestjs/common";
import type { ImapFlow } from "imapflow";
import { cleanFolderName, decodeMutf7, encodeMutf7, FOLDER_PATH_MAX, folderNameIssue, folderNameKey } from "@dt-mail/core";
import { disableFolderRules, lockMailboxFolders, markFoldersChanged, recordMailChanges, sql, type Database, type Kysely, type MailboxRef } from "@dt-mail/db";
import { getServerProfile, pinProfile, type Endpoint } from "@dt-mail/mail-servers";
import { readCredential } from "@dt-mail/vault";
import type { Principal } from "../auth/principal.js";
import { VAULT, type VaultRef } from "../auth/vault.provider.js";
import type { FolderDto } from "../account/account.dto.js";
import { folderDtos, isManageable } from "../account/folders.query.js";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { KeyedLimiter } from "../media/limiter.js";
import { OPEN_FOLDER_SESSION, refusedBy, responseCode, type OpenFolderSession } from "./folder-imap.js";
import type { CreateFolderDto, DeletedFolderDto } from "./folders.dto.js";

// Folder management (TASK-067, ADR-084): create, rename and delete a user folder of one of the caller's mailboxes. The
// server is changed first, over the api's own short IMAP session (the user sees the server's answer: a name taken, a
// refusal); then the `folders` rows, under the mailbox's folders lock, with `folders_changed_at` stamped so a folder
// discovery that listed before the change does not undo it. Role folders (Inbox, Sent — other clients' Sent too —,
// Drafts, Trash, Junk, Archive) and INBOX are never renamed or deleted. A folder is deleted only when it is empty, on
// the server and here, and has no subfolders: nothing a user has filed is ever deleted with it. Logs and the audit log
// hold ids, never folder names.

interface Box extends MailboxRef {
  userId: string;
  username: string;
  credentialId: string;
  imap: Endpoint;
}

interface Row {
  id: string;
  path: string;
  name: string;
  parent_path: string | null;
  delimiter: string | null;
  special_use: string | null;
  server_create: string | null;
  missing_since: Date | null;
}

const conflict = (issue: string, message: string) => new ApiException("conflict", message, [{ field: "folder", issue }]);
const invalid = (field: string, issue: string) => new ApiException("validation_failed", "Invalid folder", [{ field, issue }]);
const unavailable = () => new ApiException("unavailable", "Service unavailable");
const notFound = () => new ApiException("not_found", "Folder not found");
/** Duplicate key of a stored path: decoded (a server may list names in modified UTF-7), case folded. */
const pathKey = (path: string) => folderNameKey(decodeMutf7(path));

/**
 * Runs a CREATE or RENAME with the name as typed; a server that refuses it (no response code) while the name has
 * characters modified UTF-7 writes differently gets the modified UTF-7 form (RFC 3501 §5.1.3): servers such as Dovecot
 * 2.4 accept ENABLE UTF8=ACCEPT but still want names in modified UTF-7, and list them so (the stored path follows).
 */
async function withWireName<T>(name: string, run: (segment: string) => Promise<T>): Promise<{ segment: string; result: T }> {
  try {
    return { segment: name, result: await run(name) };
  } catch (error) {
    const encoded = encodeMutf7(name);
    if (encoded === name || !refusedBy(error) || responseCode(error) !== null) throw error;
    return { segment: encoded, result: await run(encoded) };
  }
}

@Injectable()
export class FoldersService {
  /** One folder operation per mailbox at a time in this process (they read and change the same list). */
  private readonly limiter = new KeyedLimiter(1, 5);

  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(VAULT) private readonly vault: VaultRef,
    @Inject(OPEN_FOLDER_SESSION) private readonly open: OpenFolderSession,
  ) {}

  /** A new folder at the top level of the personal namespace, or inside a user folder of the same mailbox. */
  async create(p: Principal, input: CreateFolderDto): Promise<FolderDto> {
    const box = await this.mailbox(p, input.mailboxId);
    const name = cleanFolderName(input.name);
    return this.limiter.run(box.mailboxId, async () => {
      const rows = await this.rows(box);
      const parent = input.parentId ? rows.find((r) => r.id === input.parentId && r.missing_since === null) : undefined;
      if (input.parentId && !parent) throw invalid("parentId", "unknown");
      if (parent && !isManageable(parent)) throw conflict("parent_protected", "Subfolders only go in user folders");
      const known = parent?.delimiter ?? rows.find((r) => r.special_use === "inbox")?.delimiter ?? null;
      const early = folderNameIssue(name, known, !parent);
      if (early) throw invalid("name", early);
      const made = await this.session(box, async (client) => {
        const prefix = client.namespace?.prefix ?? "";
        const delimiter = parent?.delimiter ?? client.namespace?.delimiter ?? known;
        if (parent && !delimiter) throw conflict("no_hierarchy", "The server has no subfolders");
        const issue = folderNameIssue(name, delimiter, !parent);
        if (issue) throw invalid("name", issue);
        const under = parent ? `${parent.path}${delimiter}` : prefix;
        const path = `${under}${name}`;
        if ([...path].length > FOLDER_PATH_MAX) throw invalid("name", "too_long");
        if (rows.some((r) => pathKey(r.path) === pathKey(path))) throw conflict("folder_exists", "A folder of that name exists");
        const { result: res } = await withWireName(name, (segment) => client.mailboxCreate(`${under}${segment}`));
        if (!res.created) throw conflict("folder_exists", "A folder of that name exists");
        await client.mailboxSubscribe(res.path).catch(() => undefined);
        const status = await client.status(res.path, { uidValidity: true }).catch(() => null);
        return { path: res.path, delimiter, uidvalidity: status ? (status.uidValidity?.toString() ?? null) : null };
      });
      const id = await this.db.transaction().execute(async (trx) => {
        await lockMailboxFolders(trx, box.mailboxId);
        const cut = made.delimiter ? made.path.lastIndexOf(made.delimiter) : -1;
        const values = {
          path: made.path,
          name: cut >= 0 ? made.path.slice(cut + made.delimiter!.length) : made.path,
          parent_path: cut >= 0 ? made.path.slice(0, cut) : null,
          delimiter: made.delimiter,
          subscribed: true,
          selectable: true,
          missing_since: null,
          uidvalidity: made.uidvalidity,
          updated_at: sql<Date>`now()`,
        };
        // Folder discovery may have listed it already (it ran right after the CREATE): that row is this folder.
        const seen = await trx.selectFrom("folders").select("id").where("mailbox_id", "=", box.mailboxId).where("path", "=", made.path).executeTakeFirst();
        const folderId = seen
          ? (await trx.updateTable("folders").set(values).where("id", "=", seen.id).returning("id").executeTakeFirstOrThrow()).id
          : (await trx.insertInto("folders").values({ ...values, tenant_id: box.tenantId, mailbox_id: box.mailboxId }).returning("id").executeTakeFirstOrThrow()).id;
        await markFoldersChanged(trx, box.mailboxId);
        await audit(trx, p, "folder.created", folderId);
        await recordMailChanges(trx, box, { labelUpserts: [folderId] });
        return folderId;
      });
      return this.dto(p, id);
    });
  }

  /** A new name in the same place. The folder keeps its id (and its mail, rules and subfolders, whose paths follow). */
  async rename(p: Principal, folderId: string, rawName: string): Promise<FolderDto> {
    const { box, folder } = await this.owned(p, folderId);
    const name = cleanFolderName(rawName);
    return this.limiter.run(box.mailboxId, async () => {
      const rows = await this.rows(box);
      const self = rows.find((r) => r.id === folder.id && r.missing_since === null);
      if (!self) throw notFound();
      if (!isManageable(self)) throw conflict("folder_protected", "This folder cannot be renamed");
      const issue = folderNameIssue(name, self.delimiter, self.parent_path === null);
      if (issue) throw invalid("name", issue);
      if (name === decodeMutf7(self.name)) return this.dto(p, self.id);
      if (!self.path.endsWith(self.name)) throw conflict("folder_protected", "This folder cannot be renamed");
      const under = self.path.slice(0, self.path.length - self.name.length);
      if ([...`${under}${name}`].length > FOLDER_PATH_MAX) throw invalid("name", "too_long");
      if (rows.some((r) => r.id !== self.id && pathKey(r.path) === pathKey(`${under}${name}`))) throw conflict("folder_exists", "A folder of that name exists");
      const below = self.delimiter ? rows.filter((r) => r.missing_since === null && r.path.startsWith(`${self.path}${self.delimiter}`)) : [];
      const newPath = await this.session(box, async (client) => {
        let segment: string;
        try {
          ({ segment } = await withWireName(name, (seg) => client.mailboxRename(self.path, `${under}${seg}`)));
        } catch (error) {
          const code = refusedBy(error) ? responseCode(error) : null;
          if (code === "ALREADYEXISTS") throw conflict("folder_exists", "A folder of that name exists");
          if (code === "NONEXISTENT") throw conflict("folder_gone", "The folder is not on the server any more");
          throw error;
        }
        const renamed = `${under}${segment}`;
        // Subscriptions are kept by name on many servers (Dovecot): the new names are subscribed, the old ones dropped.
        for (const r of [self, ...below]) {
          await client.mailboxUnsubscribe(r.path).catch(() => undefined);
          await client.mailboxSubscribe(`${renamed}${r.path.slice(self.path.length)}`).catch(() => undefined);
        }
        return renamed;
      });
      await this.db.transaction().execute(async (trx) => {
        await lockMailboxFolders(trx, box.mailboxId);
        const moving = [self, ...below];
        const ids = moving.map((r) => r.id);
        // A discovery that listed after the RENAME inserted the new paths as new, empty folders: they are these.
        const targets = moving.map((r) => `${newPath}${r.path.slice(self.path.length)}`);
        await trx
          .deleteFrom("folders")
          .where("mailbox_id", "=", box.mailboxId)
          .where("path", "in", targets)
          .where("id", "not in", ids)
          .where(({ not, exists, selectFrom }) => not(exists(selectFrom("message_locations as l").select("l.uid").whereRef("l.folder_id", "=", "folders.id"))))
          .execute();
        for (const r of moving) {
          const tail = r.path.slice(self.path.length);
          await trx
            .updateTable("folders")
            .set({
              path: `${newPath}${tail}`,
              ...(r.id === self.id ? { name: newPath.slice(under.length) } : { parent_path: r.parent_path === null ? null : `${newPath}${r.parent_path.slice(self.path.length)}` }),
              missing_since: null,
              updated_at: sql<Date>`now()`,
            })
            .where("id", "=", r.id)
            .execute();
        }
        await markFoldersChanged(trx, box.mailboxId);
        await audit(trx, p, "folder.renamed", self.id);
        await recordMailChanges(trx, box, { labelUpserts: ids });
      });
      return this.dto(p, self.id);
    });
  }

  /**
   * Deletes an empty user folder without subfolders. Refused (409 `conflict`, nothing changes) while it holds mail here
   * or on the server (`folder_not_empty`) or has subfolders (`folder_has_subfolders`). Rules that moved mail into it are
   * turned off.
   */
  async remove(p: Principal, folderId: string): Promise<DeletedFolderDto> {
    const { box, folder } = await this.owned(p, folderId);
    return this.limiter.run(box.mailboxId, async () => {
      const rows = await this.rows(box);
      const self = rows.find((r) => r.id === folder.id && r.missing_since === null);
      if (!self) throw notFound();
      if (!isManageable(self)) throw conflict("folder_protected", "This folder cannot be deleted");
      if (self.delimiter && rows.some((r) => r.missing_since === null && r.path.startsWith(`${self.path}${self.delimiter}`))) {
        throw conflict("folder_has_subfolders", "Delete or move its subfolders first");
      }
      if (await this.holdsMail(this.db, self.id)) throw conflict("folder_not_empty", "Move its mail to another folder first");
      await this.session(box, async (client) => {
        let status: Awaited<ReturnType<ImapFlow["status"]>> | false;
        try {
          status = await client.status(self.path, { messages: true });
        } catch (error) {
          // Not on the server any more (deleted in another client): only our row goes.
          if ((error as { code?: unknown } | null)?.code === "NotFound") return;
          throw error;
        }
        if (!status || typeof status.messages !== "number") throw unavailable();
        if (status.messages > 0) throw conflict("folder_not_empty", "Move its mail to another folder first");
        if (self.delimiter) {
          const children = await client.list();
          if (children.some((f) => f.path.startsWith(`${self.path}${self.delimiter}`))) throw conflict("folder_has_subfolders", "Delete or move its subfolders first");
        }
        await client.mailboxUnsubscribe(self.path).catch(() => undefined);
        try {
          await client.mailboxDelete(self.path);
        } catch (error) {
          if (!(refusedBy(error) && responseCode(error) === "NONEXISTENT")) throw error;
        }
      });
      return this.db.transaction().execute(async (trx) => {
        await lockMailboxFolders(trx, box.mailboxId);
        const disabledRules = await disableFolderRules(trx, [self.id]);
        // Mail moved into it meanwhile (another tab, a rule): the row is left to folder discovery, which takes its pending
        // moves back and purges it like any folder gone from the server.
        if (await this.holdsMail(trx, self.id)) {
          await trx.updateTable("folders").set({ missing_since: sql<Date>`now()`, updated_at: sql<Date>`now()` }).where("id", "=", self.id).execute();
        } else {
          await trx.deleteFrom("folders").where("id", "=", self.id).execute();
        }
        await markFoldersChanged(trx, box.mailboxId);
        await audit(trx, p, "folder.deleted", self.id);
        await recordMailChanges(trx, box, { labelDeletes: [self.id] });
        return { disabledRules };
      });
    });
  }

  private async dto(p: Principal, id: string): Promise<FolderDto> {
    const [dto] = await folderDtos(this.db, p, { folderId: id });
    if (!dto) throw notFound();
    return dto;
  }

  private async holdsMail(db: Kysely<Database>, folderId: string): Promise<boolean> {
    const loc = await db.selectFrom("message_locations").select("uid").where("folder_id", "=", folderId).limit(1).executeTakeFirst();
    if (loc) return true;
    const move = await db
      .selectFrom("pending_moves")
      .select("id")
      .where((eb) => eb.or([eb("from_folder_id", "=", folderId), eb("to_folder_id", "=", folderId)]))
      .limit(1)
      .executeTakeFirst();
    return !!move;
  }

  private rows(box: Box): Promise<Row[]> {
    return this.db
      .selectFrom("folders")
      .select(["id", "path", "name", "parent_path", "delimiter", "special_use", "server_create", "missing_since"])
      .where("tenant_id", "=", box.tenantId)
      .where("mailbox_id", "=", box.mailboxId)
      .execute();
  }

  /** The caller's folder (listed, not a refused role folder) and its mailbox; another user's is "not found". */
  private async owned(p: Principal, folderId: string): Promise<{ box: Box; folder: { id: string } }> {
    const row = await this.db
      .selectFrom("folders as f")
      .innerJoin("mailboxes as m", "m.id", "f.mailbox_id")
      .select(["f.id", "f.mailbox_id"])
      .where("f.id", "=", folderId)
      .where("f.tenant_id", "=", p.tenantId)
      .where("m.tenant_id", "=", p.tenantId)
      .where("m.user_id", "=", p.userId)
      .where("m.status", "<>", "removing")
      .where("f.missing_since", "is", null)
      .executeTakeFirst();
    if (!row) throw notFound();
    return { box: await this.mailbox(p, row.mailbox_id), folder: { id: row.id } };
  }

  /** The caller's mailbox, ready for IMAP: 404 when it is not theirs, 503 when it is paused or its server is unknown. */
  private async mailbox(p: Principal, mailboxId: string): Promise<Box> {
    const row = await this.db
      .selectFrom("mailboxes")
      .select(["id", "mail_server_id", "username", "credential_id", "status"])
      .where("id", "=", mailboxId)
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("status", "<>", "removing")
      .executeTakeFirst();
    if (!row) throw new ApiException("not_found", "Mailbox not found");
    // A password the server already refused is not tried again (fail2ban would ban the api's address).
    if (row.status !== "active" || !row.credential_id) throw unavailable();
    const stored = await getServerProfile(this.db, { id: row.mail_server_id, tenantId: p.tenantId });
    if (!stored) throw unavailable();
    const profile = await pinProfile(stored).catch(() => {
      throw unavailable();
    });
    return { tenantId: p.tenantId, mailboxId: row.id, userId: p.userId, username: row.username, credentialId: row.credential_id, imap: profile.imap };
  }

  /** Runs `fn` on a fresh IMAP session of the mailbox. A refusal of the server is 409 `refused`; no connection is 503. */
  private async session<T>(box: Box, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    let password: string;
    try {
      password = await readCredential(this.db, this.vault.get(), { id: box.credentialId, tenantId: box.tenantId, userId: box.userId });
    } catch {
      throw unavailable();
    }
    let client: ImapFlow;
    try {
      client = await this.open(box.imap, box.username, password);
    } catch {
      throw unavailable();
    }
    try {
      return await fn(client);
    } catch (error) {
      if (error instanceof ApiException) throw error;
      if (refusedBy(error) && client.usable) throw conflict("refused", "The mail server refused the change");
      throw unavailable();
    } finally {
      await client.logout().catch(() => client.close());
    }
  }
}

const audit = (trx: Kysely<Database>, p: Principal, action: string, id: string) =>
  trx.insertInto("audit_log").values({ tenant_id: p.tenantId, user_id: p.userId, action, target: `folder:${id}` }).execute();
