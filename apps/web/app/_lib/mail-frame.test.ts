import { describe, expect, it } from "vitest";
import { hasOwnColours, mailLook, mailSrcdoc, PAPER } from "./mail-frame";

describe("mailSrcdoc", () => {
  const doc = mailSrcdoc("<p>Živjo</p>", "https://dtmail.example");
  it("locks resources to our origin and blocks everything else", () => {
    const csp = doc.match(/Content-Security-Policy" content="([^"]+)"/)![1]!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("img-src https://dtmail.example/api/v1/img/ https://dtmail.example/api/v1/attachments/ data:");
    expect(csp).toContain("form-action 'none'");
    expect(csp).not.toMatch(/script-src/); // falls back to default-src 'none'
  });
  it("opens links in a new tab, sends no referrer, keeps the content", () => {
    expect(doc).toContain('<base target="_blank">');
    expect(doc).toContain('content="no-referrer"');
    expect(doc).toContain('<body><div id="dt-mail"><p>Živjo</p></div></body>');
  });
});

describe("mail look (TASK-016b)", () => {
  it("tells mail with its own colours from mail without", () => {
    expect(hasOwnColours("<p>Živjo</p><table><tr><td>a</td></tr></table>")).toBe(false);
    expect(hasOwnColours('<p style="margin: 0; font-weight: bold">x</p>')).toBe(false);
    expect(hasOwnColours('<table bgcolor="#fff"><tr><td>x</td></tr></table>')).toBe(true);
    expect(hasOwnColours('<font color="#666">x</font>')).toBe(true);
    expect(hasOwnColours('<p style="color: #666">x</p>')).toBe(true);
    expect(hasOwnColours('<div style="padding: 4px;background-color: #eee">x</div>')).toBe(true);
    expect(hasOwnColours('<div style="border-color: red">x</div>')).toBe(false);
    expect(hasOwnColours(`<span style="font-family: 'Arial', sans-serif; color: #333">x</span>`)).toBe(true);
    expect(hasOwnColours("<p>color: red; bgcolor=x</p>")).toBe(false); // text, not markup
  });
  it("paints uncoloured mail in the app theme and coloured mail on light paper, never inverted", () => {
    const dark = mailSrcdoc("<p>x</p>", "https://o", mailLook(false, "dark"));
    expect(dark).toContain("color-scheme: dark");
    expect(dark).toContain("background: #1D1C18; color: #ECE7DC");
    const paper = mailSrcdoc("<p>x</p>", "https://o", mailLook(true, "dark"));
    expect(paper).toContain("color-scheme: light");
    expect(paper).toContain(`background: ${PAPER.background}; color: ${PAPER.ink}`);
    expect(paper).not.toMatch(/invert|filter/);
  });
  it("uses the live theme colours but lets only plain hex values into the frame's CSS", () => {
    expect(mailLook(false, "light", { surface: " #ffffff ", ink: "#000" })).toMatchObject({ background: "#ffffff", ink: "#000" });
    const look = mailLook(false, "light", { surface: "red; } body { background: url(https://x)", ink: "" });
    expect(look.background).toBe("#FBF9F4");
    expect(mailSrcdoc("x", "https://o", look)).not.toContain("url(https://x)");
  });
  it("keeps the content in the measured wrapper; only overflow past the cap scrolls", () => {
    const doc = mailSrcdoc("<p>x</p>", "https://o");
    expect(doc).toMatch(/html, body \{[^}]*overflow: hidden/);
    expect(doc).toMatch(/#dt-mail \{[^}]*overflow-x: auto/);
    // A blocked image stays hidden even when the mail styles it `display: block` inline.
    expect(doc).toContain("img[data-dt-src] { display: none !important; }");
  });
});
