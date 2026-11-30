import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";
import { manyMailboxes } from "./many-mailboxes";
import { FIXTURE_MAILBOX_PASSWORD } from "../app/_lib/api/fixtures";

/**
 * TASK-036: "Nastavi kot glavni naslov" from a further mailbox's "⋯": the mailbox's password confirms it; the footer
 * then shows the new primary and its domain group comes first. Synthetic example domains only.
 */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{ mailboxes: (b) => manyMailboxes(b) }, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      // 400/409 answers the test asks for are logged by the browser as failed resources; they are expected here.
      page.on("console", (m) => m.type() === "error" && !/status of (400|409)/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const PRODAJA = "00000000-0000-4000-8000-000000000103";

async function sidebar(page: Page, isMobile: boolean): Promise<Locator> {
  if (isMobile) {
    await page.getByRole("button", { name: "Meni" }).click();
    return page.getByRole("dialog", { name: "Meni" });
  }
  return page.locator("aside");
}
const switcher = (scope: Locator) => scope.getByRole("navigation", { name: "Nabiralniki" });
/** The account footer: the primary address next to "Odjava". */
const footer = (scope: Locator) => scope.locator("div").filter({ has: scope.page().getByRole("button", { name: "Odjava" }) }).last();
const groupOrder = (nav: Locator) => nav.locator("[data-group-header] button[aria-expanded]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));

async function openDialog(page: Page, isMobile: boolean, address: string): Promise<Locator> {
  const nav = switcher(await sidebar(page, isMobile));
  await nav.getByRole("button", { name: `Možnosti: ${address}`, exact: true }).click();
  await nav.getByRole("button", { name: "Nastavi kot glavni", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Glavni naslov" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("make a further mailbox primary: wrong password on the field, then success; footer and group order follow", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  let scope = await sidebar(page, isMobile);
  await expect(footer(scope)).toContainText("info@zgled-studio.si");
  expect((await groupOrder(switcher(scope)))[0]).toBe("Nabiralniki v zgled-studio.si");
  if (isMobile) await page.keyboard.press("Escape");

  const dialog = await openDialog(page, isMobile, "prodaja@primer.si");
  await expect(dialog).toContainText("prodaja@primer.si");
  await expect(dialog).toContainText("S trenutnim glavnim naslovom info@zgled-studio.si se boste še naprej lahko prijavili v ta račun.");
  const password = dialog.getByLabel("Geslo nabiralnika");
  await expect(password).toBeFocused();
  await expect(password).toHaveAccessibleDescription("Za potrditev: geslo, s katerim se prijavite v ta naslov.");

  await password.fill("napacno-geslo");
  await dialog.getByRole("button", { name: "Nastavi kot glavni" }).click();
  await expect(password).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByRole("alert")).toHaveText("Geslo ni pravilno. Poskusite znova.");
  await expect(password).toBeFocused();

  await password.fill(FIXTURE_MAILBOX_PASSWORD);
  await dialog.getByRole("button", { name: "Nastavi kot glavni" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status")).toContainText("prodaja@primer.si je zdaj glavni naslov.");
  expect(api.mailboxWrites.map((w) => [w.method, w.id, w.body.password, w.csrf])).toEqual([
    ["POST", PRODAJA, "napacno-geslo", "fixture-csrf-token"],
    ["POST", PRODAJA, FIXTURE_MAILBOX_PASSWORD, "fixture-csrf-token"],
  ]);

  scope = await sidebar(page, isMobile);
  await expect(footer(scope)).toContainText("prodaja@primer.si");
  await expect.poll(async () => (await groupOrder(switcher(scope)))[0]).toBe("Nabiralniki v primer.si");
  // The new primary offers no switch and cannot be removed; the old one can now be removed (with a sign-in warning).
  const nav = switcher(scope);
  await nav.getByRole("button", { name: "Možnosti: prodaja@primer.si", exact: true }).click();
  await expect(nav.getByRole("button", { name: "Nastavi kot glavni", exact: true })).toHaveCount(0);
  await expect(nav.getByText("Glavnega naslova ni mogoče odstraniti. Najprej nastavite drug nabiralnik kot glavni naslov.")).toBeVisible();
  await nav.getByRole("button", { name: "Možnosti: info@zgled-studio.si", exact: true }).click();
  await nav.getByRole("button", { name: "Odstrani nabiralnik" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("S tem naslovom se potem ne boste več mogli prijaviti v ta račun.");
  await page.getByRole("alertdialog").getByRole("button", { name: "Prekliči" }).click();
  expect(api.mailboxRemovals).toEqual([]);
});

test.describe("another account signs in with the address", () => {
  test.use({ mockOptions: { mailboxWriteError: { status: 409, code: "conflict", details: [{ field: "id", issue: "sign_in_taken" }] } } });
  test("the dialog says so and stays open; nothing changes", async ({ page, isMobile }) => {
    await page.goto("/mail/inbox");
    const dialog = await openDialog(page, isMobile, "eva@zgled-studio.si");
    await dialog.getByLabel("Geslo nabiralnika").fill(FIXTURE_MAILBOX_PASSWORD);
    await dialog.getByRole("button", { name: "Nastavi kot glavni" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("S tem naslovom se že prijavlja drug račun DT Mail, zato ne more biti glavni naslov tega računa.");
    await dialog.getByRole("button", { name: "Prekliči" }).click();
    await expect(dialog).toBeHidden();
    const scope = await sidebar(page, isMobile);
    await expect(footer(scope)).toContainText("info@zgled-studio.si");
  });
});

test.describe("a mailbox on manual servers", () => {
  test.use({ mockOptions: { mailboxes: (b) => b.map((m) => (m.id === PRODAJA ? { ...m, manual: true } : m)) } });
  test("offers no switch", async ({ page, isMobile }) => {
    await page.goto("/mail/inbox");
    const nav = switcher(await sidebar(page, isMobile));
    await nav.getByRole("button", { name: "Možnosti: prodaja@primer.si", exact: true }).click();
    await expect(nav.getByRole("button", { name: "Odstrani nabiralnik" })).toBeVisible();
    await expect(nav.getByRole("button", { name: "Nastavi kot glavni", exact: true })).toHaveCount(0);
  });
});
