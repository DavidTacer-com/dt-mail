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
