import { isHiddenStyle } from "@dt-mail/mail-html/hidden";
import { tokens } from "@dt-mail/tokens";

/**
 * How a message body is painted. `theme` (TASK-016b): mail that sets no colours of its own reads like the rest of the
 * app, in the app's surface and ink (dark in dark mode). `paper`: mail that brings its own colours keeps them, on a calm
 * light paper (light theme, or "original colours" in the dark theme). `adapted` (TASK-016c, ADR-036): in the dark theme
 * the mail's own colours are remapped to dark surfaces and light text by `adaptMailDocument`, on the app's surface.
 */
export interface MailLook {
  mode: "theme" | "paper" | "adapted";
  /** The app theme the reader is in (decides the paper's breathing room and the frame's colour scheme). */
  theme: "light" | "dark";
  background: string;
  ink: string;
}

const HEX = /^#[0-9a-f]{3,8}$/i;
/** Only plain hex colours reach the frame's CSS (tenant overrides are validated already, ADR-026; this is the guard). */
const hex = (value: string | undefined, fallback: string) => (value && HEX.test(value.trim()) ? value.trim() : fallback);

/** Paper for mail with its own colours: the light reading surface and ink in both themes (14.8:1). */
export const PAPER = { background: tokens.color.light.surface, ink: tokens.color.light.ink } as const;

/**
 * The longest comfortable line for running text (TASK-016f, at most 72 characters, counted in our sans): plain-text mail, mail without its own layout and our own
 * quoted text. HTML mail with its own layout uses the reading pane's full width instead.
 */
export const TEXT_MEASURE = "29em";

/** Smallest scale for a fixed-width layout on light paper; below it the layout scrolls sideways instead. */
export const MIN_FIT = 0.5;

/** Scale that fits content of `natural` px into `available` px: 1 when it fits, never below `MIN_FIT`. */
export function fitScale(natural: number, available: number): number {
  if (!(natural > available + 1) || available <= 0) return 1;
  return Math.max(MIN_FIT, Math.floor((available / natural) * 1000) / 1000);
}

/**
 * The frame's default font (TASK-016d, ADR-039): mail that names no font of its own, and plain-text mail, read in the
 * app's sans (self-hosted Source Sans 3) with the system sans stack mail clients use as the fallback. A mail's own
 * font-family (kept by the sanitiser, family names only) always wins.
 */
export const MAIL_FONT_FAMILY = `"Source Sans 3", -apple-system, system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
export const MAIL_FONT = `17px/1.6 ${MAIL_FONT_FAMILY}`;

/**
 * The app's own @font-face rules (Source Sans 3 by default) with absolute same-origin URLs, for the frame (its CSP allows fonts from our
 * origin only). Rules pointing anywhere else are left out.
 */
export function appFontFaces(sheets: Iterable<CSSStyleSheet>, origin: string, family = "Source Sans 3"): string {
  const out: string[] = [];
  for (const sheet of sheets) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // a cross-origin sheet cannot be read
    }
    for (const rule of rules) {
      if (!(rule instanceof CSSFontFaceRule) || rule.style.getPropertyValue("font-family").replace(/["']/g, "").trim() !== family) continue;
      const base = sheet.href ?? origin + "/";
      let ok = true;
      const src = rule.style.getPropertyValue("src").replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (_m, _q, url: string) => {
        const abs = new URL(url, base);
        if (abs.origin !== origin) ok = false;
        return `url("${abs.href}")`;
      });
      if (!ok || !src) continue;
      const decl = ["font-style", "font-weight", "font-display", "unicode-range"]
        .map((p) => [p, rule.style.getPropertyValue(p)] as const)
        .filter(([, v]) => v)
        .map(([p, v]) => `${p}: ${v};`)
        .join(" ");
      out.push(`@font-face { font-family: "${family.replace(/["\\]/g, "")}"; src: ${src}; ${decl} }`);
    }
  }
  return out.join("\n");
}

/**
 * The look of a body: uncoloured mail follows the theme; mail with its own colours is adapted in the dark theme unless
 * the reader asked for the original colours (`original`), and on light paper otherwise.
 */
export function mailLook(
  ownColours: boolean,
  theme: "light" | "dark",
  current: { surface?: string; ink?: string } = {},
  original = false,
): MailLook {
  if (ownColours && (theme === "light" || original)) return { mode: "paper", theme, ...PAPER };
  const t = tokens.color[theme];
  return { mode: ownColours ? "adapted" : "theme", theme, background: hex(current.surface, t.surface), ink: hex(current.ink, t.ink) };
}

/** A colour attribute (`bgcolor`, `<font color>`) inside a tag. Text content cannot match: its `<` is escaped. */
const COLOUR_ATTR = /<[a-z][^>]*\s(?:bgcolor|color)\s*=/i;
/** A `style` attribute that sets a text or background colour (not `border-color`). */
const COLOUR_STYLE = /<[a-z][^>]*\sstyle\s*=\s*(?:"(?:[^"]*[;\s])?|'(?:[^']*[;\s])?)(?:color|background(?:-color)?)\s*:/i;

/**
 * True when the sanitised mail (ADR-025: no <style> blocks, so colours can only come from attributes and inline
 * styles) sets any text or background colour.
 */
export function hasOwnColours(html: string): boolean {
  return COLOUR_ATTR.test(html) || COLOUR_STYLE.test(html);
}

/** The wrapper the parent measures: mail cannot style it (no <style> blocks survive the sanitiser, ADR-025). */
export const MAIL_ROOT_ID = "dt-mail";

/**
 * The document a message's HTML renders in (TASK-016, ADR-028). Three layers: the server's sanitiser (ADR-025), the
 * iframe sandbox (no scripts, no forms, no top navigation) and this CSP, which only lets images come from our image
 * proxy and attachment URLs (or data:) and fonts from our origin; the user's own signature (`ownImages`) also its https
 * images. Links are normalised in the browser before the
 * document is built (`normalizeLinks`).
 * Layout (TASK-016b, ADR-034): the content sits in one wrapper the parent measures, so the frame grows to the content
 * and never scrolls inside; content wider than the message (data tables) scrolls sideways inside the wrapper only.
 */
export function mailSrcdoc(html: string, origin: string, look: MailLook = mailLook(false, "light"), fontCss = "", ownImages = false): string {
  const csp = [
    "default-src 'none'",
    // The user's own signature (TASK-041b) shows its https images directly, as the composer's editor does (ADR-067).
    `img-src ${origin}/api/v1/img/ ${origin}/api/v1/attachments/ data:${ownImages ? " https:" : ""}`,
    `font-src ${origin}`,
    "style-src 'unsafe-inline'",
    "media-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  const background = hex(look.background, PAPER.background);
  const ink = hex(look.ink, PAPER.ink);
  const scheme = look.mode === "paper" ? "light" : look.theme;
  const dark = look.mode !== "paper" && look.theme === "dark";
  // Theme mode reads like our text (TASK-016f: 29 em ≤ 72 characters counted on the TASK-016f shots, left-aligned in the full-width pane). Paper keeps
  // the mail's own layout across the reading pane's width (centred or left as its own CSS says); a layout wider than the
  // pane is scaled to fit by the parent (MailFrame).
  const root = look.mode === "theme" ? `max-width: ${TEXT_MEASURE};` : "";
  // Only @font-face rules for our own self-hosted files (built by `appFontFaces`); nothing that could close the style.
  const fonts = /<|\\/.test(fontCss) ? "" : fontCss;
  const shadow = dark || look.mode === "theme" ? `color-mix(in srgb, ${ink} 35%, transparent)` : "rgba(30, 28, 23, 0.3)";
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>
${fonts}
:root { color-scheme: ${scheme}; }
html, body { margin: 0 !important; padding: 0 !important; height: auto !important; background: ${background}; color: ${ink}; overflow: hidden; }
#${MAIL_ROOT_ID} { display: flow-root; overflow-x: auto; overflow-y: hidden; padding: 0; ${root} font: ${MAIL_FONT}; overflow-wrap: break-word; }
img { max-width: 100%; height: auto; }
${look.mode === "theme" && look.theme === "dark" ? `img { background: ${PAPER.background}; }\n` : ""}
/* A blocked remote image keeps its box as an empty frame with a subtle outline and its alt text, like Outlook (the
   placeholder replaces the image in prepareMailHtml; an image still marked blocked is never drawn). */
.dt-ph { display: inline-block; box-sizing: border-box; max-width: 100%; overflow: hidden; vertical-align: middle;
  outline: 1px solid color-mix(in srgb, ${ink} 15%, ${background}); outline-offset: 0; background: transparent !important;
  padding: 3px 8px; text-align: left !important; }
/* The alt text in an inline-block of its own: a link's underline does not reach into it. It keeps 12 px on screen when
   the parent scales a wide layout down (--dt-unzoom, TASK-016f): small scaled text loses contrast to antialiasing. */
.dt-ph > span { display: inline-block; max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  vertical-align: top; color: color-mix(in srgb, ${ink} 70%, transparent) !important; text-decoration: none !important;
  font: 400 calc(12px * var(--dt-unzoom, 1))/1.35 ${MAIL_FONT_FAMILY} !important; }
.dt-ph.dt-alt { padding: 1px 6px; }
img[data-dt-src] { display: none !important; }
table { max-width: 100%; }
/* A table wider than the column scrolls by itself, with a shadow on the edge that has more (covers move with the
   content, shadows stay at the edges) and a thin scrollbar. */
.dt-scroll { overflow-x: auto; overflow-y: hidden; max-width: 100%; scrollbar-width: thin; scrollbar-color: ${shadow} transparent;
  background: linear-gradient(to right, var(--dt-cover, ${background}) 30%, transparent) left / 32px 100% no-repeat local,
    linear-gradient(to left, var(--dt-cover, ${background}) 30%, transparent) right / 32px 100% no-repeat local,
    radial-gradient(farthest-side at 0 50%, ${shadow}, transparent) left / 12px 100% no-repeat scroll,
    radial-gradient(farthest-side at 100% 50%, ${shadow}, transparent) right / 12px 100% no-repeat scroll; }
a { color: ${ink}; }
#${MAIL_ROOT_ID} > :first-child { margin-top: 0; }
#${MAIL_ROOT_ID} > :last-child { margin-bottom: 0; }
</style></head><body><div id="${MAIL_ROOT_ID}">${html}</div></body></html>`;
}

/**
 * Every link opens in a new tab without opener or referrer, whatever the mail says: a link's own `target="_self"`
 * would otherwise load a third-party page inside the reading pane (outside our CSP), and its own `referrerpolicy`
 * would send the app URL. DOMParser builds an inert document: nothing in it runs or loads.
 */
export function normalizeLinks(html: string, parser: DOMParser = new DOMParser()): string {
  const doc = parser.parseFromString(html, "text/html");
  for (const el of doc.querySelectorAll("[referrerpolicy]")) el.removeAttribute("referrerpolicy");
  for (const el of doc.querySelectorAll("[ping]")) el.removeAttribute("ping");
  for (const a of doc.querySelectorAll("a, area")) {
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer nofollow");
  }
  for (const f of doc.querySelectorAll("form")) f.setAttribute("target", "_blank");
  return doc.body.innerHTML;
}

/** A pixel size from an attribute (`48`, `48px`) or an inline style value; null for percentages and other units. */
const px = (value: string | null | undefined) => {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(px)?\s*$/i.exec(value ?? "");
  return m ? Number(m[1]) : null;
};

/** Marks the placeholder of a blocked remote image (mail cannot set classes: the sanitiser keeps none, ADR-025). */
export const PLACEHOLDER_CLASS = "dt-ph";

/**
 * A blocked remote image becomes an empty box of the size its sender gave it, with a subtle outline and its alt text,
 * like Outlook (TASK-016d): a `<span>` with the image's own inline style (display, radius, margins) plus its width and
 * the aspect ratio from the width/height attributes or inline pixel sizes (a percentage width stays and the ratio gives
 * the height). A span, not the image itself: Chrome would draw a broken-image icon in it. Trackers (2 px or less) and
 * images with neither a size nor alt text are removed; alt text without a size shows as a small label.
 */
export function blockedImagePlaceholder(img: HTMLImageElement): void {
  const w = px(img.style.width) ?? px(img.getAttribute("width"));
  const h = px(img.style.height) ?? px(img.getAttribute("height"));
  const alt = (img.getAttribute("alt") ?? "").trim();
  if ((w !== null && w <= 2) || (h !== null && h <= 2) || (!alt && (w === null || h === null) && !img.style.width)) {
    img.remove();
    return;
  }
  const box = img.ownerDocument.createElement("span");
  box.className = PLACEHOLDER_CLASS;
  box.setAttribute("style", img.getAttribute("style") ?? "");
  for (const attr of ["align", "title"]) if (img.hasAttribute(attr)) box.setAttribute(attr, img.getAttribute(attr)!);
  if (alt) {
    box.setAttribute("role", "img");
    box.setAttribute("aria-label", alt);
    const label = img.ownerDocument.createElement("span");
    label.textContent = alt;
    box.append(label);
  } else box.setAttribute("aria-hidden", "true");
  if (w !== null && h !== null) {
    if (!box.style.width) box.style.width = `${w}px`;
    box.style.aspectRatio = `${w} / ${h}`;
    box.style.height = "auto";
  } else if (!img.style.width) box.classList.add("dt-alt");
  img.replaceWith(box);
}

/**
 * Message HTML as the frame shows it (TASK-016b): links normalised (`normalizeLinks`), every outermost table (unless it
 * floats) in its own sideways scroller, so a table wider than the message scrolls by itself while the text around it
 * stays put; and whether the mail sets any colour, read from the parsed elements (attributes and inline styles) with
 * the markup check as a second net.
 */
export function prepareMailHtml(html: string, parser: DOMParser = new DOMParser()): { html: string; ownColours: boolean } {
  const doc = parser.parseFromString(normalizeLinks(html, parser), "text/html");
  // Hidden on purpose (TASK-016d): the sanitiser drops it now; bodies stored before kept the remnants (zero sizes).
  for (const el of doc.body.querySelectorAll<HTMLElement>("[style], [hidden]")) {
    if (el.isConnected && isHiddenStyle(el.getAttribute("style"), el.hasAttribute("hidden"))) el.remove();
  }
  for (const img of doc.body.querySelectorAll<HTMLImageElement>("img[data-dt-src]")) blockedImagePlaceholder(img);
  for (const table of doc.querySelectorAll("table")) {
    if (table.parentElement?.closest("table")) continue;
    if (/^(left|right)$/i.test(table.getAttribute("align") ?? "")) continue; // a float keeps flowing beside the text
    const box = doc.createElement("div");
    box.className = "dt-scroll";
    table.replaceWith(box);
    box.append(table);
  }
  let ownColours = false;
  for (const el of doc.body.querySelectorAll<HTMLElement>("*")) {
    if (el.hasAttribute("bgcolor") || el.hasAttribute("color") || el.style.color || el.style.backgroundColor || el.style.background) {
      ownColours = true;
      break;
    }
  }
  const out = doc.body.innerHTML;
  return { html: out, ownColours: ownColours || hasOwnColours(out) };
}
