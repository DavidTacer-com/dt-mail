import { rewriteMailImages } from "@dt-mail/core";
import type { MessageStructureObject } from "imapflow";
import { describe, expect, it } from "vitest";
import { capTags, makeSnippet, MAX_HTML_TAGS } from "./fetch.js";
import { sanitizeMailHtml } from "./sanitize.js";
import { planBody } from "./structure.js";

const n = (type: string, extra: Partial<MessageStructureObject> = {}): MessageStructureObject => ({ type, size: 10, ...extra });

describe("planBody", () => {
  it("single text part: body 1 with the message header", () => {
    const part = { type: "text/plain", header: "HEADER", body: "1", size: 10 };
    expect(planBody(n("text/plain"))).toEqual({ plain: [part], display: [part], attachments: [] });
  });
  it("alternative: first plain, last html; nothing else downloaded", () => {
    const p = planBody(n("multipart/alternative", { childNodes: [n("text/plain", { part: "1" }), n("text/html", { part: "2" })] }));
    expect(p.plain.map((x) => x.body)).toEqual(["1"]);
    expect(p.display.map((x) => [x.header, x.body])).toEqual([["2.MIME", "2"]]);
  });
  it("mixed with related html + cid image + attachments: only text parts are fetched", () => {
    const p = planBody(
      n("multipart/mixed", {
        childNodes: [
          n("multipart/related", { part: "1", childNodes: [n("text/html", { part: "1.1" }), n("image/png", { part: "1.2", id: "<i@h>" })] }),
          n("application/pdf", { part: "2", disposition: "attachment", dispositionParameters: { filename: "a.pdf" } }),
          n("text/plain", { part: "3", parameters: { name: "notes.txt" } }),
          n("application/pkcs7-signature", { part: "4" }),
        ],
      }),
    );
    expect([...p.plain, ...p.display].map((x) => x.body)).toEqual(["1.1"]);
    expect(p.attachments.map((a) => [a.partId, a.mime, a.filename, a.inline, a.contentId])).toEqual([
      ["1.2", "image/png", null, true, "i@h"],
      ["2", "application/pdf", "a.pdf", false, null],
      ["3", "text/plain", "notes.txt", false, null],
    ]);
  });
  it("an attached text file and an inline-disposed named text part", () => {
    const p = planBody(
      n("multipart/mixed", {
        childNodes: [n("text/plain", { part: "1" }), n("text/plain", { part: "2", disposition: "inline", dispositionParameters: { filename: "x.txt" } }), n("text/html", { part: "3", disposition: "attachment" })],
      }),
    );
    expect(p.plain.map((x) => x.body)).toEqual(["1", "2"]);
    expect(p.attachments.map((a) => a.partId)).toEqual(["3"]);
  });
  it("unchosen alternatives (AMP, watch-html) are neither body nor attachment; a named file inside one is listed", () => {
    const p = planBody(
      n("multipart/alternative", {
        childNodes: [
          n("text/plain", { part: "1" }),
          n("text/x-amp-html", { part: "2" }),
          n("text/watch-html", { part: "3" }),
          n("multipart/related", { part: "4", childNodes: [n("text/html", { part: "4.1" }), n("image/png", { part: "4.2", id: "<i@h>" })] }),
          n("multipart/mixed", { part: "5", childNodes: [n("text/enriched", { part: "5.1" }), n("application/pdf", { part: "5.2", parameters: { name: "f.pdf" } })] }),
        ],
      }),
    );
    expect(p.plain.map((x) => x.body)).toEqual(["1"]);
    expect(p.display.map((x) => x.body)).toEqual(["4.1"]);
    expect(p.attachments.map((a) => a.partId)).toEqual(["4.2", "5.2"]);
  });
  it("a plain footer next to an HTML body is part of the HTML view, in order", () => {
    const p = planBody(
      n("multipart/mixed", {
        childNodes: [n("multipart/alternative", { part: "1", childNodes: [n("text/plain", { part: "1.1" }), n("text/html", { part: "1.2" })] }), n("text/plain", { part: "2" })],
      }),
    );
    expect(p.plain.map((x) => x.body)).toEqual(["1.1", "2"]);
    expect(p.display.map((x) => x.body)).toEqual(["1.2", "2"]);
  });
  it("a text part with an unknown disposition is an attachment, not a body mailparser would drop", () => {
    const p = planBody(n("multipart/mixed", { childNodes: [n("text/plain", { part: "1" }), n("text/plain", { part: "2", disposition: "x-body" })] }));
    expect(p.plain.map((x) => x.body)).toEqual(["1"]);
    expect(p.attachments.map((a) => a.partId)).toEqual(["2"]);
  });
  it("embedded message and calendar are attachments; a bare PDF message is attachment 1", () => {
    const p = planBody(n("multipart/mixed", { childNodes: [n("message/rfc822", { part: "1" }), n("text/calendar", { part: "2" })] }));
    expect(p.attachments.map((a) => a.mime)).toEqual(["message/rfc822", "text/calendar"]);
    expect(planBody(n("application/pdf")).attachments).toEqual([expect.objectContaining({ partId: "1", mime: "application/pdf" })]);
  });
});

describe("sanitizeMailHtml", () => {
  const s = (h: string) => sanitizeMailHtml(h).html;
  it.each([
    ["script", "<p>a<script>alert(1)</script></p>", "alert"],
    ["event handler", '<p onclick="x()">a</p>', "onclick"],
    ["javascript: link", '<a href="javascript:alert(1)">a</a>', "javascript"],
    ["vbscript/data link", '<a href="data:text/html,<b>x</b>">a</a>', "data:"],
    ["form", '<form action="https://e"><input name="p"><button>go</button></form>', "<input"],
    ["iframe", '<iframe src="https://e"></iframe>', "iframe"],
    ["object/embed", '<object data="x"></object><embed src="y">', "embed"],
    ["style block", "<style>body{background:url(https://t)}</style><p>a</p>", "url("],
    ["css url()", '<div style="background-image:url(https://t/x.gif)">a</div>', "url("],
    ["css expression", '<div style="width:expression(alert(1))">a</div>', "expression"],
    ["meta refresh", '<meta http-equiv="refresh" content="0;url=https://e">', "refresh"],
    ["svg with script", '<svg><script>alert(1)</script></svg>', "alert"],
    ["protocol-relative image", '<img src="//t.example/p.gif">', "t.example"],
    ["forged data-dt-src on a local image", '<img data-dt-src="https://forged" src="cid:x">', "forged"],
    ["relative link (would resolve against the app)", '<a href="/api/v1/session/logout">x</a>', "/api/v1"],
    ["query-only link", '<a href="?a=1">x</a>', "?a=1"],
    ["background image shorthand", '<td style="background: url(https://t/x.gif)">x</td>', "url("],
  ])("removes %s", (_label, input, forbidden) => {
    expect(s(input)).not.toContain(forbidden);
  });
  it("moves remote images to data-dt-src and counts them; keeps cid and small data images", () => {
    const r = sanitizeMailHtml('<img src="https://t.example/a.gif"><img src="HTTP://t.example/b.gif"><img src="cid:c@h"><img src="data:image/png;base64,iVBORw0KGgo=">');
    expect(r.remoteImages).toBe(2);
    expect(r.html).toContain('data-dt-src="https://t.example/a.gif"');
    expect(r.html).not.toMatch(/ src="https?:/i);
    expect(r.html).toContain('src="cid:c@h"');
    expect(r.html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
  });
  it("keeps absolute, mailto and anchor links; background colours and font shorthands", () => {
    const out = s('<a href=" https://ok.example/x ">a</a><a href="mailto:a@h">b</a><a href="#top">c</a><div style="background: #fff; font: 12px/1.5 Arial">d</div>');
    expect(out).toContain('href="https://ok.example/x"');
    expect(out).toContain('href="mailto:a@h"');
    expect(out).toContain('href="#top"');
    expect(out).toContain('style="background:#fff;font:12px/1.5 Arial"');
  });
  it("keeps formatting, tables, safe inline styles and links (with rel and target)", () => {
    const out = s('<table border="1"><tr><td style="color: #333; padding: 4px">x</td></tr></table><a href="https://ok.example/">y</a><b>z</b>');
    expect(out).toContain('<td style="color:#333;padding:4px">x</td>');
    expect(out).toContain('<a href="https://ok.example/" target="_blank" rel="noopener noreferrer nofollow">y</a>');
    expect(out).toContain("<b>z</b>");
  });
});

describe("makeSnippet", () => {
  it("drops quotes, attribution lines and the signature, collapses whitespace, caps at 200", () => {
    expect(makeSnippet("Hi Ana,\n\n  thanks!\nOn Mon, 2 Nov 2026 Bob wrote:\n> old text\n-- \nBob\nPhone")).toBe("Hi Ana, thanks!");
    expect(makeSnippet("x".repeat(500))).toHaveLength(200);
    expect(makeSnippet("> only quoted")).toBeNull();
    expect(makeSnippet("Odgovor.\nV pon., 2. nov. 2026 je oseba Ana <a@h> napisal(a):\n> star")).toBe("Odgovor.");
    expect(makeSnippet("Reply\n-----Original Message-----\nFrom: x")).toBe("Reply");
    expect(makeSnippet(null)).toBeNull();
  });
});

describe("sanitised HTML through the API's image rewriter (@dt-mail/core rewriteMailImages)", () => {
  // The rewriter relies on sanitize-html's serialisation (double quotes, escaped attribute values); hostile input here.
  const hostile = [
    `<img src="https://t.example/a.png?x=1&y=2" alt='a"b>c' title="<img src=x onerror=alert(1)>">`,
    `<p title="&quot;><img src=cid:evil>">text &lt;img src="cid:logo@x"&gt;</p>`,
    `<IMG SRC="HTTPS://T.example/B.png" onerror="alert(1)"><img src = "cid:logo%40x" >`,
    `<img src="javascript:alert(1)"><img src="data:image/png;base64,AAAA"><img data-dt-src="https://forged.example/">`,
  ].join("");

  it("finds exactly the remote and cid images, and the result has no script vector", () => {
    const { html, remoteImages } = sanitizeMailHtml(hostile);
    const remotes: string[] = [];
    const cids: string[] = [];
    const out = rewriteMailImages(html, {
      remote: (u) => (remotes.push(u), `/img/${remotes.length}`),
      cid: (c) => (cids.push(c), c === "logo@x" ? "/att/1" : null),
    });
    expect(remoteImages).toBe(2);
    expect(remotes).toEqual(["https://t.example/a.png?x=1&y=2", "HTTPS://T.example/B.png"]);
    expect(cids).toEqual(["logo@x"]);
    expect(out).toContain('<img alt="a&quot;b&gt;c" title="&lt;img src=x onerror=alert(1)&gt;" src="/img/1" />');
    expect(out).toContain('<img src="/att/1" />');
    expect(out).toContain('src="data:image/png;base64,AAAA"');
    // Outside quoted values (which hold escaped text only): no handler, no script URL, no forged remote URL.
    const outsideValues = out.replace(/"[^"]*"/g, '""');
    expect(outsideValues).not.toMatch(/onerror|javascript/i);
    expect(out).not.toMatch(/javascript:|forged/i);
    // The escaped text and attribute stay text: no new tag appeared.
    expect(out.match(/<img/g)).toHaveLength(6);
  });
});

describe("received HTML budget (TASK-012-2)", () => {
  it("capTags cuts before the tag over the limit; at the limit nothing is cut", () => {
    expect(capTags("<a><b>x</b></a>", 4)).toBeNull();
    expect(capTags("<a><b>x</b></a>", 3)).toBe("<a><b>x</b>");
    expect(capTags("no tags", 0)).toBeNull();
    expect(capTags("<i>", 0)).toBe("");
  });

  it("160 000 unclosed nested tags are cut to the budget and sanitised quickly", () => {
    const hostile = "<b>".repeat(160_000) + "end";
    const started = Date.now();
    const capped = capTags(hostile, MAX_HTML_TAGS)!;
    const { html } = sanitizeMailHtml(capped);
    const ms = Date.now() - started;
    expect(capped.length).toBe(MAX_HTML_TAGS * 3);
    expect(html.startsWith("<b><b>")).toBe(true);
    // Uncapped this takes ~10 s; the budget keeps one mail far below a body run's patience.
    expect(ms).toBeLessThan(3000);
  });
});
