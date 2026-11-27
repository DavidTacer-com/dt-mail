import type { MessageStructureObject } from "imapflow";
import { cleanText } from "../envelopes/parse.js";

/** A text part to fetch and decode: `header` + `body` are BODY[] section keys. */
export interface TextPart {
  type: "text/plain" | "text/html";
  header: string;
  body: string;
  /** Encoded size on the server. */
  size: number;
}

export interface AttachmentMeta {
  partId: string;
  filename: string | null;
  mime: string;
  size: number;
  contentId: string | null;
  inline: boolean;
}

export interface BodyPlan {
  /** Parts for the text body, in document order (alternative: the plain one). */
  plain: TextPart[];
  /**
   * Parts for the HTML view, in document order (alternative: the HTML one, else the plain one). Plain parts in this
   * list are shown as pre-formatted text, so a list footer next to an HTML body is not lost (review round 1).
   */
  display: TextPart[];
  attachments: AttachmentMeta[];
}

const SIGNATURES = new Set(["application/pkcs7-signature", "application/x-pkcs7-signature", "application/pgp-signature"]);

interface Walked extends BodyPlan {
  /** Attachments a user would recognise as files even in an unchosen alternative. */
  files: AttachmentMeta[];
}

/**
 * Decides which parts of a message to download for its body, and lists the others as attachment metadata, from the
 * BODYSTRUCTURE alone. Attachments are never downloaded (ADR-011). Rules:
 * - multipart/alternative: the first text/plain for the text body; the last (richest) text/html, else that plain
 *   part, for the HTML view; unchosen alternatives (AMP, watch-html) are neither body nor attachment, except parts
 *   with a file name, `attachment` disposition or a calendar;
 * - other multiparts (mixed, related, signed, report): every inline text part in order;
 * - a text part is body only without disposition or with `inline` (mailparser treats any other disposition as an
 *   attachment) and without a file name unless inline;
 * - other leaves (non-text, calendar, csv, embedded messages) are attachments; images with a Content-ID are inline
 *   attachments; S/MIME and OpenPGP signatures are neither.
 */
export function planBody(root: MessageStructureObject): BodyPlan {
  // A message that is not multipart has one body part, number 1; its MIME header is the message header.
  const single = !root.childNodes?.length && !root.type.toLowerCase().startsWith("multipart/");
  const { plain, display, attachments } = walk(root, single);
  return { plain, display, attachments };
}

function walk(node: MessageStructureObject, single: boolean): Walked {
  const type = node.type.toLowerCase();
  const out: Walked = { plain: [], display: [], attachments: [], files: [] };
  if (type.startsWith("multipart/")) {
    const subs = (node.childNodes ?? []).map((child) => walk(child, false));
    if (type === "multipart/alternative") {
      const plainSub = subs.find((s) => s.plain.length);
      const htmlSub = [...subs].reverse().find((s) => s.display.some((p) => p.type === "text/html")) ?? plainSub;
      out.plain = plainSub?.plain ?? [];
      out.display = htmlSub?.display ?? [];
      for (const s of subs) {
        const chosen = s === plainSub || s === htmlSub;
        out.attachments.push(...(chosen ? s.attachments : s.files));
        out.files.push(...s.files);
      }
    } else {
      for (const s of subs) {
        out.plain.push(...s.plain);
        out.display.push(...s.display);
        out.attachments.push(...s.attachments);
        out.files.push(...s.files);
      }
    }
    return out;
  }
  if (SIGNATURES.has(type)) return out;

  const partId = single ? "1" : (node.part ?? "1");
  const disposition = node.disposition?.toLowerCase();
  const filename = node.dispositionParameters?.filename ?? node.parameters?.name ?? null;
  const isText = type === "text/plain" || type === "text/html";
  const bodyDisposition = disposition === undefined || disposition === "inline";
  if (isText && bodyDisposition && !(filename && disposition !== "inline")) {
    const part: TextPart = { type: type as TextPart["type"], header: single ? "HEADER" : `${partId}.MIME`, body: partId, size: node.size ?? 0 };
    if (type === "text/plain") out.plain.push(part);
    out.display.push(part);
    return out;
  }
  const contentId = node.id ? cleanText(node.id.replace(/^<|>$/g, "")) : null;
  const meta: AttachmentMeta = {
    partId,
    filename: filename ? cleanText(filename).slice(0, 1000) : null,
    mime: type.length >= 3 && type.length <= 255 ? type : "application/octet-stream",
    size: Math.max(node.size ?? 0, 0),
    contentId: contentId && contentId.length <= 998 ? contentId : null,
    inline: Boolean(contentId) && disposition !== "attachment" && type.startsWith("image/"),
  };
  out.attachments.push(meta);
  if (filename || disposition === "attachment" || type === "text/calendar" || type === "message/rfc822") out.files.push(meta);
  return out;
}
