// Image rewriting for stored mail HTML (TASK-031). The input is the worker's sanitised HTML (ADR-025, sanitize-html):
// every tag is serialised by it, attribute values are double-quoted with `&`, `<`, `>` and `"` escaped, and text has
// `<` and `>` escaped. So `<img` only starts a real tag and `>` only ends one. Remote images carry their URL in
// `data-dt-src` (nothing loads), inline parts are `src="cid:…"`. Pure string code: no DOM, no Node APIs.

export interface ImageRewrite {
  /** Remote image URL → the URL to load it through, or null to keep it blocked. Omitted: every remote image stays blocked. */
  remote?: (url: string) => string | null;
  /** Content-ID of a `cid:` image (decoded, without `cid:`) → URL of the inline part, or null to drop its `src`. */
  cid?: (contentId: string) => string | null;
}

const IMG = /<img\b([^>]*?)(\s*\/)?>/gi;
const ATTRS_SHAPE = /^(\s+[^\s"'<>/=]+(="[^"]*")?)*\s*$/;
const ATTR = /\s+([^\s"'<>/=]+)(?:="([^"]*)")?/g;

function decodeAttr(value: string): string {
  return value.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/gi, (whole, ent: string) => {
    const e = ent.toLowerCase();
    if (e === "amp") return "&";
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    const code = e.startsWith("#x") ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

const encodeAttr = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function decodeCid(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Rewrites `<img>` tags of sanitised mail HTML: a remote image (`data-dt-src`) gets `src` from `remote` when it returns
 * a URL (the `data-dt-src` attribute is removed), else stays blocked; a `cid:` image gets `src` from `cid`, or loses
 * its `src` when there is no such part. A tag whose attributes do not have the sanitiser's shape is left unchanged
 * (remote images in it stay blocked). Everything outside `<img>` tags is returned as it was.
 */
export function rewriteMailImages(html: string, rewrite: ImageRewrite): string {
  return html.replace(IMG, (tag, attrText: string, selfClose: string | undefined) => {
    if (!ATTRS_SHAPE.test(attrText)) return tag;
    const attrs: [string, string | null][] = [];
    for (const m of attrText.matchAll(ATTR)) attrs.push([m[1]!.toLowerCase(), m[2] === undefined ? null : decodeAttr(m[2])]);
    const get = (name: string) => attrs.find(([n]) => n === name)?.[1] ?? null;
    let out = attrs;
    let changed = false;
    const remoteUrl = get("data-dt-src");
    const src = get("src");
    if (remoteUrl !== null && rewrite.remote) {
      const url = rewrite.remote(remoteUrl);
      if (url !== null) {
        out = [...out.filter(([n]) => n !== "data-dt-src" && n !== "src"), ["src", url]];
        changed = true;
      }
    } else if (src !== null && /^cid:/i.test(src) && rewrite.cid) {
      const url = rewrite.cid(decodeCid(src.slice(4)));
      out = out.filter(([n]) => n !== "src");
      if (url !== null) out.push(["src", url]);
      changed = true;
    }
    if (!changed) return tag;
    return `<img${out.map(([n, v]) => (v === null ? ` ${n}` : ` ${n}="${encodeAttr(v)}"`)).join("")}${selfClose ? " /" : ""}>`;
  });
}
