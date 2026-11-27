import { describe, expect, it } from "vitest";
import { rewriteMailImages } from "./mail-html.js";

const remote = (url: string) => `/img/${encodeURIComponent(url)}`;
const cid = (id: string) => (id === "logo@x" ? "/att/1" : null);

describe("rewriteMailImages", () => {
  it("leaves remote images blocked without a remote rewriter, rewrites cid images", () => {
    const html = '<p>a &lt;img src="x"&gt;</p><img data-dt-src="https://t.example/p.gif?a=1&amp;b=2" alt="x" /><img src="cid:logo@x" width="10" />';
    expect(rewriteMailImages(html, { cid })).toBe(
      '<p>a &lt;img src="x"&gt;</p><img data-dt-src="https://t.example/p.gif?a=1&amp;b=2" alt="x" /><img width="10" src="/att/1" />',
    );
  });

  it("shows remote images through the rewriter with the decoded URL; null keeps one blocked", () => {
    const seen: string[] = [];
    const html = '<img data-dt-src="https://t.example/p.gif?a=1&amp;b=&quot;2&quot;" /><img data-dt-src="https://blocked.example/x" />';
    const out = rewriteMailImages(html, {
      remote: (u) => {
        seen.push(u);
        return u.includes("blocked") ? null : `/img/tok?x=1&y=2`;
      },
    });
    expect(seen).toEqual(['https://t.example/p.gif?a=1&b="2"', "https://blocked.example/x"]);
    expect(out).toBe('<img src="/img/tok?x=1&amp;y=2" /><img data-dt-src="https://blocked.example/x" />');
  });

  it("drops the src of an unknown cid and decodes percent-encoded cids (RFC 2392)", () => {
    expect(rewriteMailImages('<img src="cid:logo%40x"><img src="CID:nope">', { cid })).toBe('<img src="/att/1"><img>');
    expect(rewriteMailImages('<img src="cid:%E0%A4%A">', { cid: (id) => `/a/${id}` })).toBe('<img src="/a/%E0%A4%A">');
  });

  it("never lets a rewritten value break out of its attribute", () => {
    const out = rewriteMailImages('<img data-dt-src="https://x.example/a" />', { remote: () => '"><script>alert(1)</script>' });
    expect(out).toBe('<img src="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;" />');
  });

  it("leaves tags that do not have the sanitiser's shape unchanged, and other tags alone", () => {
    for (const html of ["<img data-dt-src='https://x.example/a'>", '<img data-dt-src=https://x.example/a>', '<img src="cid:logo@x" onerror=x>']) {
      expect(rewriteMailImages(html, { remote, cid })).toBe(html);
    }
    expect(rewriteMailImages('<image src="cid:logo@x"><imgx src="cid:logo@x">', { cid })).toBe('<image src="cid:logo@x"><imgx src="cid:logo@x">');
    expect(rewriteMailImages("", { remote, cid })).toBe("");
  });

  it("decodes numeric entities in URLs and keeps invalid code points as they were", () => {
    const seen: string[] = [];
    rewriteMailImages('<img data-dt-src="https://x.example/&#x61;&#98;&#xD800;&#0;">', { remote: (u) => (seen.push(u), null) });
    expect(seen).toEqual(["https://x.example/ab&#xD800;&#0;"]);
  });
});
