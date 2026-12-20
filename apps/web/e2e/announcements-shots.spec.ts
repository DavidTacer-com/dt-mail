import { test } from "@playwright/test";
import { mockApi } from "./mock-api";

/**
 * Proof screenshots for TASK-052 (run with `SHOTS_DIR=<dir>`); skipped otherwise. Fixture mail only. The holiday greeting
 * on the desktop and phone projects, light and dark, over the inbox.
 */
test.skip(!process.env.SHOTS_DIR, "set SHOTS_DIR to write proof screenshots");

for (const scheme of ["light", "dark"] as const) {
  test(`holiday greeting ${scheme}`, async ({ page, isMobile }) => {
    await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
    await mockApi(page, { showAnnouncements: true });
    await page.clock.setFixedTime(new Date("2026-12-24T12:00:00+01:00"));
    await page.goto("/mail/inbox");
    await page.getByRole("dialog", { name: "Vesele praznike!" }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    // The twinkle is paused at full opacity so the shot is the same every run.
    await page.addStyleTag({ content: ".dt-twinkle { animation: none !important; }" });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${process.env.SHOTS_DIR}/greeting-${isMobile ? "phone" : "desktop"}-${scheme}.png` });
  });
}
