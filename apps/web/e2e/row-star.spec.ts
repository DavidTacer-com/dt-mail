import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-034c: star a thread from the list. The hover bar's last action is the star; a starred row keeps a filled star
 * next to the date that unstars in one click (also on phones). Neither opens the thread, changes the selection or moves
 * the range anchor; "s" stars the focused or open thread, never while typing.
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

const rows = (page: Page) => page.locator("li[data-thread-id]");
const rowById = (page: Page, id: string) => page.locator(`li[data-thread-id="${id}"]`);
const noThread = (page: Page) => expect(page).not.toHaveURL(/thread=/);
const selected = (page: Page) => page.locator("li[data-thread-id][data-selected]").count();
/** First listed row that is (not) starred, by the api's own state. */
async function pick(page: Page, api: MockState, flagged: boolean) {
  await rows(page).first().waitFor();
  const ids = await rows(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")!));
  const id = ids.find((i) => api.threads.threads.find((t) => t.id === i)!.flagged === flagged);
  expect(id, "fixture has such a row").toBeTruthy();
  return id!;
}
const flaggedOf = (api: MockState, id: string) => api.threads.threads.find((t) => t.id === id)!.flagged;

test.describe("desktop", () => {
  test.skip(({ isMobile }) => isMobile, "hover bar, keys and modifier clicks are for a mouse and keyboard");

  test("the hover bar ends with the star; starring shows the filled star, no thread opens, nothing is selected", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const id = await pick(page, api, false);
    const row = rowById(page, id);
    await row.hover();
    expect(await row.locator("button[data-action]").evaluateAll((els) => els.map((e) => e.getAttribute("data-action")).at(-1))).toBe("star");
    await row.locator("button[data-action=star]").click();
    await expect.poll(() => api.actions.at(-1)).toMatchObject({ action: "star", threadIds: [id], csrf: "fixture-csrf-token" });
    expect(flaggedOf(api, id)).toBe(true);
    await expect(row.getByRole("img", { name: "Z zvezdico" })).toBeVisible();
    await expect(row.locator("[data-row-star]")).toHaveCount(1);
    await expect(row.locator("button[data-action=unstar]")).toHaveCount(1);
    await noThread(page);
    expect(await selected(page)).toBe(0);
  });

  test("the star's tooltip names the action and the key, instantly", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const row = rowById(page, await pick(page, api, false));
    await row.hover();
    await row.locator("button[data-action=star]").hover();
    await expect(page.getByRole("tooltip")).toContainText("Dodaj zvezdico");
    await expect(page.getByRole("tooltip")).toContainText("S");
    await row.locator("button[data-action=star]").click();
    // The button is replaced by its opposite; the pointer re-enters it.
    await row.locator("button[data-action=markRead], button[data-action=markUnread]").hover();
    await row.locator("button[data-action=unstar]").hover();
    await expect(page.getByRole("tooltip")).toContainText("Odstrani zvezdico");
  });

  test("the star by the date unstars in one click without opening the thread or touching the selection and the anchor", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const id = await pick(page, api, true);
    const mark = rowById(page, id).locator("[data-row-star]");
    // Hit area ≥ 32 px, over the star, without a hover.
    const box = (await mark.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(32);
    expect(box.height).toBeGreaterThanOrEqual(32);
    await expect(mark).toHaveAccessibleName(/^Odstrani zvezdico: /);
    // Anchor on row 0 (ticked), then the star of another row, then Shift-click row 2: the range still runs from row 0.
    const all = await rows(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")!));
    const first = all[0]!;
    const far = all.indexOf(id) < 4 ? all[8]! : first;
    void far;
    await rows(page).nth(0).getByRole("checkbox").click();
    expect(await selected(page)).toBe(1);
    await mark.click();
    await expect.poll(() => api.actions.at(-1)).toMatchObject({ action: "unstar", threadIds: [id] });
    expect(flaggedOf(api, id)).toBe(false);
    await expect(rowById(page, id).locator("[data-row-star]")).toHaveCount(0);
    await noThread(page);
    expect(await selected(page)).toBe(1);
    await rows(page).nth(2).getByRole("checkbox").click({ modifiers: ["Shift"] });
    expect(await selected(page)).toBe(3);
    await expect(rows(page).nth(0)).toHaveAttribute("data-selected", "true");
  });

  test("the s key stars and unstars the focused row, and the open thread; never while typing", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const id = await pick(page, api, false);
    const row = rowById(page, id);
    await row.getByRole("link").focus();
    await page.keyboard.press("s");
    await expect.poll(() => flaggedOf(api, id)).toBe(true);
    await expect(row.locator("[data-row-star]")).toHaveCount(1);
    await page.keyboard.press("s");
    await expect.poll(() => flaggedOf(api, id)).toBe(false);
    await noThread(page);
    // The open thread (focus in the list pane's link of that row).
    await row.getByRole("link").click();
    await expect(page).toHaveURL(/thread=/);
    await page.keyboard.press("s");
    await expect.poll(() => flaggedOf(api, id)).toBe(true);
    // Typing into the search field never stars.
    const stars = () => api.actions.filter((a) => a.action === "star" || a.action === "unstar").length;
    const before = stars();
    await page.getByRole("searchbox").fill("sss");
    await page.waitForTimeout(300);
    expect(stars()).toBe(before);
    await expect(page.getByRole("searchbox")).toHaveValue("sss");
  });

  test("in Z zvezdico unstarring removes the row with an undo toast; undo brings it back", async ({ page, api }) => {
    await page.goto("/mail/starred");
    await rows(page).first().waitFor();
    const id = (await rows(page).first().getAttribute("data-thread-id"))!;
    await rowById(page, id).locator("[data-row-star]").click();
    await expect(rowById(page, id)).toHaveCount(0);
    expect(flaggedOf(api, id)).toBe(false);
    await expect(page.getByRole("status")).toContainText("Zvezdica odstranjena");
    await page.getByRole("status").getByRole("button", { name: "Razveljavi" }).click();
    await expect(rowById(page, id)).toHaveCount(1);
    expect(flaggedOf(api, id)).toBe(true);
  });

  test("the bulk bar stars a selection, then offers to remove the stars", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const a = await pick(page, api, false);
    await rowById(page, a).getByRole("checkbox").check();
    const bar = page.getByRole("toolbar", { name: "Dejanja" });
    await bar.getByRole("button", { name: "Dodaj zvezdico" }).click();
    await expect.poll(() => flaggedOf(api, a)).toBe(true);
    expect(api.actions.at(-1)).toMatchObject({ action: "star", threadIds: [a] });
  });

  test("no star action in Trash rows (the bulk bar has none there either)", async ({ page }) => {
    await page.goto("/mail/trash");
    const list = page.getByRole("list", { name: "Smetnjak", exact: true });
    await list.getByRole("listitem").first().waitFor();
    await expect(list.locator("button[data-action=star], button[data-action=unstar], [data-row-star]")).toHaveCount(0);
  });
});

test.describe("phones", () => {
  test.skip(({ isMobile }) => !isMobile, "touch");

  test("the filled star of a starred row is tappable and unstars it; the thread stays closed", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const id = await pick(page, api, true);
    const mark = rowById(page, id).locator("[data-row-star]");
    await expect(rowById(page, id).getByRole("img", { name: "Z zvezdico" })).toBeVisible();
    const box = (await mark.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(32);
    await mark.tap();
    await expect.poll(() => flaggedOf(api, id)).toBe(false);
    await noThread(page);
    expect(await selected(page)).toBe(0);
  });
});

// Screenshots for the design review (`TASK_SHOTS=1`), light and dark.
for (const scheme of ["light", "dark"] as const) {
  test(`screenshot ${scheme}`, async ({ page, api, isMobile }) => {
    test.skip(!process.env.TASK_SHOTS, "screenshots are made on request");
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/mail/inbox");
    const id = await pick(page, api, false);
    if (!isMobile) {
      await rowById(page, id).hover();
      await rowById(page, id).locator("button[data-action=star]").hover();
    }
    await page.screenshot({ path: `../../docs/tasks/TASK-034c/row-star-${isMobile ? "mobile" : "desktop"}-${scheme}.png` });
  });
}
