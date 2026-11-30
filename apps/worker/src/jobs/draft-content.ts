import { rewriteMailImages } from "@dt-mail/core";
import type { Database, Kysely } from "@dt-mail/db";
import type { MimeAttachment } from "@dt-mail/mime";

// What a draft's MIME carries (drafts and sends share it): the user's HTML and text, then the forwarded part of a
// forward draft (TASK-018d, ADR-054), and the attachments whose bytes are in. Remote images of the forwarded original
// were blocked when it was stored (`data-dt-src`); the message carries them as the sender wrote them (`src`).

const CID = /^[^\s<>]{1,998}$/;

export interface DraftContentRow {
  tenant_id: string;
  user_id: string;
  html: string;
  text: string;
  forwarded_html: string;
  forwarded_text: string;
  attachment_ids: string[];
}

export interface DraftContent {
  html: string;
  text: string;
  /** Ready attachments in the draft's order. */
  attachments: MimeAttachment[];
  /** Attachment ids that are gone, still pending or failed (left out). */
  missing: number;
}

export async function draftContent(db: Kysely<Database>, draft: DraftContentRow): Promise<DraftContent> {
  const rows = draft.attachment_ids.length
    ? await db
        .selectFrom("uploads")
        .select(["id", "filename", "mime", "content", "state", "content_id"])
        .where("id", "in", draft.attachment_ids)
        .where("tenant_id", "=", draft.tenant_id)
        .where("user_id", "=", draft.user_id)
        .execute()
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const attachments: MimeAttachment[] = [];
  let missing = 0;
  for (const id of draft.attachment_ids) {
    const u = byId.get(id);
    if (!u || u.state !== "ready" || !u.content) {
      missing++;
      continue;
    }
    attachments.push({ filename: u.filename, mime: u.mime, content: u.content, cid: u.content_id && CID.test(u.content_id) ? u.content_id : null });
  }
  if (!draft.forwarded_html && !draft.forwarded_text) return { html: draft.html, text: draft.text, attachments, missing };
  const forwarded = rewriteMailImages(draft.forwarded_html, { remote: (url) => url });
  return {
    html: draft.forwarded_html ? `${draft.html}${forwarded}` : draft.html,
    text: [draft.text.trimEnd(), draft.forwarded_text].filter(Boolean).join("\n\n"),
    attachments,
    missing,
  };
}
