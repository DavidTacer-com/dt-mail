import { Inject, Injectable } from "@nestjs/common";
import { recordChange, sql, type Database, type Kysely } from "@dt-mail/db";
import { sanitizeHtmlSignature, sanitizeSignature, signatureBytes, signatureMaxBytes, type SignatureMode, type SignatureRemoved } from "@dt-mail/mail-html";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import type { SignatureDto, SignaturePreviewDto } from "./account.dto.js";

/** What a caller may change; the mode and options left out stay as they are. */
export interface SignatureInput {
  html: string | null;
  /** `simple` (the composer's editor rules) or `html` (pasted HTML code, ADR-070); left out = the stored mode. */
  mode?: SignatureMode | undefined;
  onNew?: boolean | undefined;
  onReply?: boolean | undefined;
}

const NOT_FOUND = () => new ApiException("not_found", "Mailbox not found");

/**
 * Signatures per mailbox (TASK-041, ADR-067). The one place that reads and writes them, so the REST endpoints and a
 * later MCP tool (TASK-042) apply the same rules: only the caller's own mailboxes that are not being removed (404
 * otherwise, never telling a foreign mailbox from a missing one); the HTML is cleaned by `sanitizeSignatureHtml` before
 * it is stored and the cleaned size is limited (400 `too_large`); blank = no signature. A change is a `mailbox` change
 * record, so every device refreshes its identities (the composer's signatures). Signature content is never logged.
 * TASK-041b (ADR-070): a signature is `simple` (the composer's schema, ≤ 10 240 bytes) or `html` (pasted HTML code with
 * tables and inline styles, ≤ 32 768 bytes); each mode is cleaned by its own rules.
 */
@Injectable()
export class SignaturesService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  async get(p: Principal, mailboxId: string): Promise<SignatureDto> {
    const row = await this.db
      .selectFrom("mailboxes")
      .select(["signature_html", "signature_on_new", "signature_on_reply", "signature_mode"])
      .where("id", "=", mailboxId)
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("status", "<>", "removing")
      .executeTakeFirst();
    if (!row) throw NOT_FOUND();
    return dto(row);
  }

  /**
   * What `set` would store for this HTML in this mode, without storing it (the settings preview, ADR-070): the cleaned
   * HTML, its size and limit, and the names of what was removed. Touches no mailbox.
   */
  preview(html: string, mode: SignatureMode): SignaturePreviewDto {
    const cleaned = mode === "html" ? sanitizeHtmlSignature(html) : { html: sanitizeSignature(html, mode), removed: null };
    return { html: cleaned.html, bytes: signatureBytes(cleaned.html), maxBytes: signatureMaxBytes(mode), removed: cleaned.removed satisfies SignatureRemoved | null };
  }

  async set(p: Principal, mailboxId: string, input: SignatureInput): Promise<SignatureDto> {
    // The mode left out is the stored one (a client that knows no modes keeps an HTML signature's rules).
    const mode = input.mode ?? (await this.get(p, mailboxId)).mode;
    const html = input.html === null ? "" : sanitizeSignature(input.html, mode);
    if (signatureBytes(html) > signatureMaxBytes(mode))
      throw new ApiException("validation_failed", "Signature too large", [{ field: "html", issue: "too_large" }]);
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable("mailboxes")
        .set({
          signature_html: html || null,
          signature_mode: mode,
          ...(input.onNew !== undefined ? { signature_on_new: input.onNew } : {}),
          ...(input.onReply !== undefined ? { signature_on_reply: input.onReply } : {}),
          updated_at: sql`now()`,
        })
        .where("id", "=", mailboxId)
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .where("status", "<>", "removing")
        .returning(["signature_html", "signature_on_new", "signature_on_reply", "signature_mode"])
        .executeTakeFirst();
      if (!row) throw NOT_FOUND();
      await trx.insertInto("audit_log").values({ tenant_id: p.tenantId, user_id: p.userId, action: "mailbox.signature_updated", target: `mailbox:${mailboxId}` }).execute();
      await recordChange(trx, { tenantId: p.tenantId, userId: p.userId, entity: "mailbox", entityId: mailboxId, op: "upsert" });
      return dto(row);
    });
  }
}

const dto = (row: { signature_html: string | null; signature_on_new: boolean; signature_on_reply: boolean; signature_mode: SignatureMode }): SignatureDto => ({
  html: row.signature_html,
  mode: row.signature_mode,
  onNew: row.signature_on_new,
  onReply: row.signature_on_reply,
});
