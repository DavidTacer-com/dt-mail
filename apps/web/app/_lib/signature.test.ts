import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { imageSource, quoteBlock, quoteStart, settled, signatureFor, signatureHead, signatureLink } from "./compose";
import { mailExtensions, unmarkPasted } from "./editor-schema";
import { plainText } from "./plain-text";
import { removedAnything, removedNames, signatureBytes, SIGNATURE_HTML_MAX_BYTES, SIGNATURE_INPUT_MAX, SIGNATURE_MAX_BYTES } from "./signature";

// TASK-041: which signature goes where, when "Od" may swap it, and the readable text/plain part.

const ids = {
  both: { signatureHtml: "<p>S</p>", signatureOnNew: true, signatureOnReply: true },
  newOnly: { signatureHtml: "<p>S</p>", signatureOnNew: true, signatureOnReply: false },
  replyOnly: { signatureHtml: "<p>S</p>", signatureOnNew: false, signatureOnReply: true },
  none: { signatureHtml: null, signatureOnNew: true, signatureOnReply: true },
};

describe("signatureFor", () => {
  it("follows the identity's options per kind of message", () => {
    expect([signatureFor(ids.both, "new"), signatureFor(ids.both, "reply")]).toEqual(["<p>S</p>", "<p>S</p>"]);
    expect([signatureFor(ids.newOnly, "new"), signatureFor(ids.newOnly, "reply")]).toEqual(["<p>S</p>", ""]);
    expect([signatureFor(ids.replyOnly, "new"), signatureFor(ids.replyOnly, "reply")]).toEqual(["", "<p>S</p>"]);
    expect([signatureFor(ids.none, "new"), signatureFor(undefined, "reply")]).toEqual(["", ""]);
  });
});

describe("signatureHead (is the inserted block still untouched?)", () => {
  const quote = "<blockquote><p>Q</p></blockquote>";
  it("new message: the text above it, or null once the block changed", () => {
    expect(signatureHead("<p>Hi</p><p>S</p>", { html: "<p>S</p>", tail: "" })).toBe("<p>Hi</p>");
    expect(signatureHead("<p>Hi</p><p>S!</p>", { html: "<p>S</p>", tail: "" })).toBeNull();
    // An empty signature: everything is the head.
    expect(signatureHead("<p></p>", { html: "", tail: "" })).toBe("<p></p>");
  });
  it("reply: the empty paragraph TipTap adds after the quote, before or after the start was recorded, does not count", () => {
    for (const tail of [quote, `${quote}<p></p>`])
      for (const html of [`<p></p><p>S</p>${quote}`, `<p></p><p>S</p>${quote}<p></p>`]) expect(signatureHead(html, { html: "<p>S</p>", tail })).toBe("<p></p>");
    expect(signatureHead(`<p></p><p>S</p>${quote}<p>after</p>`, { html: "<p>S</p>", tail: quote })).toBeNull();
    expect(signatureHead(`<p></p><p>X</p>${quote}`, { html: "<p>S</p>", tail: quote })).toBeNull();
  });
  it("settled strips TipTap's trailing paragraphs only after a quote or a block that is not a paragraph", () => {
    expect(settled("<p>a</p><p></p><p></p>", "x")).toBe("<p>a</p>");
    expect(settled("<p>a</p><p></p>", "")).toBe("<p>a</p><p></p>");
    expect(settled('<p></p><div data-dt-signature="html"><table></table></div><p></p>', "")).toBe('<p></p><div data-dt-signature="html"><table></table></div>');
    expect(settled("<ul><li><p>a</p></li></ul><p></p>", "")).toBe("<ul><li><p>a</p></li></ul>");
  });
  it("an HTML signature block at the end of a new message: the trailing paragraph, recorded or not, does not count", () => {
    const block = '<div data-dt-signature="html"><table><tr><td>S</td></tr></table></div>';
    for (const recorded of [block, `${block}<p></p>`])
      for (const html of [`<p>Hi</p>${block}`, `<p>Hi</p>${block}<p></p>`]) expect(signatureHead(html, { html: recorded, tail: "" })).toBe("<p>Hi</p>");
    expect(signatureHead(`<p>Hi</p>${block}<p>after</p>`, { html: block, tail: "" })).toBeNull();
  });
});

describe("imageSource and signatureLink", () => {
  it("images: https with a real host only", () => {
    expect(imageSource(" https://primer.example/logo.png ")).toBe("https://primer.example/logo.png");
    for (const bad of ["http://primer.example/a.png", "data:image/png;base64,AAAA", "javascript:alert(1)", "https://localhost/a.png", "//primer.example/a.png", "", `https://p.example/${"a".repeat(2050)}`])
      expect(imageSource(bad), bad).toBeNull();
  });
  it("links: https and mailto only", () => {
    expect(signatureLink("primer.example")).toBe("https://primer.example/");
    expect(signatureLink("ana@primer.example")).toBe("mailto:ana@primer.example");
    expect(signatureLink("http://primer.example")).toBeNull();
    expect(signatureLink("tel:+38600000000")).toBeNull();
  });
  it("size in UTF-8 bytes against the api's limit", () => {
    expect(signatureBytes("Šč")).toBe(4);
    expect(SIGNATURE_MAX_BYTES).toBe(10_240);
  });
});

describe("plainText (the text/plain part)", () => {
  const schema = getSchema(mailExtensions);
  const p = (...c: Parameters<typeof schema.node>[2][]) => schema.node("paragraph", null, c.flat() as never);
  const text = (t: string, href?: string) => schema.text(t, href ? [schema.marks.link!.create({ href })] : []);
  const doc = (...blocks: ReturnType<typeof p>[]) => schema.node("doc", null, blocks);

  it("as TipTap's getText: the separator before every block but the first, a line break as a new line", () => {
    const d = doc(p(), p(text("Ana"), schema.node("hardBreak"), text("Primer")), schema.node("blockquote", null, [p(text("Q"))]));
    expect(plainText(d)).toBe("\n\nAna\nPrimer\n\n\n\nQ");
  });

  it("a link keeps its address after its text unless the text is the address", () => {
    const d = doc(p(text("splet", "https://primer.example/"), text(" · "), text("https://primer.example", "https://primer.example/"), text(" · "), text("pošta", "mailto:ana@primer.example"), text(" "), text("ana@primer.example", "mailto:ana@primer.example")));
    expect(plainText(d)).toBe("splet <https://primer.example/> · https://primer.example · pošta <ana@primer.example> ana@primer.example");
  });

  it("a link split by formatting is one link; a link at the end of a block closes there", () => {
    const bold = schema.marks.bold!.create();
    const link = schema.marks.link!.create({ href: "https://p.example/" });
    const d = doc(p(schema.text("Pri", [link]), schema.text("mer", [link, bold])), p(text("x")));
    expect(plainText(d)).toBe("Primer <https://p.example/>\n\nx");
  });

  it("an image is its alt text in brackets, nothing without one", () => {
    const img = (alt: string | null) => schema.node("image", { src: "https://p.example/l.png", alt });
    expect(plainText(doc(p(text("A"), img("Logo"), img(null))))).toBe("A[Logo]");
  });
});

// TASK-041b: HTML signatures go in as one marked block; their text part follows the api's rules.
describe("HTML signatures", () => {
  const table = '<table cellpadding="0"><tr><td><img src="https://p.example/l.png" alt="Logo"></td><td><b>Ana Zgled</b><br><a href="tel:+38610000000">01 000 00 00</a></td></tr></table>';
  const html = { signatureHtml: table, signatureMode: "html" as const, signatureOnNew: true, signatureOnReply: false };

  it("signatureFor wraps an HTML signature in its marked block, by the same options", () => {
    expect(signatureFor(html, "new")).toBe(`<div data-dt-signature="html">${table}</div>`);
    expect(signatureFor(html, "reply")).toBe("");
    expect(signatureFor({ ...html, signatureMode: "simple" }, "new")).toBe(table);
  });

  it("the editor's schema parses the block as one htmlSignature node holding the HTML, and pasted HTML never becomes one", () => {
    const schema = getSchema(mailExtensions);
    expect(schema.nodes.htmlSignature?.spec.atom).toBe(true);
    const spec = schema.nodes.htmlSignature!.spec.parseDOM![0]!;
    expect(spec.tag).toBe('div[data-dt-signature="html"]');
    expect(unmarkPasted('<div data-dt-signature="html"><b>x</b></div><DIV DATA-DT-SIGNATURE="html"></DIV>')).toBe('<div data-dt-pasted="html"><b>x</b></div><DIV data-dt-pasted="html"></DIV>');
  });

  it("plainText: the block's text by signatureText, after the text above it", () => {
    const schema = getSchema(mailExtensions);
    const d = schema.node("doc", null, [schema.node("paragraph", null, [schema.text("Hvala")]), schema.node("htmlSignature", { html: table })]);
    expect(plainText(d)).toBe("Hvala\n\n[Logo] Ana Zgled\n01 000 00 00 <+38610000000>");
  });

  it("removedNames and removedAnything summarise the api's report", () => {
    const r = { tags: ["script", "iframe"], attributes: ["onclick"], styles: ["position"], images: 0, links: 0 };
    expect(removedNames(r)).toEqual(["<script>", "<iframe>", "onclick", "position:"]);
    expect(removedNames({ ...r, attributes: Array.from({ length: 20 }, (_, i) => `a${i}`) }, 4)).toEqual(["<script>", "<iframe>", "a0", "a1", "…"]);
    expect([removedAnything(r), removedAnything({ tags: [], attributes: [], styles: [], images: 1, links: 0 }), removedAnything({ tags: [], attributes: [], styles: [], images: 0, links: 0 }), removedAnything(null)]).toEqual([true, true, false, false]);
    expect([SIGNATURE_HTML_MAX_BYTES, SIGNATURE_INPUT_MAX]).toEqual([32_768, 200_000]);
  });
});

describe("a reply's quoted history in the composer (TASK-068)", () => {
  const schema = getSchema(mailExtensions);
  const p = (t?: string) => schema.node("paragraph", null, t ? [schema.text(t)] : []);
  const history = (...quoted: ReturnType<typeof p>[]) =>
    schema.node("quotedHistory", null, [
      schema.node("quoteAttribution", null, [schema.text("On Mon, Ana wrote:")]),
      schema.node("blockquote", { gmailQuote: true }, quoted),
    ]);

  it("parses and renders Gmail's structure: div.gmail_quote > div.gmail_attr + blockquote.gmail_quote with its rule", () => {
    expect(schema.nodes.quotedHistory!.spec.parseDOM?.[0]?.tag).toBe("div.gmail_quote");
    expect(schema.nodes.quoteAttribution!.spec.parseDOM?.[0]?.tag).toBe("div.gmail_attr");
    const h = history(p("Q"));
    expect(h.type.spec.toDOM!(h)).toEqual(["div", { class: "gmail_quote" }, 0]);
    expect(h.child(0).type.spec.toDOM!(h.child(0))).toEqual(["div", { class: "gmail_attr" }, 0]);
    expect(h.child(1).type.spec.toDOM!(h.child(1))).toEqual(["blockquote", { class: "gmail_quote", style: "margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex" }, 0]);
    // A quote the user makes with the toolbar stays a plain blockquote.
    const own = schema.node("blockquote", null, [p("x")]);
    expect(own.type.spec.toDOM!(own)).toEqual(["blockquote", {}, 0]);
  });

  it("the text/plain part: the attribution, then '> ' before every quoted line, '>' on empty ones, '>>' one level down", () => {
    const d = schema.node("doc", null, [p("Velja."), history(p("Prva"), p("Druga"), schema.node("blockquote", null, [p("Starejše")]))]);
    expect(plainText(d)).toBe("Velja.\n\nOn Mon, Ana wrote:\n> Prva\n>\n> Druga\n>\n> > Starejše");
  });

  it("the signature ends where the quote starts (also in a draft made before TASK-068)", () => {
    const block = quoteBlock("Ana:", "<p>Q</p>");
    expect(quoteStart(`<p></p><p>S</p>${block}`, 7)).toBe(15);
    expect(quoteStart("<p></p><p>S</p><blockquote><p>Q</p></blockquote>", 7)).toBe(15);
    expect(signatureHead(`<p></p><p>S</p>${block}<p></p>`, { html: "<p>S</p>", tail: block })).toBe("<p></p>");
  });
});
