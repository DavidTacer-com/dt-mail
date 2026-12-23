import { Inject, Injectable } from "@nestjs/common";
import { rewriteMailImages } from "@dt-mail/core";
import { enqueueMailJob, recordChange, sql, type Database, type Draft, type Kysely, type MailAddressInput, type Transaction } from "@dt-mail/db";
import { sanitizeMailHtml, signatureBlock, signatureText, type SignatureMode } from "@dt-mail/mail-html";
import type { Principal } from "../auth/principal.js";
import { CapabilityUrls } from "../capability/capability-urls.js";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { MAX_ATTACHMENTS, type AddrDto, type DraftDto, type DraftInputDto, type DraftUpdateDto } from "./drafts.dto.js";
import { forwardedContent, forwardSubject, referencedCids, timeZoneOr } from "./forward.js";
import { safeMime } from "../media/attachments.controller.js";
import { MAX_UPLOADS_TOTAL_BYTES, cleanFilename } from "./uploads.controller.js";

// Composer drafts (TASK-018). Postgres holds the working copy and answers at once; the IMAP Drafts folder gets the
// latest version through a `draft.append` job queued in the same transaction (ADR-002: IMAP is the source of truth,
// the worker writes it back). DELETE marks the row and queues `draft.remove`. Jobs share the dedupe key `draft:<id>`:
// a queued append is replaced by a newer write, a queued append by a remove.

export const DRAFT_APPEND = "draft.append";
export const DRAFT_REMOVE = "draft.remove";
/** TASK-018d: fills a forward draft's pending attachment copies from IMAP (run on the original's mailbox). */
export const FORWARD_FETCH = "forward.fetch";
export const forwardJobKey = (draftId: string) => `forward:${draftId}`;
/**
 * A forward draft's own part: an empty line to write on, then the signature (already cleaned when it was stored); an
 * HTML signature in its marked block, as the composer inserts it (ADR-070).
 */
export const forwardBody = (signatureHtml: string | null, mode: SignatureMode = "simple") => `<p></p>${signatureHtml ? signatureBlock(signatureHtml, mode) : ""}`;
export const draftJobKey = (id: string) => `draft:${id}`;

const NOT_FOUND = () => new ApiException("not_found", "Draft not found");
const invalid = (field: string, issue: string) => new ApiException("validation_failed", "Request validation failed", [{ field, issue }]);

/** Control and line/paragraph separator characters become spaces: these values end up in MIME headers. */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is replaced
export const headerSafe = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();

const addrs = (list: AddrDto[]): MailAddressInput[] =>
  list.map((a) => {
    const name = a.name ? headerSafe(a.name) : "";
    return { name: name || null, address: a.address.trim() };
  });

/** Draft HTML: at most this many tags (sanitize-html is quadratic on deep unclosed nesting) and stored characters. */
export const MAX_HTML_TAGS = 30_000;
export const MAX_HTML_STORED = 2_000_000;
/** All attachments of one draft together (encoded, the message grows by about a third). */
export const MAX_ATTACHMENTS_BYTES = 25 * 1024 * 1024;
/** Autosave debounce: an append waits this long, and later saves merge into it (one IMAP upload per pause). */
export const APPEND_DELAY_MS = 10_000;
/** Live (not deleted) drafts per user. */
export const MAX_DRAFTS = 500;

function cleanHtml(html: string): string {
  if (!html) return "";
  let tags = 0;
  for (let i = html.indexOf("<"); i !== -1; i = html.indexOf("<", i + 1)) if (++tags > MAX_HTML_TAGS) throw invalid("html", "too_complex");
  // The user's own content: remote images stay (the recipient's client decides), the rest is cleaned (ADR-025).
  const clean = sanitizeMailHtml(html, { remoteImages: "keep" }).html;
  // Escaping can make the output several times longer than the input (`&` → `&amp;`).
  if (clean.length > MAX_HTML_STORED) throw invalid("html", "max_length");
  return clean;
}


/** A draft with a scheduled or running send is frozen (TASK-019): cancel the send to edit it. Call with the draft locked. */
async function assertNotSending(trx: Transaction<Database>, draftId: string): Promise<void> {
  const active = await trx.selectFrom("outbox").select("id").where("draft_id", "=", draftId).where("state", "in", ["scheduled", "sending"]).executeTakeFirst();
  if (active) throw new ApiException("conflict", "Draft is being sent", [{ field: "id", issue: "sending" }]);
}

@Injectable()
export class DraftsService {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(CapabilityUrls) private readonly caps: CapabilityUrls,
  ) {}

  /**
   * Mailbox, referenced messages and uploads must all be the caller's. `storedBytes`: the attachments the draft holds
   * now (an update); a forward may hold more than the cap (TASK-018d), and such a draft may keep or shrink them, never
   * grow them. The send refuses it until it fits.
   */
  private async checkRefs(db: Kysely<Database>, p: Principal, input: DraftInputDto, storedBytes = 0): Promise<string[]> {
    const mailbox = await db.selectFrom("mailboxes").select("id").where("id", "=", input.mailboxId).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("status", "<>", "removing").executeTakeFirst();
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
      // FOR KEY SHARE until the draft is written: the orphan cleanup (TASK-044, ADR-066) skips a row a save holds, and a
      // save waiting on a row the cleanup holds finds it deleted (`unknown`), so a draft never lists a deleted upload.
      const found = await db
        .selectFrom("uploads")
        .select(["id", "size"])
        .where("id", "in", ids)
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .forKeyShare()
        .execute();
      if (found.length !== ids.length) throw invalid("attachmentIds", "unknown");
      // The whole message must stay APPENDable and sendable (servers commonly cap at 25–50 MB).
      const total = found.reduce((sum, u) => sum + u.size, 0);
      if (total > MAX_ATTACHMENTS_BYTES && total > storedBytes) throw invalid("attachmentIds", "too_large");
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
      subject: headerSafe(input.subject),
      html: cleanHtml(input.html),
      text: input.text,
      attachment_ids: attachmentIds,
    };
  }

  private async queueAppend(trx: Transaction<Database>, p: Principal, row: { id: string; mailbox_id: string; version: number }): Promise<void> {
    await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId: row.mailbox_id, kind: DRAFT_APPEND, payload: { draftId: row.id, version: row.version }, dedupeKey: draftJobKey(row.id), runAfter: new Date(Date.now() + APPEND_DELAY_MS) });
  }

  /** A draft changed: the user's other devices refresh Osnutki and its count (TASK-038). The record has ids only, never content. */
  private async recordDraft(trx: Transaction<Database>, p: Principal, id: string, op: "upsert" | "delete"): Promise<void> {
    await recordChange(trx, { tenantId: p.tenantId, userId: p.userId, entity: "draft", entityId: id, op });
  }

  async get(p: Principal, id: string): Promise<DraftDto> {
    // An invitation answer's hidden draft (TASK-063) is not a draft to open or edit.
    const row = await this.db.selectFrom("drafts").selectAll().where("id", "=", id).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("deleted_at", "is", null).where("calendar_reply", "is", null).executeTakeFirst();
    if (!row) throw NOT_FOUND();
    return this.toDto(p, row);
  }

  /** `opts.mcpGrantId`: the connected app that created it (TASK-042-3); only that app may later change or discard it. */
  async create(p: Principal, input: DraftInputDto, opts: { mcpGrantId?: string } = {}): Promise<DraftDto> {
    const row = await this.db.transaction().execute(async (trx) => {
      const ids = await this.checkRefs(trx, p, input);
      await sql`select pg_advisory_xact_lock(hashtextextended(${`drafts:${p.userId}`}, 0))`.execute(trx);
      const live = await trx.selectFrom("drafts").select(sql<string>`count(*)`.as("n")).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("deleted_at", "is", null).executeTakeFirstOrThrow();
      if (Number(live.n) >= MAX_DRAFTS) throw invalid("drafts", "quota");
      const created = await trx
        .insertInto("drafts")
        .values({ tenant_id: p.tenantId, user_id: p.userId, ...this.fields(input, ids), ...(opts.mcpGrantId ? { mcp_grant_id: opts.mcpGrantId } : {}) })
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.queueAppend(trx, p, created);
      await this.recordDraft(trx, p, created.id, "upsert");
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
        .where("calendar_reply", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!current) throw NOT_FOUND();
      await assertNotSending(trx, id);
      if (current.version !== input.version) throw new ApiException("conflict", "Draft was changed elsewhere", [{ field: "version", issue: "stale" }]);
      const stored = await trx.selectFrom("drafts as d").innerJoin("uploads as u", (j) => j.on(sql<boolean>`u.id = any(d.attachment_ids)`)).select(sql<string>`coalesce(sum(u.size), 0)`.as("n")).where("d.id", "=", id).executeTakeFirstOrThrow();
      let ids = await this.checkRefs(trx, p, input, Number(stored.n));
      // The forwarded part removed (TASK-078): its inline images go with it, since nothing refers to them any more.
      if (input.dropForwarded && ids.length) {
        const inline = await trx.selectFrom("uploads").select("id").where("id", "in", ids).where("content_id", "is not", null).execute();
        const gone = new Set(inline.map((u) => u.id));
        ids = ids.filter((i) => !gone.has(i));
      }
      const updated = await trx
        .updateTable("drafts")
        .set({
          ...this.fields(input, ids),
          ...(input.dropForwarded ? { forwarded_html: "", forwarded_text: "" } : {}),
          version: sql<number>`version + 1`,
          updated_at: sql`now()`,
        })
        .where("id", "=", id)
        .returningAll()
        .executeTakeFirstOrThrow();
      // Moved to another mailbox: the copy in the old one's Drafts folder goes.
      if (current.mailbox_id !== updated.mailbox_id) {
        await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId: current.mailbox_id, kind: DRAFT_REMOVE, payload: { draftId: id, mailboxId: current.mailbox_id }, dedupeKey: draftJobKey(id) });
      }
      await this.queueAppend(trx, p, updated);
      await this.recordDraft(trx, p, updated.id, "upsert");
      return updated;
    });
    return this.toDto(p, row);
  }

  /**
   * Forward (TASK-018d, ADR-054): a new draft in the original's mailbox with `Fwd:` subject, empty To, the forwarded
   * part (header block + original) and copies of the original's attachments (files, and inline images its HTML refers
   * to). The copies start `pending`; `forward.fetch` on the original's mailbox fills them from IMAP (attachment content
   * is never cached, ADR-011). The original must be the caller's (else 404); a body not downloaded yet is 409
   * `body_pending` (and requested now).
   */
  async forward(p: Principal, messageId: string, timeZone: string | undefined): Promise<DraftDto> {
    const msg = await this.db
      .selectFrom("messages as m")
      .innerJoin("mailboxes as mb", "mb.id", "m.mailbox_id")
      .innerJoin("users as u", "u.id", "mb.user_id")
      .leftJoin("message_bodies as b", "b.message_id", "m.id")
      .select(["m.id", "m.mailbox_id", "m.subject", "m.from_addrs", "m.to_addrs", "m.cc_addrs", "m.sent_at", "m.received_at", "m.body_state", "b.html_body", "b.text_body", "u.locale", "mb.signature_html", "mb.signature_on_reply", "mb.signature_mode"])
      .where("m.id", "=", messageId)
      .where("m.tenant_id", "=", p.tenantId)
      .where("mb.user_id", "=", p.userId)
      .where("mb.status", "<>", "removing")
      .executeTakeFirst();
    if (!msg) throw new ApiException("not_found", "Message not found");
    if (msg.body_state === "pending") {
      await this.db.updateTable("messages").set({ body_requested_at: sql<Date>`now()` }).where("id", "=", msg.id).where("body_state", "=", "pending").where("body_requested_at", "is", null).execute();
      throw new ApiException("conflict", "Message body not downloaded yet", [{ field: "id", issue: "body_pending" }]);
    }
    const html = msg.body_state === "fetched" ? msg.html_body : null;
    const text = msg.body_state === "fetched" ? msg.text_body : null;
    const cids = referencedCids(html);
    const parts = (
      await this.db
        .selectFrom("attachments")
        .select(["id", "filename", "mime", "size", "content_id", "inline"])
        .where("message_id", "=", msg.id)
        .where("tenant_id", "=", p.tenantId)
        .orderBy(sql`string_to_array(part_id, '.')::int[]`)
        .execute()
    ).filter((a) => !a.inline || (a.content_id !== null && cids.has(a.content_id.toLowerCase())));
    if (parts.length > MAX_ATTACHMENTS) throw invalid("attachments", "too_many");
    const forwarded = forwardedContent(
      { from: msg.from_addrs, to: msg.to_addrs, cc: msg.cc_addrs, subject: msg.subject, date: new Date(msg.sent_at ?? msg.received_at), html, text },
      msg.locale,
      timeZoneOr(timeZone),
    );
    if (forwarded.html.length > MAX_HTML_STORED) throw invalid("html", "max_length");
    const signature = msg.signature_on_reply ? msg.signature_html : null;
    const row = await this.db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`drafts:${p.userId}`}, 0))`.execute(trx);
      const live = await trx.selectFrom("drafts").select(sql<string>`count(*)`.as("n")).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("deleted_at", "is", null).executeTakeFirstOrThrow();
      if (Number(live.n) >= MAX_DRAFTS) throw invalid("drafts", "quota");
      let ids: string[] = [];
      if (parts.length) {
        // Same per-user lock and quota as POST /uploads; a pending copy counts with the original's size.
        await sql`select pg_advisory_xact_lock(hashtextextended(${`uploads:${p.userId}`}, 0))`.execute(trx);
        const used = await trx.selectFrom("uploads").select(sql<string>`coalesce(sum(size), 0)`.as("total")).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).executeTakeFirstOrThrow();
        const adding = parts.reduce((n, a) => n + Number(a.size), 0);
        if (Number(used.total) + adding > MAX_UPLOADS_TOTAL_BYTES) throw invalid("attachments", "quota");
        const copies = await trx
          .insertInto("uploads")
          .values(
            parts.map((a) => ({
              tenant_id: p.tenantId,
              user_id: p.userId,
              filename: cleanFilename(a.filename ?? ""),
              mime: safeMime(a.mime),
              size: Number(a.size),
              content: null,
              state: "pending" as const,
              source_attachment_id: a.id,
              content_id: a.inline ? a.content_id : null,
            })),
          )
          .returning("id")
          .execute();
        ids = copies.map((c) => c.id);
      }
      const created = await trx
        .insertInto("drafts")
        .values({
          tenant_id: p.tenantId,
          user_id: p.userId,
          mailbox_id: msg.mailbox_id,
          forward_of_message_id: msg.id,
          subject: headerSafe(forwardSubject(msg.subject)).slice(0, 998),
          // Room to write above the forwarded part, then the mailbox's signature when it goes on forwards (TASK-041), in
          // both parts: a forward sent without an edit is sent as stored.
          html: forwardBody(signature, msg.signature_mode),
          text: signature ? signatureText(signature) : "",
          forwarded_html: forwarded.html,
          forwarded_text: forwarded.text.slice(0, 1_000_000),
          attachment_ids: ids,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.queueAppend(trx, p, created);
      if (ids.length) await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId: msg.mailbox_id, kind: FORWARD_FETCH, payload: { draftId: created.id }, dedupeKey: forwardJobKey(created.id) });
      await this.recordDraft(trx, p, created.id, "upsert"); // last: the change lock comes after the rows (ADR-053)
      return created;
    });
    return this.toDto(p, row);
  }

  async remove(p: Principal, id: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const own = await trx.selectFrom("drafts").select("id").where("id", "=", id).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("deleted_at", "is", null).where("calendar_reply", "is", null).forUpdate().executeTakeFirst();
      if (!own) throw NOT_FOUND();
      await assertNotSending(trx, id);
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
      await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId: row.mailbox_id, kind: DRAFT_REMOVE, payload: { draftId: id, mailboxId: row.mailbox_id }, dedupeKey: draftJobKey(id) });
      await this.recordDraft(trx, p, id, "delete");
    });
  }

  async toDto(p: Principal, row: Draft): Promise<DraftDto> {
    const ids = row.attachment_ids as string[];
    const uploads = ids.length
      ? await this.db
          .selectFrom("uploads")
          .select(["id", "filename", "mime", "size", "state", "error_code", "content_id", "source_attachment_id"])
          .where("id", "in", ids)
          .where("tenant_id", "=", p.tenantId)
          .where("user_id", "=", p.userId)
          .execute()
      : [];
    const byId = new Map(uploads.map((u) => [u.id, u]));
    // Inline images of the forwarded HTML show from the original's part while it exists (the copy has no URL).
    const byCid = new Map<string, string>();
    for (const u of uploads) if (u.content_id && u.source_attachment_id && !byCid.has(u.content_id.toLowerCase())) byCid.set(u.content_id.toLowerCase(), u.source_attachment_id);
    const forwardedHtml = row.forwarded_html
      ? rewriteMailImages(row.forwarded_html, {
          cid: (cid) => {
            const source = byCid.get(cid.toLowerCase());
            if (!source) return null;
            try {
              return this.caps.signAttachmentUrl(p, source, "inline");
            } catch {
              return null; // vault key not loaded: the image stays blocked
            }
          },
        })
      : "";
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
        return u ? [{ id: u.id, filename: u.filename, mime: u.mime, size: u.size, state: u.state, errorCode: u.error_code, inline: u.content_id !== null }] : [];
      }),
      forwardedHtml,
      forwardedText: row.forwarded_text,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }
}
