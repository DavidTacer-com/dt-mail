import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/** Every test fails on console errors or uncaught page errors. */
const test = base.extend<{ errors: string[]; api: MockState }>({
  // The live client talks to a mocked /api/v1 (shared fixtures); tests that need other answers re-route first.
  api: [async ({ page }, use) => use(await mockApi(page)), { auto: true }],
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

/** Theme and language live in Settings, "Videz in jezik" (TASK-046). */
async function openSettings(page: Page) {
  await page.getByRole("button", { name: "Nastavitve" }).click();
  const dialog = page.getByRole("dialog", { name: "Nastavitve" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("desktop shell", () => {
  test.skip(({ isMobile }) => isMobile, "desktop layout");

  test("opens the inbox with sidebar, counts and Slovenian text", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    await expect(page.getByRole("heading", { level: 1, name: "Prejeto" })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Mape" });
    await expect(nav.getByRole("link", { name: /Prejeto/ })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("link", { name: /Prejeto/ })).toContainText("4");
    await expect(page.getByRole("region", { name: "Prejeto" }).getByText("4 neprebrana")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Nabiralniki" }).getByText("info@zgled-studio.si")).toBeVisible();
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
    await (await openSettings(page)).getByRole("radio", { name: "Svetla" }).click();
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
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect((await openSettings(page)).getByRole("radio", { name: "Svetla" })).toHaveAttribute("aria-checked", "true");
    const themes = await page.evaluate(() => (window as unknown as { themes: string[] }).themes);
    expect(themes.filter((t) => t !== "light")).toEqual([]);
  });

  test("theme radios work with the arrow keys", async ({ page }) => {
    await page.goto("/mail/inbox");
    const dialog = await openSettings(page);
    const system = dialog.getByRole("radio", { name: "Kot sistem" });
    await system.focus();
    await page.keyboard.press("ArrowRight");
    await expect(dialog.getByRole("radio", { name: "Svetla" })).toBeFocused();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(system).toHaveAttribute("tabindex", "-1");
  });

  test("tenant colours override the brand in both themes", async ({ page }) => {
    await page.unrouteAll();
    await mockApi(page, { tenantTokens: { brand: "#FF6600", ink: "#102030" } });
    await page.goto("/mail/inbox");
    const brand = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--dt-color-brand").trim());
    const ink = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--dt-color-ink").trim());
    const dialog = await openSettings(page);
    await dialog.getByRole("radio", { name: "Svetla" }).click();
    await expect.poll(brand).toBe("#FF6600");
    expect(await ink()).toBe("#102030");
    await dialog.getByRole("radio", { name: "Temna" }).click();
    await expect.poll(brand).toBe("#FF6600");
    expect(await ink()).toBe("#ECE7DC");
  });

  test("language switch to English persists", async ({ page }) => {
    await page.goto("/mail/inbox");
    await (await openSettings(page)).getByRole("radio", { name: "English" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  });

  test("skip link moves focus to the main content", async ({ page }) => {
    await page.goto("/mail/inbox");
    await page.getByRole("heading", { level: 1 }).waitFor();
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
  test("shows an error with a working retry when the api fails", async ({ page, errors }) => {
    await page.unrouteAll();
    await mockApi(page, { fail: true });
    await page.goto("/mail/inbox");
    const alert = page.getByRole("alert").filter({ hasText: "Podatkov ni bilo mogoče naložiti." }).first();
    await expect(alert).toBeVisible();
    await alert.getByRole("button", { name: "Poskusi znova" }).click();
    // The mock keeps failing, so the alert comes back after the retry.
    await expect(alert).toBeVisible();
    // The browser logs each failed (500) response; those are the point of this test.
    expect(errors.every((e) => e.includes("500"))).toBe(true);
    errors.length = 0;
  });
});

test.describe("sign-in", () => {
  test.skip(({ isMobile }) => isMobile, "flow is layout-independent");

  test("signed-out visitors go to sign-in and come back after signing in", async ({ page, api, errors }) => {
    api.signedIn = false;
    await page.goto("/mail/sent");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fmail%2Fsent$/);
    await expect(page.getByRole("heading", { level: 1, name: "Prijava" })).toBeVisible();

    await page.getByLabel("E-naslov").fill("info@zgled-studio.si");
    await page.getByLabel("Geslo").fill("napacno");
    await page.getByRole("button", { name: "Prijavi se" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Napačen e-naslov ali geslo." })).toBeVisible();

    await page.getByLabel("Geslo").fill("pravilno-geslo");
    await page.getByRole("button", { name: "Prijavi se" }).click();
    await expect(page).toHaveURL(/\/mail\/sent$/);
    await expect(page.getByRole("heading", { level: 1, name: "Poslano" })).toBeVisible();
    // 401 answers are logged by the browser; they are expected while signed out.
    expect(errors.every((e) => e.includes("401"))).toBe(true);
    errors.length = 0;
  });

  test("sign-out sends the CSRF token and returns to sign-in", async ({ page, api, errors }) => {
    await page.goto("/mail/inbox");
    await expect(page.getByText("info@zgled-studio.si").first()).toBeVisible();
    await page.getByRole("button", { name: "Odjava" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    expect(api.signOutCsrf).toEqual(["fixture-csrf-token"]);
    // The sign-in page checks /me (signed-in visitors skip it); that 401 is expected and may or may not be logged yet.
    await page.waitForTimeout(300);
    expect(errors.every((e) => e.includes("401"))).toBe(true);
    errors.length = 0;
  });

  test("an outside next target is ignored", async ({ page, api, errors }) => {
    api.signedIn = false;
    await page.goto("/sign-in?next=https://evil.test/");
    await page.getByLabel("E-naslov").fill("info@zgled-studio.si");
    await page.getByLabel("Geslo").fill("pravilno-geslo");
    await page.getByRole("button", { name: "Prijavi se" }).click();
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    expect(errors.every((e) => e.includes("401"))).toBe(true);
    errors.length = 0;
  });

  for (const [name, signInError, message] of [
    ["rate limit", { status: 429, code: "rate_limited" }, "Preveč poskusov. Poskusite znova čez nekaj minut."],
    ["server unreachable", { status: 503, code: "unavailable" }, "Poštni strežnik trenutno ni dosegljiv. Poskusite znova kasneje."],
    ["network failure", "network", "Poštni strežnik trenutno ni dosegljiv. Poskusite znova kasneje."],
    ["other error", { status: 500, code: "internal" }, "Prijava ni uspela. Poskusite znova."],
  ] as const) {
    test(`sign-in shows the ${name} message`, async ({ page, errors }) => {
      await page.unrouteAll();
      await mockApi(page, { signedIn: false, signInError });
      await page.goto("/sign-in");
      await page.getByLabel("E-naslov").fill("info@zgled-studio.si");
      await page.getByLabel("Geslo").fill("pravilno-geslo");
      await page.getByRole("button", { name: "Prijavi se" }).click();
      await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible();
      errors.length = 0;
    });
  }

  test("a 401 is not retried and a signed-in visitor skips the form", async ({ page, api, errors }) => {
    api.signedIn = false;
    await page.goto("/mail/inbox");
    await expect(page).toHaveURL(/\/sign-in/);
    await page.waitForTimeout(1500);
    expect(api.meCalls).toBeLessThanOrEqual(2); // shell + sign-in page, no retries
    api.signedIn = true;
    await page.goto("/sign-in?next=%2Fmail%2Fstarred");
    await expect(page).toHaveURL(/\/mail\/starred$/);
    errors.length = 0;
  });

  test("a failed sign-out says so and keeps the user in the app", async ({ page, errors }) => {
    await page.unrouteAll();
    await mockApi(page, { signOutFails: true });
    await page.goto("/mail/inbox");
    await page.getByRole("button", { name: "Odjava" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Odjava ni uspela. Poskusite znova." })).toBeVisible();
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    errors.length = 0; // the 500 of the sign-out call is logged by the browser
  });

  test("the next user never sees the previous user's data", async ({ page, errors }) => {
    await page.goto("/mail/inbox");
    const box = page.locator("aside");
    await expect(page.getByText("info@zgled-studio.si").last()).toBeVisible();
    await page.getByRole("button", { name: "Odjava" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.getByLabel("E-naslov").fill("drugi@primer.si");
    await page.getByLabel("Geslo").fill("pravilno-geslo");
    await page.getByRole("button", { name: "Prijavi se" }).click();
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    await expect(box.getByText("drugi@primer.si")).toBeVisible();
    errors.length = 0;
  });

  test("the password can be shown and hidden", async ({ page, api, errors }) => {
    api.signedIn = false;
    await page.goto("/sign-in");
    const password = page.getByLabel("Geslo");
    await expect(password).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: "Pokaži" }).click();
    await expect(password).toHaveAttribute("type", "text");
    await page.getByRole("button", { name: "Skrij" }).click();
    await expect(password).toHaveAttribute("type", "password");
    errors.length = 0;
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
