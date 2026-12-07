import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/**
 * TASK-049b: the open thread's toolbar never wraps a label; icon and label sit together; only the star icon is yellow
 * when starred (the label stays neutral); labels drop to icons by the toolbar's own width, lower priority first.
 */
const test = base.extend<{ api: MockState }>({ api: [async ({ page }, use) => use(await mockApi(page, { aiOn: true })), { auto: true }] });

async function open(page: Page, api: MockState, flagged: boolean) {
  await page.goto("/mail/inbox");
  await page.locator("li[data-thread-id]").first().waitFor();
  const t = api.threads.threads.find((x) => x.flagged === flagged)!;
  await page.goto(`/mail/inbox?thread=${t.id}`);
  await page.locator("[data-thread-toolbar] [data-toolbar-action]").first().waitFor();
}

const buttons = (page: Page) => page.locator("[data-thread-toolbar] button");
const oneLine = async (page: Page) => {
  for (const b of await buttons(page).all()) {
    if (!(await b.isVisible())) continue;
    const box = (await b.boundingBox())!;
    expect(box.height, await b.innerText()).toBeLessThanOrEqual(44);
    // The label (when shown) is one line and sits right next to its icon.
    const label = b.locator("span:not([data-toolbar-icon])").first();
    if (!(await label.count()) || (await label.boundingBox())!.width <= 1) continue;
    const l = (await label.boundingBox())!;
    expect(l.height).toBeLessThanOrEqual(24);
    const icon = (await b.locator("svg").first().boundingBox())!;
    expect(l.x - (icon.x + icon.width)).toBeLessThanOrEqual(10);
  }
};

test("medium pane: no label wraps; starred = yellow icon, neutral label", async ({ page, api, isMobile }) => {
  test.skip(isMobile, "desktop widths");
  // A pane just wide enough for every label (the Owner's screenshot: "Označi kot neprebrano" and "Odstrani zvezdico" wrapped).
  await page.setViewportSize({ width: 1560, height: 800 });
  await open(page, api, true);
  await expect(page.getByText("Odstrani zvezdico", { exact: true })).toBeVisible();
  await oneLine(page);
  const unstar = page.locator("button[data-toolbar-action=unstar]");
  await expect(unstar).toBeVisible();
  const colour = (l: ReturnType<Page["locator"]>) => l.evaluate((el) => getComputedStyle(el).color);
  const label = unstar.locator("span:not([data-toolbar-icon])").first();
  const archive = page.locator("button[data-toolbar-action=archive]").locator("span:not([data-toolbar-icon])").first();
  expect(await colour(label)).toBe(await colour(archive));
  const icon = unstar.locator("svg").first();
  expect(await icon.evaluate((el) => getComputedStyle(el).fill)).not.toBe("none");
  expect(await colour(icon)).not.toBe(await colour(label));
});

test("labels drop by the toolbar's width, low priority first; the close X stays at the right", async ({ page, api, isMobile }) => {
  test.skip(isMobile, "desktop widths");
  await page.setViewportSize({ width: 1700, height: 800 });
  await open(page, api, true);
  const visible = async (a: string) => (await page.locator(`button[data-toolbar-action=${a}] span:not([data-toolbar-icon])`).first().boundingBox())!.width > 1;
  expect(await visible("markUnread")).toBe(true);
  await oneLine(page);
  // Same window, a narrower pane: the assistant panel open takes the width.
  await page.getByRole("button", { name: "AI pomočnik" }).filter({ visible: true }).click();
  await expect.poll(() => visible("unstar")).toBe(false);
  expect(await visible("markUnread")).toBe(false);
  expect(await visible("archive")).toBe(true);
  await oneLine(page);
  const bar = (await page.locator("[data-thread-toolbar]").boundingBox())!;
  const x = (await page.locator("[data-close-thread]").boundingBox())!;
  expect(bar.x + bar.width - (x.x + x.width)).toBeLessThan(30);
});
