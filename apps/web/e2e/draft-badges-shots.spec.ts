import { test } from "@playwright/test";
import { mockApi } from "./mock-api";

/**
 * Proof screenshots for TASK-054 (run with `SHOTS_DIR=<dir> SHOTS_PREFIX=before|after`); skipped otherwise. Fixture mail
 * only. The open conversation with every message collapsed (the Owner's case), desktop and phone, light and dark.
 */
test.skip(!process.env.SHOTS_DIR, "set SHOTS_DIR to write proof screenshots");

const T = (i: number) => `00000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`;

for (const scheme of ["light", "dark"] as const) {
  test(`shot ${scheme}`, async ({ page, isMobile }) => {
    await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
    const api = await mockApi(page);
    api.threads.threads.find((t) => t.id === T(2))!.draftCount = 1;
    await page.goto(`/mail/inbox?thread=${T(2)}`);
        await page.locator("article").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    const base = `${process.env.SHOTS_DIR}/${process.env.SHOTS_PREFIX ?? "shot"}-${isMobile ? "phone" : "desktop"}-${scheme}`;
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${base}-expanded.png` });
    // Every message folded to one line (the Owner's case): the draft is the newest message.
    while (await page.locator("article").count()) await page.locator("article button[data-toggle]").first().click();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${base}-collapsed.png` });
  });
}
