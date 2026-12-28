import sanitizeHtml from "sanitize-html";
import { isHiddenStyle } from "./hidden.js";
import { forwardStart, isForwardSubject } from "./quote.js";

/**
 * List preview ("snippet") of a message (TASK-011b): the human text a reader sees first, never markup, URLs or
 * separator lines. One pure function used at body fetch time and by the snippet rebuild of stored bodies.
 */

/** Longest snippet, ellipsis included (the columns allow 300). */
export const SNIPPET_LENGTH = 200;

/**
 * Version of the snippet rules. Stored with each snippet (`messages.snippet_version`); rows with a lower version are
 * rebuilt from their stored body by the worker. Bump it when the rules change in a way existing rows should get.
 */
export const SNIPPET_VERSION = 1;

/** A hidden preheader counts only when it starts before this much visible text (it sits at the top of the body). */
const PREHEADER_WITHIN = 200;

const BLOCK = new Set([
  "address", "article", "aside", "blockquote", "br", "caption", "center", "dd", "div", "dl", "dt", "figcaption",
  "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p",
  "pre", "section", "table", "tbody", "td", "tfoot", "th", "thead", "title", "tr", "ul",
]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
/** Elements whose content is never text a reader sees. */
const NON_TEXT = ["script", "style", "textarea", "option", "noscript", "title", "head", "template", "svg", "math", "iframe", "object"];
/** Quoted earlier messages in replies: not the new text. */
const QUOTE_CLASS = /\b(gmail_quote|gmail_attr|gmail_signature|moz-cite-prefix|yahoo_quoted|OutlookMessageHeader)\b/i;

/** Inline styles that hide an element (preheaders, mobile-only copies, tracking blocks): the one shared rule (ADR-039). */
const hides = (attribs: Record<string, string>): boolean => isHiddenStyle(attribs.style, "hidden" in attribs);

const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

export interface HtmlText {
  /** Visible text, with line breaks at block boundaries; hidden elements and quoted replies left out. */
  text: string;
  /** Text of the first hidden element at the top of the body (the preheader), or "" when there is none. */
  preheader: string;
}

/**
 * Text of an HTML body, read with the sanitiser's parser (sanitize-html with no allowed tags): content of scripts,
 * styles and the head never appears, entities are decoded, tags never survive. `quotes: true` keeps the text of quoted
 * elements (blockquotes, Gmail's `gmail_quote`, Outlook's header) as ordinary text.
 */
export function htmlText(html: string, options: { quotes?: boolean } = {}): HtmlText {
  const stack: { name: string; hidden: boolean; quote: boolean }[] = [];
  let visible = "";
  let preheader = "";
  let preheaderOpen = false;
  let preheaderDone = false;
  let hiddenDepth = 0;
  let quoteDepth = 0;
  // Whether a preheader can still start here (within the first visible characters); once past, it stays past.
  let pastTop = false;
  const atTop = () => !pastTop && !(pastTop = visible.replace(/\s+/g, "").length > PREHEADER_WITHIN);

  const close = (name: string) => {
    let at = stack.length - 1; // usually the top: the parser reports implied closes in order
    while (at >= 0 && stack[at]!.name !== name) at--;
    if (at === -1) return;
    for (const f of stack.splice(at).reverse()) {
      if (f.hidden) {
        hiddenDepth--;
        if (hiddenDepth === 0 && preheaderOpen) {
          preheaderOpen = false;
          if (normalize(preheader)) preheaderDone = true;
          else preheader = "";
        }
      }
      if (f.quote) quoteDepth--;
      if (BLOCK.has(f.name)) {
        if (preheaderOpen) preheader += "\n";
        else if (!hiddenDepth && !quoteDepth) visible += "\n";
      }
    }
  };

  sanitizeHtml(html, {
    allowedTags: [],
    allowedAttributes: {},
    nonTextTags: NON_TEXT,
    onOpenTag: (name, attribs) => {
      if (BLOCK.has(name)) {
        if (preheaderOpen) preheader += "\n";
        else if (!hiddenDepth && !quoteDepth) visible += "\n";
      }
      if (VOID.has(name)) {
        // `alt` text of images is not read: logos repeat the sender, spacer images say "spacer".
        return;
      }
      const hidden = hides(attribs);
      const quote = !options.quotes && (name === "blockquote" || QUOTE_CLASS.test(attribs.class ?? "") || /^(divRplyFwdMsg|appendonsend)$/i.test(attribs.id ?? ""));
      if (hidden) {
        if (hiddenDepth === 0 && !quoteDepth && !preheaderDone && atTop()) preheaderOpen = true;
        hiddenDepth++;
      }
      if (quote) quoteDepth++;
      stack.push({ name, hidden, quote });
    },
    onCloseTag: (name) => {
      if (!VOID.has(name)) close(name);
    },
    textFilter: (text) => {
      const t = unescape(text);
      if (preheaderOpen) preheader += t;
      else if (!hiddenDepth && !quoteDepth) visible += t;
      return "";
    },
  });
  return { text: visible, preheader: preheaderDone ? preheader : "" };
}

/** A text/plain part that is really HTML (some senders put the HTML into both parts). */
export function looksLikeHtml(text: string): boolean {
  const tags = text.match(/<\/?(?:!doctype|html|head|body|meta|style|div|section|table|tbody|tr|td|p|h[1-6]|span|br|a|img|center|font|ul|ol|li|strong|b|i|em)\b[^<>]{0,1000}>/gi);
  return (tags?.length ?? 0) >= 2;
}

/** A character class of code points and ranges, written as escapes (keeps invisible characters out of the source). */
function charClass(items: (number | [number, number])[]): string {
  const esc = (cp: number) => "\\" + "u" + cp.toString(16).padStart(4, "0");
  return `[${items.map((x) => (typeof x === "number" ? esc(x) : `${esc(x[0])}-${esc(x[1])}`)).join("")}]`;
}
/** Invisible characters senders pad preheaders with, and other format characters. */
const INVISIBLE = new RegExp(
  charClass([0xad, 0x34f, 0x61c, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x180e, [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x206f], 0x3164, 0xfeff, 0xffa0]),
  "g",
);
/** No-break and other wide spaces. */
const SPACES = new RegExp(charClass([0xa0, [0x2000, 0x200a], 0x202f, 0x205f, 0x3000]), "g");
const URL = String.raw`(?:(?:https?|ftp):\/\/|www\.)[^\s<>()\[\]]*(?:\([^\s<>()]*\)[^\s<>()\[\]]*)*`;
const MAILTO = String.raw`mailto:[^\s<>()\[\]]+`;
/** A line of only separator characters ("-----", "=====", "* * *", "______"). */
const SEPARATOR_LINE = /^[\s\-_=*~#.•·|+<>]{3,}$/;

function normalize(s: string): string {
  return s.replace(INVISIBLE, "").replace(SPACES, " ").replace(/\s+/g, " ").trim();
}

/** Drops URLs: in parentheses / brackets / angle brackets with nothing else, and bare. */
function dropUrls(s: string): string {
  return s
    .replace(new RegExp(String.raw`[(\[<]\s*(?:${URL}|${MAILTO})\s*[)\]>]`, "gi"), " ")
    .replace(new RegExp(`${URL}|${MAILTO}`, "gi"), " ")
    .replace(/\(\s*\)|\[\s*\]|<\s*>/g, " ");
}

/** Never a tag in a snippet: complete tags, and a tag cut off at the end. */
function dropTags(s: string): string {
  return s.replace(/<\/?[a-z!][^<>]*>/gi, " ").replace(/<\/?[a-z!][^<>]*$/i, " ");
}

/** Lines of new text: stops at a signature or a reply separator, skips quoted and attribution lines. */
function newTextLines(text: string): string[] {
  const out: string[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(INVISIBLE, "");
    if (/^-- ?$/.test(line)) break; // signature separator
    if (/^-{2,}\s*(Original Message|Forwarded message|Izvirno sporočilo|Prvotno sporočilo|Posredovano sporočilo)\s*-{2,}\s*$/i.test(line.trim())) break;
    if (/^_{10,}\s*$/.test(line)) break; // Outlook reply separator
    if (/^\s*(From|Od|Von|De):\s/i.test(line) && /^\s*(Sent|Date|Poslano|Datum|Gesendet|Envoyé):\s/i.test(lines.slice(i + 1).find((l) => l.trim()) ?? "")) break; // Outlook header block
    if (/^\s*>/.test(line)) continue;
    if (/^\s*On .{5,300} wrote:\s*$/.test(line) || /napisal\(a\):\s*$/.test(line)) continue;
    const cleaned = normalize(dropUrls(line));
    if (!cleaned || SEPARATOR_LINE.test(cleaned)) continue;
    out.push(cleaned);
  }
  return out;
}

/** The leading sender name, when it only repeats the sender shown next to the snippet (a logo or header line). */
function dropLeadingSender(s: string, fromName: string | undefined): string {
  const name = normalize(fromName ?? "");
  if (name.length < 3) return s;
  if (s.slice(0, name.length).toLowerCase() !== name.toLowerCase()) return s;
  const next = s.charAt(name.length);
  if (next && !/[\s:|\-–—·•,.]/.test(next)) return s; // "Acme" in "Acmesoft"
  const rest = s.slice(name.length).replace(/^[\s:|\-–—·•,.]+/, "");
  return rest.length >= 20 ? rest : s;
}

function cut(s: string): string {
  if (s.length <= SNIPPET_LENGTH) return s;
  const head = s.slice(0, SNIPPET_LENGTH - 1);
  // At a word boundary when one is near, so a word (or a URL remnant) is not cut in the middle.
  const space = head.lastIndexOf(" ");
  return `${(space >= SNIPPET_LENGTH - 30 ? head.slice(0, space) : head).trimEnd()}…`;
}

export interface SnippetInput {
  /** The text/plain body (or a text derived from the HTML); may be HTML when the sender put HTML there. */
  text?: string | null | undefined;
  /** The HTML body, raw or sanitised. */
  html?: string | null | undefined;
  /** Display name of the sender; a leading copy of it is dropped. */
  fromName?: string | null | undefined;
}

function fromText(text: string, fromName: string | null | undefined): string {
  const s = normalize(dropTags(newTextLines(text).join(" ")));
  return normalize(dropLeadingSender(s, fromName ?? undefined));
}

/**
 * The list preview of a message, ≤ SNIPPET_LENGTH characters, or null when there is no text. Order: the hidden
 * preheader of the HTML, else the visible text of the HTML, else the text/plain part (read as HTML when it looks like
 * HTML). Quoted replies, signatures, URLs, URL-only parentheses and separator lines are dropped; whitespace collapsed.
 */
export function buildSnippet({ text, html, fromName }: SnippetInput): string | null {
  const candidates: string[] = [];
  if (html) {
    const h = htmlText(html);
    candidates.push(h.preheader, h.text);
  }
  if (text) {
    if (looksLikeHtml(text)) {
      const h = htmlText(text);
      candidates.push(h.preheader, h.text);
    } else candidates.push(text);
  }
  for (const c of candidates) {
    if (!c) continue;
    const s = fromText(c, fromName);
    if (s) return cut(s);
  }
  return null;
}

export interface MessageTextInput {
  /** The text/plain body; read as HTML when it looks like HTML. */
  text?: string | null | undefined;
  /** The HTML body, raw or sanitised. */
  html?: string | null | undefined;
  /** The message's subject: "Fwd:", "FW:", "Posl.:" … mark a forward whose header Outlook writes like a reply's. */
  subject?: string | null | undefined;
}

/** Most characters of a forwarded part that are read (callers cap far lower; this bounds the work). */
const FORWARDED_MAX = 200_000;

/** The lines of a forwarded part: everything is content, kept whole but for tags, URLs, `>` marks and separator lines. */
function forwardedLines(lines: string[]): string[] {
  const out: string[] = [];
  let length = 0;
  for (const raw of lines) {
    const line = raw
      .replace(INVISIBLE, "")
      .replace(/^(\s*>)+ ?/, "")
      // "From: Ana <ana@example.test>": keep the address, which the tag rule below would take for a tag.
      .replace(/<([^\s<>@]+@[^\s<>]+)>/g, "$1");
    const cleaned = normalize(dropTags(dropUrls(line)));
    if (!cleaned || SEPARATOR_LINE.test(cleaned)) continue;
    out.push(cleaned);
    if ((length += cleaned.length + 1) > FORWARDED_MAX) break;
  }
  return out;
}

/**
 * The text of a message for reading aids (AI thread summary and draft reply, TASK-028; MCP `get_thread`): the text/plain
 * part (else the visible text of the HTML), without quoted replies, attribution lines, signatures, URLs, tags and
 * separator lines; one line per non-empty source line. A forwarded message is this message's content and is kept
 * (TASK-081): after the sender's own text come the "Forwarded message" line, its From/Date/Subject/To lines and its text.
 * "" when there is no text.
 */
export function messageText({ text, html, subject }: MessageTextInput): string {
  const plain = text && !looksLikeHtml(text) ? text : null;
  const markup = plain === null ? html || text || null : null;
  const own = newTextLines(plain ?? (markup ? htmlText(markup).text : ""))
    .map((l) => normalize(dropTags(l)))
    .filter(Boolean);
  // The forwarded part sits in the quote markup that `htmlText` leaves out: read the HTML again with quotes kept.
  const full = (plain ?? (markup ? htmlText(markup, { quotes: true }).text : "")).split(/\r?\n/);
  const start = forwardStart(full, { forward: isForwardSubject(subject) });
  return (start === -1 ? own : [...own, ...forwardedLines(full.slice(start))]).join("\n");
}
