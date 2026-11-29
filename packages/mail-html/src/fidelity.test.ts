import { describe, expect, it } from "vitest";
import { HIDING_STYLES, NEWSLETTER, NOTIFICATION, PREHEADER_TEXT, SYSTEM_STACK } from "./fixtures.js";
import { isHiddenStyle } from "./hidden.js";
import { sanitizeMailHtml, withGenericFamily } from "./sanitize.js";

// TASK-016d (ADR-039): hidden content stays hidden (display:none only; the client drops it before rendering), borders and image boxes keep their shape, the mail keeps its font.

const clean = (html: string) => sanitizeMailHtml(html).html;

describe("hidden content keeps only display:none (never renders; snippets can still read a preheader, ADR-038)", () => {
  describe.each(Object.entries(HIDING_STYLES))("%s", (_name, style) => {
    it.each(["div", "span", "p"])("on a %s", (tag) => {
      expect(clean(`<p>Vidno</p><${tag} style="${style}">${PREHEADER_TEXT}</${tag}><p>Tudi vidno</p>`)).toBe(
        `<p>Vidno</p><${tag} style="display:none">${PREHEADER_TEXT}</${tag}><p>Tudi vidno</p>`,
      );
    });

    it("on a td (and nested content)", () => {
      const out = clean(`<table><tr><td style="${style}"><span>${PREHEADER_TEXT}</span></td><td>Vsebina</td></tr></table>`);
      expect(out).toBe(`<table><tr><td style="display:none"><span>${PREHEADER_TEXT}</span></td><td>Vsebina</td></tr></table>`);
    });
  });

  it("the hidden attribute", () => {
    expect(clean(`<div hidden>${PREHEADER_TEXT}</div><p>x</p>`)).toBe(`<div style="display:none">${PREHEADER_TEXT}</div><p>x</p>`);
  });

  it("a hidden image (tracking pixel styled display:none)", () => {
    expect(clean('<p>x<img src="https://t.example/o.gif" style="display:none"></p>')).toBe(
      '<p>x<img style="display:none" data-dt-src="https://t.example/o.gif" /></p>',
    );
  });

  it("keeps what only looks hidden: font-size:0 on a column wrapper, height:0 without overflow or text hiding, opacity 0.5", () => {
    const wrap = '<td style="font-size: 0"><div style="display: inline-block; font-size: 14px">Stolpec</div></td>';
    expect(clean(`<table><tr>${wrap}</tr></table>`)).toContain('<td style="font-size:0"><div style="display:inline-block;font-size:14px">Stolpec');
    expect(clean('<div style="height: 0">Plava</div>')).toBe('<div style="height:0">Plava</div>');
    expect(clean('<div style="opacity: 0.5">Bledo</div>')).toBe("<div>Bledo</div>"); // opacity is not on the allow-list
    expect(clean('<div style="width: 10px">A</div>')).toBe('<div style="width:10px">A</div>');
    expect(clean('<div style="max-height: 0px; overflow: visible">Vidno</div>')).toBe("<div>Vidno</div>");
  });

  it("the preheaders of both fixtures are only ever inside display:none", () => {
    const visible = (html: string) => html.replace(/<(\w+) style="display:none">[\s\S]*?<\/\1>/g, "");
    expect(visible(clean(NOTIFICATION))).not.toContain(PREHEADER_TEXT);
    expect(clean(NOTIFICATION)).toContain(`<td style="display:none">${PREHEADER_TEXT}`);
    expect(visible(clean(NEWSLETTER))).not.toMatch(/Nova jesenska kolekcija|Skrito besedilo/);
    expect(visible(clean(NOTIFICATION))).toContain("Vaš profil si je ogledalo 4 ljudi");
    expect(visible(clean(NEWSLETTER))).toContain("Jesenska kolekcija");
  });
});

describe("isHiddenStyle on stored bodies (what an older sanitiser left)", () => {
  it.each([
    ["color:transparent;width:0;font-size:0;height:0", true],
    ["color:transparent;width:0", true],
    ["max-width:0px", true],
    ["display:none !important", true],
    ["font-size:0px;color:rgba(0, 0, 0, 0)", true],
    ["max-height:0;font-size:0", true],
    ["height:0px;line-height:0", true],
    ["font-size:0", false],
    ["height:0", false],
    ["color:transparent", false],
    ["width:0.5em", false],
    ["width:10px;height:0px", false],
    ["", false],
  ])("%s → %s", (style, hidden) => {
    expect(isHiddenStyle(style)).toBe(hidden);
  });
});

describe("borders and boxes keep their shape", () => {
  it("keeps border shorthands, side longhands and per-corner radii", () => {
    const style =
      "border: 1px solid #e0dfdc; border-radius: 8px; border-top-color: #cccccc; border-left-width: 2px; border-bottom-style: dashed; border-top-left-radius: 6px; border-bottom-right-radius: 6px";
    expect(clean(`<div style="${style}">x</div>`)).toBe(
      '<div style="border:1px solid #e0dfdc;border-radius:8px;border-top-color:#cccccc;border-left-width:2px;border-bottom-style:dashed;border-top-left-radius:6px;border-bottom-right-radius:6px">x</div>',
    );
  });

  it("keeps the table border attribute and the card borders of the fixtures", () => {
    expect(clean('<table border="1"><tr><td>x</td></tr></table>')).toContain('border="1"');
    const out = clean(NOTIFICATION);
    expect(out.match(/border:1px solid #e0dfdc;border-radius:8px/g)?.length).toBe(4); // outer card + three person cards
    expect(clean(NEWSLETTER)).toContain("border-top-left-radius:6px");
  });

  it("blocked images keep width, height and alt (the client draws the empty box)", () => {
    const out = clean(NOTIFICATION);
    expect(out).toContain('<img alt="Mreža" width="84" height="21" style="width:84px;height:21px;border:0;display:block" data-dt-src="https://static.network.example/logo.png" />');
    expect(out).toMatch(/<img alt="" width="48" height="48" [^>]*data-dt-src="https:\/\/media\.network\.example\/avatar-0\.jpg"/);
  });
});

describe("the mail's own font", () => {
  it("keeps a long system stack on body (body becomes a div with its background)", () => {
    const out = clean(NOTIFICATION);
    expect(out.trimStart().startsWith('<div style="margin:0;padding:0;background-color:#f3f2ef;font-family:-apple-system, system-ui,')).toBe(true);
    expect(out).toContain("'Lucida Grande', Helvetica, Arial, sans-serif\">");
    expect(SYSTEM_STACK.length).toBeGreaterThan(200); // the old 200-character value limit dropped it
  });

  it("drops @font-face and remote fonts with the <style> block; only family names reach the output", () => {
    const out = clean(NOTIFICATION);
    expect(out).not.toMatch(/@font-face|woff2|Brand Sans|url\(/);
    expect(clean('<p style="font-family: url(https://f.example/x.woff)">x</p>')).toBe("<p>x</p>");
    expect(clean('<p style="font-family: Arial; color: expression(alert(1))">x</p>')).toBe('<p style="font-family:Arial, sans-serif">x</p>');
  });

  it.each([
    ["Helvetica, Arial", "Helvetica, Arial, sans-serif"],
    ["Georgia, 'Times New Roman'", "Georgia, 'Times New Roman', serif"],
    ["'Courier New'", "'Courier New', monospace"],
    ["Verdana, sans-serif", "Verdana, sans-serif"],
    ["-apple-system, system-ui", "-apple-system, system-ui"],
    ["'Brand Sans'", "'Brand Sans', sans-serif"],
  ])("withGenericFamily(%s)", (stack, expected) => {
    expect(withGenericFamily(stack)).toBe(expected);
  });

  it("adds the generic family inside the style attribute, also with !important", () => {
    expect(clean('<p style="font-family: Helvetica, Arial; font-size: 15px">x</p>')).toBe('<p style="font-family:Helvetica, Arial, sans-serif;font-size:15px">x</p>');
    expect(clean('<p style="font-family: Georgia !important">x</p>')).toBe('<p style="font-family:Georgia, serif !important">x</p>');
  });
});
