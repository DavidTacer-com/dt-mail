import { expect, test } from "@playwright/test";
import { mockApi } from "./mock-api";

/** Favicon, app icons and the manifest stub are linked and served by the shipped server (fix/favicon). */
test("the page links the favicon, icons and manifest, and each is served", async ({ page, request }) => {
  await mockApi(page);
  await page.goto("/mail/inbox");
  const hrefs = await page.locator('head link[rel="icon"], head link[rel="apple-touch-icon"], head link[rel="manifest"]').evaluateAll((links) =>
    links.map((l) => `${l.getAttribute("rel")} ${l.getAttribute("type") ?? ""} ${(l.getAttribute("href") ?? "").split("?")[0]}`.replace(/\s+/g, " ")),
  );
  expect(hrefs).toEqual(
    expect.arrayContaining([
      "icon image/x-icon /favicon.ico",
      "icon image/svg+xml /icon.svg",
      "apple-touch-icon image/png /apple-icon.png",
      "manifest /manifest.webmanifest",
    ]),
  );

  const ico = await request.get("/favicon.ico");
  expect(ico.status()).toBe(200);
  const bytes = await ico.body();
  expect([bytes.readUInt16LE(2), bytes.readUInt16LE(4)]).toEqual([1, 3]); // icon, three sizes
  expect([0, 1, 2].map((i) => bytes.readUInt8(6 + 16 * i))).toEqual([16, 32, 48]);

  const svg = await request.get("/icon.svg");
  expect(svg.headers()["content-type"]).toContain("image/svg+xml");
  expect(await svg.text()).toContain("prefers-color-scheme:dark");

  const manifest = await (await request.get("/manifest.webmanifest")).json();
  expect(manifest.name).toBe("DT Mail");
  for (const icon of manifest.icons as { src: string; sizes: string }[]) {
    const r = await request.get(icon.src);
    expect(r.status(), icon.src).toBe(200);
    expect(r.headers()["content-type"]).toBe("image/png");
    const png = await r.body();
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes); // IHDR width × height
  }
  const apple = await (await request.get("/apple-icon.png")).body();
  expect([apple.readUInt32BE(16), apple.readUInt32BE(20)]).toEqual([180, 180]);
});
