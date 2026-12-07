import { test } from "@playwright/test";
import { mockApi } from "./mock-api";

/**
 * Proof screenshots for TASK-051 (run with `SHOTS_DIR=<dir> SHOTS_PREFIX=before|after`); skipped otherwise. Fixture mail only.
 * Desktop: a conversation open next to the list (after: expanded in the list, one message open). Phone: the list (after:
 * with an expanded conversation) and a message full screen.
 */
test.skip(!process.env.SHOTS_DIR, "set SHOTS_DIR to write proof screenshots");

const T = (i: number) => `00000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`;

for (const scheme of ["light", "dark"] as const) {
  test(`desktop ${scheme}`, async ({ page, isMobile }) => {
    test.skip(isMobile, "desktop project");
    await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
    const api = await mockApi(page);
    api.threads.threads.find((t) => t.id === T(2))!.draftCount = 1;
    await page.setViewportSize({ width: 1440, height: 820 });
    await page.goto(`/mail/inbox?thread=${T(2)}`);
    await page.locator("li[data-thread-id]").first().waitFor();
    const chevron = page.locator(`li[data-thread-id="${T(2)}"] [data-expand]`);
    if (await chevron.count()) {
      await chevron.click();
      await page.locator(`li[data-sub-row][data-parent-thread="${T(2)}"]`).nth(1).locator("a").click();
      await page.locator("article").first().waitFor();
    } else await page.locator("h2").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOTS_DIR}/${process.env.SHOTS_PREFIX ?? "shot"}-desktop-${scheme}.png` });
  });

  test(`phone ${scheme}`, async ({ page, isMobile }) => {
    test.skip(!isMobile, "mobile project");
    await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
    const api = await mockApi(page);
    api.threads.threads.find((t) => t.id === T(2))!.draftCount = 1;
    await page.goto("/mail/inbox");
    await page.locator("li[data-thread-id]").first().waitFor();
    const chevron = page.locator(`li[data-thread-id="${T(2)}"] [data-expand]`);
    if (await chevron.count()) await chevron.tap();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
    const base = `${process.env.SHOTS_DIR}/${process.env.SHOTS_PREFIX ?? "shot"}-phone-${scheme}`;
    await page.screenshot({ path: `${base}-list.png` });
    if (await chevron.count()) {
      await page.locator(`li[data-sub-row][data-parent-thread="${T(2)}"]`).nth(1).locator("a").tap();
      await page.locator("article").first().waitFor();
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${base}-message.png` });
    }
  });
}
