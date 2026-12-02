import sanitizeHtml from "sanitize-html";
import { isHiddenStyle } from "./hidden.js";
import { COLOUR, FONT_FAMILY, SAFE_VALUE, sanitizeMailHtml, withGenericFamily } from "./sanitize.js";
import type { SignatureMode } from "./signature-shared.js";

export { SIGNATURE_ATTR, SIGNATURE_HTML_MAX_BYTES, SIGNATURE_MAX_BYTES, signatureBlock, signatureBytes, signatureMaxBytes, signatureText, type SignatureMode } from "./signature-shared.js";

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


/*
 * HTML signatures (TASK-041b, ADR-070): pasted HTML code of a designed signature. It is never re-parsed by the editor
 * (the composer keeps it as one block), so it may keep what designed signatures are made of — layout tables, divs and
 * spans, headings, rules, an inline `style` with a short list of properties — but nothing that runs, loads content
 * other than an https image, submits data or escapes the message it is put in.
 */

const HTML_TAGS = [
  "a", "b", "big", "br", "center", "div", "em", "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img",
  "li", "ol", "p", "s", "small", "span", "strike", "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th", "thead",
  "tr", "u", "ul",
];

/** Inline CSS an HTML signature keeps; values as in received mail (no url(), expression, @import, escapes, viewport units). */
const HTML_STYLE_PROPS = [
  "color", "background-color", "font-size", "font-style", "font-variant", "font-weight", "letter-spacing", "line-height",
  "text-align", "text-decoration", "text-decoration-color", "text-decoration-line", "text-indent", "text-transform",
  "white-space", "word-break", "word-wrap", "overflow-wrap", "vertical-align", "list-style-type",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border", "border-top", "border-right", "border-bottom", "border-left", "border-color", "border-style", "border-width",
  ...["top", "right", "bottom", "left"].flatMap((side) => ["color", "style", "width"].map((p) => `border-${side}-${p}`)),
  "border-radius", "border-top-left-radius", "border-top-right-radius", "border-bottom-left-radius", "border-bottom-right-radius",
  "border-collapse", "border-spacing",
  "width", "height", "max-width", "min-width", "max-height", "min-height",
];
/** `display` only as a box type a signature lays out with; `none` (hidden text) is dropped with its element. */
const DISPLAY = /^(block|inline|inline-block|table|table-row|table-cell|table-row-group|table-header-group|table-footer-group|table-caption|table-column|table-column-group|inline-table)$/i;

const ALIGN = /^(left|center|right|justify)$/i;
const VALIGN = /^(top|middle|bottom|baseline)$/i;
const LENGTH = /^\d{1,4}(\.\d{1,2})?(px|%)?$/;
const SMALL = /^\d{1,2}$/;
const DIR = /^(ltr|rtl|auto)$/i;
const FONT_SIZE = /^[1-7]$|^[+-][1-6]$/;

/** Attributes an HTML signature keeps, each with the values it may have. */
const ATTRS: Record<string, RegExp> = {
  align: ALIGN, valign: VALIGN, dir: DIR, width: LENGTH, height: LENGTH, bgcolor: COLOUR, color: COLOUR,
  border: SMALL, cellpadding: SMALL, cellspacing: SMALL, colspan: SMALL, rowspan: SMALL, nowrap: /^(|nowrap)$/i,
  role: /^presentation$/i, face: FONT_FAMILY, size: FONT_SIZE, title: /^[^<>]{0,200}$/,
};
const TAG_ATTRS: Record<string, string[]> = {
  "*": ["style", "align", "dir", "title"],
  table: ["width", "height", "border", "cellpadding", "cellspacing", "bgcolor", "role"],
  td: ["width", "height", "valign", "bgcolor", "colspan", "rowspan", "nowrap"],
  th: ["width", "height", "valign", "bgcolor", "colspan", "rowspan", "nowrap"],
  tr: ["height", "valign", "bgcolor"],
  tbody: ["valign"],
  thead: ["valign"],
  tfoot: ["valign"],
  img: ["src", "alt", "width", "height", "border"],
  a: ["href", "target", "rel"],
  font: ["color", "face", "size"],
  hr: ["width", "size", "color"],
};

/** What the HTML cleaning removed, for the settings note (names only, never content). */
export interface SignatureRemoved {
  /** Element names that are not kept (`script`, `iframe`, `style`, `form` …). */
  tags: string[];
  /** Attribute names that are not kept (`onclick`, `class`, `id` …). */
  attributes: string[];
  /** CSS properties that are not kept (`position`, `background-image` …). */
  styles: string[];
  /** Images that were dropped (not https, or `data:`). */
  images: number;
  /** Links that lost their target (not https, mailto or tel). */
  links: number;
}

export interface CleanedSignature {
  html: string;
  removed: SignatureRemoved;
}

const nameSet = (re: RegExp, html: string, group = 1) => {
  const out = new Set<string>();
  for (const m of html.matchAll(re)) out.add(m[group]!.toLowerCase());
  return out;
};
const tagsOf = (html: string) => nameSet(/<([a-z][a-z0-9:-]*)[\s/>]/gi, html);
const attrsOf = (html: string) => {
  const out = new Set<string>();
  for (const tag of html.matchAll(/<[a-z][a-z0-9:-]*(\s[^>]*)>/gi))
    for (const a of tag[1]!.replace(/"[^"]*"|'[^']*'/g, "").matchAll(/([^\s=/"'<>]+)\s*(=|(?=\s|\/|$))/g)) out.add(a[1]!.toLowerCase());
  return out;
};
const stylesOf = (html: string) => {
  const out = new Set<string>();
  for (const s of html.matchAll(/\sstyle\s*=\s*("([^"]*)"|'([^']*)')/gi))
    for (const decl of (s[2] ?? s[3] ?? "").split(";")) {
      const prop = decl.split(":")[0]!.trim().toLowerCase();
      if (/^[-a-z]+$/.test(prop)) out.add(prop);
    }
  return out;
};
const minus = (a: Set<string>, b: Set<string>) => [...a].filter((x) => !b.has(x)).sort();

/**
 * Cleans pasted HTML of a designed signature (ADR-070). Kept: the tags above; attributes from `TAG_ATTRS` with valid
 * values; `style` with the properties above (and `font-family`, `background` as a colour, `display` as a box type);
 * links `https:`, `mailto:`, `tel:` (opening in a new tab); images `https:` only. Dropped: scripts, event handlers,
 * forms, frames, objects, `<style>`/`<link>`/`<meta>`, comments, classes and ids, `url()`/`expression()` in CSS,
 * `position`, `data:`/`http:`/`cid:` images, `javascript:` anywhere, and hidden elements with their content.
 */
export function sanitizeHtmlSignature(input: string): CleanedSignature {
  let droppedImages = 0;
  let droppedLinks = 0;
  const hidden = new WeakSet<object>();
  const allowedAttributes = Object.fromEntries(
    Object.entries(TAG_ATTRS).map(([tag, list]) => [tag, tag === "*" ? list : [...TAG_ATTRS["*"]!, ...list]]),
  );
  const html = sanitizeHtml(input, {
    allowedTags: HTML_TAGS,
    nonTextTags: ["script", "style", "textarea", "option", "noscript", "title", "head", "template", "svg", "math", "object", "iframe", "select", "button"],
    allowedAttributes,
    allowedStyles: {
      "*": {
        ...Object.fromEntries(HTML_STYLE_PROPS.map((p) => [p, [SAFE_VALUE]])),
        "font-family": [FONT_FAMILY],
        background: [COLOUR],
        display: [DISPLAY],
      },
    },
    allowedSchemes: ["https", "mailto", "tel"],
    allowedSchemesByTag: { img: ["https"] },
    allowedSchemesAppliedToAttributes: ["href", "src"],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    transformTags: {
      "*": (tagName, attribs) => {
        const next: Record<string, string> = {};
        for (const [k, v] of Object.entries(attribs)) {
          if (k === "style" || k === "href" || k === "src" || k === "alt" || k === "target" || k === "rel") next[k] = v;
          else if (ATTRS[k]?.test(v.trim())) next[k] = v.trim();
        }
        if (next.style) next.style = next.style.replace(/(^|;)(\s*font-family\s*:)([^;]*)/gi, (_m, sep: string, prop: string, value: string) => `${sep}${prop} ${withGenericFamily(value.replace(/!\s*important\s*$/i, ""))}`);
        if (isHiddenStyle(attribs.style, attribs.hidden !== undefined)) hidden.add(next);
        return { tagName, attribs: next };
      },
      a: (tagName, attribs) => {
        const href = (attribs.href ?? "").trim();
        const ok = /^(https:\/\/[^\s]|mailto:|tel:)/i.test(href);
        if (href && !ok) droppedLinks++;
        const rest = { ...attribs };
        for (const k of ["href", "target", "rel"]) delete rest[k];
        // A link without an allowed target keeps its text and style, not its link.
        return ok ? { tagName, attribs: { ...rest, href, target: "_blank", rel: "noopener noreferrer" } } : { tagName: "span", attribs: rest };
      },
      img: (tagName, attribs) => {
        const src = (attribs.src ?? "").trim();
        const rest = { ...attribs };
        delete rest.src;
        if (!/^https:\/\/[^\s]/i.test(src)) return { tagName, attribs: rest };
        return { tagName, attribs: { ...rest, src, ...(attribs.alt ? { alt: attribs.alt.slice(0, 200) } : {}) } };
      },
    },
    exclusiveFilter: (frame) => {
      if (hidden.has(frame.attribs)) return true;
      if (frame.tag === "img" && !frame.attribs.src) {
        droppedImages++;
        return true;
      }
      return false;
    },
  });
  const out = isBlank(html) ? "" : html.trim();
  // Names inside comments (Office's conditional blocks) were never elements.
  const source = input.replace(/<!--[\s\S]*?(-->|$)/g, "");
  return {
    html: out,
    removed: {
      tags: [...tagsOf(source)].filter((t) => !HTML_TAGS.includes(t)).sort(),
      // A dropped link target or image source is counted below, not named.
      attributes: minus(attrsOf(source), attrsOf(out)).filter((a) => a !== "href" && a !== "src"),
      styles: minus(stylesOf(source), stylesOf(out)),
      images: droppedImages,
      links: droppedLinks,
    },
  };
}

/** A signature cleaned by the rules of its mode: the simple editor's (ADR-067) or HTML code's (ADR-070). */
export function sanitizeSignature(input: string, mode: SignatureMode): string {
  return mode === "html" ? sanitizeHtmlSignature(input).html : sanitizeSignatureHtml(input);
}
