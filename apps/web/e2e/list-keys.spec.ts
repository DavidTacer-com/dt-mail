import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/**
 * TASK-021b: ↑/↓ and Home/End move through the list (side by side the reading pane follows, narrower only the
 * highlight moves and Enter opens), Backspace/Delete move to Trash like "Izbriši" (undo, the next thread opens), never
 * while typing (composer, search, a dialog) and never in Trash; Escape closes the conversation in a single pane.
 */
const test = base.extend<{ errors: string[]; api: MockState }>({
  api: [async ({ page }, use) => use(await mockApi(page)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && !/Blocked script execution in 'about:srcdoc'/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const INFO = "00000000-0000-4000-8000-000000000101";
const reader = (page: Page) => page.getByRole("region", { name: "Pogovor" });
const row = (page: Page, id: string) => page.locator(`li[data-thread-id="${id}"]`);
const link = (page: Page, id: string) => row(page, id).locator(":scope > a");
const urlThread = (page: Page) => new URL(page.url()).searchParams.get("thread");
const trashed = (api: MockState) => api.actions.filter((a) => a.action === "trash");
async function ids(page: Page) {
  await page.locator("li[data-thread-id]").first().waitFor();
  return page.locator("li[data-thread-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")!));
}
const subjectOf = (api: MockState, id: string) => api.threads.threads.find((t) => t.id === id)!.subject!;

test.describe("side by side (1440 px)", () => {
  test.skip(({ isMobile }) => isMobile, "the reading pane sits next to the list from 1280 px");

  test("↑/↓ from <body> move one row and the reading pane follows; focus stays on the row; read on open", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const [a, b] = await ids(page);
    const bUnread = api.threads.threads.find((t) => t.id === b)!.unreadCount > 0;
    await expect(page.locator("body")).toBeFocused();

    await page.keyboard.press("ArrowDown");
    await expect(link(page, a!)).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`/mail/inbox\\?thread=${a}$`));
    await expect(reader(page).getByRole("heading", { level: 2 })).toHaveText(subjectOf(api, a!));
    await expect(link(page, a!)).toBeFocused(); // the opened view does not take focus to its subject

    await page.keyboard.press("ArrowDown");
    await expect(page).toHaveURL(new RegExp(`thread=${b}$`));
    await expect(link(page, b!)).toBeFocused();
    await expect(link(page, b!)).toHaveAttribute("aria-current", "true");
    // Roving tabindex: only the current row's link is in the Tab order.
    await expect(link(page, b!)).toHaveAttribute("tabindex", "0");
    await expect(link(page, a!)).toHaveAttribute("tabindex", "-1");
    // Opening by the arrows marks read as any opening does.
    await expect.poll(() => api.actions.some((x) => x.action === "markRead" && x.threadIds.includes(b!))).toBe(bUnread);

    await page.keyboard.press("ArrowUp");
    await expect(page).toHaveURL(new RegExp(`thread=${a}$`));
    await page.keyboard.press("ArrowUp"); // the top holds
    await expect(page).toHaveURL(new RegExp(`thread=${a}$`));
  });

  test("the keys also work from the reading pane; Home/End go to the first and last loaded row; End loads the next page", async ({ page }) => {
    await page.goto("/mail/inbox");
    const first = await ids(page);
    expect(first).toHaveLength(50);
    await link(page, first[1]!).click();
    await expect(reader(page).getByRole("heading", { level: 2 })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page).toHaveURL(new RegExp(`thread=${first[2]}$`));

    await page.keyboard.press("End");
    await expect(page).toHaveURL(new RegExp(`thread=${first[49]}$`));
    await expect(link(page, first[49]!)).toBeFocused();
    await expect(link(page, first[49]!)).toBeInViewport();
    // Near the end the next page loads without scrolling to the sentinel.
    await expect(page.locator("li[data-thread-id]")).toHaveCount(100);

    await page.keyboard.press("Home");
    await expect(page).toHaveURL(new RegExp(`thread=${first[0]}$`));
    await expect(link(page, first[0]!)).toBeInViewport();
  });

  test("Backspace moves the open thread to Trash with undo; the next thread opens; undo brings it back", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const [a, b] = await ids(page);
    await page.keyboard.press("ArrowDown");
    await expect(page).toHaveURL(new RegExp(`thread=${a}$`));

    await page.keyboard.press("Backspace");
    await expect(row(page, a!)).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`thread=${b}$`));
    await expect(row(page, b!).getByRole("checkbox")).toBeFocused();
    expect(trashed(api).map((x) => x.threadIds)).toEqual([[a]]);
    expect(api.threads.threads.find((t) => t.id === a)!.location).toBe("trash");

    await page.getByRole("status").getByRole("button", { name: "Razveljavi" }).click();
    await expect(page.getByRole("status")).toContainText("Razveljavljeno.");
    await expect(row(page, a!)).toHaveCount(1);
    expect(api.threads.threads.find((t) => t.id === a)!.location).toBe("inbox");
    expect(urlThread(page)).toBe(b);
  });

  test("Delete on a focused row trashes that row and keeps another open thread; a held key moves only one", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const [a, b, c] = await ids(page);
    await link(page, a!).click();
    await expect(reader(page).getByRole("heading", { level: 2 })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page).toHaveURL(new RegExp(`thread=${b}$`));
    await page.keyboard.press("ArrowDown");
    await expect(page).toHaveURL(new RegExp(`thread=${c}$`));
    await link(page, b!).focus(); // focus on b's row, c open
    await page.keyboard.down("Delete");
    await page.keyboard.down("Delete"); // auto-repeat while held
    await page.keyboard.up("Delete");
    await expect(row(page, b!)).toHaveCount(0);
    expect(urlThread(page)).toBe(c);
    expect(trashed(api).map((x) => x.threadIds)).toEqual([[b]]);
  });

  test("with checkboxes selected, Backspace trashes the selection like the bulk bar", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const [a, b, c] = await ids(page);
    await row(page, a!).getByRole("checkbox").check();
    await row(page, c!).getByRole("checkbox").check();
    await page.keyboard.press("Backspace");
    await expect(row(page, a!)).toHaveCount(0);
    await expect(row(page, c!)).toHaveCount(0);
    await expect(row(page, b!)).toHaveCount(1);
    expect(trashed(api).map((x) => [...x.threadIds].sort())).toEqual([[a, c].sort()]);
    await expect(page.locator("#list-title")).toBeFocused();
    await expect(page.getByRole("status").getByRole("button", { name: "Razveljavi" })).toBeVisible();
  });

  test("never while typing: the reply's editor (TipTap), the search field, the composer's subject", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const [a] = await ids(page);
    await link(page, a!).click();
    await reader(page).getByRole("button", { name: "Odgovori", exact: true }).click();
    const body = page.getByRole("dialog").getByRole("textbox", { name: "Besedilo sporočila" });
    await expect(body).toBeFocused(); // the caret is at the start of the body, above the signature and the quote
    await page.keyboard.type("Qqabcd");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Delete");
    for (const k of ["ArrowUp", "ArrowDown", "Home", "End"]) await page.keyboard.press(k);
    // The keys edited the reply ("Qqabcd" → "Qqab" → "Qqa"; the quoted original follows); none reached the list.
    await expect(body).toContainText("Qqa");
    await expect(body).not.toContainText("Qqab");
    await page.waitForTimeout(150);
    expect(trashed(api)).toEqual([]);
    expect(urlThread(page)).toBe(a);

    await page.getByRole("button", { name: "Novo sporočilo" }).click();
    const subject = page.getByRole("dialog").last().getByRole("textbox", { name: "Zadeva" });
    await subject.fill("Ponudba");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowDown");
    await expect(subject).toHaveValue("Ponudb");

    const search = page.locator("main").getByRole("searchbox");
    await search.fill("xyz");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Delete");
    await expect(search).toHaveValue("xy");

    expect(trashed(api)).toEqual([]);
    // The list now shows search results; the server state says the thread is still in the Inbox.
    expect(api.threads.threads.find((t) => t.id === a)!.location).toBe("inbox");
  });

  test("never with a modifier (Shift included) or in Trash", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const [a] = await ids(page);
    await page.keyboard.press("ArrowDown");
    await expect(page).toHaveURL(new RegExp(`thread=${a}$`));
    for (const k of ["Shift+Backspace", "Control+Backspace", "Alt+Delete", "Meta+Backspace", "Shift+Delete"]) await page.keyboard.press(k);
    await page.waitForTimeout(150);
    expect(trashed(api)).toEqual([]);

    await page.goto(`/mail/trash?mailbox=${INFO}`);
    const [t] = await ids(page);
    await page.keyboard.press("ArrowDown");
    await expect(page).toHaveURL(new RegExp(`thread=${t}`));
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Delete");
    await page.waitForTimeout(150);
    await expect(row(page, t!)).toHaveCount(1);
    await expect(page.getByRole("alertdialog")).toHaveCount(0); // Delete forever stays behind its button
    expect(api.actions.filter((x) => x.action !== "markRead")).toEqual([]);
  });

  test("Izbriši shows the ⌫ key in its tooltip on the toolbar, a row and the bulk bar", async ({ page }) => {
    await page.goto("/mail/inbox");
    const [a] = await ids(page);
    await link(page, a!).click();
    const toolbarDelete = reader(page).getByRole("button", { name: "Izbriši" });
    await expect(toolbarDelete).toHaveAttribute("aria-keyshortcuts", "Backspace Delete");
    await toolbarDelete.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Izbriši⌫");

    await row(page, a!).hover();
    await row(page, a!).getByRole("button", { name: /^Izbriši: / }).hover();
    await expect(page.getByRole("tooltip")).toHaveText("Izbriši⌫");

    await row(page, a!).getByRole("checkbox").check();
    await page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Izbriši" }).hover();
    await expect(page.getByRole("tooltip")).toHaveText("Izbriši⌫");
  });

  test("a 1024 px window: the arrows only move the highlight; Enter opens; Escape returns to the row", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.goto("/mail/inbox");
    const [a, b] = await ids(page);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(link(page, b!)).toBeFocused();
    expect(urlThread(page)).toBeNull();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`thread=${b}$`));
    await expect(reader(page).getByRole("heading", { level: 2 })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    await expect(row(page, b!).getByRole("checkbox")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(link(page, a!)).toBeFocused();
  });
});

test("the sender-name dialog: Backspace edits the name and deletes no mail (a row is selected)", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  const [a] = await ids(page);
  // With a selection, a key that got through would move it to Trash.
  await row(page, a!).getByRole("checkbox").check();
  if (isMobile) await page.getByRole("button", { name: "Meni" }).click();
  const nav = isMobile ? page.getByRole("dialog", { name: "Meni" }).getByRole("navigation", { name: "Nabiralniki" }) : page.locator("aside").getByRole("navigation", { name: "Nabiralniki" });
  await nav.getByRole("button", { name: "Možnosti: prodaja@primer.si", exact: true }).click();
  await nav.getByRole("button", { name: "Ime pošiljatelja" }).click();
  const dialog = page.getByRole("dialog", { name: "Ime pošiljatelja" });
  const field = dialog.getByRole("textbox", { name: "Ime" });
  await field.fill("Ana");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Delete");
  await expect(field).toHaveValue("An");
  // The dialog's own close button: Backspace on it still deletes nothing.
  await dialog.getByRole("button", { name: "Zapri" }).first().focus();
  await page.keyboard.press("Backspace");
  expect(trashed(api)).toEqual([]);
  await expect(row(page, a!)).toHaveCount(1);
});

test.describe("phone", () => {
  test.skip(({ isMobile }) => !isMobile, "phone layout");

  test("the arrows only move the highlight; Enter opens; Escape and Backspace in the conversation", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const [a, b, c] = await ids(page);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(link(page, b!)).toBeFocused();
    expect(urlThread(page)).toBeNull();
    await expect(reader(page)).toHaveCount(0);

    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`thread=${b}$`));
    // The list is hidden behind the conversation: the arrows do nothing there.
    await page.keyboard.press("ArrowDown");
    expect(urlThread(page)).toBe(b);
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    await expect(row(page, b!).getByRole("checkbox")).toBeFocused();

    // Backspace from the open conversation: to Trash, back to the list (TASK-035-1 single pane).
    await link(page, c!).click();
    await expect(reader(page).getByRole("heading", { level: 2 })).toBeFocused();
    await page.keyboard.press("Backspace");
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    await expect(row(page, c!)).toHaveCount(0);
    expect(trashed(api).map((x) => x.threadIds)).toEqual([[c]]);
    await expect(row(page, a!)).toHaveCount(1);
  });
});
