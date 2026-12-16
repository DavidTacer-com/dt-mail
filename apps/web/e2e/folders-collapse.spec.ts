import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-069: "Moje mape" is a disclosure. Collapsed it hides the folders and "Nova mapa", keeps the folder being shown,
 * shows the unread sum, and is remembered on this device (after a reload). Keyboard: Enter and Space on the heading's
 * button. Desktop sidebar and the phone drawer.
 */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && !/Blocked script execution in 'about:srcdoc'/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const MAILBOX = "00000000-0000-4000-8000-000000000101";
const phone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768;

async function sidebar(page: Page) {
  if (phone(page)) {
    const drawer = page.getByRole("dialog", { name: "Meni" });
    if (!(await drawer.isVisible())) await page.getByRole("button", { name: "Meni" }).click();
    return drawer;
  }
  return page.locator("aside");
}
const myFolders = async (page: Page) => (await sidebar(page)).getByRole("navigation", { name: "Moje mape" });
const toggle = async (page: Page) => (await myFolders(page)).getByTestId("folders-toggle");

async function createFolder(page: Page, name: string) {
  await (await myFolders(page)).getByRole("button", { name: "Nova mapa" }).click();
  const dialog = page.getByTestId("folder-dialog");
  await dialog.getByLabel("Ime mape").fill(name);
  await dialog.getByRole("button", { name: "Ustvari" }).click();
  await expect(dialog).toBeHidden();
}

test("collapses and expands Moje mape, keeps the folder being shown, remembers the choice", async ({ page }) => {
  await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
  await createFolder(page, "Računi");
  await createFolder(page, "Potovanja");

  let nav = await myFolders(page);
  const button = await toggle(page);
  await expect(button).toHaveAccessibleName("Moje mape");
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(nav.getByRole("link")).toHaveText(["Potovanja", "Računi"]);

  // Open a folder, then collapse: only that folder stays listed, "Nova mapa" is hidden.
  await nav.getByRole("link", { name: "Računi" }).click();
  await expect(page).toHaveURL(/view=folder|\/mail\/folder/);
  nav = await myFolders(page);
  await (await toggle(page)).click();
  await expect(await toggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(nav.getByRole("link")).toHaveText(["Računi"]);
  await expect(nav.getByRole("link", { name: "Računi" })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("button", { name: "Nova mapa" })).toBeHidden();

  // Elsewhere nothing of the list shows; the choice survives a reload.
  await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
  nav = await myFolders(page);
  await expect(await toggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(nav.getByRole("link")).toHaveCount(0);
  await page.reload();
  nav = await myFolders(page);
  await expect(await toggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(nav.getByRole("link")).toHaveCount(0);

  // Keyboard: Enter expands, Space collapses again, Enter expands.
  const b = await toggle(page);
  await b.focus();
  await page.keyboard.press("Enter");
  await expect(b).toHaveAttribute("aria-expanded", "true");
  await expect(nav.getByRole("link")).toHaveText(["Potovanja", "Računi"]);
  await expect(nav.getByRole("button", { name: "Nova mapa" })).toBeVisible();
  await page.keyboard.press(" ");
  await expect(b).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(b).toHaveAttribute("aria-expanded", "true");
  await page.reload();
  await expect(await toggle(page)).toHaveAttribute("aria-expanded", "true");
});
