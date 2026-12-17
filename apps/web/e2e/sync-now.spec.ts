import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-071: "Preveri novo pošto", the refresh button beside "Sinhronizirano pred …" in the sidebar footer (the drawer on
 * a phone). It asks the api to have the worker check the server now, spins until the mailboxes reported back, and the
 * footer then says "zdaj".
 */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

async function footer(page: Page, isMobile: boolean, menu = "Meni"): Promise<Locator> {
  if (isMobile) {
    await page.getByRole("button", { name: menu }).click();
    return page.getByRole("dialog", { name: menu }).getByTestId("sidebar-footer");
  }
  return page.locator("aside").getByTestId("sidebar-footer");
}

const button = (f: Locator) => f.getByRole("button", { name: "Preveri novo pošto", exact: true });

test("the button spins until the worker checked the mailboxes, then the footer says now", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  const f = await footer(page, isMobile);
  await expect(f.getByText("Sinhronizirano pred 2 min")).toBeVisible();
  const b = button(f);
  await expect(b).toHaveAttribute("aria-busy", "false");
  if (!isMobile) {
    await b.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Preveri novo pošto");
  }

  api.syncNowHeld = true;
  await b.click();
  await expect(b).toHaveAttribute("aria-busy", "true");
  await expect(b.locator("[data-spinning]")).toHaveCount(1);
  await expect(f.locator("[data-sync-now-status]")).toHaveText("Preverjam novo pošto …");
  // More clicks while it runs send nothing more.
  await b.click();
  await b.click();
  await page.waitForTimeout(1_500); // the client polls GET /mailboxes meanwhile; the worker has not run
  await expect(b).toHaveAttribute("aria-busy", "true");
  await expect(f.getByText("Sinhronizirano pred 2 min")).toBeVisible();
  expect(api.syncNows).toHaveLength(1);
  expect(api.syncNows[0]!.body).toEqual({});
  expect(api.syncNows[0]!.csrf).toBeTruthy();

  api.releaseSyncNow();
  await expect(b).toHaveAttribute("aria-busy", "false", { timeout: 5_000 });
  await expect(f.getByText("Sinhronizirano zdaj")).toBeVisible();
  await expect(b.locator("[data-spinning]")).toHaveCount(0);
  await expect(f.locator("[data-sync-now-status]")).toHaveText("");
});

test("a mailbox that needs a new password: the button stays, its state stays in the switcher, the check ends", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  // Refused from here on (the next list says so), as the worker reports a refused password.
  api.mailboxes.mailboxes[1]!.syncState = "error";
  const f = await footer(page, isMobile);
  await button(f).click();
  await expect(button(f)).toHaveAttribute("aria-busy", "false", { timeout: 5_000 });
  expect(api.syncNows).toHaveLength(1);
  // The footer line says nothing while a mailbox fails (as before); the switcher names it.
  await expect(f.getByText(/^Sinhronizirano/)).toHaveCount(0);
  await expect(button(f)).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: /Pošte ni bilo mogoče preveriti|Strežnik se še ni odzval/ })).toHaveCount(0);
});

test.describe("failure", () => {
  test.use({ mockOptions: { syncNowFails: 500 } });
  test("the server refuses: a toast says so, the button stops, nothing breaks", async ({ page, api, errors, isMobile }) => {
    await page.goto("/mail/inbox");
    await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
    const f = await footer(page, isMobile);
    await button(f).click();
    await expect(page.getByRole("alert").filter({ hasText: "Pošte ni bilo mogoče preveriti. Poskusite znova." })).toBeVisible();
    await expect(button(f)).toHaveAttribute("aria-busy", "false");
    await expect(f.getByText("Sinhronizirano pred 2 min")).toBeVisible();
    expect(api.syncNows).toHaveLength(1);
    expect(errors.every((e) => e.includes("500"))).toBe(true);
    errors.length = 0; // the browser logs the 500
  });
});

test("in English", async ({ page, isMobile }) => {
  await page.addInitScript(() => localStorage.setItem("dt.locale", "en"));
  await page.goto("/mail/inbox");
  const f = await footer(page, isMobile, "Menu");
  await expect(button(f)).toHaveCount(0);
  await expect(f.getByRole("button", { name: "Check for new mail", exact: true })).toBeVisible();
});
