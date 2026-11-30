import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-015c: Shift-click selects the rows between the anchor and the clicked row (a checked target unchecks the
 * range), Shift+↑/↓ extend from the focused row, Space and Cmd/Ctrl-click toggle one. None of them opens a thread or
 * highlights text; the bulk bar acts on the whole range. Desktop only: touch has no modifiers and stays as it was.
 */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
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

const DOMAIN = "zgled-studio.si";
const rows = (page: Page) => page.locator("li[data-thread-id]");
const box = (page: Page, n: number) => rows(page).nth(n).getByRole("checkbox");
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Dejanja" });
const checked = (page: Page) => page.locator("li[data-thread-id][data-selected]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")!));
const ids = async (page: Page) => (await rows(page).first().waitFor(), rows(page)).evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")!));
const marked = (page: Page, ...n: number[]) => Promise.all(n.map((i) => expect(rows(page).nth(i)).toHaveAttribute("data-selected", "true")));
const textSelection = (page: Page) => page.evaluate(() => window.getSelection()?.toString() ?? "");
const noThread = (page: Page) => expect(page).not.toHaveURL(/thread=/);

test.describe("desktop", () => {
  test.skip(({ isMobile }) => isMobile, "modifier clicks and keys are for a keyboard and mouse");

  test("tick row 2, Shift-click row 6: five rows are selected and the bulk delete trashes all five", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    await expect(rows(page).first()).toBeVisible();
    const all = await ids(page);
    await box(page, 1).click();
    await box(page, 5).click({ modifiers: ["Shift"] });
    await expect(toolbar(page)).toContainText("5 izbranih");
    expect(await checked(page)).toEqual(all.slice(1, 6));
    await expect(box(page, 0)).not.toBeChecked();
    await expect(box(page, 6)).not.toBeChecked();
    expect(await textSelection(page)).toBe("");
    await noThread(page);

    await toolbar(page).getByRole("button", { name: "Izbriši" }).click();
    await expect.poll(() => api.actions.filter((a) => a.action === "trash").length).toBe(1);
    expect(api.actions.find((a) => a.action === "trash")!.threadIds.sort()).toEqual(all.slice(1, 6).sort());
    for (const id of all.slice(1, 6)) await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(0);
  });

  test("a range goes upwards too; the anchor stays for the next Shift-click; a checked target unchecks the range", async ({ page }) => {
    await page.goto("/mail/inbox");
    await box(page, 6).click();
    await box(page, 3).click({ modifiers: ["Shift"] });
    await marked(page, 3, 4, 5, 6);
    expect(await checked(page)).toHaveLength(4);
    // The anchor is still row 7 (index 6): a second Shift-click further down measures from it.
    await box(page, 8).click({ modifiers: ["Shift"] });
    expect(await checked(page)).toHaveLength(6);
    // Shift-click on a checked row unchecks everything from the anchor to it.
    await box(page, 4).click({ modifiers: ["Shift"] });
    await marked(page, 3);
    await expect(rows(page).nth(4)).not.toHaveAttribute("data-selected");
    await expect(rows(page).nth(6)).not.toHaveAttribute("data-selected");
    await marked(page, 7, 8);
    expect(await checked(page)).toHaveLength(3); // the anchor (row 7) to row 5 went; rows 4, 8 and 9 stay
  });

  test("Shift-click on a row's text selects the range and does not open the thread or highlight text", async ({ page }) => {
    await page.goto("/mail/inbox");
    await box(page, 0).click();
    await rows(page).nth(3).getByRole("link").click({ modifiers: ["Shift"] });
    await marked(page, 0, 1, 2, 3);
    await noThread(page);
    expect(await textSelection(page)).toBe("");
    expect(await page.evaluate(() => window.getSelection()?.type)).not.toBe("Range");
    // It is the same with text selected before: the click clears it.
    await page.evaluate(() => {
      const r = document.createRange();
      r.selectNodeContents(document.querySelector("li[data-thread-id] p")!);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(r);
    });
    await rows(page).nth(5).getByRole("link").click({ modifiers: ["Shift"] });
    await marked(page, 0, 1, 2, 3, 4, 5);
    expect(await textSelection(page)).toBe("");
    await noThread(page);
  });

  test("Shift-click without an earlier click selects that one row and sets the anchor", async ({ page }) => {
    await page.goto("/mail/inbox");
    await rows(page).nth(2).getByRole("link").click({ modifiers: ["Shift"] });
    await noThread(page);
    expect(await checked(page)).toHaveLength(1);
    await rows(page).nth(4).getByRole("link").click({ modifiers: ["Shift"] });
    await marked(page, 2, 3, 4);
  });

  test("Cmd/Ctrl-click toggles a single row without opening it", async ({ page }) => {
    await page.goto("/mail/inbox");
    const link = (n: number) => rows(page).nth(n).getByRole("link");
    await link(1).click({ modifiers: ["ControlOrMeta"] });
    await link(4).click({ modifiers: ["ControlOrMeta"] });
    await marked(page, 1, 4);
    expect(await checked(page)).toHaveLength(2);
    await noThread(page);
    await expect(toolbar(page)).toContainText("2 izbrana");
    await link(1).click({ modifiers: ["ControlOrMeta"] });
    expect(await checked(page)).toHaveLength(1);
    expect(page.context().pages()).toHaveLength(1);
    // The anchor is the last toggled row (4).
    await rows(page).nth(6).getByRole("link").click({ modifiers: ["Shift"] });
    await marked(page, 4, 5, 6);
  });

  test("a plain click on a row's text still opens it", async ({ page }) => {
    await page.goto("/mail/inbox");
    await rows(page).nth(1).getByRole("link").click();
    await expect(page).toHaveURL(/thread=/);
  });

  test("Shift+↓ ×3 extends from the ticked row, Shift+↑ takes rows back; the reading pane stays closed", async ({ page }) => {
    await page.goto("/mail/inbox");
    const all = await ids(page);
    await box(page, 1).click();
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowDown");
    expect(await checked(page)).toEqual(all.slice(1, 5));
    await expect(toolbar(page)).toContainText("4 izbrani");
    await expect(rows(page).nth(4).getByRole("link")).toBeFocused();
    await noThread(page);
    await page.keyboard.press("Shift+ArrowUp");
    expect(await checked(page)).toEqual(all.slice(1, 4));
    // Past the anchor: the other side.
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowUp");
    expect(await checked(page)).toEqual(all.slice(0, 2));
    await noThread(page);
  });

  test("Shift+↓ from a row with nothing ticked selects it and the next; a plain arrow starts a new anchor", async ({ page }) => {
    await page.goto("/mail/inbox");
    await rows(page).nth(2).getByRole("link").focus();
    await page.keyboard.press("Shift+ArrowDown");
    await marked(page, 2, 3);
    await page.keyboard.press("ArrowDown"); // moves (and opens: side by side) without changing the selection
    await page.keyboard.press("Shift+ArrowDown");
    await marked(page, 2, 3, 4, 5);
  });

  test("Space toggles the focused row and sets the anchor; Backspace trashes the whole selection", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const all = await ids(page);
    await rows(page).nth(2).getByRole("link").focus();
    await page.keyboard.press("Space");
    await marked(page, 2);
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await marked(page, 2, 3, 4);
    await page.keyboard.press("Space"); // the focused row (5th) is selected: it is taken out
    await marked(page, 2, 3);
    await expect(rows(page).nth(4)).not.toHaveAttribute("data-selected");
    await page.keyboard.press("Backspace");
    await expect.poll(() => api.actions.some((a) => a.action === "trash")).toBe(true);
    expect(api.actions.find((a) => a.action === "trash")!.threadIds.sort()).toEqual(all.slice(2, 4).sort());
  });

  test("Space on a checkbox toggles it once (natively)", async ({ page }) => {
    await page.goto("/mail/inbox");
    await box(page, 3).focus();
    await page.keyboard.press("Space");
    expect(await checked(page)).toHaveLength(1);
    await page.keyboard.press("Space");
    expect(await checked(page)).toHaveLength(0);
  });

  test("the keys never act while typing in the search field", async ({ page }) => {
    await page.goto("/mail/inbox");
    await box(page, 0).click();
    const search = page.getByRole("searchbox").or(page.getByRole("textbox", { name: /Išči|Iskanje/ })).first();
    await search.focus();
    await page.keyboard.type("a b");
    await page.keyboard.press("Shift+ArrowDown");
    expect(await checked(page)).toHaveLength(1);
    await expect(search).toHaveValue("a b");
  });

  test("it works across loaded pages and does not load rows that are not loaded", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    await expect(rows(page)).toHaveCount(50);
    await box(page, 1).click();
    await rows(page).last().scrollIntoViewIfNeeded();
    await expect.poll(() => rows(page).count()).toBeGreaterThan(50);
    const loaded = await rows(page).count();
    await expect.poll(() => api.listQueries.length).toBeGreaterThan(1);
    const queries = api.listQueries.length;
    await box(page, 54).click({ modifiers: ["Shift"] });
    await expect(toolbar(page)).toContainText("54 izbranih");
    expect(await rows(page).count()).toBe(loaded);
    expect(api.listQueries.length).toBe(queries);
  });

  test("the selection and the anchor clear when the folder changes", async ({ page }) => {
    await page.goto("/mail/inbox");
    await box(page, 1).click();
    await box(page, 3).click({ modifiers: ["Shift"] });
    expect(await checked(page)).toHaveLength(3);
    await page.locator("aside").getByRole("navigation", { name: "Mape" }).getByRole("link", { name: /^Arhiv/ }).click();
    await expect(page).toHaveURL(/\/mail\/archive/);
    await expect(rows(page).first()).toBeVisible();
    await expect(toolbar(page)).toHaveCount(0);
    expect(await checked(page)).toHaveLength(0);
    // The old anchor is gone: this Shift-click selects one row.
    await box(page, 3).click({ modifiers: ["Shift"] });
    expect(await checked(page)).toHaveLength(1);
  });

  test("a domain group selects a range across its mailboxes", async ({ page, api }) => {
    await page.goto(`/mail/inbox?domain=${DOMAIN}`);
    await expect(rows(page).first()).toBeVisible();
    const all = await ids(page);
    await box(page, 0).click();
    await box(page, 4).click({ modifiers: ["Shift"] });
    expect(await checked(page)).toEqual(all.slice(0, 5));
    await toolbar(page).getByRole("button", { name: "Arhiviraj" }).click();
    await expect.poll(() => api.actions.find((a) => a.action === "archive")?.threadIds.length).toBe(5);
  });

  test("a range survives the open thread: selecting rows does not close the reading pane", async ({ page }) => {
    await page.goto("/mail/inbox");
    await rows(page).nth(0).getByRole("link").click();
    await expect(page).toHaveURL(/thread=/);
    const url = page.url();
    await box(page, 1).click();
    await box(page, 3).click({ modifiers: ["Shift"] });
    expect(page.url()).toBe(url);
    expect(await checked(page)).toHaveLength(3);
  });
});

test.describe("desktop, Unread view", () => {
  test.skip(({ isMobile }) => isMobile, "desktop only");
  test.use({ mockOptions: { live: true } });

  test("a row read in the view stays and is part of the range", async ({ page, api }) => {
    await page.goto("/mail/unread");
    const list = page.getByRole("list", { name: "Neprebrano", exact: true }).getByRole("listitem");
    await expect(list).toHaveCount(4);
    const before = await ids(page);
    await list.first().getByRole("link").click();
    await expect.poll(() => api.actions.some((a) => a.action === "markRead")).toBe(true);
    api.change("thread", before[0]!);
    await page.waitForTimeout(900);
    await expect(list).toHaveCount(4);
    await expect(list.first()).not.toHaveAttribute("data-unread");
    await box(page, 0).click();
    await box(page, 2).click({ modifiers: ["Shift"] });
    expect(await checked(page)).toEqual(before.slice(0, 3));
    await toolbar(page).getByRole("button", { name: "Arhiviraj" }).click();
    await expect.poll(() => api.actions.find((a) => a.action === "archive")?.threadIds.length).toBe(3);
  });
});

test.describe("touch", () => {
  test.skip(({ isMobile }) => !isMobile, "phone project only");

  test("taps behave as before: the block selects one row, a second tap another, the text opens a thread", async ({ page }) => {
    await page.goto("/mail/inbox");
    await expect(rows(page).first()).toBeVisible();
    await rows(page).nth(1).locator("label").tap();
    await rows(page).nth(4).locator("label").tap();
    expect(await checked(page)).toHaveLength(2); // no range: only the two tapped rows
    await expect(toolbar(page)).toContainText("2 izbrana");
  });

  test("tapping a row's text opens the thread", async ({ page }) => {
    await page.goto("/mail/inbox");
    await rows(page).nth(1).getByRole("link").tap();
    await expect(page).toHaveURL(/thread=/);
  });
});

// Screenshots for the design review (`TASK_SHOTS=1`), light and dark.
for (const scheme of ["light", "dark"] as const) {
  test(`screenshot: a range selected, ${scheme}`, async ({ page, isMobile }) => {
    test.skip(!process.env.TASK_SHOTS || isMobile, "screenshots are made on request, on desktop");
    await page.emulateMedia({ colorScheme: scheme });
    await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
    await page.goto("/mail/inbox");
    await box(page, 1).click();
    await box(page, 5).click({ modifiers: ["Shift"] });
    await expect(toolbar(page)).toContainText("5 izbranih");
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `../../docs/tasks/TASK-015c/range-${scheme}.png` });
  });
}
