import { expect, test as base, type Page } from "@playwright/test";
import type { AttachmentMeta } from "../app/_lib/api/types";
import { mockApi, type MockState } from "./mock-api";

// Attachment preview (TASK-053, ADR-074). Fixture thread 4 (flagged) carries Ponudba_v2.pdf and Tloris.png; the spec adds
// a text file, a short WAV and an image whose bytes the api refuses (415). Every file is synthetic.

const att = (n: number, filename: string, mime: string, previewKind: AttachmentMeta["previewKind"], size = 2_000): AttachmentMeta => {
  const id = `${n}0000000-0000-4000-8000-00000000000${n}`;
  return { id, filename, mime, size, inline: false, contentId: null, downloadUrl: `/api/v1/attachments/${id}/content?disposition=attachment&t=fixture-token`, previewUrl: null, previewKind };
};
const TEXT = att(4, "zapisnik.txt", "text/plain", "text");
const AUDIO = att(5, "posnetek.wav", "audio/wav", "audio");
const REFUSED = att(6, "slika.png", "image/png", "image");
const ARCHIVE = att(7, "arhiv.zip", "application/zip", null);

/** Text with markup that must stay text: if it were parsed, `window.__pwned` would be set and a <b> would exist. */
const HOSTILE_TEXT = 'Zapisnik sestanka\n<script>window.__pwned = 1</script>\n<img src=x onerror="window.__pwned = 2">\n<b>krepko</b>\n';

/** 0.2 s of silent 8 kHz mono 8-bit PCM. */
function silentWav(): Buffer {
  const samples = 1600;
  const b = Buffer.alloc(44 + samples, 0x80);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(36 + samples, 4);
  b.write("WAVEfmt ", 8, "latin1");
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(8000, 28);
  b.writeUInt16LE(1, 32);
  b.writeUInt16LE(8, 34);
  b.write("data", 36, "latin1");
  b.writeUInt32LE(samples, 40);
  return b;
}

const test = base.extend<{ api: MockState; thread: string; truncated: { on: boolean } }>({
  truncated: [{ on: false }, { option: true }],
  api: [
    async ({ page }, use) => {
      const target = { id: "" };
      const state = await mockApi(page, { extraAttachments: (id) => (id === target.id ? [TEXT, AUDIO, REFUSED, ARCHIVE] : []) });
      target.id = state.threads.threads[4]!.id; // flagged, with Ponudba_v2.pdf and Tloris.png
      await use(state);
    },
    { auto: true },
  ],
  thread: async ({ api }, use) => use(api.threads.threads[4]!.id),
});

async function routeExtras(page: Page, truncated: { on: boolean }) {
  // Registered after mockApi, so these answer first for their ids.
  await page.route("**/api/v1/attachments/*/preview", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const lock = { "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'self'", "cache-control": "private, no-store" };
    if (path.includes(TEXT.id)) return route.fulfill({ status: 200, contentType: "text/plain; charset=utf-8", headers: { ...lock, "x-preview-truncated": String(truncated.on) }, body: HOSTILE_TEXT });
    if (path.includes(AUDIO.id)) return route.fulfill({ status: 200, contentType: "audio/wav", headers: lock, body: silentWav() });
    if (path.includes(REFUSED.id)) return route.fulfill({ status: 415, contentType: "application/json", headers: lock, json: { error: { code: "preview_unavailable", message: "x", requestId: "00000000-0000-4000-8000-000000000000" } } });
    return route.fallback();
  });
}

const files = (page: Page) => page.getByRole("region", { name: "Pogovor" }).getByRole("region", { name: "Priponke" });
const dialog = (page: Page) => page.locator("dialog[data-attachment-preview]");

test.beforeEach(async ({ page, thread, truncated }) => {
  await routeExtras(page, truncated);
  await page.goto(`/mail/inbox?thread=${thread}`);
  await expect(files(page)).toContainText("Ponudba_v2.pdf");
});

test("clicking a card opens the preview; ← → move between previewable attachments; Escape and X close and focus returns", async ({ page }) => {
  // Only previewable cards are buttons; the archive stays a download link.
  await expect(files(page).getByRole("button", { name: /^Predogled / })).toHaveCount(5);
  await expect(files(page).getByRole("link", { name: /arhiv\.zip/ })).toHaveAttribute("download", "arhiv.zip");
  const pdfCard = files(page).getByRole("button", { name: "Predogled Ponudba_v2.pdf" });
  await pdfCard.click();
  const d = page.getByRole("dialog", { name: "Predogled priponke Ponudba_v2.pdf" });
  await expect(d).toBeVisible();
  await expect(d).toContainText("1 od 5");
  await expect(d.getByRole("button", { name: "Zapri predogled" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("dialog", { name: "Predogled priponke Tloris.png" })).toContainText("2 od 5");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft"); // wraps to the last
  await expect(page.getByRole("dialog", { name: "Predogled priponke slika.png" })).toContainText("5 od 5");
  await dialog(page).getByRole("button", { name: "Naslednja priponka" }).click();
  await expect(dialog(page)).toContainText("1 od 5");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(pdfCard).toBeFocused();
  // X closes too; the page behind is usable again.
  await files(page).getByRole("button", { name: "Predogled Tloris.png" }).click();
  await dialog(page).getByRole("button", { name: "Zapri predogled" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(files(page).getByRole("button", { name: "Predogled Tloris.png" })).toBeFocused();
});

test("focus stays in the dialog: Tab wraps from the last control to the first and back", async ({ page }) => {
  await files(page).getByRole("button", { name: "Predogled Tloris.png" }).click();
  const d = dialog(page);
  await expect(d.getByRole("button", { name: "Zapri predogled" })).toBeFocused();
  await page.keyboard.press("Tab"); // the close button is the last control
  await expect(d.getByRole("button", { name: "Prejšnja priponka" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(d.getByRole("button", { name: "Zapri predogled" })).toBeFocused();
  for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
  expect(await d.evaluate((el) => el.contains(document.activeElement))).toBe(true);
});

test("the image is shown from the session preview URL, not a signed link", async ({ page, api }) => {
  await files(page).getByRole("button", { name: "Predogled Tloris.png" }).click();
  const img = dialog(page).getByRole("img", { name: "Tloris.png" });
  await expect(img).toBeVisible();
  expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  expect(await img.getAttribute("src")).toMatch(/\/api\/v1\/attachments\/30000000-[0-9a-f-]+\/preview$/);
  expect(api.imageLoads.some((p) => p.includes("/content"))).toBe(false);
});

test("the PDF is framed from the preview URL, without a sandbox attribute but under the response's CSP sandbox", async ({ page }) => {
  const response = page.waitForResponse((r) => r.url().includes("/api/v1/attachments/20000000") && r.url().endsWith("/preview"));
  await files(page).getByRole("button", { name: "Predogled Ponudba_v2.pdf" }).click();
  const frame = dialog(page).locator("iframe");
  await expect(frame).toHaveAttribute("title", "Ponudba_v2.pdf");
  expect(await frame.getAttribute("src")).toMatch(/\/api\/v1\/attachments\/20000000-[0-9a-f-]+\/preview$/);
  // Chromium shows no PDF in a sandboxed frame; the response's CSP is the sandbox (ADR-074).
  expect(await frame.getAttribute("sandbox")).toBeNull();
  const r = await response;
  expect(r.headers()["content-type"]).toBe("application/pdf");
  expect(r.headers()["content-security-policy"]).toContain("sandbox");
});

test("text is shown as text: markup is escaped and nothing in it runs", async ({ page }) => {
  await files(page).getByRole("button", { name: "Predogled zapisnik.txt" }).click();
  const pre = dialog(page).locator("pre[data-preview-text]");
  await expect(pre).toContainText("<script>window.__pwned = 1</script>");
  await expect(pre).toContainText("<b>krepko</b>");
  await expect(pre.locator("b, script, img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  await expect(dialog(page)).not.toContainText("Prikazan je le prvi 1 MB");
});

test.describe("long text", () => {
  test.use({ truncated: { on: true } });
  test("a cut text says so", async ({ page }) => {
    await files(page).getByRole("button", { name: "Predogled zapisnik.txt" }).click();
    await expect(dialog(page)).toContainText("Prikazan je le prvi 1 MB besedila.");
  });
});

test("audio plays with native controls", async ({ page }) => {
  await files(page).getByRole("button", { name: "Predogled posnetek.wav" }).click();
  const audio = dialog(page).locator("audio");
  await expect(audio).toHaveAttribute("controls", "");
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.readyState)).toBeGreaterThan(0);
  expect(await audio.evaluate((el: HTMLAudioElement) => el.duration)).toBeCloseTo(0.2, 1);
});

test("a file the api refuses to preview says so and offers the download", async ({ page }) => {
  await files(page).getByRole("button", { name: "Predogled slika.png" }).click();
  const d = dialog(page);
  await expect(d.getByRole("alert")).toContainText("Predogleda te datoteke ni mogoče prikazati.");
  await expect(d.getByRole("alert").getByRole("link", { name: "Prenesi" })).toHaveAttribute("download", "slika.png");
});

test("download still works: from the card's icon and from the preview", async ({ page }) => {
  const fromCard = page.waitForEvent("download");
  await files(page).getByRole("link", { name: "Prenesi Ponudba_v2.pdf" }).click();
  expect((await fromCard).suggestedFilename()).toBe("Ponudba_v2.pdf");
  await files(page).getByRole("button", { name: "Predogled Ponudba_v2.pdf" }).click();
  const fromPreview = page.waitForEvent("download");
  await dialog(page).getByRole("link", { name: "Prenesi Ponudba_v2.pdf" }).click();
  expect((await fromPreview).suggestedFilename()).toBe("Ponudba_v2.pdf");
});

test("on phones the preview fills the screen", async ({ page, isMobile }) => {
  test.skip(!isMobile, "phone layout");
  await files(page).getByRole("button", { name: "Predogled Tloris.png" }).click();
  const box = await dialog(page).boundingBox();
  const viewport = page.viewportSize()!;
  expect(box).toMatchObject({ x: 0, y: 0, width: viewport.width, height: viewport.height });
  // The controls stay reachable at full size (44 px).
  const close = await dialog(page).getByRole("button", { name: "Zapri predogled" }).boundingBox();
  expect(close!.width).toBeGreaterThanOrEqual(44);
});
