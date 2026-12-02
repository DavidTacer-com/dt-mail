import { test } from "@playwright/test";
import { manyMailboxes } from "./many-mailboxes";
import { mockApi } from "./mock-api";

/**
 * Proof screenshots for TASK-046 (run with `SHOTS_DIR=<dir> SHOTS_PREFIX=before|after`); skipped otherwise. Fixture mailboxes
 * only (synthetic addresses). The sidebar's long mailbox list scrolled to its end, per theme, on a desktop and a phone.
 */
test.skip(!process.env.SHOTS_DIR, "set SHOTS_DIR to write proof screenshots");

for (const scheme of ["light", "dark"] as const) {
  test(`sidebar ${scheme}`, async ({ page, isMobile }, info) => {
    await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
    await mockApi(page, { mailboxes: (b) => manyMailboxes(b) });
    await page.setViewportSize(isMobile ? { width: 412, height: 780 } : { width: 1280, height: 640 });
    await page.goto("/mail/inbox");
    await page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first().waitFor();
    const side = isMobile ? (await page.getByRole("button", { name: "Meni" }).click(), page.getByRole("dialog", { name: "Meni" })) : page.locator("aside");
    await side.getByTestId("sidebar-scroll").evaluate((el) => (el.scrollTop = el.scrollHeight));
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    const base = `${process.env.SHOTS_DIR}/${process.env.SHOTS_PREFIX ?? "shot"}-${isMobile ? "phone" : "desktop"}-${scheme}`;
    await page.screenshot({ path: `${base}-sidebar-scrolled.png` });
    if (process.env.SHOTS_PREFIX === "after") {
      await side.getByRole("button", { name: "Nastavitve" }).click();
      await page.getByRole("dialog", { name: "Nastavitve" }).waitFor();
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${base}-settings.png` });
    }
    info.annotations.push({ type: "shot", description: base });
  });
}
