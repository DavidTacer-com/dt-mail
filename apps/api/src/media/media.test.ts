import { describe, expect, it } from "vitest";
import { contentDisposition, INLINE_SAFE, safeMime } from "./attachments.controller.js";
import { KeyedLimiter } from "./limiter.js";
import { sniffImage } from "./sniff.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

describe("sniffImage", () => {
  it("recognises raster images by their bytes", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]))).toBe("image/jpeg");
    expect(sniffImage(Buffer.from("GIF89a\x01\x00\x01\x00", "latin1"))).toBe("image/gif");
    expect(sniffImage(Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "latin1"))).toBe("image/webp");
    expect(sniffImage(Buffer.from("\x00\x00\x00\x1cftypavif\x00\x00\x00\x00", "latin1"))).toBe("image/avif");
  });

  it("never SVG, HTML or anything unidentified, whatever the upstream type", () => {
    for (const s of ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', '<?xml version="1.0"?><svg/>', "<html><body>x</body></html>", "", "GIF8", "\x89PNG"]) {
      expect(sniffImage(Buffer.from(s, "latin1")), s).toBeNull();
    }
  });
});

describe("contentDisposition (RFC 5987)", () => {
  it("ASCII fallback plus UTF-8 filename*", () => {
    expect(contentDisposition("attachment", "poročilo č.pdf")).toBe(`attachment; filename="poro_ilo _.pdf"; filename*=UTF-8''poro%C4%8Dilo%20%C4%8D.pdf`);
    expect(contentDisposition("inline", "a'b(c)*.txt")).toBe(`inline; filename="a'b(c)*.txt"; filename*=UTF-8''a%27b%28c%29%2A.txt`);
  });

  it("no header injection, quotes, path separators or empty names", () => {
    const h = contentDisposition("attachment", 'x"\r\nSet-Cookie: a=b\\..\\/etc/passwd');
    expect(h).not.toMatch(/[\r\n]/);
    expect(h).toBe(`attachment; filename="x_Set-Cookie: a=b_..__etc_passwd"; filename*=UTF-8''x%22Set-Cookie%3A%20a%3Db_..__etc_passwd`);
    expect(contentDisposition("attachment", null)).toBe(`attachment; filename="attachment"; filename*=UTF-8''attachment`);
    expect(contentDisposition("attachment", "\u0000\u0007 ")).toBe(`attachment; filename="attachment"; filename*=UTF-8''attachment`);
  });

  it("long names are cut by code points: an emoji at the limit never throws (review finding 1)", () => {
    const h = contentDisposition("attachment", `${"a".repeat(254)}😀😀`);
    expect(h.endsWith(`filename*=UTF-8''${"a".repeat(254)}%F0%9F%98%80`)).toBe(true); // 255 code points
    expect(() => contentDisposition("attachment", "x\uD800y")).not.toThrow();
    expect(contentDisposition("attachment", "x\uD800y")).toContain("filename*=UTF-8''x%EF%BF%BDy");
  });

  it("only passive types are inline: never HTML, SVG, PDF or text", () => {
    for (const m of ["text/html", "image/svg+xml", "application/pdf", "text/plain", "application/xhtml+xml", "text/xml", "application/javascript"]) expect(INLINE_SAFE.has(m), m).toBe(false);
    expect(INLINE_SAFE.has("image/png")).toBe(true);
  });

  it("safeMime keeps type/subtype only", () => {
    expect(safeMime("Text/HTML; charset=utf-8")).toBe("text/html");
    expect(safeMime("image/png\r\nX-Evil: 1")).toBe("application/octet-stream");
    expect(safeMime("nonsense")).toBe("application/octet-stream");
  });
});

describe("KeyedLimiter", () => {
  it("runs at most max per key, queues, refuses beyond the queue, frees slots", async () => {
    const l = new KeyedLimiter(2, 1);
    let running = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const task = () =>
      l.run("u", async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise<void>((r) => gates.push(r));
        running--;
      });
    const a = task();
    const b = task();
    const c = task(); // queued
    await expect(task()).rejects.toMatchObject({ code: "rate_limited" });
    await l.run("other", async () => undefined); // other keys are not held back
    await new Promise((r) => setImmediate(r));
    expect(gates).toHaveLength(2);
    gates.shift()!();
    await a;
    await new Promise((r) => setImmediate(r));
    expect(gates).toHaveLength(2); // c started in a's slot
    gates.splice(0).forEach((g) => g());
    await Promise.all([b, c]);
    expect(peak).toBe(2);
    const d = task(); // all slots free again
    await new Promise((r) => setImmediate(r));
    expect(gates).toHaveLength(1);
    gates.shift()!();
    await d;
  });
});
