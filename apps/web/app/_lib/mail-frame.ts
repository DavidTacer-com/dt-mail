import { tokens } from "@dt-mail/tokens";

/**
 * How a message body is painted (TASK-016b). `theme`: mail that sets no colours of its own reads like the rest of the
 * app, in the app's surface and ink (dark in dark mode). `paper`: mail that brings its own colours keeps them, on a calm
 * light paper across the message width; we never invert or rewrite a sender's colours.
 */
export interface MailLook {
  mode: "theme" | "paper";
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

export function mailLook(ownColours: boolean, theme: "light" | "dark", current: { surface?: string; ink?: string } = {}): MailLook {
  if (ownColours) return { mode: "paper", theme, ...PAPER };
  const t = tokens.color[theme];
  return { mode: "theme", theme, background: hex(current.surface, t.surface), ink: hex(current.ink, t.ink) };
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
 * proxy and attachment URLs (or data:) and fonts from our origin. Links are normalised in the browser before the
 * document is built (`normalizeLinks`).
 * Layout (TASK-016b, ADR-034): the content sits in one wrapper the parent measures, so the frame grows to the content
 * and never scrolls inside; content wider than the message (data tables) scrolls sideways inside the wrapper only.
 */
export function mailSrcdoc(html: string, origin: string, look: MailLook = mailLook(false, "light")): string {
  const csp = [
    "default-src 'none'",
    `img-src ${origin}/api/v1/img/ ${origin}/api/v1/attachments/ data:`,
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
  // Theme mode reads like our text (one column of ≈ 66 characters); paper keeps the mail's own layout across the
  // message width, with room around it only where the paper differs from the app's surface (dark theme).
  const root =
    look.mode === "theme"
      ? "max-width: 560px; padding: 0;"
      : look.theme === "dark"
        ? "padding: 20px;"
        : "padding: 0;";
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>
:root { color-scheme: ${scheme}; }
html, body { margin: 0 !important; padding: 0 !important; height: auto !important; background: ${background}; color: ${ink}; overflow: hidden; }
#${MAIL_ROOT_ID} { display: flow-root; overflow-x: auto; overflow-y: hidden; ${root} font: 17px/1.65 Literata, Georgia, serif; overflow-wrap: break-word; }
${look.mode === "paper" && look.theme === "dark" ? `@media (max-width: 480px) { #${MAIL_ROOT_ID} { padding: 16px 12px; } }\n` : ""}img { max-width: 100%; height: auto; }
img[data-dt-src] { display: none !important; }
table { max-width: 100%; }
.dt-scroll { overflow-x: auto; overflow-y: hidden; max-width: 100%; }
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

/**
 * Message HTML as the frame shows it (TASK-016b): links normalised (`normalizeLinks`), and every outermost table in its
 * own sideways scroller, so a table wider than the message scrolls by itself while the text around it stays put.
 */
export function prepareMailHtml(html: string, parser: DOMParser = new DOMParser()): string {
  const doc = parser.parseFromString(normalizeLinks(html, parser), "text/html");
  for (const table of doc.querySelectorAll("table")) {
    if (table.parentElement?.closest("table")) continue;
    const box = doc.createElement("div");
    box.className = "dt-scroll";
    table.replaceWith(box);
    box.append(table);
  }
  return doc.body.innerHTML;
}
