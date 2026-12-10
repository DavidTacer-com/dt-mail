import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/**
 * TASK-057: every person in a message header (sender, To, Cc) and in a composer chip is its own control: the address as a
 * tooltip, a popover on a click with "Kopiraj naslov"; a click on a name or address never folds the message; "Podrobnosti"
 * lists Od / Za / Kp / Datum / Zadeva / Nabiralnik as plain text; a conversation of one message cannot be folded.
 * Fixture people only (zgled-studio.si, primer.si, example.test).
 */
const test = base.extend<{ errors: string[]; api: MockState }>({
  api: [async ({ page }, use) => use(await mockApi(page)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && !/Blocked script execution in 'about:srcdoc'|Failed to load resource/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const T = (i: number) => `00000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`;
const LONG = T(98); // four messages, Cc on the middle ones
const SINGLE = T(3); // one message
const reader = (page: Page) => page.getByRole("region", { name: "Pogovor" });
const popover = (page: Page) => page.locator("[data-person-popover]");
const composer = (page: Page) => page.locator('[role="dialog"], [role="region"]:not([aria-label="Pogovor"])').filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();
const ME = "info@zgled-studio.si";

async function openLong(page: Page) {
  await page.goto(`/mail/inbox?thread=${LONG}`);
  await reader(page).getByRole("button", { name: "Razširi vse" }).click();
  await expect(reader(page).locator("article")).toHaveCount(4);
}

test("clicking a recipient's name opens the popover and the message stays open; Kopiraj naslov copies the address", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openLong(page);
  const article = reader(page).locator("article").last();
  await article.getByRole("button", { name: new RegExp(`Eva Zgled.*${ME}`) }).first().click();
  await expect(popover(page)).toBeVisible();
  await expect(popover(page).locator("[data-person-address]")).toHaveText(ME);
  await expect(reader(page).locator("article")).toHaveCount(4); // nothing folded
  await popover(page).getByRole("button", { name: "Kopiraj naslov" }).click();
  await expect(popover(page)).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Naslov kopiran." })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ME);
  await expect(reader(page).locator("article")).toHaveCount(4);
});

test("the sender's name and the address line never fold the message, the empty header does", async ({ page }) => {
  await openLong(page);
  const article = reader(page).locator("article").nth(1);
  await article.locator("h3 button").click();
  await expect(popover(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await article.locator("p[data-keep]").click({ position: { x: 3, y: 3 } });
  await article.getByRole("button", { name: "Podrobnosti" }).click();
  await expect(reader(page).locator("article")).toHaveCount(4);
  await expect(article.locator("header + dl, header ~ dl[data-details]")).toBeVisible();
  // The empty part of the header (the avatar) still folds it back to its row.
  await article.locator("header > span").first().click();
  await expect(reader(page).locator("article")).toHaveCount(3);
});

test("Podrobnosti lists Od, Za, Kp, Datum, Zadeva and Nabiralnik with the addresses as text", async ({ page }) => {
  await openLong(page);
  const article = reader(page).locator("article").filter({ hasText: "Peter Novak" }).first();
  const toggle = article.getByRole("button", { name: "Podrobnosti" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const details = article.locator("dl[data-details]");
  await expect(details.locator("[data-detail=to] dd")).toContainText("Marko Jereb <marko@jereb.si>");
  await expect(details.locator("[data-detail=cc] dd")).toContainText("Peter Novak <peter@primer.si>");
  await expect(details.locator("[data-detail=from] dd")).toContainText(`Eva Zgled <${ME}>`);
  await expect(details.locator("[data-detail=date] dd")).not.toBeEmpty();
  await expect(details.locator("[data-detail=subject] dd")).not.toBeEmpty();
  await expect(details.locator("[data-detail=mailbox] dd")).toHaveText("prodaja@primer.si");
  // Plain, selectable text: a click inside the block does not fold the message.
  await details.locator("[data-detail=cc] dd").click();
  await expect(reader(page).locator("article")).toHaveCount(4);
  await expect(details.locator("[data-detail=to] dd")).toHaveCSS("user-select", "text");
  await article.getByRole("button", { name: "Skrij podrobnosti" }).click();
  await expect(details).toHaveCount(0);
});

test("a conversation of one message cannot be folded: no fold button, a click on the header changes nothing", async ({ page }) => {
  await page.goto(`/mail/inbox?thread=${SINGLE}`);
  const article = reader(page).locator("article");
  await expect(article).toHaveCount(1);
  await expect(article.locator("button[data-toggle]")).toHaveCount(0);
  await article.locator("header > span").first().click();
  await article.locator("header time").first().click();
  await expect(article).toHaveCount(1);
  await expect(article.getByRole("button", { name: "Podrobnosti" })).toBeVisible();
  await expect(article.locator("header")).not.toHaveCSS("cursor", "pointer");
});

test("keyboard: Tab to a name, Enter opens the popover, Escape closes it and returns focus", async ({ page, isMobile }) => {
  test.skip(isMobile, "keyboard flow");
  await openLong(page);
  const name = reader(page).locator("article").last().locator("p[data-keep] button").first();
  await name.focus();
  await page.keyboard.press("Enter");
  await expect(popover(page)).toBeVisible();
  await expect(popover(page).getByRole("button", { name: "Kopiraj naslov" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(popover(page).getByRole("button", { name: "Novo sporočilo" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(popover(page).getByRole("button", { name: "Kopiraj naslov" })).toBeFocused(); // stays inside
  await page.keyboard.press("Escape");
  await expect(popover(page)).toHaveCount(0);
  await expect(name).toBeFocused();
  await expect(reader(page).locator("article")).toHaveCount(4);
});

test("hovering a name shows the address as a tooltip", async ({ page, isMobile }) => {
  test.skip(isMobile, "no hover on touch");
  await openLong(page);
  await reader(page).locator("article").last().locator("p[data-keep] button").first().hover();
  await expect(page.getByRole("tooltip")).toHaveText(ME);
});

test("Novo sporočilo from the popover opens a composer addressed to that person", async ({ page }) => {
  await openLong(page);
  await reader(page).locator("article").last().locator("p[data-keep] button").first().click();
  await popover(page).getByRole("button", { name: "Novo sporočilo" }).click();
  await expect(composer(page).getByRole("textbox", { name: "Besedilo sporočila" })).toBeVisible();
  await expect(composer(page).getByRole("list", { name: "Za" }).getByRole("listitem")).toHaveText(["Eva Zgled"]);
});

test("composer chip: the address is in the popover; copy, Uredi and Odstrani", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
  const field = composer(page).getByRole("combobox", { name: "Za", exact: true });
  await field.fill("Ana Novak <ana.novak@primer.example.test>");
  await field.press("Enter");
  const chip = composer(page).getByRole("list", { name: "Za" }).getByRole("listitem");
  await expect(chip).toHaveText(["Ana Novak"]);
  await chip.getByRole("button", { name: /Ana Novak/ }).first().click();
  await expect(popover(page).locator("[data-person-address]")).toHaveText("ana.novak@primer.example.test");
  await popover(page).getByRole("button", { name: "Kopiraj naslov" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("ana.novak@primer.example.test");
  // Uredi: the chip becomes text again.
  await chip.getByRole("button", { name: /Ana Novak/ }).first().click();
  await popover(page).getByRole("button", { name: "Uredi" }).click();
  await expect(chip).toHaveCount(0);
  await expect(field).toHaveValue("Ana Novak <ana.novak@primer.example.test>");
  await expect(field).toBeFocused();
  await field.press("Enter");
  await expect(chip).toHaveText(["Ana Novak"]);
  // Odstrani.
  await chip.getByRole("button", { name: /Ana Novak/ }).first().click();
  await popover(page).getByRole("button", { name: "Odstrani" }).click();
  await expect(chip).toHaveCount(0);
});

test("composer chip: Backspace selects the last chip, Ctrl+C copies Name <address>, Backspace again removes it", async ({ page, context, isMobile }) => {
  test.skip(isMobile, "keyboard flow");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
  const field = composer(page).getByRole("combobox", { name: "Za", exact: true });
  await field.fill("Ana Novak <ana.novak@primer.example.test>, marko@drugje.example.test");
  await field.press("Enter");
  const chip = composer(page).getByRole("list", { name: "Za" }).getByRole("listitem");
  await expect(chip).toHaveCount(2);
  await field.press("Backspace");
  await expect(chip).toHaveCount(2); // selected, not removed
  await expect(chip.nth(1)).toHaveAttribute("data-selected", "true");
  await field.press("Control+c");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("marko@drugje.example.test");
  await field.press("ArrowLeft");
  await expect(chip.nth(0)).toHaveAttribute("data-selected", "true");
  await field.press("Control+c");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Ana Novak <ana.novak@primer.example.test>");
  await field.press("Backspace");
  await expect(chip).toHaveText(["marko@drugje.example.test"]);
});
