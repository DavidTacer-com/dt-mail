import { test } from "@playwright/test";
import { mockApi } from "./mock-api";

/** Proof screenshots for docs/tasks (run with SCREENSHOTS=1); skipped in CI. */
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to write proof screenshots");

for (const scheme of ["light", "dark"] as const) {
  test(`shell ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page);
    await page.goto("/mail/inbox");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `../../docs/tasks/TASK-014/${info.project.name}-${scheme}.png` });
    if (info.project.name === "mobile") {
      await page.getByRole("button", { name: "Meni" }).click();
      await page.getByRole("dialog").waitFor();
      await page.screenshot({ path: `../../docs/tasks/TASK-014/${info.project.name}-${scheme}-drawer.png` });
    }
  });

  test(`sign-in ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page, { signedIn: false });
    await page.goto("/sign-in");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `../../docs/tasks/TASK-014/${info.project.name}-${scheme}-sign-in.png` });
  });
}
