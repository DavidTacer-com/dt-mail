import { Inject, Injectable } from "@nestjs/common";
import { enqueueMailJob, sql, type Database, type Draft, type Kysely, type MailAddressInput, type Transaction } from "@dt-mail/db";
import { sanitizeMailHtml } from "@dt-mail/mail-html";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import type { AddrDto, DraftDto, DraftInputDto, DraftUpdateDto } from "./drafts.dto.js";

// Composer drafts (TASK-018). Postgres holds the working copy and answers at once; the IMAP Drafts folder gets the
// latest version through a `draft.append` job queued in the same transaction (ADR-002: IMAP is the source of truth,
// the worker writes it back). DELETE marks the row and queues `draft.remove`. Jobs share the dedupe key `draft:<id>`:
// a queued append is replaced by a newer write, a queued append by a remove.

export const DRAFT_APPEND = "draft.append";
export const DRAFT_REMOVE = "draft.remove";
export const draftJobKey = (id: string) => `draft:${id}`;

const NOT_FOUND = () => new ApiException("not_found", "Draft not found");
const invalid = (field: string, issue: string) => new ApiException("validation_failed", "Request validation failed", [{ field, issue }]);

const addrs = (list: AddrDto[]): MailAddressInput[] =>
  list.map((a) => ({ name: a.name?.trim() ? a.name.trim() : null, address: a.address.trim() }));


@Injectable()
export class DraftsService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  /** Mailbox, referenced messages and uploads must all be the caller's. */
  private async checkRefs(db: Kysely<Database>, p: Principal, input: DraftInputDto): Promise<string[]> {
    const mailbox = await db.selectFrom("mailboxes").select("id").where("id", "=", input.mailboxId).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).executeTakeFirst();
    if (!mailbox) throw invalid("mailboxId", "unknown");
    for (const field of ["replyToMessageId", "forwardOfMessageId"] as const) {
      const id = input[field];
      if (!id) continue;
      const own = await db
        .selectFrom("messages as m")
        .innerJoin("mailboxes as mb", "mb.id", "m.mailbox_id")
        .select("m.id")
        .where("m.id", "=", id)
        .where("m.tenant_id", "=", p.tenantId)
        .where("mb.user_id", "=", p.userId)
        .executeTakeFirst();
      if (!own) throw invalid(field, "unknown");
    }
    const ids = [...new Set(input.attachmentIds)];
    if (ids.length) {
      const found = await db.selectFrom("uploads").select("id").where("id", "in", ids).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).execute();
      if (found.length !== ids.length) throw invalid("attachmentIds", "unknown");
    }
    return ids;
  }

  private fields(input: DraftInputDto, attachmentIds: string[]) {
    return {
      mailbox_id: input.mailboxId,
      reply_to_message_id: input.replyToMessageId ?? null,
      forward_of_message_id: input.forwardOfMessageId ?? null,
      to_addrs: JSON.stringify(addrs(input.to)),
      cc_addrs: JSON.stringify(addrs(input.cc)),
      bcc_addrs: JSON.stringify(addrs(input.bcc)),
      subject: input.subject.replace(/[\r\n]+/g, " "),
      // The user's own content: remote images stay (the recipient's client decides), the rest is cleaned (ADR-025).
      html: input.html ? sanitizeMailHtml(input.html, { remoteImages: "keep" }).html : "",
      text: input.text,
      attachment_ids: attachmentIds,
    };
  }

  private async queueAppend(trx: Transaction<Database>, p: Principal, row: { id: string; mailbox_id: string; version: number }): Promise<void> {
    await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId: row.mailbox_id, kind: DRAFT_APPEND, payload: { draftId: row.id, version: row.version }, dedupeKey: draftJobKey(row.id) });
  }

  async get(p: Principal, id: string): Promise<DraftDto> {
    const row = await this.db.selectFrom("drafts").selectAll().where("id", "=", id).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("deleted_at", "is", null).executeTakeFirst();
    if (!row) throw NOT_FOUND();
    return this.toDto(p, row);
  }

  async create(p: Principal, input: DraftInputDto): Promise<DraftDto> {
    const row = await this.db.transaction().execute(async (trx) => {
      const ids = await this.checkRefs(trx, p, input);
      const created = await trx.insertInto("drafts").values({ tenant_id: p.tenantId, user_id: p.userId, ...this.fields(input, ids) }).returningAll().executeTakeFirstOrThrow();
      await this.queueAppend(trx, p, created);
      return created;
    });
    return this.toDto(p, row);
  }

  async update(p: Principal, id: string, input: DraftUpdateDto): Promise<DraftDto> {
    const row = await this.db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom("drafts")
        .select(["id", "version", "mailbox_id"])
        .where("id", "=", id)
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .where("deleted_at", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!current) throw NOT_FOUND();
      if (current.version !== input.version) throw new ApiException("conflict", "Draft was changed elsewhere", [{ field: "version", issue: "stale" }]);
      const ids = await this.checkRefs(trx, p, input);
      const updated = await trx
        .updateTable("drafts")
        .set({ ...this.fields(input, ids), version: sql<number>`version + 1`, updated_at: sql`now()` })
        .where("id", "=", id)
        .returningAll()
        .executeTakeFirstOrThrow();
      // Moved to another mailbox: the copy in the old one's Drafts folder goes.
      if (current.mailbox_id !== updated.mailbox_id) {
        await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId: current.mailbox_id, kind: DRAFT_REMOVE, payload: { draftId: id }, dedupeKey: draftJobKey(id) });
      }
      await this.queueAppend(trx, p, updated);
      return updated;
    });
    return this.toDto(p, row);
  }

  async remove(p: Principal, id: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable("drafts")
        .set({ deleted_at: sql`now()`, updated_at: sql`now()` })
        .where("id", "=", id)
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .where("deleted_at", "is", null)
        .returning(["id", "mailbox_id"])
        .executeTakeFirst();
      if (!row) throw NOT_FOUND();
      await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId: row.mailbox_id, kind: DRAFT_REMOVE, payload: { draftId: id }, dedupeKey: draftJobKey(id) });
    });
  }

  private async toDto(p: Principal, row: Draft): Promise<DraftDto> {
    const ids = row.attachment_ids as string[];
    const uploads = ids.length
      ? await this.db.selectFrom("uploads").select(["id", "filename", "mime", "size"]).where("id", "in", ids).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).execute()
      : [];
    const byId = new Map(uploads.map((u) => [u.id, u]));
    return {
      id: row.id,
      mailboxId: row.mailbox_id,
      version: row.version,
      replyToMessageId: row.reply_to_message_id,
      forwardOfMessageId: row.forward_of_message_id,
      to: row.to_addrs,
      cc: row.cc_addrs,
      bcc: row.bcc_addrs,
      subject: row.subject,
      html: row.html,
      text: row.text,
      attachmentIds: ids,
      attachments: ids.flatMap((id) => {
        const u = byId.get(id);
        return u ? [{ id: u.id, filename: u.filename, mime: u.mime, size: u.size }] : [];
      }),
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }
}
