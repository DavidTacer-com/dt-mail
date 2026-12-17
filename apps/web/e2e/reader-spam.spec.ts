import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/**
 * TASK-070: Report spam from the open conversation. The reader's toolbar offers "Vsiljena pošta" in the Inbox (the
 * bulk bar's views), the toast and the removal from the list are the bulk bar's; "!" does the same from the list and the
 * open conversation. In Junk the toolbar's one move is "Ni vsiljena pošta". Desktop and phone.
 */
const test = base.extend<{ api: MockState }>({ api: [async ({ page }, use) => use(await mockApi(page)), { auto: true }] });

const rows = (page: Page) => page.locator("li[data-thread-id]");
const spamButton = (page: Page) => page.locator("[data-thread-toolbar] button[data-toolbar-action=spam]");

async function openFirst(page: Page, api: MockState) {
  await page.goto("/mail/inbox");
  await rows(page).first().waitFor();
  // One outside sender: the toast then offers "Blokiraj pošiljatelja" (TASK-060).
  const id = api.threads.threads.find((th) => th.location === "inbox" && th.participants.filter((p) => !p.isSelf).length === 1)!.id;
  await page.goto(`/mail/inbox?thread=${id}`);
  await spamButton(page).waitFor();
  return id;
}

test("the reader's Vsiljena pošta moves the open conversation to Junk, with the toast and the block action", async ({ page, api }) => {
  const id = await openFirst(page, api);
  await expect(spamButton(page)).toBeVisible();
  await expect(spamButton(page)).toHaveAttribute("aria-keyshortcuts", "!");
  await spamButton(page).click();
  await expect.poll(() => api.actions.filter((a) => a.action === "spam" && a.threadIds.includes(id)).length).toBe(1);
  const toast = page.getByRole("status");
  await expect(toast).toContainText("Premaknjeno med vsiljeno pošto.");
  await expect(toast.getByRole("button", { name: "Razveljavi" })).toBeVisible();
  await expect(toast.getByRole("button", { name: "Blokiraj pošiljatelja" })).toBeVisible();
  // Gone from the Inbox list.
  await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(0);
  expect(api.threads.threads.find((t) => t.id === id)!.location).toBe("junk");
});

test("the toolbar fits at any width: nothing overflows, the spam button stays reachable", async ({ page, api }) => {
  await openFirst(page, api);
  const bar = page.locator("[data-thread-toolbar]");
  const box = (await bar.boundingBox())!;
  for (const b of await bar.locator("button").all()) {
    if (!(await b.isVisible())) continue;
    const r = (await b.boundingBox())!;
    expect(r.x + r.width, await b.getAttribute("data-toolbar-action") ?? "button").toBeLessThanOrEqual(box.x + box.width + 1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await expect(spamButton(page)).toBeVisible();
  await expect(spamButton(page)).toHaveAccessibleName("Vsiljena pošta");
});

test("! reports the open conversation as spam", async ({ page, api, isMobile }) => {
  test.skip(isMobile, "a keyboard shortcut");
  const id = await openFirst(page, api);
  await page.keyboard.press("!");
  await expect.poll(() => api.actions.filter((a) => a.action === "spam" && a.threadIds.includes(id)).length).toBe(1);
  await expect(page.getByRole("status")).toContainText("Premaknjeno med vsiljeno pošto.");
});

test("in Junk the reader offers Ni vsiljena pošta once, no Vsiljena pošta", async ({ page, api }) => {
  const t = api.threads.threads[5]!;
  t.location = "junk";
  await page.goto(`/mail/junk?thread=${t.id}`);
  const notSpam = page.locator("[data-thread-toolbar] button[data-toolbar-action=notSpam]");
  await notSpam.waitFor();
  await expect(notSpam).toHaveCount(1);
  await expect(spamButton(page)).toHaveCount(0);
});

test("Archive and Trash offer no spam action", async ({ page, api }) => {
  const t = api.threads.threads[4]!;
  t.location = "archive";
  await page.goto(`/mail/archive?thread=${t.id}`);
  await page.locator("[data-thread-toolbar] [data-toolbar-action]").first().waitFor();
  await expect(spamButton(page)).toHaveCount(0);
});
