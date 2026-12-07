import { test } from "@playwright/test";
import { mockApi } from "./mock-api";

/**
 * Proof screenshots for TASK-049b (run with `SHOTS_DIR=<dir> SHOTS_PREFIX=before|after`); skipped otherwise. Fixture mail
 * only. The open thread's toolbar (starred), per width, theme and with the assistant panel closed / open.
 */
test.skip(!process.env.SHOTS_DIR, "set SHOTS_DIR to write proof screenshots");

const WIDTHS = {
  wide: { width: 1700, height: 800 },
  medium: { width: 1280, height: 800 },
  narrow: { width: 1000, height: 800 },
  tablet: { width: 768, height: 900 },
  phone: { width: 412, height: 780 },
};

for (const scheme of ["light", "dark"] as const) {
  for (const [name, size] of Object.entries(WIDTHS)) {
    for (const panel of [false, true]) {
      if (panel && (name !== "wide" && name !== "medium")) continue;
      test(`toolbar ${name} ${scheme}${panel ? " panel" : ""}`, async ({ page, isMobile }) => {
        test.skip(isMobile !== (name === "phone"), "phone width runs in the mobile project, the others on desktop");
        await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
        const api = await mockApi(page, { aiOn: true });
        await page.setViewportSize(size);
        await page.goto("/mail/inbox");
        await page.locator("li[data-thread-id]").first().waitFor();
        const id = (await page.locator("li[data-thread-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")!))).find(
          (i) => api.threads.threads.find((t) => t.id === i)!.flagged,
        )!;
        await page.goto(`/mail/inbox?thread=${id}`);
        await page.locator("[data-toolbar-action]").first().waitFor();
        if (panel) await page.getByRole("button", { name: "AI pomočnik" }).filter({ visible: true }).click();
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(400);
        await page.screenshot({
          path: `${process.env.SHOTS_DIR}/${process.env.SHOTS_PREFIX ?? "shot"}-${name}-${scheme}${panel ? "-panel" : ""}.png`,
          clip: { x: 0, y: 0, width: size.width, height: 110 },
        });
      });
    }
  }
}
