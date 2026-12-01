import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { imageSource, settled, signatureFor, signatureHead, signatureLink } from "./compose";
import { mailExtensions } from "./editor-schema";
import { plainText } from "./plain-text";
import { signatureBytes, SIGNATURE_MAX_BYTES } from "./signature";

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
  it("settled only strips after a quote", () => {
    expect(settled("<p>a</p><p></p><p></p>", "x")).toBe("<p>a</p>");
    expect(settled("<p>a</p><p></p>", "")).toBe("<p>a</p><p></p>");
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
