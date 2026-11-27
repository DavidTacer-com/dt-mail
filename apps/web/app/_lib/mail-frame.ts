/**
 * The document a message's HTML renders in (TASK-016, ADR-028). Two layers sit behind the server's sanitiser
 * (ADR-025): the iframe sandbox (no scripts, no forms, no top navigation) and this CSP, which only lets images and
 * fonts come from our own origin (the signed proxy and attachment URLs) or data: URLs. Mail keeps its own colours on
 * a light page; our reading typography is the default for mail without styles.
 */
export function mailSrcdoc(html: string, origin: string): string {
  const csp = [
    "default-src 'none'",
    `img-src ${origin} data:`,
    `font-src ${origin}`,
    "style-src 'unsafe-inline'",
    "media-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>
:root { color-scheme: light; }
html, body { margin: 0; padding: 0; background: #FBF9F4; color: #1E1C17; }
body { font: 17px/1.65 Literata, Georgia, serif; overflow-wrap: anywhere; max-width: 42em; }
img { max-width: 100%; height: auto; }
img[data-dt-src] { display: none; }
table { max-width: 100%; }
a { color: #1E1C17; }
p:first-child { margin-top: 0; }
</style></head><body>${html}</body></html>`;
}
