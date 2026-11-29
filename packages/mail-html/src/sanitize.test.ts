import { describe, expect, it } from "vitest";
import { sanitizeMailHtml } from "./sanitize.js";

// The full corpus of received mail is tested in apps/worker (bodies.test.ts); this covers the composer option.
describe("sanitizeMailHtml remoteImages option", () => {
  const input = '<p onclick="x()">Hi<img src="https://img.example/a.png" onerror="y()"><script>z()</script><img src="javascript:alert(1)"></p>';

  it("block (default): remote images move to data-dt-src", () => {
    expect(sanitizeMailHtml(input)).toEqual({ html: '<p>Hi<img data-dt-src="https://img.example/a.png" /><img /></p>', remoteImages: 1 });
  });

  it("keep: remote images stay in src, everything else is cleaned the same way", () => {
    expect(sanitizeMailHtml(input, { remoteImages: "keep" })).toEqual({ html: '<p>Hi<img src="https://img.example/a.png" /><img /></p>', remoteImages: 1 });
    expect(sanitizeMailHtml('<img data-dt-src="https://x.example/forged">', { remoteImages: "keep" }).html).toBe("<img />");
  });
});

describe("viewport units (ADR-034: mail renders in a frame sized to its content)", () => {
  const style = (css: string, options?: Parameters<typeof sanitizeMailHtml>[1]) =>
    (sanitizeMailHtml(`<div style="${css}">x</div>`, options).html.match(/style="([^"]*)"/) ?? [])[1] ?? "";

  it.each([
    "height: 100vh", "min-height: 50vh", "width: 100vw", "height: 100dvh", "height: 100svh", "height: 100lvh",
    "height: 80vmin", "height: 80vmax", "height: 10vi", "height: 10vb", "height: 100cqh", "max-width: 50cqw",
    "height: calc(100vh - 20px)", "HEIGHT: 100VH", "padding: 0.5vh 1vw", "height: .5vh",
  ])("drops %s", (css) => {
    expect(style(`${css}; color: #333`)).toBe("color:#333");
  });

  it("keeps the same declarations in other units, and words that only look like units", () => {
    expect(style("height: 40px; width: 50%; margin: 1em 2rem; font-family: Verdana; color: #1db")).toBe(
      "height:40px;width:50%;margin:1em 2rem;font-family:Verdana, sans-serif;color:#1db", // generic family added (TASK-016d),
    );
  });

  it("applies to the composer's own HTML too (remote images kept)", () => {
    expect(style("height: 100vh; color: #333", { remoteImages: "keep" })).toBe("color:#333");
  });
});
