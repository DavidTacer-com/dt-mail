import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

// TASK-039: recipient suggestions in Za / Kp / Skp. Synthetic contacts only (fixtureContacts, example.test).

const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const composer = (page: Page) => page.locator('[role="dialog"], [role="region"]:not([aria-label="Pogovor"])').filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();
const field = (page: Page, name: "Za" | "Kp" | "Skp" = "Za") => composer(page).getByRole("combobox", { name, exact: true });
const options = (page: Page) => page.getByRole("listbox", { name: "Predlogi prejemnikov" }).getByRole("option");
const chips = (page: Page, name = "Za") => composer(page).getByRole("list", { name }).getByRole("listitem");

async function newMessage(page: Page) {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
  await expect(composer(page).getByRole("textbox", { name: "Besedilo sporočila" })).toBeVisible();
  await expect(field(page)).toBeFocused();
}

const active = async (input: Locator) => input.getAttribute("aria-activedescendant");

test("one character is enough: the list shows name and address, after one pause and one request", async ({ page, api }) => {
  await newMessage(page);
  await expect(options(page)).toHaveCount(0);
  await field(page).pressSequentially("an", { delay: 15 });
  await expect(options(page).first()).toBeVisible();
  // Two quick keystrokes made one lookup, for the text at the end of the pause.
  expect(api.suggestQueries.map((q) => q.q)).toEqual(["an"]);
  expect(api.suggestQueries[0]!.limit).toBe(8);
  await expect(options(page)).toHaveText(["Ana Novakana.novak@primer.example.test", "Anja Zupananja.zupan@primer.example.test", "Borut Anaborut.ana@primer.example.test"]);
  await expect(field(page)).toHaveAttribute("aria-expanded", "true");
  await expect(field(page)).toHaveAttribute("aria-controls", /.+/);
  // A person without a name shows the address alone.
  await field(page).fill("");
  await expect(options(page)).toHaveCount(0);
  await field(page).fill("mar");
  await expect(options(page)).toHaveText(["marko@drugje.example.test"]);
  expect(api.suggestQueries.at(-1)!.q).toBe("mar");
});

test("accents do not matter: zan finds Žan Kovač, and a later word of the name matches", async ({ page }) => {
  await newMessage(page);
  await field(page).fill("zan");
  await expect(options(page)).toHaveText(["Žan Kovačzan.kovac@primer.example.test"]);
  await field(page).fill("kov");
  await expect(options(page)).toHaveText(["Žan Kovačzan.kovac@primer.example.test"]);
  await field(page).fill("ŽAN");
  await expect(options(page)).toHaveText(["Žan Kovačzan.kovac@primer.example.test"]);
});

test("arrows move through the list, Enter adds a chip, and what is added is not suggested again", async ({ page, api }) => {
  await newMessage(page);
  const input = field(page);
  await input.fill("an");
  await expect(options(page)).toHaveCount(3);
  // Nothing is highlighted until an arrow is used.
  expect(await active(input)).toBeNull();
  await input.press("ArrowDown");
  const first = await active(input);
  await expect(options(page).nth(0)).toHaveAttribute("aria-selected", "true");
  expect(first).toBe(await options(page).nth(0).getAttribute("id"));
  await input.press("ArrowDown");
  await expect(options(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await input.press("ArrowUp");
  await input.press("ArrowUp"); // wraps to the last
  await expect(options(page).nth(2)).toHaveAttribute("aria-selected", "true");
  expect(await active(input)).toBe(await options(page).nth(2).getAttribute("id"));
  await input.press("ArrowDown"); // wraps to the first
  await input.press("Enter");
  await expect(chips(page)).toHaveText(["Ana Novak"]);
  // The address is not a native title any more: a tooltip on hover and focus, the popover on a click (TASK-057).
  await expect(chips(page).first().getByRole("button", { name: /^Ana Novak, ana\.novak@primer\.example\.test/ })).toBeVisible();
  await expect(options(page)).toHaveCount(0);
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  // Ana is a recipient now: not offered again, the others are.
  await input.fill("an");
  await expect(options(page)).toHaveText(["Anja Zupananja.zupan@primer.example.test", "Borut Anaborut.ana@primer.example.test"]);
  // The lookup asked for one more, to make up for the hidden recipient.
  expect(api.suggestQueries.at(-1)).toMatchObject({ q: "an", limit: 9 });
});

test("Tab adds the highlighted suggestion, or the first one for a half-typed entry; a complete address stays as typed", async ({ page }) => {
  await newMessage(page);
  const input = field(page);
  await input.fill("an");
  await expect(options(page)).toHaveCount(3);
  await input.press("ArrowDown");
  await input.press("ArrowDown");
  await input.press("Tab");
  await expect(chips(page)).toHaveText(["Anja Zupan"]);
  await expect(input).toBeFocused(); // Tab added a chip; the field stays for the next one
  await input.fill("bor");
  await expect(options(page)).toHaveCount(1);
  await input.press("Tab");
  await expect(chips(page)).toHaveText(["Anja Zupan", "Borut Ana"]);
  // A full address that is not in the list is committed as typed, not replaced by a suggestion.
  await input.fill("marko@drugje.example.test");
  await input.press("Tab");
  await expect(chips(page)).toHaveText(["Anja Zupan", "Borut Ana", "marko@drugje.example.test"]);
});

test("Enter without a highlighted row commits what was typed", async ({ page }) => {
  await newMessage(page);
  await field(page).fill("nov@primer.example.test");
  await field(page).press("Enter");
  await expect(chips(page)).toHaveText(["nov@primer.example.test"]);
});

test("Escape closes the list and not the composer; a click adds without leaving the field", async ({ page }) => {
  await newMessage(page);
  const input = field(page);
  await input.fill("a");
  await expect(options(page).first()).toBeVisible();
  await input.press("Escape");
  await expect(options(page)).toHaveCount(0);
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await expect(composer(page)).toBeVisible();
  await expect(input).toHaveValue("a");
  // The next character opens it again.
  await input.pressSequentially("l");
  await expect(options(page).first()).toBeVisible();
  await options(page).filter({ hasText: "Aleš Kos" }).click();
  await expect(chips(page)).toHaveText(["Aleš Kos"]);
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  await expect(composer(page)).toBeVisible();
});

test("a pasted list still becomes chips, and no lookup is made for it", async ({ page, api }) => {
  await newMessage(page);
  const before = api.suggestQueries.length;
  await field(page).evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text", "ana@primer.example.test, Bor Zgled <bor@primer.example.test>; neveljaven");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(chips(page)).toHaveCount(3);
  await expect(options(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(api.suggestQueries.length).toBe(before);
});

test("Kp and Skp suggest too, and anyone already in Za, Kp or Skp is hidden there", async ({ page }) => {
  await newMessage(page);
  await field(page).fill("ana.n");
  await options(page).first().click();
  await expect(chips(page)).toHaveText(["Ana Novak"]);
  await composer(page).getByRole("button", { name: "Kp/Skp" }).click();
  await field(page, "Kp").fill("an");
  await expect(options(page)).toHaveText(["Anja Zupananja.zupan@primer.example.test", "Borut Anaborut.ana@primer.example.test"]);
  await field(page, "Kp").press("ArrowDown");
  await field(page, "Kp").press("Enter");
  await expect(chips(page, "Kp")).toHaveText(["Anja Zupan"]);
  await field(page, "Skp").fill("anja");
  await expect(options(page)).toHaveCount(0);
  await field(page, "Skp").fill("bor");
  await options(page).first().click();
  await expect(chips(page, "Skp")).toHaveText(["Borut Ana"]);
});

test("the combobox is announced: label, expanded state, the highlighted option and a count", async ({ page }) => {
  await newMessage(page);
  const input = field(page);
  await expect(input).toHaveAttribute("aria-autocomplete", "list");
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await input.fill("an");
  await expect(options(page)).toHaveCount(3);
  await expect(composer(page).getByRole("status").filter({ hasText: "3 predlogi" })).toBeAttached();
  await input.press("ArrowDown");
  const id = await active(input);
  await expect(page.locator(`[id="${id}"]`)).toHaveAttribute("role", "option");
  await expect(page.getByRole("listbox", { name: "Predlogi prejemnikov" })).toBeVisible();
});

test("when the lookup fails the field works as before", async ({ page, mockOptions }) => {
  void mockOptions;
  await page.unrouteAll();
  const api = await mockApi(page, { suggestFails: true });
  await newMessage(page);
  await field(page).fill("ana@primer.example.test");
  await expect.poll(() => api.suggestQueries.length).toBeGreaterThan(0);
  await expect(options(page)).toHaveCount(0);
  await field(page).press("Enter");
  await expect(chips(page)).toHaveText(["ana@primer.example.test"]);
});

test("an answer for text that has changed since is dropped", async ({ page }) => {
  await page.unrouteAll();
  const api = await mockApi(page, { suggestDelayMs: (q) => (q === "a" ? 700 : 0) });
  await newMessage(page);
  await field(page).fill("a");
  await expect.poll(() => api.suggestQueries.length).toBe(1);
  await field(page).fill("an");
  await expect(options(page)).toHaveCount(3);
  await page.waitForTimeout(900);
  await expect(options(page)).toHaveText(["Ana Novakana.novak@primer.example.test", "Anja Zupananja.zupan@primer.example.test", "Borut Anaborut.ana@primer.example.test"]);
});

test("the list stays inside the composer's field and does not push the fields down", async ({ page }) => {
  await newMessage(page);
  const subject = composer(page).getByRole("textbox", { name: "Zadeva" });
  const before = await subject.boundingBox();
  await field(page).fill("a");
  await expect(options(page).first()).toBeVisible();
  const after = await subject.boundingBox();
  expect(after!.y).toBe(before!.y);
  const list = await page.getByRole("listbox").boundingBox();
  const viewport = page.viewportSize()!;
  expect(list!.x).toBeGreaterThanOrEqual(0);
  expect(list!.x + list!.width).toBeLessThanOrEqual(viewport.width);
  expect(list!.y + list!.height).toBeLessThanOrEqual(viewport.height);
});

test("English: names of the list and the count", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dt.locale", "en"));
  await page.goto("/mail/inbox");
  await page.getByRole("button", { name: /^(New message|New)$/ }).filter({ visible: true }).first().click();
  const input = page.getByRole("combobox", { name: "To", exact: true });
  await input.fill("zan");
  await expect(page.getByRole("listbox", { name: "Recipient suggestions" }).getByRole("option")).toHaveCount(1);
  await expect(page.getByRole("status").filter({ hasText: "1 suggestion." })).toBeAttached();
});
