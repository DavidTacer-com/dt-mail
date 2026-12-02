/**
 * Signature helpers without dependencies (TASK-041, TASK-041b): the web bundle imports this file on its own
 * (`@dt-mail/mail-html/signature-shared`), the api through the package root. The cleaning itself (sanitize-html) is in
 * `signature.ts` and runs on the server only.
 */

/** How a signature was written: the composer's simple editor (ADR-067) or pasted HTML code (ADR-070). */
export type SignatureMode = "simple" | "html";

/** A simple signature is at most this many UTF-8 bytes after cleaning (the api answers 400 `too_large` above it). */
export const SIGNATURE_MAX_BYTES = 10_240;
/**
 * An HTML signature may be larger (ADR-070): designed signatures repeat an inline style on every table cell, and 10 KB
 * cuts off ordinary ones with a logo, a contact table and a row of social icons.
 */
export const SIGNATURE_HTML_MAX_BYTES = 32_768;

export const signatureMaxBytes = (mode: SignatureMode) => (mode === "html" ? SIGNATURE_HTML_MAX_BYTES : SIGNATURE_MAX_BYTES);

/** Size of a cleaned signature as stored. */
export const signatureBytes = (html: string) => new TextEncoder().encode(html).length;

/**
 * The attribute that marks an HTML signature inside a message body (ADR-070). The composer's editor turns the marked
 * block into one non-editable signature node; the draft sanitiser keeps the attribute on a `div` of the user's own HTML
 * only (received mail never has it). Sent mail carries it as a harmless `data-` attribute.
 */
export const SIGNATURE_ATTR = "data-dt-signature";

/**
 * The signature as it goes into a body: an HTML signature wrapped in its marked block (so the composer keeps it as one
 * block and never re-parses its tables into paragraphs), a simple one as it is. The code's line breaks with their
 * indentation become one space (what a browser shows for them anyway): the editor drops text nodes that are only a line
 * break and indentation when it parses HTML, which would glue `<span>Ana</span>⏎<span>Zgled</span>` together. The
 * stored code keeps its formatting for the settings' code field.
 */
export function signatureBlock(html: string, mode: SignatureMode): string {
  return mode === "html" ? `<div ${SIGNATURE_ATTR}="html">${html.replace(/[ \t\r]*\n[ \t\r\n]*/g, " ")}</div>` : html;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
    const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
const attr = (tag: string, name: string) => decode(new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, "i").exec(tag)?.[1] ?? "");

/**
 * The readable text/plain version of a cleaned signature (simple or HTML), with the composer's rules
 * (`apps/web/app/_lib/plain-text.ts`): a paragraph or list ends with an empty line, a line break, a `div`, a table row,
 * a heading or a rule with a new line (a table's last row ends it), table cells on one line apart by a space; a link as its text followed by
 * ` <url>` when the text is not the address itself (`mailto:`/`tel:` without the scheme); an image as `[alt]` (nothing
 * without alt). Whitespace in the HTML source (indentation of pasted code) counts as one space, as in a browser.
 */
export function signatureText(html: string): string {
  const text = html
    .replace(/\s+/g, " ")
    // Empty blocks (spacer cells' divs) make no line; an image is its alt text, also as a link's text.
    .replace(/<(div|p)(\s[^>]*)?>\s*<\/\1>/gi, "")
    .replace(/<img\s[^>]*>/gi, (tag: string) => (attr(tag, "alt").trim() ? `[${attr(tag, "alt").trim().replace(/[<>&]/g, "")}]` : ""))
    .replace(/<a\s[^>]*>([\s\S]*?)<\/a>/gi, (whole: string, inner: string) => {
      const href = attr(whole, "href");
      const label = decode(inner.replace(/<[^>]*>/g, "")).trim();
      const bare = href.replace(/^(mailto|tel):/i, "");
      const same = (a: string) => a.replace(/\/$/, "") === label.replace(/\/$/, "");
      return !href || !label || same(href) || same(bare) ? inner : `${inner} &lt;${bare}&gt;`;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<hr\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|ul|ol)>/gi, "\n\n")
    .replace(/<\/(div|tr|h[1-6]|blockquote|center)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " ")
    .replace(/<[^>]*>/g, "");
  return decode(text)
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
