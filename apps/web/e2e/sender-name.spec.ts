import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/** TASK-037: "Ime pošiljatelja" from a mailbox row's "⋯"; the composer's "Od" shows `Name <address>`. */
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

const PRODAJA = "00000000-0000-4000-8000-000000000103";

async function switcher(page: Page, isMobile: boolean): Promise<Locator> {
  if (isMobile) {
    await page.getByRole("button", { name: "Meni" }).click();
    return page.getByRole("dialog", { name: "Meni" }).getByRole("navigation", { name: "Nabiralniki" });
  }
  return page.locator("aside").getByRole("navigation", { name: "Nabiralniki" });
}

async function openNameDialog(page: Page, isMobile: boolean, address: string): Promise<Locator> {
  const nav = await switcher(page, isMobile);
  await nav.getByRole("button", { name: `Možnosti: ${address}`, exact: true }).click();
  const item = nav.getByRole("button", { name: "Ime pošiljatelja" });
  await expect(item).toBeFocused(); // the first entry of the menu
  await item.click();
  const dialog = page.getByRole("dialog", { name: "Ime pošiljatelja" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("set, refuse a control character, clear: PATCH displayName, trimmed; empty sends null", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  let dialog = await openNameDialog(page, isMobile, "prodaja@primer.si");
  const field = dialog.getByRole("textbox", { name: "Ime" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
  await expect(field).toHaveAccessibleDescription("Prazno polje: prejemniki vidijo samo naslov.");
  await expect(field).toHaveAttribute("maxlength", "200");

  // A tab survives an <input>: refused before any request, on the field.
  await field.fill("Pet\tPrep");
  await dialog.getByRole("button", { name: "Shrani ime" }).click();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByRole("alert")).toHaveText("Ime mora biti v eni vrstici, brez posebnih znakov.");
  expect(api.mailboxWrites).toEqual([]);

  await field.fill("  Tacer Šimić ");
  await dialog.getByRole("button", { name: "Shrani ime" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status")).toContainText("Ime pošiljatelja za prodaja@primer.si je shranjeno.");
  expect(api.mailboxWrites.at(-1)).toMatchObject({ method: "PATCH", id: PRODAJA, body: { displayName: "Tacer Šimić" } });

  dialog = await openNameDialog(page, isMobile, "prodaja@primer.si");
  await expect(dialog.getByRole("textbox", { name: "Ime" })).toHaveValue("Tacer Šimić");
  await dialog.getByRole("textbox", { name: "Ime" }).fill("   ");
  await dialog.getByRole("button", { name: "Shrani ime" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status")).toContainText("Ime pošiljatelja za prodaja@primer.si je odstranjeno.");
  expect(api.mailboxWrites.at(-1)!.body).toEqual({ displayName: null });
});

test("the primary mailbox has the entry too; Cancel sends nothing", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  const dialog = await openNameDialog(page, isMobile, "info@zgled-studio.si");
  await expect(dialog.getByRole("textbox", { name: "Ime" })).toHaveValue("Zgled studio");
  await dialog.getByRole("button", { name: "Prekliči" }).click();
  await expect(dialog).toBeHidden();
  expect(api.mailboxWrites).toEqual([]);
});

test("composer Od: Name <address> in the field and its options; Zadeva has a divider like Za", async ({ page, isMobile }) => {
  await page.goto("/mail/inbox");
  const dialog = await openNameDialog(page, isMobile, "prodaja@primer.si");
  await dialog.getByRole("textbox", { name: "Ime" }).fill("PetPrep");
  await dialog.getByRole("button", { name: "Shrani ime" }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
  const from = page.getByRole("combobox", { name: /^Od/ });
  await expect(from).toBeVisible();
  // The default identity first; the renamed mailbox shows its new name (identities were refetched).
  await expect(from.locator("option:checked")).toHaveText("Zgled studio <info@zgled-studio.si>");
  await expect(from.locator("option")).toContainText(["Zgled studio <info@zgled-studio.si>", "Eva Zgled <eva@zgled-studio.si>", "PetPrep <prodaja@primer.si>"]);
  await from.selectOption({ label: "PetPrep <prodaja@primer.si>" });
  await expect(from.locator("option:checked")).toHaveText("PetPrep <prodaja@primer.si>");

  const subjectRow = page.locator("label").filter({ has: page.getByRole("textbox", { name: "Zadeva" }) });
  const width = await subjectRow.evaluate((el) => getComputedStyle(el).borderBottomWidth);
  expect(width).toBe("1px");
});
