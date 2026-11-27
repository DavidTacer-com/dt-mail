import { describe, expect, it } from "vitest";
import { mailSrcdoc } from "./mail-frame";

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
    expect(doc).toContain("<body><p>Živjo</p></body>");
  });
});
