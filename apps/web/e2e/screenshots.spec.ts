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

  test(`composer ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page);
    await page.goto("/mail/inbox");
    await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
    await page.getByRole("button", { name: "Odgovori", exact: true }).click();
    const body = page.getByRole("textbox", { name: "Besedilo sporočila" });
    await body.waitFor();
    await page.keyboard.type("Hvala, ponudbo potrjujem. Dobava v treh tednih nam ");
    await page.keyboard.press("ControlOrMeta+b");
    await page.keyboard.type("ustreza");
    await page.keyboard.press("ControlOrMeta+b");
    await page.keyboard.type(".");
    await page.getByRole("textbox", { name: "Za", exact: true }).fill("Tomaž <tomaz@klima-servis>,");
    await page.locator('input[type="file"]').setInputFiles({ name: "Naročilnica 2026-118.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(184_000) });
    await page.getByText(/^Shranjeno ob/).first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `../../docs/tasks/TASK-018/${info.project.name}-${scheme}-reply.png` });
  });
}
