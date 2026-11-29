import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/**
 * TASK-035-1: when the open conversation leaves the list by an action, the next one opens (the one below, else the
 * one above; the empty reading state when none is left) side by side; in a single pane the list comes back. The URL
 * follows, focus goes to the next row, undo does not take the focus, and the hover bar follows the pointer.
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
const list = (page: Page, name = "Prejeto") => page.getByRole("list", { name, exact: true });
const rows = (page: Page, name = "Prejeto") => list(page, name).getByRole("listitem");
const reader = (page: Page) => page.getByRole("region", { name: "Pogovor" });
const row = (page: Page, id: string) => page.locator(`li[data-thread-id="${id}"]`);
async function ids(page: Page) {
  await page.locator("li[data-thread-id]").first().waitFor();
  return page.locator("li[data-thread-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")!));
}
/** Whether a row shows its hover bar (hidden by opacity, so its buttons stay in the Tab order). */
const barShown = (r: Locator) => r.locator("[data-row-actions]").evaluate((el) => getComputedStyle(el).opacity === "1");
const hovered = (r: Locator) => r.evaluate((el) => el.matches(":hover"));
const urlThread = (page: Page) => new URL(page.url()).searchParams.get("thread");

test.describe("side by side (1440 px)", () => {
  test.skip(({ isMobile }) => isMobile, "the reading pane sits next to the list from 1280 px");

  test("toolbar Archive opens the thread below, keeps the URL in sync and moves focus to its row", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const [a, b] = await ids(page);
    await row(page, a!).getByRole("link").click();
    await expect(reader(page).getByRole("heading", { level: 2 })).toBeFocused();
    await reader(page).getByRole("button", { name: "Arhiviraj" }).click();

    await expect(row(page, a!)).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/mail/inbox\\?thread=${b}$`));
    await expect(row(page, b!).getByRole("link")).toHaveAttribute("aria-current", "true");
    await expect(reader(page).getByRole("heading", { level: 2 })).toHaveText(api.threads.threads.find((t) => t.id === b)!.subject!);
    // Focus on the next row (not <body>, not the new subject); the pointer is on the toolbar, so no row shows its bar.
    await expect(row(page, b!).getByRole("checkbox")).toBeFocused();
    await expect.poll(() => barShown(row(page, b!))).toBe(false);
    expect(api.threads.threads.find((t) => t.id === a)!.location).toBe("archive");
  });

  test("the last row opens the one above; nothing left shows the empty reading state", async ({ page }) => {
    // Trash of one mailbox: two threads.
    await page.goto(`/mail/trash?mailbox=${INFO}`);
    await expect(rows(page, "Smetnjak")).toHaveCount(2);
    const [first, last] = await ids(page);
    await row(page, last!).getByRole("link").click();
    await reader(page).getByRole("button", { name: "Obnovi" }).click();
    await expect(page).toHaveURL(new RegExp(`thread=${first}$`));
    await expect(row(page, first!).getByRole("checkbox")).toBeFocused();

    await reader(page).getByRole("button", { name: "Obnovi" }).click();
    await expect(page).toHaveURL(new RegExp(`/mail/trash\\?mailbox=${INFO}$`));
    await expect(page.getByRole("heading", { name: "Izberite pogovor" })).toBeVisible();
    await expect(page.locator("#list-title")).toBeFocused();
  });

  test("a hover action on the open row advances; on another row the open thread stays", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const [a, b, c] = await ids(page);
    await row(page, b!).getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`thread=${b}$`));

    // Another row: the open conversation does not change.
    await row(page, a!).hover();
    await row(page, a!).getByRole("button", { name: /^Izbriši: / }).click();
    await expect(row(page, a!)).toHaveCount(0);
    expect(urlThread(page)).toBe(b);
    await expect(row(page, b!).getByRole("link")).toHaveAttribute("aria-current", "true");

    // The open row itself: the next one opens.
    await row(page, b!).hover();
    await row(page, b!).getByRole("button", { name: /^Arhiviraj: / }).click();
    await expect(page).toHaveURL(new RegExp(`thread=${c}$`));
    await expect(row(page, c!).getByRole("checkbox")).toBeFocused();
    expect(api.actions.filter((x) => x.action !== "markRead").map((x) => x.action)).toEqual(["trash", "archive"]);
  });

  test("the bulk bar with the open thread selected opens the first unselected thread after it", async ({ page }) => {
    await page.goto("/mail/inbox");
    const [a, b, c, d] = await ids(page);
    await row(page, b!).getByRole("link").click();
    for (const id of [b, c]) await row(page, id!).getByRole("checkbox").check();
    await page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Arhiviraj" }).click();
    await expect(page).toHaveURL(new RegExp(`thread=${d}$`));
    await expect(row(page, d!).getByRole("checkbox")).toBeFocused();
    await expect(row(page, a!)).toHaveCount(1);
  });

  test("undo brings the thread back without taking the open thread, selection or focus", async ({ page }) => {
    await page.goto("/mail/inbox");
    const [a, b] = await ids(page);
    await row(page, a!).getByRole("link").click();
    await reader(page).getByRole("button", { name: "Izbriši" }).click();
    await expect(page).toHaveURL(new RegExp(`thread=${b}$`));
    await page.getByRole("status").getByRole("button", { name: "Razveljavi" }).click();
    await expect(page.getByRole("status")).toContainText("Razveljavljeno.");
    await expect(row(page, a!)).toHaveCount(1);
    expect(urlThread(page)).toBe(b);
    await expect(row(page, a!).getByRole("link")).not.toHaveAttribute("aria-current", "true");
    await expect(row(page, a!).getByRole("checkbox")).not.toBeChecked();
    await expect(row(page, a!).getByRole("checkbox")).not.toBeFocused();
  });

  test("search results: Delete from the conversation opens the next result and keeps the query", async ({ page }) => {
    await page.goto("/mail/inbox?q=obracun");
    const results = rows(page, "Rezultati iskanja");
    await expect(results.first()).toBeVisible();
    const [a, b] = await ids(page);
    await row(page, a!).getByRole("link").click();
    await reader(page).getByRole("button", { name: "Izbriši" }).click();
    await expect(page).toHaveURL(new RegExp(`\\?q=obracun&thread=${b}$`));
    await expect(row(page, a!)).toHaveCount(0);
  });

  test("Empty Trash with an open Trash thread shows the empty reading state", async ({ page }) => {
    await page.goto(`/mail/trash?mailbox=${INFO}`);
    const [a] = await ids(page);
    await row(page, a!).getByRole("link").click();
    await page.getByRole("button", { name: "Izprazni smetnjak" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Izprazni smetnjak" }).click();
    await expect(page).toHaveURL(new RegExp(`/mail/trash\\?mailbox=${INFO}$`));
    await expect(page.getByRole("heading", { name: "Izberite pogovor" })).toBeVisible();
  });
});

test.describe("hover bar follows the pointer (desktop)", () => {
  test.skip(({ isMobile }) => isMobile, "hover actions are a desktop pointer feature");

  test("after a hover action the bar shows exactly where :hover is, never on a row only focused", async ({ page }) => {
    // Trash of one mailbox: removing the last row moves focus to the row above, away from the pointer.
    await page.goto(`/mail/trash?mailbox=${INFO}`);
    const [first, last] = await ids(page);
    await row(page, last!).hover();
    await row(page, last!).getByRole("button", { name: /^Obnovi: / }).click();
    await expect(row(page, last!)).toHaveCount(0);
    const above = row(page, first!);
    await expect(above.getByRole("checkbox")).toBeFocused();
    expect(await hovered(above)).toBe(false);
    expect(await barShown(above)).toBe(false);
  });

  test("a row that slides under a still pointer shows the bar only as the browser's :hover says", async ({ page }) => {
    await page.goto("/mail/inbox");
    const [a, b] = await ids(page);
    await row(page, a!).hover();
    await row(page, a!).getByRole("button", { name: /^Arhiviraj: / }).click();
    await expect(row(page, a!)).toHaveCount(0);
    const next = row(page, b!);
    // CSS :hover is the browser's own state (updated after the reflow), not a JS flag that could go stale.
    await expect.poll(async () => (await hovered(next)) === (await barShown(next))).toBe(true);
    await page.mouse.move(5, 5);
    await expect.poll(() => barShown(next)).toBe(false);
  });

  test("keyboard: Enter on a hover action of the open row focuses the next row and shows its bar (focus-visible)", async ({ page }) => {
    await page.goto("/mail/inbox");
    const [a, b] = await ids(page);
    await row(page, a!).getByRole("link").click();
    await expect(reader(page).getByRole("heading", { level: 2 })).toBeFocused();
    await page.mouse.move(5, 5);
    await row(page, a!).getByRole("checkbox").focus();
    await page.keyboard.press("Tab"); // the row's link (keyboard focus shows the row's bar)
    await page.keyboard.press("Tab"); // the row's first quick action
    await expect(row(page, a!).locator("button[data-action='archive']")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`thread=${b}$`));
    await expect(row(page, b!).getByRole("checkbox")).toBeFocused();
    await expect.poll(() => barShown(row(page, b!))).toBe(true);
  });
});

test.describe("single pane", () => {
  test("phones: an action from the open thread goes back to the list, focus on the row that took its place", async ({ page, isMobile }) => {
    test.skip(!isMobile, "phone layout");
    await page.goto("/mail/inbox");
    const [a, b] = await ids(page);
    await row(page, a!).getByRole("link").click();
    await expect(list(page)).toBeHidden();
    await reader(page).getByRole("button", { name: "Arhiviraj" }).click();
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    await expect(list(page)).toBeVisible();
    await expect(row(page, a!)).toHaveCount(0);
    await expect(row(page, b!).getByRole("checkbox")).toBeFocused();
  });

  test("tablet width (1024 px) behaves like a phone: back to the list", async ({ page, isMobile }) => {
    test.skip(isMobile, "desktop project at a tablet width");
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.goto("/mail/inbox");
    const [a, b] = await ids(page);
    await row(page, a!).getByRole("link").click();
    await reader(page).getByRole("button", { name: "Arhiviraj" }).click();
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    await expect(row(page, b!).getByRole("checkbox")).toBeFocused();
  });
});
