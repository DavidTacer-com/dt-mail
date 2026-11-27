/**
 * The document a message's HTML renders in (TASK-016, ADR-028). Three layers: the server's sanitiser (ADR-025), the
 * iframe sandbox (no scripts, no forms, no top navigation) and this CSP, which only lets images come from our image
 * proxy and attachment URLs (or data:) and fonts from our origin. Links are normalised in the browser before the
 * document is built (`normalizeLinks`). Mail keeps its own colours on a light page with our reading typography as the
 * default for mail without styles.
 */
export function mailSrcdoc(html: string, origin: string): string {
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
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>
:root { color-scheme: light; }
html { height: auto; }
html, body { margin: 0; background: #FBF9F4; color: #1E1C17; }
body { padding: 24px; font: 17px/1.65 Literata, Georgia, serif; overflow-wrap: anywhere; }
@media (max-width: 480px) { body { padding: 16px; } }
img { max-width: 100%; height: auto; }
img[data-dt-src] { display: none; }
table { max-width: 100%; }
a { color: #1E1C17; }
body > :first-child { margin-top: 0; }
body > :last-child { margin-bottom: 0; }
</style></head><body>${html}</body></html>`;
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
