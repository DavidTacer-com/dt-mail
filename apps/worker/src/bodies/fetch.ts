import type { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { cleanText } from "../envelopes/parse.js";
import { sanitizeMailHtml } from "./sanitize.js";
import { planBody, type AttachmentMeta, type TextPart } from "./structure.js";

/** Longest text part downloaded (encoded bytes); longer parts are cut and the body is marked `truncated`. */
export const MAX_PART_BYTES = 1_000_000;
const SNIPPET_LENGTH = 200;

export interface FetchedBody {
  text: string | null;
  html: string | null;
  remoteImages: number;
  truncated: boolean;
  snippet: string | null;
  attachments: AttachmentMeta[];
}

/** The message is no longer on the server under this UID. */
export class BodyGoneError extends Error {
  constructor() {
    super("message not found on the server");
    this.name = "BodyGoneError";
  }
}

/** List-preview text: quoted lines and signatures dropped, whitespace collapsed, at most 200 characters. */
export function makeSnippet(text: string | null): string | null {
  if (!text) return null;
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^-- ?$/.test(line)) break; // signature separator
    if (/^\s*>/.test(line)) continue;
    if (/^On .{5,200} wrote:\s*$/.test(line) || /^.{5,200} je napisal\(a\):\s*$/.test(line)) continue;
    lines.push(line);
  }
  const s = lines.join(" ").replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > SNIPPET_LENGTH ? `${s.slice(0, SNIPPET_LENGTH - 1).trimEnd()}…` : s;
}

function partOf(parts: Map<string, Buffer> | undefined, key: string): Buffer {
  if (!parts) return Buffer.alloc(0);
  const k = key.toLowerCase();
  for (const [name, value] of parts) if (name === k || name.startsWith(`${k}]<`) || name.startsWith(`${k}<`)) return value;
  return Buffer.alloc(0);
}

/** Decodes one part (MIME header + encoded body) with mailparser: transfer encoding and charset. */
async function decodePart(header: Buffer, body: Buffer): Promise<{ text: string | null; html: string | null }> {
  const mail = await simpleParser(Buffer.concat([header, body]), { skipImageLinks: true, skipTextLinks: true, skipTextToHtml: true });
  return { text: mail.text ?? null, html: typeof mail.html === "string" ? mail.html : null };
}

/**
 * Downloads and decodes the body of one message in the currently selected folder: BODYSTRUCTURE, then only the
 * chosen text parts (at most `MAX_PART_BYTES` each). Attachments are listed from the structure, never downloaded.
 */
export async function fetchBody(client: ImapFlow, uid: number): Promise<FetchedBody> {
  const meta = await client.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true });
  if (!meta || !meta.bodyStructure) throw new BodyGoneError();
  const plan = planBody(meta.bodyStructure);
  const wanted: TextPart[] = [...plan.plain, ...plan.html];
  let truncated = false;
  const decoded = new Map<TextPart, { text: string | null; html: string | null }>();
  if (wanted.length) {
    const keys = wanted.flatMap((p) => {
      if (p.size > MAX_PART_BYTES) truncated = true;
      return [p.header, { key: p.body, start: 0, maxLength: MAX_PART_BYTES }];
    });
    const got = await client.fetchOne(String(uid), { uid: true, bodyParts: keys }, { uid: true });
    if (!got) throw new BodyGoneError();
    for (const p of wanted) {
      // imapflow puts BODY[HEADER] into `headers`; a partial body part may come back keyed `1]<0>`.
      const header = p.header === "HEADER" ? (got.headers ?? Buffer.alloc(0)) : partOf(got.bodyParts, p.header);
      const body = partOf(got.bodyParts, p.body);
      // A part header block must end with an empty line before the body.
      const sep = /\r?\n\r?\n$/.test(header.toString("latin1")) ? Buffer.alloc(0) : Buffer.from("\r\n");
      decoded.set(p, await decodePart(Buffer.concat([header, sep]), body));
    }
  }

  const plainText = plan.plain.map((p) => decoded.get(p)?.text ?? "").filter(Boolean).join("\n\n");
  const htmlRaw = plan.html.map((p) => decoded.get(p)?.html ?? "").filter(Boolean).join("\n<hr>\n");
  // HTML-only mail: mailparser derives a text version from the HTML; use it for text and snippet.
  const htmlAsText = plan.html.map((p) => decoded.get(p)?.text ?? "").filter(Boolean).join("\n\n");
  const text = cleanText(plainText || htmlAsText) || null;
  const sanitized = htmlRaw ? sanitizeMailHtml(cleanText(htmlRaw)) : null;
  return {
    text,
    html: sanitized?.html || null,
    remoteImages: sanitized?.remoteImages ?? 0,
    truncated,
    snippet: makeSnippet(text),
    attachments: plan.attachments,
  };
}
