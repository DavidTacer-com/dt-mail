import { describe, expect, it } from "vitest";
import { sanitizeSignatureHtml, signatureBytes, signatureText, SIGNATURE_MAX_BYTES } from "./signature.js";

// TASK-041: a signature keeps what the composer's editor can hold, nothing that runs, loads data or breaks the layout.
describe("sanitizeSignatureHtml", () => {
  it("keeps paragraphs, line breaks, bold, italic, underline, lists, https and mailto links, https images", () => {
    const html =
      '<p><strong>Ana Zgled</strong><br><em>Primer d.o.o.</em> <u>u</u></p><ul><li>a</li></ul><p><a href="https://primer.example/">splet</a> · <a href="mailto:info@primer.example">pošta</a></p><p><img src="https://primer.example/logo.png" alt="Logo" width="120" height="40"></p>';
    expect(sanitizeSignatureHtml(html)).toBe(html.replace("<br>", "<br />").replace('height="40">', 'height="40" />'));
  });

  it("drops scripts, event handlers, styles, classes, frames and forms", () => {
    const out = sanitizeSignatureHtml(
      '<div class="x" style="position:fixed;inset:0;font-size:90px" onclick="steal()">Ana<script>alert(1)</script><style>body{display:none}</style><iframe src="https://x.example"></iframe><form><input></form></div>',
    );
    expect(out).toBe("<p>Ana</p>");
  });

  it("turns b/i into strong/em and divs into paragraphs; spans and fonts keep only their text", () => {
    expect(sanitizeSignatureHtml('<div><b>A</b> <i>B</i> <span style="color:red">C</span> <font face="x">D</font></div>')).toBe("<p><strong>A</strong> <em>B</em> C D</p>");
  });

  it("refuses data:, cid:, http: and javascript: images (the image goes, the rest stays)", () => {
    for (const src of ["data:image/png;base64,iVBORw0KGgo=", "cid:logo@x", "http://primer.example/a.png", "javascript:alert(1)", "//primer.example/a.png"])
      expect(sanitizeSignatureHtml(`<p>Ana<img src="${src}" alt="x"></p>`)).toBe("<p>Ana</p>");
  });

  it("links: https and mailto only; any other target keeps the text without a link", () => {
    expect(sanitizeSignatureHtml('<p><a href="http://primer.example">a</a> <a href="javascript:alert(1)">b</a> <a href="tel:+386">c</a> <a href="/rel">d</a> <a href="https://ok.example" target="_top" rel="opener">e</a></p>')).toBe(
      '<p>a b c d <a href="https://ok.example">e</a></p>',
    );
  });

  it("drops odd image sizes (only whole numbers up to 4 digits)", () => {
    expect(sanitizeSignatureHtml('<img src="https://p.example/a.png" width="100%" height="99999">')).toBe('<img src="https://p.example/a.png" />');
  });

  it("is empty for blank input: nothing, whitespace, empty paragraphs, only breaks", () => {
    for (const blank of ["", "   ", "<p></p>", "<p> &nbsp; </p><p><br></p>", "<script>x</script>", '<img src="http://a.example/x.png">']) expect(sanitizeSignatureHtml(blank)).toBe("");
    expect(sanitizeSignatureHtml('<p><img src="https://a.example/x.png"></p>')).toBe('<p><img src="https://a.example/x.png" /></p>');
  });

  it("is stable: cleaning a cleaned signature changes nothing", () => {
    const once = sanitizeSignatureHtml('<div><b>Ana</b><br>T: 01 000 00 00<br><a href="https://p.example">p.example</a><img src="https://p.example/l.png" alt="L"></div>');
    expect(sanitizeSignatureHtml(once)).toBe(once);
  });

  it("measures the stored size in UTF-8 bytes", () => {
    expect(signatureBytes("<p>Šč</p>")).toBe(11);
    expect(SIGNATURE_MAX_BYTES).toBe(10_240);
  });
});

describe("signatureText (text/plain version)", () => {
  it("lines, paragraphs, links with their address, images as their alt text", () => {
    const html = sanitizeSignatureHtml(
      '<p><strong>Ana Zgled</strong><br>Primer &amp; partnerji</p><p><a href="https://primer.example/">splet</a> · <a href="mailto:ana@primer.example">ana@primer.example</a> · <a href="https://primer.example/x">https://primer.example/x</a> · <a href="https://primer.example/">https://primer.example</a></p><p><img src="https://primer.example/l.png" alt="Logo"><img src="https://primer.example/n.png"></p>',
    );
    expect(signatureText(html)).toBe("Ana Zgled\nPrimer & partnerji\n\nsplet <https://primer.example/> · ana@primer.example · https://primer.example/x · https://primer.example\n\n[Logo]");
  });

  it("is empty for an empty signature", () => {
    expect(signatureText("")).toBe("");
  });
});
