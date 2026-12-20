import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-072: on a desktop, conversations are dragged from the list onto a folder of the sidebar: a user folder under
 * "Moje mape" (the move of "Premakni v": toast with Razveljavi, the rows leave) and Prejeto, Arhiv, Koš, Neželeno where
 * the list offers the matching action. Dragging a selected row takes the selection, an unselected row goes alone; a folder
 * that does not fit refuses the drop; a collapsed "Moje mape" opens while a drag rests on its heading. A phone has no drag.
 */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  // The holiday greeting (TASK-052) is dismissed so its dialog never covers the sidebar, whatever the date.
  mockOptions: [{ dismissed: ["holiday-2026"] }, { option: true }],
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

const MAILBOX = "00000000-0000-4000-8000-000000000101";
const rows = (page: Page) => page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem");
const side = (page: Page) => page.locator("aside");
const myFolders = (page: Page) => side(page).getByRole("navigation", { name: "Moje mape" });
const row = (page: Page, id: string) => page.locator(`li[data-thread-id="${id}"]`);
const idOf = async (page: Page, n: number) => (await rows(page).nth(n).getAttribute("data-thread-id"))!;

async function createFolder(page: Page, name: string) {
  await myFolders(page).getByRole("button", { name: "Nova mapa" }).click();
  const dialog = page.getByTestId("folder-dialog");
  await dialog.getByLabel("Ime mape").fill(name);
  await dialog.getByRole("button", { name: "Ustvari" }).click();
  await expect(dialog).toBeHidden();
}

const centre = async (loc: ReturnType<Page["locator"]>) => {
  const box = (await loc.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** Presses on a row's link and moves over `target` in steps, as a hand does (a real HTML5 drag in Chromium). */
async function dragOnto(page: Page, source: ReturnType<Page["locator"]>, target: ReturnType<Page["locator"]>, { drop = true } = {}) {
  // The sidebar scrolls on its own: a target scrolled out of sight is scrolled to first, as a person would.
  await target.scrollIntoViewIfNeeded();
  const from = await centre(source);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 12, from.y + 12, { steps: 4 });
  const to = await centre(target);
  await page.mouse.move(to.x, to.y, { steps: 12 });
  if (drop) await page.mouse.up();
}

test.describe("desktop", () => {
  test.skip(({ isMobile }) => isMobile, "no drag on a touch screen");

  test("an unselected row dragged onto a user folder moves only it, with the toast and Razveljavi", async ({ page, api }) => {
    await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
    await expect(rows(page).first()).toBeVisible();
    await createFolder(page, "Stranke");
    const [a, b] = [await idOf(page, 0), await idOf(page, 1)];
    // Another row is selected: dragging this one still takes only itself.
    await row(page, b).getByRole("checkbox").check();
    await dragOnto(page, row(page, a).getByRole("link").first(), myFolders(page).getByRole("link", { name: "Stranke" }));
    await expect(page.getByRole("status")).toContainText("Premaknjeno v »Stranke«.");
    await expect(row(page, a)).toHaveCount(0);
    await expect(row(page, b)).toBeVisible();
    expect(api.actions.at(-1)).toMatchObject({ action: "move", threadIds: [a] });
    await expect(page.getByRole("status").getByRole("button", { name: "Razveljavi" })).toBeVisible();
    await page.getByRole("status").getByRole("button", { name: "Razveljavi" }).click();
    await expect(page.getByRole("status")).toContainText("Razveljavljeno.");
    await expect(row(page, a)).toBeVisible();
  });

  test("a selected row takes the whole selection", async ({ page, api }) => {
    await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
    await expect(rows(page).first()).toBeVisible();
    await createFolder(page, "Računi");
    const [a, b, c] = [await idOf(page, 0), await idOf(page, 1), await idOf(page, 2)];
    await row(page, a).getByRole("checkbox").check();
    await row(page, b).getByRole("checkbox").check();
    await dragOnto(page, row(page, b).getByRole("link").first(), myFolders(page).getByRole("link", { name: "Računi" }));
    await expect(page.getByRole("status")).toContainText("Premaknjeno v »Računi«.");
    expect(api.actions.at(-1)).toMatchObject({ action: "move", threadIds: expect.arrayContaining([a, b]) });
    expect(api.actions.at(-1)?.threadIds).toHaveLength(2);
    await expect(row(page, a)).toHaveCount(0);
    await expect(row(page, b)).toHaveCount(0);
    await expect(row(page, c)).toBeVisible();
  });

  test("a folder the conversations are already in refuses the drop and the others are marked", async ({ page, api }) => {
    await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
    await expect(rows(page).first()).toBeVisible();
    await createFolder(page, "Stranke");
    const a = await idOf(page, 0);
    const inbox = side(page).locator('[data-drop-view="inbox"]');
    const archive = side(page).locator('[data-drop-view="archive"]');
    await dragOnto(page, row(page, a).getByRole("link").first(), inbox, { drop: false });
    // Prejeto is where the conversation is; Arhiv and the user folder accept.
    await expect(inbox).toHaveAttribute("data-drop-avail", "no");
    await expect(inbox).toHaveAttribute("data-drop-over", "no");
    await expect(archive).toHaveAttribute("data-drop-avail", "ok");
    await expect(myFolders(page).locator("[data-folder-row]").first()).toHaveAttribute("data-drop-avail", "ok");
    await page.mouse.up();
    // Nothing was sent, the row stayed, the drag state is gone.
    expect(api.actions).toHaveLength(0);
    await expect(row(page, a)).toBeVisible();
    await expect(inbox).not.toHaveAttribute("data-drop-avail", /.*/);
  });

  test("Arhiv takes a dropped row with the archive toast; Drafts and Sent are not targets", async ({ page, api }) => {
    await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
    await expect(rows(page).first()).toBeVisible();
    const a = await idOf(page, 0);
    await expect(side(page).locator('[data-drop-view="drafts"], [data-drop-view="sent"]')).toHaveCount(0);
    await dragOnto(page, row(page, a).getByRole("link").first(), side(page).locator('[data-drop-view="archive"]'));
    await expect(page.getByRole("status")).toContainText("Arhivirano.");
    await expect(row(page, a)).toHaveCount(0);
    expect(api.actions.at(-1)).toMatchObject({ action: "archive", threadIds: [a] });
  });

  test("a drag resting on the collapsed Moje mape heading opens it until the drag ends", async ({ page }) => {
    await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
    await expect(rows(page).first()).toBeVisible();
    await createFolder(page, "Stranke");
    const toggle = myFolders(page).getByTestId("folders-toggle");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const a = await idOf(page, 0);
    await dragOnto(page, row(page, a).getByRole("link").first(), toggle, { drop: false });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 3000 });
    const folder = myFolders(page).getByRole("link", { name: "Stranke" });
    await expect(folder).toBeVisible();
    await folder.scrollIntoViewIfNeeded();
    const to = await centre(folder);
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByRole("status")).toContainText("Premaknjeno v »Stranke«.");
    // The stored choice is kept: collapsed again once the drag is over.
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
  });
});

test("a phone has no drag: rows are not draggable", async ({ page, isMobile }) => {
  test.skip(!isMobile, "desktop only");
  await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
  await expect(rows(page).first()).toBeVisible();
  await expect(page.locator("li[data-thread-id][draggable=true]")).toHaveCount(0);
});

test("desktop rows are draggable, Drafts rows are not", async ({ page, isMobile }) => {
  test.skip(isMobile, "no drag on a touch screen");
  await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
  await expect(rows(page).first()).toBeVisible();
  await expect(rows(page).first()).toHaveAttribute("draggable", "true");
  await page.goto(`/mail/drafts?mailbox=${MAILBOX}`);
  await expect(page.locator("li[data-thread-id]").first()).toBeVisible();
  await expect(page.locator("li[data-thread-id][draggable=true]")).toHaveCount(0);
});
