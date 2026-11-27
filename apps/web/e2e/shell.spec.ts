import { expect, test as base } from "@playwright/test";

/** Every test fails on console errors or uncaught page errors. */
const test = base.extend<{ errors: string[] }>({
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

test.describe("desktop shell", () => {
  test.skip(({ isMobile }) => isMobile, "desktop layout");

  test("opens the inbox with sidebar, counts and Slovenian text", async ({ page }) => {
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

  test("a stored theme never flips during load", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.addInitScript(() => {
      localStorage.setItem("dt.theme", "light");
      const seen: string[] = [];
      (window as unknown as { themes: string[] }).themes = seen;
      // Runs before <html> exists: observe the document for the attribute on any element.
      // Callbacks are batched, so record every intermediate value through oldValue, not the value at callback time.
      new MutationObserver((records) => {
        for (const r of records) if (r.oldValue !== null) seen.push(r.oldValue);
        seen.push(document.documentElement.dataset.theme ?? "");
      }).observe(document, { attributes: true, subtree: true, attributeOldValue: true, attributeFilter: ["data-theme"] });
    });
    await page.goto("/mail/inbox");
    await expect(page.getByRole("radio", { name: "Svetla" })).toHaveAttribute("aria-checked", "true");
    const themes = await page.evaluate(() => (window as unknown as { themes: string[] }).themes);
    expect(themes.filter((t) => t !== "light")).toEqual([]);
  });

  test("theme radios work with the arrow keys", async ({ page }) => {
    await page.goto("/mail/inbox");
    const system = page.getByRole("radio", { name: "Kot sistem" });
    await system.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "Svetla" })).toBeFocused();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(system).toHaveAttribute("tabindex", "-1");
  });

  test("tenant colours override the brand in both themes", async ({ page }) => {
    await page.goto("/mail/inbox?fake=tenant");
    const brand = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--dt-color-brand").trim());
    const ink = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--dt-color-ink").trim());
    await page.getByRole("radio", { name: "Svetla" }).click();
    await expect.poll(brand).toBe("#FF6600");
    expect(await ink()).toBe("#102030");
    await page.getByRole("radio", { name: "Temna" }).click();
    await expect.poll(brand).toBe("#FF6600");
    expect(await ink()).toBe("#ECE7DC");
  });

  test("language switch to English persists", async ({ page }) => {
    await page.goto("/mail/inbox");
    await page.getByRole("radio", { name: "English" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  });

  test("skip link moves focus to the main content", async ({ page }) => {
    await page.goto("/mail/inbox");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Preskoči na vsebino" });
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main")).toBeFocused();
  });

  test("unknown views are 404", async ({ page, errors }) => {
    const res = await page.goto("/mail/bogus");
    expect(res?.status()).toBe(404);
    // The browser logs the 404 document itself as a console error; that one is expected here.
    expect(errors.every((e) => e.includes("404"))).toBe(true);
    errors.length = 0;
  });
});

test.describe("both layouts", () => {
  test("shows an error with a working retry when the api fails", async ({ page }) => {
    await page.goto("/mail/inbox?fake=fail");
    const alert = page.getByRole("alert").filter({ hasText: "Podatkov ni bilo mogoče naložiti." });
    await expect(alert).toBeVisible();
    await alert.getByRole("button", { name: "Poskusi znova" }).click();
    // The fake keeps failing, so the alert comes back after the retry.
    await expect(alert).toBeVisible();
  });
});

test.describe("mobile shell", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile layout");

  test("list first, sidebar in a drawer", async ({ page }) => {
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
  });

  test("the content behind the open drawer is inert", async ({ page }) => {
    await page.goto("/mail/inbox");
    await page.getByRole("button", { name: "Meni" }).click();
    const drawer = page.getByRole("dialog", { name: "Meni" });
    await expect(drawer).toBeVisible();
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Tab");
      // Focus may leave the page (browser UI), but never lands on the inert content behind the drawer.
      const behind = await page.evaluate(() => !!document.activeElement?.closest("[inert]"));
      expect(behind).toBe(false);
    }
  });

  test("no horizontal overflow", async ({ page }) => {
    await page.goto("/mail/inbox");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });
});
