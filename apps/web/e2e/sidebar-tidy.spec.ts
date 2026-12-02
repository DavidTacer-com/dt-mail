import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { manyMailboxes } from "./many-mailboxes";
import { mockApi } from "./mock-api";

/**
 * TASK-046: the sidebar's top (logo, settings, "Novo sporočilo") is fixed and only the folders and mailboxes scroll;
 * theme and language moved from the footer into Settings ("Videz in jezik"). On a phone the same sidebar is the drawer.
 */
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

async function sidebar(page: Page, isMobile: boolean): Promise<Locator> {
  if (isMobile) {
    await page.getByRole("button", { name: "Meni" }).click();
    return page.getByRole("dialog", { name: "Meni" });
  }
  return page.locator("aside");
}

/** Fully inside the visible window, not clipped by the scroller or the screen. */
async function inViewport(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  const box = (await target.boundingBox())!;
  const vp = page.viewportSize()!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
  return box;
}

test("a long mailbox list scrolls under a fixed top: Novo sporočilo and Nastavitve stay in view", async ({ page, isMobile }) => {
  await mockApi(page, { mailboxes: (b) => manyMailboxes(b) });
  // Short enough that fifteen mailboxes cannot fit beside the folders.
  await page.setViewportSize(isMobile ? { width: 412, height: 560 } : { width: 1280, height: 560 });
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  const side = await sidebar(page, isMobile);
  const compose = side.getByRole("button", { name: "Novo sporočilo", exact: true });
  const settings = side.getByRole("button", { name: "Nastavitve" });
  const before = await inViewport(page, compose);
  await inViewport(page, settings);

  const scroller = side.getByTestId("sidebar-scroll");
  // The list really overflows, and the top is not inside it.
  expect(await scroller.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);
  expect(await scroller.locator("button", { hasText: "Novo sporočilo" }).count()).toBe(0);
  await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
  expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);

  // Scrolled to the very end: the last mailbox is reachable, the top has not moved.
  await expect(side.getByRole("button", { name: "Dodaj nabiralnik" })).toBeInViewport();
  const after = await inViewport(page, compose);
  expect(after.y).toBe(before.y);
  await inViewport(page, settings);
  // The footer stays in view too.
  await inViewport(page, side.getByRole("button", { name: "Odjava" }));

  if (isMobile) {
    // The drawer's compose opens the composer and closes the drawer; the floating "Novo" is there once it is closed.
    await compose.click();
    await expect(page.getByRole("dialog", { name: "Meni" })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Besedilo sporočila" })).toBeVisible();
  }
});

test("the footer is compact: sync status, address and Odjava; no theme or language switch in the sidebar", async ({ page, isMobile }) => {
  await mockApi(page);
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  const side = await sidebar(page, isMobile);
  await expect(side.getByRole("radiogroup")).toHaveCount(0);
  const footer = side.getByTestId("sidebar-footer");
  await expect(footer.getByText(/^Sinhronizirano/)).toBeVisible();
  await expect(footer.getByRole("button", { name: "Odjava" })).toBeVisible();
});

test("theme and language are changed in Settings, keep working by keyboard and persist", async ({ page, isMobile }) => {
  await mockApi(page);
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  await (await sidebar(page, isMobile)).getByRole("button", { name: "Nastavitve" }).click();
  const dialog = page.getByRole("dialog", { name: "Nastavitve" });
  const section = dialog.getByRole("region", { name: "Videz in jezik" });
  // First section of the dialog.
  await expect(dialog.locator("section").first()).toHaveAccessibleName("Videz in jezik");

  await section.getByRole("radio", { name: "Temna" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // Arrow keys move and select, as before.
  await section.getByRole("radio", { name: "Temna" }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(section.getByRole("radio", { name: "Svetla" })).toBeFocused();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await section.getByRole("radio", { name: "Temna" }).click();

  await section.getByRole("radio", { name: "English" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  // The dialog is named in the new language too.
  const english = page.getByRole("dialog", { name: "Settings" });
  await expect(english.getByRole("region", { name: "Appearance and language" })).toBeVisible();
  await expect(english.getByRole("radiogroup", { name: "Theme" })).toBeVisible();

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
});
