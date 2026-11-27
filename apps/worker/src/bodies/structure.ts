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
  plain: TextPart[];
  html: TextPart[];
  attachments: AttachmentMeta[];
}

const SIGNATURES = new Set(["application/pkcs7-signature", "application/x-pkcs7-signature", "application/pgp-signature"]);
const EMPTY = (): BodyPlan => ({ plain: [], html: [], attachments: [] });

/**
 * Decides which parts of a message to download for its body, and lists the others as attachment metadata, from the
 * BODYSTRUCTURE alone. Attachments are never downloaded (ADR-011). Rules:
 * - multipart/alternative: the first text/plain and the last (richest) text/html alternative;
 * - other multiparts (mixed, related, signed, report): every inline text part in order;
 * - a leaf with `Content-Disposition: attachment`, a file name on a non-text part, any non-text leaf, other text
 *   types (calendar, csv) and embedded messages are attachments; images with a Content-ID are inline attachments;
 * - S/MIME and OpenPGP signatures are neither.
 */
export function planBody(root: MessageStructureObject): BodyPlan {
  // A message that is not multipart has one body part, number 1; its MIME header is the message header.
  const single = !root.childNodes?.length && !root.type.toLowerCase().startsWith("multipart/");
  return walk(root, single);
}

function walk(node: MessageStructureObject, single: boolean): BodyPlan {
  const type = node.type.toLowerCase();
  const out = EMPTY();
  if (type.startsWith("multipart/")) {
    const subs = (node.childNodes ?? []).map((child) => walk(child, false));
    if (type === "multipart/alternative") {
      out.plain = subs.find((s) => s.plain.length)?.plain ?? [];
      out.html = [...subs].reverse().find((s) => s.html.length)?.html ?? [];
    } else {
      for (const s of subs) {
        out.plain.push(...s.plain);
        out.html.push(...s.html);
      }
    }
    for (const s of subs) out.attachments.push(...s.attachments);
    return out;
  }
  if (SIGNATURES.has(type)) return out;

  const partId = single ? "1" : (node.part ?? "1");
  const disposition = node.disposition?.toLowerCase();
  const filename = node.dispositionParameters?.filename ?? node.parameters?.name ?? null;
  const isText = type === "text/plain" || type === "text/html";
  if (isText && disposition !== "attachment" && !(filename && disposition !== "inline")) {
    const part: TextPart = {
      type: type as TextPart["type"],
      header: single ? "HEADER" : `${partId}.MIME`,
      body: partId,
      size: node.size ?? 0,
    };
    (type === "text/plain" ? out.plain : out.html).push(part);
    return out;
  }
  const contentId = node.id ? cleanText(node.id.replace(/^<|>$/g, "")) : null;
  out.attachments.push({
    partId,
    filename: filename ? cleanText(filename).slice(0, 1000) : null,
    mime: type.length >= 3 && type.length <= 255 ? type : "application/octet-stream",
    size: Math.max(node.size ?? 0, 0),
    contentId: contentId && contentId.length <= 998 ? contentId : null,
    inline: Boolean(contentId) && disposition !== "attachment" && type.startsWith("image/"),
  });
  return out;
}
