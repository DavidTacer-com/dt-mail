/**
 * Quoted history in a message (TASK-068): the earlier messages a reply carries below its new text. The reading view
 * hides it behind a "⋯" toggle (the thread shows those messages already), as Gmail does. Conservative by design: only a
 * quote that runs to the end of the message is hidden, never anything the sender wrote after it, and a message that
 * is nothing but a quote is shown whole. When unsure, show.
 *
 * Pure string code (no DOM): the HTML side works on the sanitiser's output (ADR-025), which is well-formed, has `<`
 * escaped in text and attribute values double-quoted. The sanitiser turns the quote markers of mail clients (Gmail's
 * `gmail_quote`, `blockquote type="cite"` of Apple Mail and Thunderbird, Outlook's `divRplyFwdMsg`) into
 * `data-dt-quote` (`QUOTE_ATTR`); bodies stored before that are recognised by their shape and text.
 */

/** The marker the sanitiser leaves on recognised quote elements: `quote` (the quoted message), `attr` (its "On … wrote:"), `header` (Outlook's From/Sent block). */
export const QUOTE_ATTR = "data-dt-quote";
export type QuoteMarker = "quote" | "attr" | "header";

/** The structure Gmail, Apple Mail and Outlook recognise and collapse: our composer sends a reply's quote in it. */
export const GMAIL_QUOTE_STYLE = "margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex";

/** Class tokens of mail clients' quote markup, as the sanitiser maps them. */
export function quoteMarker(tag: string, attribs: Record<string, string | undefined>): QuoteMarker | null {
  const classes = (attribs.class ?? "").toLowerCase().split(/\s+/);
  const id = (attribs.id ?? "").trim();
  if (tag === "div" || tag === "blockquote") {
    if (classes.includes("gmail_attr") || classes.includes("moz-cite-prefix")) return "attr";
    if (classes.includes("gmail_quote") || classes.includes("gmail_quote_container") || classes.includes("yahoo_quoted")) return "quote";
    if (/^divRplyFwdMsg$/i.test(id) || classes.includes("outlookmessageheader")) return "header";
  }
  if (tag === "blockquote" && (attribs.type ?? "").trim().toLowerCase() === "cite") return "quote";
  return null;
}

/** "On Mon, 14 Dec 2026 at 10:00, Ana <ana@x.si> wrote:" and its usual translations (the whole line, nothing else). */
const ATTRIBUTION =
  /(wrote|writes|napisal\(a\)|napisala?|je napisal|piše|schrieb|a écrit|escribió|ha escrito|scrisse|ha scritto|schreef|skrev|kirjoitti|napisa[oł]?|написал|escreveu)\s*:\s*$/i;
const ATTRIBUTION_MAX = 400;
/** First lines of a wrapped attribution: "On …," then the address and "wrote:" on the next line. */
const ATTRIBUTION_START = /^\s*(On|Dne|Am|Le|El|Il|Op|Den|Em|W dniu|V)\b/;

/** Outlook's header block: "From:" first, then "Sent:"/"Date:" and "To:"/"Subject:" (and translations). */
const HEADER_FROM = /^\s*(From|Od|Von|De|Da|Van|Fra|Från|Šalje|Lähettäjä)\s*:/i;
const HEADER_SENT = /(^|\n|\s)(Sent|Date|Poslano|Datum|Gesendet|Envoyé|Enviado|Inviato|Verzonden|Sendt|Skickat|Lähetetty)\s*:/i;
const HEADER_TO = /(^|\n|\s)(To|Subject|Za|Zadeva|An|Betreff|À|Objet|Para|Asunto|A|Oggetto|Aan|Onderwerp|Til|Emne|Till|Ämne|Prima|Predmet)\s*:/i;
/** "-----Original Message-----" and its translations. */
const ORIGINAL = /^\s*-{2,}\s*(Original Message|Izvirno sporočilo|Prvotno sporočilo|Ursprüngliche Nachricht|Message d'origine|Mensaje original|Messaggio originale|Oorspronkelijk bericht)\s*-{2,}\s*$/i;

/** A forwarded message is new content for this thread, never trimmed: "---------- Forwarded message ---------" and kin. */
const FORWARDED = /^\s*(-{2,}\s*)?(Forwarded message|Begin forwarded message|Posredovano sporočilo|Weitergeleitete Nachricht|Message transféré|Mensaje reenviado|Messaggio inoltrato|Doorgestuurd bericht)\b/i;

/** Is this line or block of text an Outlook-style header (From + Sent/Date + To/Subject near the start)? */
export function isReplyHeader(text: string): boolean {
  const head = text.slice(0, 1000);
  if (ORIGINAL.test(head.split("\n").find((l) => l.trim()) ?? "")) return true;
  return HEADER_FROM.test(head) && HEADER_SENT.test(head) && HEADER_TO.test(head.replace(HEADER_FROM, ""));
}

export const isAttribution = (line: string): boolean => {
  const l = line.replace(/\s+/g, " ").trim();
  return l.length >= 8 && l.length <= ATTRIBUTION_MAX && ATTRIBUTION.test(l);
};

// ---------------------------------------------------------------------------------------------------------------
// HTML

interface El {
  kind: "el";
  name: string;
  attrs: string;
  /** Offset of `<` of the opening tag, and just past the closing tag (or the void tag). */
  start: number;
  end: number;
  parent: El | null;
  children: Child[];
}
interface Text {
  kind: "text";
  text: string;
  start: number;
  end: number;
  parent: El;
}
type Child = El | Text;

const VOID = new Set(["br", "img", "hr", "wbr", "col", "area", "input", "meta", "link", "source", "track", "embed", "param", "base"]);
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s"'<>/=]+(?:="[^"]*")?)*)\s*(\/?)>/g;
/** Most nodes a body is parsed into; beyond it nothing is hidden (pathological input). */
const MAX_NODES = 60_000;

function parse(html: string): El | null {
  const root: El = { kind: "el", name: "#root", attrs: "", start: 0, end: html.length, parent: null, children: [] };
  let current = root;
  let last = 0;
  let nodes = 0;
  const text = (from: number, to: number) => {
    if (to > from) current.children.push({ kind: "text", text: html.slice(from, to), start: from, end: to, parent: current });
  };
  for (const m of html.matchAll(TAG)) {
    if (++nodes > MAX_NODES) return null;
    const at = m.index;
    text(last, at);
    last = at + m[0].length;
    const name = m[2]!.toLowerCase();
    if (m[1]) {
      // Close the nearest open element of that name (and anything left open inside it); a stray close is ignored.
      let el: El | null = current;
      while (el && el !== root && el.name !== name) el = el.parent;
      if (!el || el === root) continue;
      for (let c: El | null = current; c && c !== el.parent; c = c.parent) c.end = last;
      current = el.parent!;
      continue;
    }
    const el: El = { kind: "el", name, attrs: m[3] ?? "", start: at, end: last, parent: current, children: [] };
    current.children.push(el);
    if (!VOID.has(name) && !m[4]) current = el;
  }
  text(last, html.length);
  for (let c: El | null = current; c && c !== root; c = c.parent) c.end = html.length; // unclosed at the end
  return root;
}

const attr = (el: El, name: string): string | null => {
  const m = new RegExp(`\\s${name}="([^"]*)"`, "i").exec(el.attrs);
  return m ? m[1]! : null;
};
const marker = (el: El) => attr(el, QUOTE_ATTR) as QuoteMarker | null;
const hidden = (el: El) => /(^|;)\s*display\s*:\s*none/i.test(attr(el, "style") ?? "");

const decode = (s: string) =>
  s
    .replace(/&nbsp;|&#160;|&#xa0;/gi, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
const INVISIBLE = /[\s\u00a0\u200b-\u200d\u2060\ufeff]/g;
const BLOCKS = new Set(["div", "p", "br", "tr", "li", "blockquote", "table", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "pre", "ul", "ol", "dl", "dd", "dt"]);

/** Readable text of an element (line breaks at blocks), without hidden content. */
function textOf(node: Child): string {
  if (node.kind === "text") return decode(node.text);
  if (hidden(node)) return "";
  const inner = node.children.map(textOf).join("");
  return BLOCKS.has(node.name) ? `\n${inner}\n` : inner;
}

/** Text a reader sees, or an image: something that is the sender's content. */
function visible(node: Child): boolean {
  if (node.kind === "text") return decode(node.text).replace(INVISIBLE, "") !== "";
  if (hidden(node)) return false;
  if (node.name === "img") return true;
  return node.children.some(visible);
}

/** Nodes in document order (preorder). */
function* walk(el: El): Generator<Child> {
  for (const c of el.children) {
    yield c;
    if (c.kind === "el") yield* walk(c);
  }
}

const isBlank = (node: Child) => !visible(node) && (node.kind === "text" || node.name === "br" || node.name === "div" || node.name === "p" || node.name === "span");

/** The previous sibling that is not blank (whitespace, `<br>`, empty blocks), or null. */
function previousContent(node: Child): Child | null {
  const siblings = node.parent!.children;
  for (let i = siblings.indexOf(node) - 1; i >= 0; i--) if (!isBlank(siblings[i]!)) return siblings[i]!;
  return null;
}

/** Text of a node, one line (for the attribution check). */
const line = (node: Child) => textOf(node).replace(/\s+/g, " ").trim();

/**
 * Where the quote starts when `node` is the quoted message: the attribution before it ("On … wrote:", a marked
 * `gmail_attr`/`moz-cite-prefix`, or such a text right before it), else the node itself.
 */
function withAttribution(node: Child): Child {
  const prev = previousContent(node);
  if (!prev) return node;
  if (prev.kind === "el" && marker(prev) === "attr") return prev;
  if (isAttribution(line(prev))) {
    // A wrapped attribution: "On …, Ana <ana@" on one line, "x.si> wrote:" on the next, as text nodes split by <br>.
    if (prev.kind === "text") {
      const before = previousContent(prev);
      if (before?.kind === "text" && ATTRIBUTION_START.test(line(before)) && !ATTRIBUTION_START.test(line(prev))) return before;
    }
    return prev;
  }
  return node;
}

type Candidate = { node: Child; kind: "quote" | "header" };

/** Elements that open a quote, in document order: marked ones, unmarked blockquotes, Outlook header blocks. */
function* candidates(root: El): Generator<Candidate> {
  for (const node of walk(root)) {
    if (node.kind === "text") {
      // "-----Original Message-----" as a line of its own (a text node between line breaks).
      if (ORIGINAL.test(decode(node.text))) yield { node, kind: "header" };
      continue;
    }
    if (hidden(node)) continue;
    const m = marker(node);
    if (m === "quote" || node.name === "blockquote") yield { node: withAttribution(node), kind: "quote" };
    else if (m === "attr") yield { node, kind: "quote" };
    else if (m === "header" || ((node.name === "div" || node.name === "p" || node.name === "table") && isReplyHeader(textOf(node).replace(/^\s+/, "")))) {
      // Outlook on the web puts a rule (and an empty `appendonsend` div) right before its header block.
      const prev = previousContent(node);
      yield { node: prev?.kind === "el" && prev.name === "hr" ? prev : node, kind: "header" };
    }
  }
}

/** Is `node` inside (or) an element that is quote material: a blockquote or a marked quote element? */
function inQuote(node: Child, stop: El): boolean {
  for (let el: El | null = node.kind === "el" ? node : node.parent; el && el !== stop; el = el.parent) {
    if (el.name === "blockquote" || marker(el)) return true;
  }
  return false;
}

/** Nothing the sender wrote follows `start` outside quote material (a reply typed between quoted parts, a footer). */
function onlyQuoteAfter(root: El, start: Child): boolean {
  let after = false;
  for (const node of walk(root)) {
    if (node === start) {
      after = true;
      continue;
    }
    if (!after || node.start < start.end) continue; // inside the start node: the quote itself
    if (node.kind === "text" ? visible(node) && !inQuote(node, root) : node.name === "img" && !inQuote(node, root)) {
      // An attribution line between two quoted parts (Apple Mail) is part of the quote.
      if (node.kind === "text" && isAttribution(line(node))) continue;
      return false;
    }
  }
  return true;
}

/** The HTML before `start`, with the elements it is inside closed again. */
function headBefore(html: string, start: Child): string {
  let out = html.slice(0, start.start);
  for (let el: El | null = start.parent; el && el.name !== "#root"; el = el.parent) out += `</${el.name}>`;
  return out;
}

export interface QuoteOptions {
  /** The message is a forward (its subject says so): Outlook writes a forward's header like a reply's; nothing is hidden. */
  forward?: boolean;
}

/** A subject of a forward ("Fwd:", "FW:", "Posl.:", "WG:", "TR:", "RV:", "I:"): its quoted part is the content. */
export const isForwardSubject = (subject: string | null | undefined): boolean => /^\s*((re|odg|aw|sv)\s*:\s*)*(fwd?|posl\.?|wg|tr|rv|i|vs|doorst)\s*(\[\d+\])?\s*:/i.test(subject ?? "");

export interface QuoteSplit {
  /** The message without its trailing quoted history (what the reading view shows collapsed). */
  head: string;
}

/**
 * The sanitised HTML without its quoted history, or null when nothing should be hidden: no quote, a quote with the
 * sender's own text after it, nothing of the sender's own before it, or input too large to judge.
 */
export function splitQuotedHtml(html: string, options: QuoteOptions = {}): QuoteSplit | null {
  if (!html || html.length > 3_000_000 || options.forward) return null;
  const root = parse(html);
  if (!root) return null;
  let tried = 0;
  for (const c of candidates(root)) {
    if (++tried > 100) return null;
    const head = headBefore(html, c.node);
    if (!hasOwnContent(head)) return null; // only a quote (or nothing before it): show it all
    // The quote itself must hold something to show.
    if (!visible(c.node) && c.kind === "quote") continue;
    if (FORWARDED.test(textOf(c.node).replace(/^\s+/, ""))) return null; // a forward: its content is new here
    if (c.kind === "quote" && !onlyQuoteAfter(root, c.node)) continue;
    return { head: head.replace(/(?:\s|<br\s*\/?>|&nbsp;)+$/i, "") };
  }
  return null;
}

function hasOwnContent(head: string): boolean {
  const root = parse(head);
  return !!root && root.children.some(visible);
}

// ---------------------------------------------------------------------------------------------------------------
// Plain text

/**
 * A text/plain body without its quoted history: an attribution line followed only by `>` lines, a trailing run of `>`
 * lines, or an Outlook header block / "-----Original Message-----" and everything after it. Null when nothing should
 * be hidden (no quote, own text after a quoted run, or nothing of the sender's own before it).
 */
export function splitQuotedText(text: string, options: QuoteOptions = {}): QuoteSplit | null {
  if (!text || text.length > 3_000_000 || options.forward) return null;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blank = (l: string) => l.replace(INVISIBLE, "") === "";
  const quoted = (l: string) => /^\s*>/.test(l);
  const restQuoted = (from: number) => lines.slice(from).every((l) => blank(l) || quoted(l)) && lines.slice(from).some((l) => quoted(l) && !blank(l.replace(/^[\s>]+/, "")));
  const result = (start: number): QuoteSplit | null => {
    const head = lines.slice(0, start).join("\n").replace(/\s+$/, "");
    return blank(head) ? null : { head };
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (blank(l)) continue;
    if (FORWARDED.test(l)) return null; // a forward: what follows is new here
    // Outlook: an optional rule of underscores, then the header block; or the "Original Message" line.
    if (ORIGINAL.test(l) || (HEADER_FROM.test(l) && isReplyHeader(lines.slice(i, i + 6).join("\n")))) {
      let prev = i - 1;
      while (prev >= 0 && blank(lines[prev]!)) prev--;
      return result(prev >= 0 && /^\s*_{10,}\s*$/.test(lines[prev]!) ? prev : i);
    }
    if (isAttribution(l) && restQuoted(i + 1)) {
      const prev = i - 1;
      const wrapped = prev >= 0 && !blank(lines[prev]!) && ATTRIBUTION_START.test(lines[prev]!) && !ATTRIBUTION_START.test(l);
      return result(wrapped ? prev : i);
    }
    if (quoted(l) && restQuoted(i)) return result(i);
  }
  return null;
}

/**
 * Where a forwarded message starts in a body's lines (TASK-081): the "---------- Forwarded message ---------" line and
 * kin, or, in a forward by subject, Outlook's header block / "-----Original Message-----". -1 when there is none, or a
 * reply's quote ("On … wrote:", `>` lines, a reply's header block) comes first: a forward inside quoted history is
 * history, not this message's content.
 */
export function forwardStart(lines: string[], options: QuoteOptions = {}): number {
  const blank = (l: string) => l.replace(INVISIBLE, "") === "";
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (blank(l)) continue;
    if (FORWARDED.test(l)) return i;
    const header = ORIGINAL.test(l) || (HEADER_FROM.test(l) && isReplyHeader(lines.slice(i, i + 6).join("\n")));
    if (header) return options.forward ? i : -1;
    // In a forward by subject, an "… wrote:" line before the forwarded part is the sender's own text.
    if (/^\s*>/.test(l) || (!options.forward && isAttribution(l))) return -1;
  }
  return -1;
}
