import sanitizeHtml from "sanitize-html";
import { sanitizeMailHtml } from "./sanitize.js";

/**
 * Signatures (TASK-041, ADR-067). A signature is the user's own HTML, but it is stored, shown in the composer (TipTap)
 * and sent in every message, so it is cleaned twice: first by the mail allow-list (`sanitizeMailHtml`, remote images
 * kept), then narrowed to what the composer's editor can hold, so the settings preview, the composer and the sent
 * message show the same thing:
 * - blocks: paragraphs, line breaks, lists (a `div` becomes a paragraph, other blocks keep their text);
 * - inline: bold, italic, underline, links (`https:` and `mailto:` only, nothing else survives as a link);
 * - images: `https:` only, with `alt`, `width` and `height` (no `data:`, `cid:` or `http:`; such an image is dropped);
 * - no `style`, `class` or other attributes: nothing that could break the layout of the message it is put in.
 */

/** Stored signatures are at most this many UTF-8 bytes after cleaning (the api answers 400 `too_large` above it). */
export const SIGNATURE_MAX_BYTES = 10_240;

const SIZE = /^\d{1,4}$/;

export function sanitizeSignatureHtml(input: string): string {
  const mail = sanitizeMailHtml(input, { remoteImages: "keep" }).html;
  const html = sanitizeHtml(mail, {
    allowedTags: ["p", "br", "strong", "b", "em", "i", "u", "a", "img", "ul", "ol", "li"],
    allowedAttributes: { a: ["href"], img: ["src", "alt", "width", "height"] },
    allowedSchemes: ["https", "mailto"],
    allowedSchemesByTag: { img: ["https"] },
    allowedSchemesAppliedToAttributes: ["href", "src"],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    transformTags: {
      div: "p",
      b: "strong",
      i: "em",
      a: (tagName, attribs) => {
        const href = (attribs.href ?? "").trim();
        return { tagName, attribs: /^(https:\/\/|mailto:)/i.test(href) ? { href } : {} };
      },
      img: (tagName, attribs) => {
        const out: Record<string, string> = {};
        const src = (attribs.src ?? "").trim();
        if (/^https:\/\//i.test(src)) out.src = src;
        if (attribs.alt) out.alt = attribs.alt.slice(0, 200);
        for (const k of ["width", "height"] as const) if (attribs[k] && SIZE.test(attribs[k]!)) out[k] = attribs[k]!;
        return { tagName, attribs: out };
      },
    },
    // An image without an https source and a link without an allowed target are not kept as such.
    exclusiveFilter: (frame) => frame.tag === "img" && !frame.attribs.src,
  });
  // A link that lost its target keeps its text only.
  const unwrapped = html.replace(/<a>([\s\S]*?)<\/a>/g, "$1");
  return isBlank(unwrapped) ? "" : unwrapped.trim();
}

/** No text and no image: an empty signature (stored as none). */
function isBlank(html: string): boolean {
  if (/<img\s/i.test(html)) return false;
  return sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} }).replace(/&nbsp;|\s/g, "") === "";
}

/** Size of a cleaned signature as stored. */
export const signatureBytes = (html: string) => new TextEncoder().encode(html).length;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? m),
  );
const attr = (tag: string, name: string) => decode(new RegExp(`\\s${name}="([^"]*)"`, "i").exec(tag)?.[1] ?? "");

/**
 * The readable text/plain version of a cleaned signature (`sanitizeSignatureHtml` output), with the composer's rules
 * (`apps/web/app/_lib/plain-text.ts`): blocks apart by an empty line, a line break as a new line, a link as its text
 * followed by ` <url>` when the text is not the address itself, an image as `[alt]` (nothing without alt).
 */
export function signatureText(html: string): string {
  const text = html
    .replace(/<a\s[^>]*>([\s\S]*?)<\/a>/gi, (whole: string, inner: string) => {
      const href = attr(whole, "href");
      const label = decode(inner.replace(/<[^>]*>/g, "")).trim();
      const bare = href.replace(/^mailto:/i, "");
      const same = (a: string) => a.replace(/\/$/, "") === label.replace(/\/$/, "");
      return !href || same(href) || same(bare) ? inner : `${inner} &lt;${bare}&gt;`;
    })
    .replace(/<img\s[^>]*>/gi, (tag: string) => (attr(tag, "alt") ? `[${attr(tag, "alt").replace(/[<>&]/g, "")}]` : ""))
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|ul|ol)>/gi, "\n\n")
    .replace(/<[^>]*>/g, "");
  return decode(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
