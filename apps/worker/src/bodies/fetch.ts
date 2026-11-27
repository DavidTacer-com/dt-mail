import type { FetchBodyPartQuery, ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { cleanText } from "../envelopes/parse.js";
import { sanitizeMailHtml } from "./sanitize.js";
import { planBody, type AttachmentMeta, type TextPart } from "./structure.js";

/** Longest text part downloaded, in encoded bytes; longer parts are cut and the body is marked `truncated`. */
export const MAX_PART_BYTES = 1_000_000;
/** Total encoded bytes downloaded for one message's text parts. */
export const MAX_MESSAGE_BYTES = 2_000_000;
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

/** The server sent no usable BODYSTRUCTURE (NIL, or imapflow dropped one over its part budget). Permanent. */
export class NoStructureError extends Error {
  constructor() {
    super("no body structure");
    this.name = "NoStructureError";
  }
}

/**
 * Tags of received HTML passed to the sanitiser (TASK-012-2). sanitize-html is quadratic in unclosed nesting (stream A
 * measured 160 000 nested `<b>` ≈ 10 s), and the parts are up to 1 MB: a body run must not stall a mailbox on one mail.
 */
export const MAX_HTML_TAGS = 30_000;

/** The HTML cut before its `max + 1`-th tag, or null when it has at most `max` tags. */
export function capTags(html: string, max: number): string | null {
  let count = 0;
  for (let i = html.indexOf("<"); i !== -1; i = html.indexOf("<", i + 1)) {
    if (++count > max) return html.slice(0, i);
  }
  return null;
}

/** List-preview text: quoted lines, attribution lines and signatures dropped, whitespace collapsed, ≤ 200 chars. */
export function makeSnippet(text: string | null): string | null {
  if (!text) return null;
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^-- ?$/.test(line)) break; // signature separator
    if (/^-{2,}\s*(Original Message|Izvirno sporočilo|Prvotno sporočilo)\s*-{2,}\s*$/i.test(line)) break; // Outlook
    if (/^_{10,}\s*$/.test(line)) break; // Outlook reply separator
    if (/^\s*>/.test(line)) continue;
    if (/^On .{5,300} wrote:\s*$/.test(line) || /napisal\(a\):\s*$/.test(line)) continue;
    lines.push(line);
  }
  const s = lines.join(" ").replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > SNIPPET_LENGTH ? `${s.slice(0, SNIPPET_LENGTH - 1).trimEnd()}…` : s;
}

/** mailparser's HTML-to-text adds `[https://…]` after links and images; tracking URLs do not belong in the text. */
function stripUrlMarkers(text: string): string {
  return text.replace(/[ \t]*\[(?:https?|mailto|cid|data):[^\]\s]*\]/gi, "");
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** imapflow lower-cases part keys and strips the `<origin>` of partial fetches. */
function partOf(parts: Map<string, Buffer> | undefined, key: string): Buffer {
  return parts?.get(key.toLowerCase()) ?? Buffer.alloc(0);
}

/** Decodes one part (MIME header + encoded body) with mailparser: transfer encoding and charset. */
async function decodePart(header: Buffer, body: Buffer): Promise<{ text: string | null; html: string | null }> {
  // A part without its own headers comes back as a bare CRLF; the body then starts after one empty line.
  const head = header.toString("latin1").trim() === "" ? Buffer.alloc(0) : header;
  const sep = head.length === 0 ? Buffer.from("\r\n") : /\r?\n\r?\n$/.test(head.toString("latin1")) ? Buffer.alloc(0) : Buffer.from("\r\n\r\n");
  const mail = await simpleParser(Buffer.concat([head, sep, body]), { skipImageLinks: true, skipTextLinks: true, skipTextToHtml: true });
  return { text: mail.text ?? null, html: typeof mail.html === "string" ? mail.html : null };
}

/**
 * Downloads and decodes the body of one message in the currently selected folder: BODYSTRUCTURE, then only the
 * chosen text parts (≤ 1 MB each, ≤ 2 MB per message, encoded). Attachments are listed from the structure, never
 * downloaded.
 */
export async function fetchBody(client: ImapFlow, uid: number): Promise<FetchedBody> {
  const meta = await client.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true });
  if (!meta) throw new BodyGoneError();
  if (!meta.bodyStructure) throw new NoStructureError();
  const plan = planBody(meta.bodyStructure);

  // Every part needed by either view, once, within the per-message budget.
  const wanted: TextPart[] = [];
  const seen = new Set<string>();
  let budget = MAX_MESSAGE_BYTES;
  let truncated = false;
  const limits = new Map<TextPart, number>();
  for (const p of [...plan.plain, ...plan.display]) {
    if (seen.has(p.body)) continue;
    seen.add(p.body);
    if (budget <= 0) {
      truncated = true;
      continue;
    }
    const limit = Math.min(MAX_PART_BYTES, budget);
    if (p.size > limit) truncated = true;
    budget -= Math.min(p.size, limit);
    limits.set(p, limit);
    wanted.push(p);
  }

  const decoded = new Map<string, { text: string | null; html: string | null }>();
  if (wanted.length) {
    const keys: (string | FetchBodyPartQuery)[] = wanted.flatMap((p) => [p.header, { key: p.body, start: 0, maxLength: limits.get(p)! }]);
    const got = await client.fetchOne(String(uid), { uid: true, bodyParts: keys }, { uid: true });
    if (!got) throw new BodyGoneError();
    for (const p of wanted) {
      // imapflow puts BODY[HEADER] into `headers`.
      const header = p.header === "HEADER" ? (got.headers ?? Buffer.alloc(0)) : partOf(got.bodyParts, p.header);
      decoded.set(p.body, await decodePart(header, partOf(got.bodyParts, p.body)));
    }
  }
  const textOf = (p: TextPart) => decoded.get(p.body)?.text ?? "";

  const plainText = plan.plain.map(textOf).filter(Boolean).join("\n\n");
  const hasHtml = plan.display.some((p) => p.type === "text/html" && decoded.has(p.body));
  // HTML-only mail: mailparser derives a text version from the HTML; links and image URLs are stripped from it.
  const htmlAsText = stripUrlMarkers(plan.display.filter((p) => p.type === "text/html").map(textOf).filter(Boolean).join("\n\n"));
  const text = cleanText(plainText || htmlAsText) || null;

  let sanitized: { html: string; remoteImages: number } | null = null;
  if (hasHtml) {
    const html = plan.display
      .filter((p) => decoded.has(p.body))
      .map((p) =>
        p.type === "text/html"
          ? (decoded.get(p.body)?.html ?? "")
          : `<div style="white-space:pre-wrap">${escapeHtml(textOf(p))}</div>`,
      )
      .join("\n");
    const clean = cleanText(html);
    const capped = capTags(clean, MAX_HTML_TAGS);
    if (capped !== null) truncated = true;
    sanitized = sanitizeMailHtml(capped ?? clean);
  }
  return {
    text,
    html: sanitized?.html || null,
    remoteImages: sanitized?.remoteImages ?? 0,
    truncated,
    snippet: makeSnippet(text),
    attachments: plan.attachments,
  };
}
