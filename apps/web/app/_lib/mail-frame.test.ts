import { describe, expect, it } from "vitest";
import { fitScale, hasOwnColours, MIN_FIT, mailLook, mailSrcdoc, PAPER } from "./mail-frame";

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
  it("paints uncoloured mail in the app theme; coloured mail on light paper in the light theme or when asked", () => {
    const dark = mailSrcdoc("<p>x</p>", "https://o", mailLook(false, "dark"));
    expect(dark).toContain("color-scheme: dark");
    expect(dark).toContain("background: #1D1C18; color: #ECE7DC");
    expect(mailLook(true, "light").mode).toBe("paper");
    expect(mailLook(false, "dark", {}, true).mode).toBe("theme"); // nothing to keep original
    const paper = mailSrcdoc("<p>x</p>", "https://o", mailLook(true, "dark", {}, true));
    expect(paper).toContain("color-scheme: light");
    expect(paper).toContain(`background: ${PAPER.background}; color: ${PAPER.ink}`);
    expect(paper).not.toMatch(/invert|filter/);
  });
  it("adapts coloured mail in the dark theme (TASK-016c): app surface, dark scheme, no CSS filters", () => {
    const look = mailLook(true, "dark");
    expect(look.mode).toBe("adapted");
    const doc = mailSrcdoc("<p>x</p>", "https://o", look);
    expect(doc).toContain("color-scheme: dark");
    expect(doc).toContain("background: #1D1C18; color: #ECE7DC");
    expect(doc).not.toMatch(/invert|filter|max-width: 29em/);
    expect(doc).not.toMatch(/^img \{ background/m); // images are judged one by one, not all backed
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
    // A blocked image is drawn as an outlined placeholder box (TASK-016d); the image itself never (no broken icon).
    expect(doc).toMatch(/\.dt-ph \{[^}]*outline: 1px solid color-mix\(in srgb, #[0-9a-f]+ 15%, #[0-9a-f]+\); outline-offset: 0/i);
    expect(doc).toContain("img[data-dt-src] { display: none !important; }");
  });
});

describe("fit and type (TASK-016b design review)", () => {
  it("scales a fixed layout wider than the column, never below MIN_FIT", () => {
    expect(fitScale(500, 560)).toBe(1);
    expect(fitScale(561, 560)).toBe(1); // within a pixel
    expect(fitScale(600, 372)).toBe(0.62);
    expect(fitScale(1200, 372)).toBe(MIN_FIT);
  });
  it("sets uncoloured mail in our reading measure and takes only our @font-face rules", () => {
    const face = '@font-face { font-family: "Source Sans 3"; src: url("https://o/_next/static/media/s.woff2"); font-weight: 400; }';
    const doc = mailSrcdoc("<p>x</p>", "https://o", mailLook(false, "light"), face);
    expect(doc).toContain(face);
    expect(doc).toMatch(/#dt-mail \{[^}]*max-width: 29em/);
    expect(mailSrcdoc("x", "https://o", mailLook(false, "light"), "</style><img src=x>")).not.toContain("</style><img");
    expect(mailSrcdoc("x", "https://o", mailLook(true, "dark", {}, true))).not.toMatch(/#dt-mail \{[^}]*max-width/);
  });
});

describe("fidelity (TASK-016d)", () => {
  it("reads in the app's sans with the system stack behind it, never in our serif", () => {
    const doc = mailSrcdoc("<p>x</p>", "https://o", mailLook(false, "dark"));
    expect(doc).toMatch(/#dt-mail \{[^}]*font: 17px\/1\.6 "Source Sans 3", -apple-system, system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;/);
    expect(doc).not.toContain("Literata");
  });

  // The DOM passes (hidden remnants, blocked image boxes, narrow text) run on real Chromium: e2e/mail-fidelity.spec.ts.
});
