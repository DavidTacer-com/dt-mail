import { test } from "@playwright/test";
import { mockApi } from "./mock-api";

/**
 * Proof screenshots for TASK-057 (run with `SHOTS_DIR=<dir> SHOTS_PREFIX=before|after`); skipped otherwise. Fixture mail
 * only: the open conversation with the address popover and the details block, and the composer chip popover; desktop and
 * phone, light and dark.
 */
test.skip(!process.env.SHOTS_DIR, "set SHOTS_DIR to write proof screenshots");

const T = (i: number) => `00000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`;

for (const scheme of ["light", "dark"] as const) {
  test(`shot ${scheme}`, async ({ page, isMobile }) => {
    await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
    await mockApi(page);
    const base = `${process.env.SHOTS_DIR}/${process.env.SHOTS_PREFIX ?? "shot"}-${isMobile ? "phone" : "desktop"}-${scheme}`;
    const snap = async (name: string) => {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(350);
      await page.screenshot({ path: `${base}-${name}.png` });
    };
    // Four messages, the middle ones with Cc: expand all so Kp shows.
    await page.goto(`/mail/inbox?thread=${T(98)}`);
    await page.getByRole("button", { name: "Razširi vse" }).click();
    const article = page.locator("article").filter({ hasText: "Peter Novak" }).first();
    await article.scrollIntoViewIfNeeded();
    await snap("header");
    await article.getByRole("button", { name: "Podrobnosti" }).click();
    await snap("details");
    await article.getByRole("button", { name: "Skrij podrobnosti" }).click();
    await article.locator("p[data-keep] button").first().click();
    await page.locator("[data-person-popover]").waitFor();
    await snap("popover");
    await page.keyboard.press("Escape");
    // The composer: a chip's popover.
    await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
    const field = page.getByRole("combobox", { name: "Za", exact: true });
    await field.fill("Ana Novak <ana.novak@primer.example.test>");
    await field.press("Enter");
    await page.getByRole("list", { name: "Za" }).getByRole("button", { name: /^Ana Novak,/ }).click();
    await page.locator("[data-person-popover]").waitFor();
    await snap("composer-chip");
  });
}
