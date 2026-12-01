import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

// TASK-016g: every open message of a conversation has its own reply, a "⋮" menu (reply all, forward) and the full date;
// they act on THAT message. The fixture conversation has four messages (Marko, me, Marko, Marko); the middle two
// have Cc.

const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && !/Failed to load resource|Blocked script execution in 'about:srcdoc'/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const THREAD = "00000000-0000-4000-8000-000000001098";
const MESSAGE = (k: number) => `10000000-0000-4000-8000-00001098${String(k).padStart(4, "0")}`;
const composer = (page: Page) => page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();
const reader = (page: Page) => page.getByRole("region", { name: "Pogovor" });
const cards = (page: Page) => reader(page).getByRole("article");

async function open(page: Page) {
  await page.goto(`/mail/inbox?thread=${THREAD}`);
  await expect(reader(page).getByRole("heading", { level: 2 })).toHaveText("Kosilo naslednji teden? (10)");
}

/** Opens the collapsed message `k` (0, 1 or 2) by its row; the latest one is open from the start. Once only per page. */
async function expand(page: Page, k: 0 | 1 | 2) {
  await reader(page).getByRole("button", { expanded: false }).nth(k).click();
}

const recipients = (page: Page, field: "Za" | "Kp") => composer(page).getByRole("list", { name: field }).getByRole("listitem");

test("only open messages have actions; \"Razširi vse\" opens the rest; the date is full with a relative time", async ({ page }, info) => {
  await open(page);
  await expect(cards(page)).toHaveCount(1);
  await expect(reader(page).getByRole("button", { name: /^Odgovori: / })).toHaveCount(1);
  await expect(reader(page).getByRole("button", { name: /^Več dejanj: / })).toHaveCount(1);
  // The buttons under the latest message stay as they were.
  await expect(reader(page).getByRole("button", { name: "Odgovori", exact: true })).toHaveCount(1);
  await expect(reader(page).getByRole("button", { name: "Posreduj", exact: true })).toHaveCount(1);
  if (info.project.name === "desktop") await expect(cards(page).first().locator("time")).toContainText(/\(pred /);

  await reader(page).getByRole("button", { name: "Razširi vse" }).click();
  await expect(cards(page)).toHaveCount(4);
  await expect(reader(page).getByRole("button", { name: /^Odgovori: / })).toHaveCount(4);
  await expect(reader(page).getByRole("button", { name: "Razširi vse" })).toHaveCount(0);
});

test("reply to the 2nd message: its To and quote, linked to it; the buttons under the last one still act on the last", async ({ page, api }) => {
  await open(page);
  await expand(page, 1);
  await expect(cards(page)).toHaveCount(2);
  // Message 2 is mine ("jaz"), to Marko Jereb, Cc Peter: a reply goes to Marko, quoting that message.
  await cards(page).nth(0).getByRole("button", { name: /^Odgovori: jaz/ }).click();
  const c = composer(page);
  await expect(c.getByRole("heading", { name: "Odgovor" })).toBeVisible();
  await expect(recipients(page, "Za")).toHaveCount(1);
  await expect(c.getByRole("list", { name: "Za" })).toContainText("Marko Jereb");
  await expect(c.getByRole("textbox", { name: "Besedilo sporočila" }).locator("blockquote")).toContainText("Hvala, se slišimo.");
  await expect(c.getByRole("textbox", { name: "Besedilo sporočila" }).locator("blockquote")).toContainText(/^Dne .+ je Eva Zgled napisal:/);
  await page.keyboard.type("Odgovor na drugo.");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.replyToMessageId).toBe(MESSAGE(1));
  await c.getByRole("button", { name: "Pošlji", exact: true }).click();
  await expect(composer(page)).toHaveCount(0);
  // The send is of that draft, which is linked to the 2nd message (the api derives In-Reply-To/References from it).
  const sent = api.sends.at(-1)!;
  const stored = api.drafts.get(sent.draftId);
  expect(stored).not.toBe("not_found");
  if (stored !== "not_found") expect(stored.replyToMessageId).toBe(MESSAGE(1));

  // Under the last message: still the last one.
  await reader(page).getByRole("button", { name: "Odgovori", exact: true }).click();
  await expect(composer(page).getByRole("textbox", { name: "Besedilo sporočila" }).locator("blockquote")).toContainText("V sredo ali četrtek");
  // Stored once something is written (an untouched reply is never stored, TASK-018g).
  await page.keyboard.type("Zadnji.");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.replyToMessageId).toBe(MESSAGE(3));
});

test("reply all from a middle message has its Cc; its menu is keyboard operable; the last-message bar is unchanged", async ({ page, api }) => {
  await open(page);
  await expand(page, 2);
  const card = cards(page).filter({ hasText: "Pošiljam še nekaj podrobnosti." }).first();
  const more = card.getByRole("button", { name: /^Več dejanj: / });
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(more).toHaveAttribute("aria-expanded", "true");
  // Focus moves into the menu; Escape closes it and returns to the button.
  await expect(card.getByRole("button", { name: "Odgovori vsem" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await expect(more).toHaveAttribute("aria-expanded", "false");

  await more.click();
  await card.getByRole("button", { name: "Odgovori vsem" }).click();
  const c = composer(page);
  await expect(c.getByRole("list", { name: "Za" })).toContainText("Marko Jereb");
  await expect(recipients(page, "Kp")).toHaveCount(2);
  await expect(c.getByRole("list", { name: "Kp" })).toContainText("Peter Novak");
  await expect(c.getByRole("list", { name: "Kp" })).toContainText("ana@primer.si");
  await page.keyboard.type("Vsem.");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.replyToMessageId).toBe(MESSAGE(2));
  expect(api.draftWrites.at(-1)!.body!.cc).toEqual([{ name: "Peter Novak", address: "peter@primer.si" }, { name: null, address: "ana@primer.si" }]);
});

test("a message without other recipients has no \"Odgovori vsem\" in its menu; the first message has only reply and forward", async ({ page }) => {
  await open(page);
  await reader(page).getByRole("button", { name: "Razširi vse" }).click();
  // Message 1 and the latest have no Cc: only "Posreduj" is in the menu.
  const first = cards(page).nth(0);
  await first.getByRole("button", { name: /^Več dejanj: / }).click();
  await expect(first.getByRole("button", { name: "Odgovori vsem" })).toHaveCount(0);
  await expect(first.getByRole("button", { name: "Posreduj" })).toBeVisible();
});

test("forward from a middle message forwards that one", async ({ page, api }) => {
  await open(page);
  await expand(page, 2);
  const card = cards(page).filter({ hasText: "Pošiljam še nekaj podrobnosti." }).first();
  await card.getByRole("button", { name: /^Več dejanj: / }).click();
  await card.getByRole("button", { name: "Posreduj" }).click();
  const c = composer(page);
  await expect(c.getByRole("heading", { name: "Posredovanje" })).toBeVisible();
  expect(api.forwards).toHaveLength(1);
  expect(api.forwards[0]!.messageId).toBe(MESSAGE(2));
  await expect(c.getByRole("textbox", { name: "Zadeva" })).toHaveValue("Fwd: Kosilo naslednji teden? (10)");
  await c.getByRole("combobox", { name: "Za", exact: true }).fill("bor@primer.si,");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.forwardOfMessageId).toBe(MESSAGE(2));
});

test("phone: the menu is a sheet at the bottom of the screen with big targets; icons only", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "phone layout");
  await open(page);
  await reader(page).getByRole("button", { name: "Razširi vse" }).click();
  // A long Cc line must not widen the page (the reading pane has min-w-0): the sheet is as wide as the screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  const card = cards(page).nth(2);
  const more = card.getByRole("button", { name: /^Več dejanj: / });
  const box = (await more.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(40);
  await expect(card.getByText(/\(pred /)).toBeHidden(); // the short date only
  await more.click();
  const sheet = card.getByRole("group", { name: "Dejanja za sporočilo" });
  await expect(sheet).toBeVisible();
  const s = (await sheet.boundingBox())!;
  const view = page.viewportSize()!;
  expect(Math.round(s.x)).toBe(0);
  expect(Math.round(s.width)).toBe(view.width);
  expect(Math.round(s.y + s.height)).toBeGreaterThanOrEqual(view.height - 1);
  expect((await sheet.getByRole("button", { name: "Posreduj" }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.mouse.click(view.width / 2, 40); // the backdrop closes it
  await expect(sheet).toHaveCount(0);
});

// Proof screenshots (TASK_SHOTS=1): the conversation with every message open, and the menu of a middle message.
for (const scheme of ["light", "dark"] as const) {
  test(`screenshots ${scheme}`, async ({ page }, info) => {
    test.skip(!process.env.TASK_SHOTS, "set TASK_SHOTS=1 to write the proof screenshots");
    await page.emulateMedia({ colorScheme: scheme });
    await open(page);
    await reader(page).getByRole("button", { name: "Razširi vse" }).click();
    await expect(cards(page)).toHaveCount(4);
    await expect(cards(page).nth(3).getByText("Lep pozdrav")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const dir = `../../docs/tasks/TASK-016g/${info.project.name}-${scheme}`;
    await page.screenshot({ path: `${dir}-thread.png` });
    await cards(page).nth(2).getByRole("button", { name: /^Več dejanj: / }).click();
    await expect(cards(page).nth(2).getByRole("group", { name: "Dejanja za sporočilo" })).toBeVisible();
    await page.screenshot({ path: `${dir}-menu.png` });
  });
}

test("opening a reply stores nothing until the user writes, also when the quote ends the body (TASK-018g)", async ({ page, api }) => {
  // Owner on prod, 2026-12-01: quote-only reply drafts appeared in threads he only read. The editor's own normalisation of
  // a body ending in the quote (an empty paragraph after the blockquote) was taken for an edit and autosaved.
  await open(page);
  await reader(page).getByRole("button", { name: "Odgovori", exact: true }).click();
  await expect(composer(page).getByRole("textbox", { name: "Besedilo sporočila" }).locator("blockquote")).toContainText("V sredo ali četrtek");
  await page.waitForTimeout(2500); // past the autosave pause
  expect(api.draftWrites).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(composer(page)).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(api.draftWrites).toEqual([]);

  // Reply to an earlier message from its own button: the same.
  await expand(page, 1);
  await cards(page).nth(0).getByRole("button", { name: /^Odgovori: / }).click();
  await expect(composer(page).getByRole("textbox", { name: "Besedilo sporočila" }).locator("blockquote")).toBeVisible();
  await page.waitForTimeout(2500);
  expect(api.draftWrites).toEqual([]);
  // A real edit is still saved.
  await page.keyboard.type("Da.");
  await expect.poll(() => api.draftWrites.map((w) => w.method)).toEqual(["POST"]);
  expect(api.draftWrites[0]!.body!.text).toMatch(/^Da\./);
});
