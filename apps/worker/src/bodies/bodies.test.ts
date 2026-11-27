import type { MessageStructureObject } from "imapflow";
import { describe, expect, it } from "vitest";
import { makeSnippet } from "./fetch.js";
import { sanitizeMailHtml } from "./sanitize.js";
import { planBody } from "./structure.js";

const n = (type: string, extra: Partial<MessageStructureObject> = {}): MessageStructureObject => ({ type, size: 10, ...extra });

describe("planBody", () => {
  it("single text part: body 1 with the message header", () => {
    expect(planBody(n("text/plain"))).toEqual({ plain: [{ type: "text/plain", header: "HEADER", body: "1", size: 10 }], html: [], attachments: [] });
  });
  it("alternative: first plain, last html; nothing else downloaded", () => {
    const p = planBody(n("multipart/alternative", { childNodes: [n("text/plain", { part: "1" }), n("text/html", { part: "2" })] }));
    expect(p.plain.map((x) => x.body)).toEqual(["1"]);
    expect(p.html.map((x) => [x.header, x.body])).toEqual([["2.MIME", "2"]]);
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
    expect([...p.plain, ...p.html].map((x) => x.body)).toEqual(["1.1"]);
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
    expect(makeSnippet(null)).toBeNull();
  });
});
