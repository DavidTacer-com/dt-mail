import { test } from "@playwright/test";
import { mockApi } from "./mock-api";

/**
 * Proof screenshots for TASK-060 (run with `SHOTS_DIR=<dir>`); skipped otherwise. Settings → Pravila with two rules, the
 * form open and one blocked domain, desktop and phone, light and dark. Synthetic data only.
 */
test.skip(!process.env.SHOTS_DIR, "set SHOTS_DIR to write proof screenshots");

const at = "2026-12-13T10:00:00.000Z";
const rules = [
  { id: "00000000-0000-4000-8000-0000000000a1", mailboxId: null, enabled: true, position: 0, folderMissing: false, createdAt: at, updatedAt: at, conditions: { from: "@shop.example.test", to: null, subject: null, hasAttachment: false }, actions: { markRead: true, star: false, moveTo: "archive", folderId: null } },
  { id: "00000000-0000-4000-8000-0000000000a2", mailboxId: null, enabled: false, position: 1, folderMissing: false, createdAt: at, updatedAt: at, conditions: { from: null, to: null, subject: "Račun", hasAttachment: true }, actions: { markRead: false, star: true, moveTo: null, folderId: null } },
];

for (const scheme of ["light", "dark"] as const) {
  test(`shot ${scheme}`, async ({ page, isMobile }) => {
    await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
    await mockApi(page);
    await page.route("**/api/v1/rules", (r) => r.fulfill({ json: { items: rules } }));
    await page.route("**/api/v1/blocked-senders", (r) => r.fulfill({ json: { items: [{ id: "00000000-0000-4000-8000-0000000000b1", kind: "domain", value: "spam.example.test", createdAt: at }] } }));
    await page.goto("/mail/inbox");
    await page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first().waitFor();
    if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
    await page.getByRole("button", { name: "Nastavitve" }).click();
    const section = page.getByRole("dialog", { name: "Nastavitve" }).getByRole("region", { name: "Pravila" });
    await section.getByTestId("rule").first().waitFor();
    await section.getByTestId("rule-new").click();
    await section.getByTestId("rule-from").fill("novice@example.test");
    await section.getByTestId("rule").first().scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${process.env.SHOTS_DIR}/rules-${isMobile ? "phone" : "desktop"}-${scheme}.png` });
  });
}
