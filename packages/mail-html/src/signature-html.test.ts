import { describe, expect, it } from "vitest";
import { SIGNATURE_GMAIL, SIGNATURE_OUTLOOK, SIGNATURE_TABLE, XSS_CORPUS, XSS_FORBIDDEN } from "./fixtures.js";
import { sanitizeMailHtml } from "./sanitize.js";
import { sanitizeHtmlSignature, sanitizeSignature, sanitizeSignatureHtml } from "./signature.js";
import { SIGNATURE_HTML_MAX_BYTES, SIGNATURE_MAX_BYTES, signatureBlock, signatureBytes, signatureMaxBytes, signatureText } from "./signature-shared.js";

const clean = (html: string) => sanitizeHtmlSignature(html).html;

// TASK-041b (ADR-070): pasted HTML of a designed signature keeps its layout, never anything that runs or loads more.
describe("sanitizeHtmlSignature — real-world signatures", () => {
  it("a generator's table signature keeps its tables, cell attributes, styles, https images and links", () => {
    const { html, removed } = sanitizeHtmlSignature(SIGNATURE_TABLE);
    for (const kept of [
      '<table cellpadding="0" cellspacing="0" border="0" style="vertical-align:-webkit-baseline-middle;font-size:medium;font-family:Arial, sans-serif">',
      '<td width="96" valign="top" style="padding-right:16px;border-right:2px solid #1d6f5f">',
      '<img width="80" height="80" alt="Primer d.o.o." style="display:block;max-width:80px;border-radius:40px" src="https://cdn.primer.example/sig/logo.png" />',
      '<h3 style="margin:0px;font-size:18px;color:rgb(29, 42, 51)">',
      '<tr height="25" style="vertical-align:middle">',
      '<a style="text-decoration:none;color:rgb(29, 42, 51)" href="tel:+38610000000" target="_blank" rel="noopener noreferrer">+386 1 000 00 00</a>',
      'href="mailto:ana.zgled@primer.example"',
      '<a style="display:inline-block;padding:0px;background-color:rgb(29, 111, 95)" href="https://social.example/primer" target="_blank" rel="noopener noreferrer"><img',
      '<p style="margin:12px 0 0;font-size:11px;color:#6b7177;max-width:480px">',
    ])
      expect(html).toContain(kept);
    // `class` and the `color`/`font-size` attributes generators put on h3 and p (no effect there) go.
    expect(removed).toEqual({ tags: [], attributes: ["class", "color", "font-size"], styles: [], images: 0, links: 0 });
    expect(html).not.toMatch(/class=|font-size="/);
    expect(signatureBytes(html)).toBeLessThan(SIGNATURE_MAX_BYTES);
  });

  it("Outlook's HTML: the style block, classes, Office tags, comments and mso styles go; text, fonts, colours, link and logo stay", () => {
    const { html, removed } = sanitizeHtmlSignature(SIGNATURE_OUTLOOK);
    expect(html).not.toMatch(/<style|<meta|<o:p|MsoNormal|mso-|<!--|<xml|class=|id=|<html|<body|<head/i);
    expect(html).toContain('<span style="font-size:10.0pt;font-family:&quot;Segoe UI&quot;,sans-serif;color:#1F3864">Bor Primerni</span>');
    expect(html).toContain('<a href="https://www.primer.example/" target="_blank" rel="noopener noreferrer"><span style="color:#0563C1">www.primer.example</span></a>');
    expect(html).toContain('<img width="120" height="32" alt="Primer" src="https://cdn.primer.example/sig/logo-wide.png" />');
    expect(removed.tags).toEqual(["body", "head", "html", "meta", "o:p", "style"]);
    expect(removed.attributes).toEqual(expect.arrayContaining(["class", "content", "http-equiv", "id", "lang", "link", "vlink"]));
    // `word-wrap` was on `<body>`, which goes.
    expect(removed.styles).toEqual(["mso-fareast-language", "word-wrap"]);
  });

  it("Gmail's HTML keeps dir, font colour, face and size, links and the rule", () => {
    const html = clean(SIGNATURE_GMAIL);
    expect(html).toBe(
      '<div dir="ltr"><div dir="ltr"><div><font color="#444444" face="arial, sans-serif"><b>Cene Vzorec</b></font></div><div><font color="#888888" size="1">Oblikovalec</font></div><div><font size="1"><a href="https://studio.example" target="_blank" rel="noopener noreferrer">studio.example</a> · <a href="mailto:cene@studio.example" target="_blank" rel="noopener noreferrer">cene@studio.example</a></font></div><hr style="border:none;border-top:1px solid #dddddd;width:120px;margin:8px 0" align="left" /></div></div>',
    );
  });

  it("is stable: cleaning a cleaned signature changes nothing", () => {
    for (const s of [SIGNATURE_TABLE, SIGNATURE_OUTLOOK, SIGNATURE_GMAIL]) expect(clean(clean(s))).toBe(clean(s));
  });

  it("survives the draft sanitiser: the marked block keeps its marker, tables and styles in a draft", () => {
    const block = signatureBlock(clean(SIGNATURE_TABLE), "html");
    const draft = sanitizeMailHtml(`<p>Hvala</p>${block}`, { remoteImages: "keep" }).html;
    expect(draft).toContain('<div data-dt-signature="html"><table cellpadding="0" cellspacing="0" border="0"');
    expect(draft).not.toContain("\n");
    expect(draft).toContain('src="https://cdn.primer.example/sig/logo.png"');
    // Received mail never keeps the marker, nor does another value or another tag.
    expect(sanitizeMailHtml(block).html).not.toContain("data-dt-signature");
    expect(sanitizeMailHtml('<div data-dt-signature="x">a</div><p data-dt-signature="html">b</p>', { remoteImages: "keep" }).html).toBe("<div>a</div><p>b</p>");
  });
});

describe("sanitizeHtmlSignature — XSS corpus", () => {
  it.each(XSS_CORPUS.map((v, i) => [i, v] as const))("vector %i leaves nothing that runs, loads or escapes", (_i, vector) => {
    const html = clean(`<table><tr><td>${vector}</td></tr></table>`);
    for (const bad of XSS_FORBIDDEN) expect(html, `${bad} in ${html}`).not.toMatch(bad);
    expect(clean(html)).toBe(html);
  });

  it("the whole corpus at once, and as the simple editor's rules", () => {
    const all = XSS_CORPUS.join("\n");
    for (const out of [clean(all), sanitizeSignatureHtml(all)]) for (const bad of XSS_FORBIDDEN) expect(out).not.toMatch(bad);
  });

  it("reports what it removed: names and counts only", () => {
    const { removed } = sanitizeHtmlSignature(
      '<div class="a" onclick="x()" style="position:fixed;color:red;background-image:url(https://x.example/a.png)">A<script>s()</script><img src="http://x.example/a.png"><img src="data:image/png;base64,AA=="><a href="javascript:x()">b</a><iframe></iframe></div>',
    );
    expect(removed).toEqual({ tags: ["iframe", "script"], attributes: ["class", "onclick"], styles: ["background-image", "position"], images: 2, links: 1 });
  });

  it("hidden elements go with their content (no hidden text in a signature)", () => {
    expect(clean('<p>A<span style="display:none">skrito</span><span hidden>tudi</span><span style="font-size:0;line-height:0">nič</span></p>')).toBe("<p>A</p>");
  });

  it("keeps display only as a box type", () => {
    expect(clean('<span style="display:block">a</span><span style="display:table-cell">b</span><span style="display:flex;display:grid">c</span>')).toBe(
      '<span style="display:block">a</span><span style="display:table-cell">b</span><span>c</span>',
    );
  });

  it("checks attribute values: sizes, alignments, colours", () => {
    expect(clean('<table width="100%" border="1" cellpadding="999" align="center" bgcolor="#fff"><tr><td width="50%" valign="middle" align="evil()" bgcolor="url(x)">a</td></tr></table>')).toBe(
      '<table width="100%" border="1" align="center" bgcolor="#fff"><tr><td width="50%" valign="middle">a</td></tr></table>',
    );
  });

  it("links: https, mailto and tel only, always a new tab; others keep their text", () => {
    expect(clean('<a href="https://ok.example/" target="_self" rel="opener">a</a> <a href="ftp://x.example">b</a> <a href="/rel" style="color:red">c</a>')).toBe(
      '<a href="https://ok.example/" target="_blank" rel="noopener noreferrer">a</a> <span>b</span> <span style="color:red">c</span>',
    );
  });

  it("is empty for blank input", () => {
    for (const blank of ["", "  ", "<table><tr><td>&nbsp;</td></tr></table>", "<script>x</script>", '<img src="http://a.example/x.png">']) expect(clean(blank)).toBe("");
  });
});

describe("mode, limits and text", () => {
  it("sanitizeSignature applies the rules of the mode", () => {
    const table = "<table><tr><td>a</td></tr></table>";
    expect(sanitizeSignature(table, "html")).toBe(table);
    expect(sanitizeSignature(table, "simple")).toBe("a");
  });

  it("limits per mode", () => {
    expect([signatureMaxBytes("simple"), signatureMaxBytes("html")]).toEqual([SIGNATURE_MAX_BYTES, SIGNATURE_HTML_MAX_BYTES]);
    expect([SIGNATURE_MAX_BYTES, SIGNATURE_HTML_MAX_BYTES]).toEqual([10_240, 32_768]);
  });

  it("signatureBlock marks an HTML signature, leaves a simple one as it is", () => {
    expect(signatureBlock("<table></table>", "html")).toBe('<div data-dt-signature="html"><table></table></div>');
    expect(signatureBlock("<p>a</p>", "simple")).toBe("<p>a</p>");
    // Line breaks of the code become one space (the editor would drop "\n  " text nodes and glue words together).
    expect(signatureBlock("<table>\n  <tr>\n    <td><span>Ana</span>\n<span>Zgled</span>\u00a0x</td>\n  </tr>\n</table>", "html")).toBe(
      '<div data-dt-signature="html"><table> <tr> <td><span>Ana</span> <span>Zgled</span>\u00a0x</td> </tr> </table></div>',
    );
  });

  it("text/plain of a table signature: rows on lines, cells apart, links and image alts kept, source whitespace collapsed", () => {
    expect(signatureText(clean(SIGNATURE_TABLE))).toBe(
      [
        "[Primer d.o.o.] Ana Zgled",
        "Vodja prodaje",
        "",
        "[T] +386 1 000 00 00 <+38610000000>",
        "[E] ana.zgled@primer.example",
        "[W] www.primer.example <https://www.primer.example/>",
        "[LinkedIn] <https://social.example/primer> [YouTube] <https://video.example/@primer>",
        "",
        "To sporočilo je namenjeno samo naslovniku.",
      ].join("\n"),
    );
  });

  it("text/plain of Outlook's and Gmail's signatures", () => {
    expect(signatureText(clean(SIGNATURE_OUTLOOK))).toBe(
      "Bor Primerni\n\nTehnična podpora | Primer d.o.o.\nTestna ulica 1, 1000 Ljubljana\n\nwww.primer.example <https://www.primer.example/>\n\n[Primer]",
    );
    expect(signatureText(clean(SIGNATURE_GMAIL))).toBe("Cene Vzorec\nOblikovalec\nstudio.example <https://studio.example> · cene@studio.example");
  });
});
