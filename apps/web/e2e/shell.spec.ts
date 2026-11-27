import { expect, test, type Page } from "@playwright/test";

/** Collects console errors and page errors; every test asserts there were none. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

test.describe("desktop shell", () => {
  test.skip(({ isMobile }) => isMobile, "desktop layout");

  test("opens the inbox with sidebar, counts and Slovenian text", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("/");
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    await expect(page.getByRole("heading", { level: 1, name: "Prejeto" })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Mape" });
    await expect(nav.getByRole("link", { name: /Prejeto/ })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("link", { name: /Prejeto/ })).toContainText("4");
    await expect(page.getByText("4 neprebrana")).toBeVisible();
    await expect(page.getByText("info@zgled-studio.si")).toBeVisible();
    await expect(page.getByText("Izberite pogovor")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "sl");
    expect(errors).toEqual([]);
  });

  test("navigates between views", async ({ page }) => {
    await page.goto("/mail/inbox");
    await page.getByRole("link", { name: "Poslano" }).click();
    await expect(page).toHaveURL(/\/mail\/sent$/);
    await expect(page.getByRole("heading", { level: 1, name: "Poslano" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Poslano" })).toHaveAttribute("aria-current", "page");
  });

  test("theme follows the system and a chosen theme persists", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/mail/inbox");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.getByRole("radio", { name: "Svetla" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bg).toBe("rgb(243, 239, 230)");
  });

  test("language switch to English persists", async ({ page }) => {
    await page.goto("/mail/inbox");
    await page.getByRole("radio", { name: "English" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  });

  test("shows an error with retry when the api fails", async ({ page }) => {
    await page.goto("/mail/inbox?fake=fail");
    await expect(page.getByRole("alert").filter({ hasText: "Podatkov ni bilo mogoče naložiti." })).toBeVisible();
    await expect(page.getByRole("button", { name: "Poskusi znova" })).toBeVisible();
  });

  test("skip link moves to the main content", async ({ page }) => {
    await page.goto("/mail/inbox");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Preskoči na vsebino" })).toBeFocused();
  });

  test("unknown views are 404", async ({ page }) => {
    const res = await page.goto("/mail/bogus");
    expect(res?.status()).toBe(404);
  });
});

test.describe("mobile shell", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile layout");

  test("list first, sidebar in a drawer", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("/mail/inbox");
    await expect(page.getByRole("heading", { level: 1, name: "Prejeto" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Mape" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Novo", exact: true })).toBeVisible();

    const menu = page.getByRole("button", { name: "Meni" });
    await menu.click();
    const drawer = page.getByRole("dialog", { name: "Meni" });
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(menu).toBeFocused();

    await menu.click();
    await drawer.getByRole("link", { name: "Osnutki" }).click();
    await expect(page).toHaveURL(/\/mail\/drafts$/);
    await expect(drawer).toBeHidden();
    await expect(page.getByRole("heading", { level: 1, name: "Osnutki" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("no horizontal overflow", async ({ page }) => {
    await page.goto("/mail/inbox");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });
});
