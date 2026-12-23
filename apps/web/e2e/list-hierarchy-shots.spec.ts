import { test } from "@playwright/test";
import { mockApi } from "./mock-api";

/**
 * Proof screenshots for TASK-079 (run with `SHOTS_DIR=<dir> SHOTS_PREFIX=before|after`); skipped otherwise. Fixture mail
 * only. The Inbox list with its date sections, desktop and phone, light and dark.
 */
test.skip(!process.env.SHOTS_DIR, "set SHOTS_DIR to write proof screenshots");

for (const scheme of ["light", "dark"] as const) {
  test(`shot ${scheme}`, async ({ page, isMobile }) => {
    await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
    await mockApi(page);
    await page.goto("/mail/inbox");
    await page.locator("li[data-thread-id]").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOTS_DIR}/${process.env.SHOTS_PREFIX ?? "shot"}-${isMobile ? "phone" : "desktop"}-${scheme}.png` });
  });
}
