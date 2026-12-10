import { expect, test as base, type Page } from "@playwright/test";
import { fixtureDetail } from "../app/_lib/api/fixtures";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-058: opening a conversation marks read only the unread messages it showed then. A message that arrives while the
 * conversation stays open stays unread; nothing is marked while the page is hidden; the conversation the app opens by
 * itself after an action is marked only once the reader does something in it.
 */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{ live: true }, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && !/Blocked script execution in 'about:srcdoc'|status of 404/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const row = (page: Page, id: string) => page.locator(`li[data-thread-id="${id}"]`);
const reader = (page: Page) => page.getByRole("region", { name: "Pogovor" });
const stored = (api: MockState, id: string) => api.threads.threads.find((t) => t.id === id)!;
const unreadIds = (api: MockState, id: string) => fixtureDetail(stored(api, id)).messages.filter((m) => !m.seen).map((m) => m.id);
const reads = (api: MockState, id: string) => api.actions.filter((a) => a.action === "markRead" && a.threadIds.includes(id));
/** The first unread thread of the Inbox and the unread one below it (fixtures: the newest four are unread). */
async function unreadPair(page: Page, api: MockState) {
  await page.locator("li[data-thread-id]").first().waitFor();
  const ids = await page.locator("li[data-thread-id][data-unread]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")!));
  expect(ids.length).toBeGreaterThanOrEqual(2);
  expect(stored(api, ids[0]!).unreadCount).toBe(1);
  return [ids[0]!, ids[1]!] as const;
}

test("a message that arrives while the conversation is open stays unread", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  const [a] = await unreadPair(page, api);
  const shown = unreadIds(api, a);
  // GETs of the conversation answered: the read state reaches the open view with the refetch after the read.
  let fetched = 0;
  page.on("response", (r) => r.request().method() === "GET" && new URL(r.url()).pathname === `/api/v1/threads/${a}` && fetched++);
  await row(page, a).getByRole("link").click();
  await expect.poll(() => reads(api, a).length).toBe(1);
  expect(reads(api, a)[0]!.messageIds).toEqual(shown);
  expect(stored(api, a).unreadCount).toBe(0);
  // The reader keeps it open: the view has caught up with the read (all its messages read) before new mail comes.
  await expect.poll(() => fetched).toBeGreaterThanOrEqual(2);
  await page.waitForTimeout(300);

  // The sync brings a new message into the open conversation; the live stream refetches it.
  const count = stored(api, a).messageCount;
  api.threads.arrive(a);
  api.change("thread", a);
  await expect(reader(page).getByText(new RegExp(`^${count + 1} sporočil`))).toBeVisible();
  await expect(row(page, a)).toHaveAttribute("data-unread", "true");
  await page.waitForTimeout(1_000);
  expect(reads(api, a)).toHaveLength(1);
  expect(stored(api, a).unreadCount).toBe(1);
});

test("nothing is marked while the page is hidden; it is once the page is shown", async ({ page, api }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { dtHidden: boolean };
    w.dtHidden = false;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (w.dtHidden ? "hidden" : "visible") });
  });
  await page.goto("/mail/inbox");
  const [a] = await unreadPair(page, api);
  const shown = unreadIds(api, a);
  // The tab goes to the background just as the conversation opens (e.g. a notification tap that lands behind).
  await page.evaluate(() => {
    (window as unknown as { dtHidden: boolean }).dtHidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await row(page, a).getByRole("link").click();
  await expect(reader(page).getByRole("heading", { level: 2 })).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(reads(api, a)).toHaveLength(0);

  await page.evaluate(() => {
    (window as unknown as { dtHidden: boolean }).dtHidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => reads(api, a).length).toBe(1);
  expect(reads(api, a)[0]!.messageIds).toEqual(shown);
});

test.describe("side by side (1440 px)", () => {
  test.skip(({ isMobile }) => isMobile, "the next conversation opens by itself only next to the list");

  test("the conversation opened after an action stays unread until the reader does something in it", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const [a, b] = await unreadPair(page, api);
    const shownB = unreadIds(api, b);
    await row(page, a).getByRole("link").click();
    await expect.poll(() => reads(api, a).length).toBe(1);
    await reader(page).getByRole("button", { name: "Arhiviraj" }).click();

    await expect(page).toHaveURL(new RegExp(`thread=${b}$`));
    await expect(reader(page).getByRole("heading", { level: 2 })).toHaveText(stored(api, b).subject!);
    await page.waitForTimeout(1_000);
    expect(reads(api, b)).toHaveLength(0);
    await expect(row(page, b)).toHaveAttribute("data-unread", "true");

    // The reader clicks into the conversation: now it is read.
    await reader(page).getByRole("heading", { level: 2 }).click();
    await expect.poll(() => reads(api, b).length).toBe(1);
    expect(reads(api, b)[0]!.messageIds).toEqual(shownB);
  });

  test("archiving the conversation that opened by itself does not read it", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const [a, b] = await unreadPair(page, api);
    await row(page, a).getByRole("link").click();
    await expect.poll(() => reads(api, a).length).toBe(1);
    await reader(page).getByRole("button", { name: "Arhiviraj" }).click();
    await expect(page).toHaveURL(new RegExp(`thread=${b}$`));
    await expect(reader(page).getByRole("heading", { level: 2 })).toHaveText(stored(api, b).subject!);
    await reader(page).getByRole("button", { name: "Arhiviraj" }).click();
    await expect.poll(() => stored(api, b).location).toBe("archive");
    expect(reads(api, b)).toHaveLength(0);
    expect(stored(api, b).unreadCount).toBe(1);
  });

  test("a conversation the reader opens with the list's arrows is read at once", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const [a, b] = await unreadPair(page, api);
    await row(page, a).getByRole("link").click();
    await expect.poll(() => reads(api, a).length).toBe(1);
    await row(page, a).getByRole("link").focus();
    await page.keyboard.press("ArrowDown");
    await expect(page).toHaveURL(new RegExp(`thread=${b}$`));
    await expect.poll(() => reads(api, b).length).toBe(1);
  });
});
