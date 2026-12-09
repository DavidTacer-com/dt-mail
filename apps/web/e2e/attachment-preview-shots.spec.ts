import { readFileSync } from "node:fs";
import { test } from "@playwright/test";
import type { AttachmentMeta } from "../app/_lib/api/types";
import { mockApi } from "./mock-api";

/**
 * Proof screenshots for TASK-053 (run with `SHOTS_DIR=<dir>`); skipped otherwise. Fixture mail and synthetic files only:
 * the PDF is made by the mock, the image is the app's own icon, the text is made here. Full Chromium for its PDF viewer.
 */
test.skip(!process.env.SHOTS_DIR, "set SHOTS_DIR to write proof screenshots");
test.use({ channel: "chromium" });

const TEXT: AttachmentMeta = {
  id: "40000000-0000-4000-8000-000000000004", filename: "zapisnik.csv", mime: "text/csv", size: 1_400, inline: false, contentId: null,
  downloadUrl: "/api/v1/attachments/40000000-0000-4000-8000-000000000004/content?disposition=attachment&t=fixture-token", previewUrl: null, previewKind: "text",
};
const CSV = "datum;postavka;znesek\n2026-12-01;Pisarniški material;42,50\n2026-12-03;Tiskanje;18,00\n2026-12-07;Kava za sestanek;9,80\n<b>oznake ostanejo besedilo</b>\n";
const ICON = readFileSync(new URL("../public/icon-512.png", import.meta.url));

for (const scheme of ["light", "dark"] as const) {
  for (const what of ["pdf", "image", "text"] as const) {
    test(`preview ${what} ${scheme}`, async ({ page, isMobile }) => {
      await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
      await page.emulateMedia({ colorScheme: scheme });
      const api = await mockApi(page, { extraAttachments: (id) => (id === target ? [TEXT] : []) });
      const target = api.threads.threads[4]!.id;
      await page.route("**/api/v1/attachments/*/preview", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.includes("30000000")) return route.fulfill({ status: 200, contentType: "image/png", body: ICON });
        if (path.includes(TEXT.id)) return route.fulfill({ status: 200, contentType: "text/plain; charset=utf-8", headers: { "x-preview-truncated": "false" }, body: CSV });
        return route.fallback();
      });
      await page.goto(`/mail/inbox?thread=${target}`);
      const name = { pdf: "Ponudba_v2.pdf", image: "Tloris.png", text: "zapisnik.csv" }[what];
      if (what === "pdf" && scheme === "light" && !isMobile) {
        await page.getByRole("region", { name: "Priponke" }).scrollIntoViewIfNeeded();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `${process.env.SHOTS_DIR}/cards-desktop-light.png` });
      }
      await page.getByRole("button", { name: `Predogled ${name}` }).click();
      await page.locator("dialog[data-attachment-preview]").waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(what === "pdf" ? 1500 : 400);
      await page.screenshot({ path: `${process.env.SHOTS_DIR}/preview-${what}-${isMobile ? "phone" : "desktop"}-${scheme}.png` });
    });
  }
}
