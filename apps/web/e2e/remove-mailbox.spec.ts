import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";
import { FIXTURE_MAILBOX_PASSWORD } from "../app/_lib/api/fixtures";

/** TASK-023-2: "Odstrani nabiralnik" from a mailbox row's "⋯" in the switcher, after a confirm. */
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

const EVA = "00000000-0000-4000-8000-000000000102";
const BODY =
  "Iz DT Mail bodo izbrisana vsa shranjena sporočila, osnutki in geslo tega nabiralnika. Pošta na strežniku ostane nespremenjena; nabiralnik lahko kasneje znova dodate. Tega ni mogoče razveljaviti.";

async function sidebar(page: Page, isMobile: boolean): Promise<Locator> {
  if (isMobile) {
    await page.getByRole("button", { name: "Meni" }).click();
    return page.getByRole("dialog", { name: "Meni" });
  }
  return page.locator("aside");
}
const switcher = async (page: Page, isMobile: boolean) => (await sidebar(page, isMobile)).getByRole("navigation", { name: "Nabiralniki" });
const options = (nav: Locator, address: string) => nav.getByRole("button", { name: `Možnosti: ${address}`, exact: true });
const confirm = (page: Page) => page.getByRole("alertdialog");

test("Remove from the row menu: the dialog names the address; Cancel keeps it; confirm sends DELETE and the row goes", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  let nav = await switcher(page, isMobile);
  const menu = options(nav, "eva@zgled-studio.si");
  if (!isMobile) {
    // At rest it does not compete with the counts; it shows with the row's hover.
    await expect(menu).toHaveCSS("opacity", "0");
    await nav.getByRole("link", { name: /^eva@zgled-studio\.si/ }).hover();
    await expect(menu).toHaveCSS("opacity", "1");
  } else await expect(menu).toHaveCSS("opacity", "1"); // always shown on touch
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  const remove = nav.getByRole("button", { name: "Odstrani nabiralnik" });
  // The first entry takes focus: "Ime pošiljatelja" (TASK-037); Remove follows it.
  await expect(nav.getByRole("button", { name: "Ime pošiljatelja" })).toBeFocused();
  await expect(remove).toBeVisible();
  await remove.click();

  await expect(confirm(page)).toHaveAccessibleName("Odstranim nabiralnik eva@zgled-studio.si?");
  await expect(confirm(page)).toHaveAccessibleDescription(BODY);
  await expect(confirm(page).getByRole("button", { name: "Prekliči" })).toBeFocused();
  await confirm(page).getByRole("button", { name: "Prekliči" }).click();
  await expect(confirm(page)).toBeHidden();
  expect(api.mailboxRemovals).toEqual([]);
  nav = await switcher(page, isMobile);
  await expect(nav.getByRole("link", { name: /^eva@zgled-studio\.si/ })).toHaveCount(1);
  if (!isMobile) await expect(options(nav, "eva@zgled-studio.si")).toBeFocused();

  await options(nav, "eva@zgled-studio.si").click();
  await nav.getByRole("button", { name: "Odstrani nabiralnik" }).click();
  await confirm(page).getByRole("button", { name: "Odstrani", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Nabiralnik eva@zgled-studio.si je odstranjen.");
  expect(api.mailboxRemovals).toEqual([{ id: EVA, csrf: "fixture-csrf-token" }]);
  nav = await switcher(page, isMobile);
  await expect(nav.getByRole("link", { name: /^eva@zgled-studio\.si/ })).toHaveCount(0);
  await expect(nav.getByRole("link")).toHaveCount(3);
  // Its threads left the lists too (refetch after the removal).
  await expect(page.locator(`li[data-thread-id]`).first()).toBeVisible();
  expect(api.threads.threads.some((t) => t.mailboxId === EVA)).toBe(false);
  if (!isMobile) await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("A");
});

/** The address in the dialog title (and its "?") stays on one line: never broken at its hyphen. */
async function expectAddressOnOneLine(page: Page) {
  const span = confirm(page).locator("[data-nowrap]");
  await expect(span).toHaveText("eva@zgled-studio.si?");
  expect(await span.evaluate((el) => el.getClientRects().length)).toBe(1);
}

test("desktop: the menu spans its row up to the trigger; the count and the trigger never show together", async ({ page, isMobile }) => {
  test.skip(isMobile, "hover layout on desktop");
  await page.goto("/mail/inbox");
  const nav = await switcher(page, isMobile);
  const link = nav.getByRole("link", { name: /^eva@zgled-studio\.si/ });
  const count = link.locator(".tabular-nums");
  const menu = options(nav, "eva@zgled-studio.si");
  await page.mouse.move(900, 5);
  await expect(count).toBeVisible();
  await expect(menu).toHaveCSS("opacity", "0");
  await link.hover();
  await expect(menu).toHaveCSS("opacity", "1");
  await expect(count).toBeHidden();
  await expect(menu).toHaveCSS("transition-duration", "0s");
  await menu.click();
  const panel = (await nav.locator("[data-mailbox-menu]").boundingBox())!;
  const row = (await link.boundingBox())!;
  const trigger = (await menu.boundingBox())!;
  expect(Math.abs(panel.x - row.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(panel.x + panel.width - (trigger.x + trigger.width))).toBeLessThanOrEqual(1);
  await nav.getByRole("button", { name: "Odstrani nabiralnik" }).click();
  await page.mouse.move(900, 5);
  // The confirm is open: "⋯" stays shown for focus to return to, so the count stays hidden.
  await expect(menu).toHaveCSS("opacity", "1");
  await expect(count).toBeHidden();
  await expectAddressOnOneLine(page);
  await confirm(page).getByRole("button", { name: "Prekliči" }).click();
  await page.mouse.move(900, 5);
  await page.locator("#list-title").focus();
  await expect(count).toBeVisible();
  await expect(menu).toHaveCSS("opacity", "0");
});

test("phone: the address in the dialog title stays on one line at 390 px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/mail/inbox");
  await page.getByRole("button", { name: "Meni" }).click();
  const nav = page.getByRole("dialog", { name: "Meni" }).getByRole("navigation", { name: "Nabiralniki" });
  await options(nav, "eva@zgled-studio.si").click();
  await nav.getByRole("button", { name: "Odstrani nabiralnik" }).click();
  await expectAddressOnOneLine(page);
});

test("keyboard: the menu opens with Enter, Escape closes only the menu and returns focus", async ({ page, isMobile }) => {
  test.skip(isMobile, "keyboard on desktop");
  await page.goto("/mail/inbox");
  const nav = await switcher(page, isMobile);
  const menu = options(nav, "prodaja@primer.si");
  await nav.getByRole("link", { name: /^prodaja@primer\.si/ }).focus();
  await page.keyboard.press("Tab"); // the row's own "⋯" follows its link
  await expect(menu).toBeFocused();
  await expect(menu).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(nav.getByRole("button", { name: "Ime pošiljatelja" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("button", { name: "Podpis" })).toBeFocused(); // TASK-041
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("button", { name: "Nastavi kot glavni", exact: true })).toBeFocused(); // TASK-036
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("button", { name: "Odstrani nabiralnik" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(nav.getByRole("button", { name: "Odstrani nabiralnik" })).toHaveCount(0);
  await expect(menu).toBeFocused();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  // Opening again and pressing Enter on Remove opens the confirm; Escape there closes only it.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(confirm(page)).toHaveAccessibleName("Odstranim nabiralnik prodaja@primer.si?");
  await page.keyboard.press("Escape");
  await expect(confirm(page)).toBeHidden();
  await expect(menu).toBeFocused();
});

test("removing the mailbox in scope goes back to All inboxes", async ({ page, isMobile }) => {
  await page.goto(`/mail/archive?mailbox=${EVA}`);
  await expect(page.getByRole("region", { name: "Arhiv" }).locator("header")).toContainText("eva@zgled-studio.si");
  const nav = await switcher(page, isMobile);
  await options(nav, "eva@zgled-studio.si").click();
  await nav.getByRole("button", { name: "Odstrani nabiralnik" }).click();
  await confirm(page).getByRole("button", { name: "Odstrani", exact: true }).click();
  await expect(page).toHaveURL(/\/mail\/archive$/);
  await expect(page.getByRole("region", { name: "Arhiv" }).locator("header")).toContainText("Vsi nabiralniki");
});

test("the sign-in mailbox explains why it cannot be removed and offers no remove action", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  const nav = await switcher(page, isMobile);
  await options(nav, "info@zgled-studio.si").click();
  await expect(nav.getByText("Glavnega naslova ni mogoče odstraniti. Najprej nastavite drug nabiralnik kot glavni naslov.")).toBeVisible();
  await expect(nav.getByRole("button", { name: "Odstrani nabiralnik" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Odstrani(?! zvezdico)/ })).toHaveCount(0);
  expect(api.mailboxRemovals).toEqual([]);
  // A click outside closes it.
  await page.getByRole("heading", { level: 1 }).click({ force: isMobile });
  if (!isMobile) await expect(nav.getByText(/^Glavnega naslova ni mogoče/)).toHaveCount(0);
});

test.describe("failure", () => {
  test.use({ mockOptions: { mailboxRemoveFails: 500 } });
  test("a refused removal says so and the mailbox comes back", async ({ page, api, errors, isMobile }) => {
    await page.goto("/mail/inbox");
    const nav = await switcher(page, isMobile);
    await options(nav, "eva@zgled-studio.si").click();
    await nav.getByRole("button", { name: "Odstrani nabiralnik" }).click();
    await confirm(page).getByRole("button", { name: "Odstrani", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Dejanje ni uspelo." })).toBeVisible();
    expect(api.mailboxRemovals).toHaveLength(1);
    await expect((await switcher(page, isMobile)).getByRole("link", { name: /^eva@zgled-studio\.si/ })).toHaveCount(1);
    expect(errors.every((e) => e.includes("500"))).toBe(true);
    errors.length = 0; // the browser logs the 500
  });
});

test("adding the address again right after says it is still being removed", async ({ page, isMobile, errors }) => {
  await page.goto("/mail/inbox");
  let nav = await switcher(page, isMobile);
  await options(nav, "eva@zgled-studio.si").click();
  await nav.getByRole("button", { name: "Odstrani nabiralnik" }).click();
  await confirm(page).getByRole("button", { name: "Odstrani", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("je odstranjen");
  nav = await switcher(page, isMobile);
  await nav.getByRole("button", { name: "Dodaj nabiralnik" }).click();
  const add = page.getByRole("dialog", { name: "Dodaj nabiralnik" });
  await add.getByLabel("E-naslov").fill("eva@zgled-studio.si");
  await add.getByLabel("Geslo nabiralnika").fill(FIXTURE_MAILBOX_PASSWORD);
  await add.getByRole("button", { name: "Dodaj", exact: true }).click();
  await expect(add.getByRole("alert").filter({ hasText: /\S/ })).toHaveText("Nabiralnik se še odstranjuje, poskusite čez nekaj sekund.");
  expect(errors.every((e) => e.includes("409"))).toBe(true);
  errors.length = 0; // the browser logs the 409
});

test("English texts", async ({ page, isMobile }) => {
  await page.addInitScript(() => localStorage.setItem("dt.locale", "en"));
  await page.goto("/mail/inbox");
  if (isMobile) await page.getByRole("button", { name: "Menu" }).click();
  const nav = (isMobile ? page.getByRole("dialog", { name: "Menu" }) : page.locator("aside")).getByRole("navigation", { name: "Mailboxes" });
  await nav.getByRole("button", { name: "Options: eva@zgled-studio.si" }).click();
  await nav.getByRole("button", { name: "Remove mailbox" }).click();
  await expect(confirm(page)).toHaveAccessibleName("Remove mailbox eva@zgled-studio.si?");
  await expect(confirm(page).getByRole("button", { name: "Remove", exact: true })).toBeVisible();
});

test("phone width: the menu and its button fit and are 44 px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/mail/inbox");
  await page.getByRole("button", { name: "Meni" }).click();
  const nav = page.getByRole("dialog", { name: "Meni" }).getByRole("navigation", { name: "Nabiralniki" });
  const menu = options(nav, "eva@zgled-studio.si");
  await expect(menu).toHaveCSS("opacity", "1");
  const b = (await menu.boundingBox())!;
  expect(b.width).toBeGreaterThanOrEqual(44);
  expect(b.height).toBeGreaterThanOrEqual(44);
  await menu.click();
  const item = (await nav.getByRole("button", { name: "Odstrani nabiralnik" }).boundingBox())!;
  expect(item.height).toBeGreaterThanOrEqual(44);
  expect(item.x).toBeGreaterThanOrEqual(0);
  expect(item.x + item.width).toBeLessThanOrEqual(390);
  // The address and its count are not covered by the always-visible "⋯".
  const link = (await nav.getByRole("link", { name: /^eva@zgled-studio\.si/ }).locator("[data-name]").boundingBox())!;
  expect(link.x + link.width).toBeLessThanOrEqual(b.x);
});
