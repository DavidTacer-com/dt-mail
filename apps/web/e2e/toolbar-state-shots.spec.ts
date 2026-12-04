import { test } from "@playwright/test";
import { mockApi } from "./mock-api";

/**
 * Proof screenshots for TASK-049 (run with `SHOTS_DIR=<dir> SHOTS_PREFIX=before|after`); skipped otherwise. Fixture mail
 * only. The open thread's toolbar for a starred and an unstarred thread, per width and theme.
 */
test.skip(!process.env.SHOTS_DIR, "set SHOTS_DIR to write proof screenshots");

const WIDTHS = { wide: { width: 1440, height: 800 }, narrow: { width: 1000, height: 800 }, tablet: { width: 768, height: 900 }, phone: { width: 412, height: 780 } };

for (const scheme of ["light", "dark"] as const) {
  for (const [name, size] of Object.entries(WIDTHS)) {
    test(`toolbar ${name} ${scheme}`, async ({ page, isMobile }) => {
      test.skip(isMobile !== (name === "phone"), "phone width runs in the mobile project, the others on desktop");
      await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
      const api = await mockApi(page);
      await page.setViewportSize(size);
      await page.goto("/mail/inbox");
      await page.locator("li[data-thread-id]").first().waitFor();
      const ids = await page.locator("li[data-thread-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")!));
      const pickId = (flagged: boolean) => ids.find((i) => api.threads.threads.find((t) => t.id === i)!.flagged === flagged)!;
      for (const flagged of [false, true]) {
        await page.goto(`/mail/inbox?thread=${pickId(flagged)}`);
        // The open thread's own star button (the rows' hover-bar buttons carry data-action and are not rendered until hovered).
        await page.locator("button:not([data-action]):not([data-row-star])").filter({ hasText: /zvezdico/ }).first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(300);
        const base = `${process.env.SHOTS_DIR}/${process.env.SHOTS_PREFIX ?? "shot"}-${name}-${scheme}-${flagged ? "starred" : "unstarred"}`;
        await page.screenshot({ path: `${base}.png`, clip: { x: 0, y: 0, width: size.width, height: 120 } });
      }
    });
  }
}
