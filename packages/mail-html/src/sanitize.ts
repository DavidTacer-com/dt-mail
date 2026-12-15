import sanitizeHtml from "sanitize-html";
import { isHiddenStyle } from "./hidden.js";
import { QUOTE_ATTR, quoteMarker } from "./quote.js";

/**
 * Server-side HTML sanitising of mail bodies (TASK-010, ADR-025). Allow-list only: formatting, tables, lists, links,
 * images. Everything that can run code, submit data or load content without the user's consent is removed:
 * scripts, event handlers, forms, frames, objects, `<style>`/`<link>`/`<meta>`, `javascript:` and other URL schemes.
 * Remote images keep their URL in `data-dt-src` instead of `src`, so a renderer loads nothing until the user (or a
 * per-sender rule, TASK-016) allows it, through the image proxy. `cid:` and small inline `data:image` stay.
 * The client still renders the result in a sandboxed iframe (TASK-016); this is the first of two layers.
 * Fidelity (TASK-016d, ADR-039): content the sender hides on purpose (preheaders) keeps only `display: none`; `<body>`
 * becomes a `<div>` so its background and font stay; border longhands and the long system font stacks of notification
 * mail are kept; a font stack without a generic family gets one, so it never falls back to the browser's serif.
 * Quoted history (TASK-068): the quote markup of mail clients (`gmail_quote`, `blockquote type="cite"`, Outlook's
 * `divRplyFwdMsg`) becomes `data-dt-quote` on received mail, so the reading view can collapse it; no class or id is
 * kept. The user's own composer HTML keeps only Gmail's `gmail_quote` / `gmail_attr` classes, which the recipients'
 * clients recognise.
 */

const TAGS = [
  "a", "abbr", "b", "bdi", "bdo", "blockquote", "br", "caption", "center", "cite", "code", "col", "colgroup", "dd",
  "del", "dfn", "div", "dl", "dt", "em", "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd",
  "li", "mark", "ol", "p", "pre", "q", "s", "samp", "small", "span", "strike", "strong", "sub", "sup", "table",
  "tbody", "td", "tfoot", "th", "thead", "time", "tr", "tt", "u", "ul", "wbr",
];

const COMMON = ["align", "valign", "dir", "lang", "title", "width", "height", "bgcolor", "color", "border", "style"];

/**
 * CSS properties kept in `style` attributes; values that could load content (url(), expression) never match. Nor do
 * viewport units (vh, vw, vmin, vmax and their d/s/l and inline/block forms) or container units (which fall back to
 * the viewport): mail is shown in a frame sized to its content (ADR-034), where `height: 100vh` grows with the frame
 * on every measure until the height cap.
 */
const VIEWPORT_UNIT = String.raw`\d\s*(?:[dsl]?v(?:h|w|i|b|min|max)|cq(?:h|w|i|b|min|max))\b`;
export const SAFE_VALUE = new RegExp(String.raw`^(?!.*(url\s*\(|expression|javascript:|@import|\\|${VIEWPORT_UNIT}))[-#%.,()/\w\s"']{0,200}$`, "i");
/** `background` only as a colour (the shorthand could carry an image). */
/** A font stack: family names only (quoted or not), long enough for the system stacks notification mail uses. */
export const FONT_FAMILY = /^(?!.*(url\s*\(|expression|javascript:|\\))[-\w\s"',.]{1,600}$/i;
export const COLOUR = /^(#[0-9a-f]{3,8}|[a-z]{3,20}|rgba?\([\d\s.,%]{5,40}\)|hsla?\([\d\s.,%deg]{5,40}\))$/i;
const STYLE_PROPS = [
  "background-color", "border", "border-bottom", "border-collapse", "border-color", "border-left", "border-radius",
  "border-right", "border-spacing", "border-style", "border-top", "border-width",
  ...["top", "right", "bottom", "left"].flatMap((side) => ["color", "style", "width"].map((p) => `border-${side}-${p}`)),
  "border-top-left-radius", "border-top-right-radius", "border-bottom-left-radius", "border-bottom-right-radius",
  "color", "direction", "display", "font", "font-size", "font-style", "font-variant", "font-weight", "height", "letter-spacing",
  "line-height", "list-style-type", "margin", "margin-bottom", "margin-left", "margin-right", "margin-top",
  "max-width", "min-width", "padding", "padding-bottom", "padding-left", "padding-right", "padding-top",
  "text-align", "text-decoration", "text-indent", "text-transform", "vertical-align", "white-space", "width",
  "word-break", "word-wrap",
];

/** Generic families (and system-ui): a stack that ends in none of them gets one. */
const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|math|emoji)$/i;
const SERIF = /^(georgia|times|times new roman|garamond|palatino|palatino linotype|book antiqua|cambria|baskerville|constantia)$/i;
const MONO = /^(courier|courier new|consolas|monaco|menlo|lucida console|andale mono)$/i;

/**
 * A font stack that names no generic family falls back to the browser's default font (a serif) wherever none of its
 * fonts is installed: add the generic family its fonts belong to (`Helvetica, Arial` → `…, sans-serif`).
 */
export function withGenericFamily(stack: string): string {
  const names = stack.split(",").map((n) => n.trim().replace(/^["']|["']$/g, "").trim()).filter(Boolean);
  if (names.length === 0 || names.some((n) => GENERIC.test(n))) return stack.trim();
  const generic = names.some((n) => MONO.test(n)) ? "monospace" : names.some((n) => SERIF.test(n)) ? "serif" : "sans-serif";
  return `${stack.trim()}, ${generic}`;
}

const FONT_DECL = /(^|;)(\s*font-family\s*:)([^;]*)/gi;

const MAX_DATA_IMAGE = 100_000; // characters of a data: URL kept inline

/**
 * Rules version of `sanitizeMailHtml` for received mail (ADR-040). Stored bodies made with a lower version are
 * re-fetched and re-sanitised by the worker. Bump it whenever the same input would now give different output.
 * 0: before TASK-016d · 1: TASK-016d (hidden content, borders, fonts, `<body>`) · 2: TASK-068 (quote markers).
 */
export const BODY_VERSION = 2;

/** Classes the user's own HTML keeps (TASK-068): Gmail's quote structure, which our composer sends. */
const OWN_CLASSES = new Set(["gmail_quote", "gmail_attr"]);

export interface SanitizedHtml {
  html: string;
  /** Number of remote images (moved to `data-dt-src`). */
  remoteImages: number;
}

export interface SanitizeOptions {
  /**
   * `block` (default, received mail): remote image URLs move to `data-dt-src`. `keep` (the user's own composer HTML,
   * TASK-018): they stay in `src`, so the sent message shows them; everything else is cleaned the same way.
   */
  remoteImages?: "block" | "keep";
}

export function sanitizeMailHtml(input: string, options: SanitizeOptions = {}): SanitizedHtml {
  const keepRemote = options.remoteImages === "keep";
  let remoteImages = 0;
  const html = sanitizeHtml(input, {
    allowedTags: TAGS,
    // Content of these is dropped too, not only the tags.
    nonTextTags: ["script", "style", "textarea", "option", "noscript", "title", "head", "template", "svg", "math"],
    allowedAttributes: {
      "*": COMMON,
      a: [...COMMON, "href", "name", "target", "rel"],
      img: [...COMMON, "src", "alt", "data-dt-src"],
      // The block of an HTML signature in the user's own composer HTML (ADR-070); dropped below for anything else.
      div: [...COMMON, "data-dt-signature", "class", QUOTE_ATTR],
      td: [...COMMON, "colspan", "rowspan", "nowrap"],
      th: [...COMMON, "colspan", "rowspan", "nowrap", "scope"],
      table: [...COMMON, "cellpadding", "cellspacing", "summary"],
      col: [...COMMON, "span"],
      colgroup: [...COMMON, "span"],
      font: [...COMMON, "face", "size"],
      ol: [...COMMON, "start", "type"],
      li: [...COMMON, "value"],
      blockquote: [...COMMON, "cite", "class", QUOTE_ATTR],
      time: [...COMMON, "datetime"],
    },
    allowedStyles: {
      "*": { ...Object.fromEntries(STYLE_PROPS.map((p) => [p, [SAFE_VALUE]])), "font-family": [FONT_FAMILY], background: [COLOUR] },
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: { img: keepRemote ? ["cid", "data", "http", "https"] : ["cid", "data"] },
    allowedSchemesAppliedToAttributes: ["href", "src", "cite"],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    transformTags: {
      // The body's own background and font apply to the whole mail; as a div they survive (TASK-016d).
      body: (_tagName, attribs) => ({ tagName: "div", attribs }),
      "*": (tagName, attribs) => {
        const next = { ...attribs };
        // Only a draft's own HTML signature block keeps its marker (ADR-070): received mail never has one.
        if (!keepRemote || tagName !== "div" || next["data-dt-signature"] !== "html") delete next["data-dt-signature"];
        // Quote markers (TASK-068): set here only, from the client's own markup; a `data-dt-quote` in the input is dropped.
        delete next[QUOTE_ATTR];
        const quote = quoteMarker(tagName, attribs);
        if (keepRemote) {
          const own = (attribs.class ?? "").split(/\s+/).filter((c) => OWN_CLASSES.has(c));
          if (own.length) next.class = own.join(" ");
          else delete next.class;
        } else {
          delete next.class;
          if (quote) next[QUOTE_ATTR] = quote;
        }
        if (next.style)
          next.style = next.style.replace(FONT_DECL, (_m, sep: string, prop: string, value: string) => {
            const important = /!\s*important\s*$/i.test(value);
            const stack = withGenericFamily(value.replace(/!\s*important\s*$/i, ""));
            return `${sep}${prop} ${stack}${important ? " !important" : ""}`;
          });
        // Hidden on purpose (decided on the raw style, before unsafe properties go): only `display: none` stays, so it
        // never renders while the snippet builder can still read a preheader from the stored HTML (ADR-038).
        if (isHiddenStyle(attribs.style, attribs.hidden !== undefined)) next.style = "display:none";
        return { tagName, attribs: next };
      },
      a: (tagName, attribs) => {
        // Only absolute links (and in-page anchors): a relative URL would resolve against the app inside the
        // sandboxed iframe and open an app URL with the user's cookies (review round 1).
        const { href, ...rest } = attribs;
        const keep = href !== undefined && /^(https?:\/\/|mailto:|tel:|#)/i.test(href.trim());
        return { tagName, attribs: { ...rest, ...(keep ? { href: href.trim() } : {}), target: "_blank", rel: "noopener noreferrer nofollow" } };
      },
      img: (tagName, attribs) => {
        const src = (attribs.src ?? "").trim();
        const { src: _drop, "data-dt-src": _forged, ...rest } = attribs;
        void _drop;
        void _forged;
        if (/^https?:\/\//i.test(src)) {
          remoteImages++;
          return { tagName, attribs: { ...rest, [keepRemote ? "src" : "data-dt-src"]: src } };
        }
        if (/^cid:/i.test(src) || (/^data:image\/(png|gif|jpeg|webp);base64,/i.test(src) && src.length <= MAX_DATA_IMAGE)) {
          return { tagName, attribs: { ...rest, src } };
        }
        return { tagName, attribs: rest };
      },
    },
  });
  return { html, remoteImages };
}
