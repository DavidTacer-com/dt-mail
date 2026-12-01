import { Inject, Injectable } from "@nestjs/common";
import { recordChange, sql, type Database, type Kysely } from "@dt-mail/db";
import { sanitizeSignatureHtml, signatureBytes, SIGNATURE_MAX_BYTES } from "@dt-mail/mail-html";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import type { SignatureDto } from "./account.dto.js";

/** What a caller may change; options left out stay as they are. */
export interface SignatureInput {
  html: string | null;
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
 */
@Injectable()
export class SignaturesService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  async get(p: Principal, mailboxId: string): Promise<SignatureDto> {
    const row = await this.db
      .selectFrom("mailboxes")
      .select(["signature_html", "signature_on_new", "signature_on_reply"])
      .where("id", "=", mailboxId)
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("status", "<>", "removing")
      .executeTakeFirst();
    if (!row) throw NOT_FOUND();
    return { html: row.signature_html, onNew: row.signature_on_new, onReply: row.signature_on_reply };
  }

  async set(p: Principal, mailboxId: string, input: SignatureInput): Promise<SignatureDto> {
    const html = input.html === null ? "" : sanitizeSignatureHtml(input.html);
    if (signatureBytes(html) > SIGNATURE_MAX_BYTES)
      throw new ApiException("validation_failed", "Signature too large", [{ field: "html", issue: "too_large" }]);
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable("mailboxes")
        .set({
          signature_html: html || null,
          ...(input.onNew !== undefined ? { signature_on_new: input.onNew } : {}),
          ...(input.onReply !== undefined ? { signature_on_reply: input.onReply } : {}),
          updated_at: sql`now()`,
        })
        .where("id", "=", mailboxId)
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .where("status", "<>", "removing")
        .returning(["signature_html", "signature_on_new", "signature_on_reply"])
        .executeTakeFirst();
      if (!row) throw NOT_FOUND();
      await trx.insertInto("audit_log").values({ tenant_id: p.tenantId, user_id: p.userId, action: "mailbox.signature_updated", target: `mailbox:${mailboxId}` }).execute();
      await recordChange(trx, { tenantId: p.tenantId, userId: p.userId, entity: "mailbox", entityId: mailboxId, op: "upsert" });
      return { html: row.signature_html, onNew: row.signature_on_new, onReply: row.signature_on_reply };
    });
  }
}
