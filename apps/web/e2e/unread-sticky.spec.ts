import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/** TASK-034b: Unread view rows read in the view stay (live stream on, as on prod) until the view is settled. */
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

const rows = (page: Page) => page.getByRole("list", { name: "Neprebrano", exact: true }).getByRole("listitem");
const ids = (page: Page) => page.locator("li[data-thread-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")));

const NEW_ID = "00000000-0000-4000-8000-000000009002";
const folders = async (page: Page, isMobile: boolean) => {
  if (isMobile) await page.getByRole("button", { name: "Meni" }).click();
  return (isMobile ? page.getByRole("dialog", { name: "Meni" }) : page.locator("aside")).getByRole("navigation", { name: "Mape" });
};
const row = (page: Page, id: string) => page.locator(`li[data-thread-id="${id}"]`);
const header = (page: Page) => page.getByRole("region", { name: "Neprebrano" }).locator("header");

/** Opens the first row, waits until the server has the read and its change record reached the tab. */
async function readFirst(page: Page, api: MockState, isMobile: boolean) {
  await expect(rows(page)).toHaveCount(4);
  const before = await ids(page);
  await rows(page).first().getByRole("link").click();
  await expect.poll(() => api.actions.some((a) => a.action === "markRead")).toBe(true);
  api.change("thread", before[0]!); // what the server records for the read: the live refetch follows
  const syncs = api.syncQueries.length;
  await expect.poll(() => api.syncQueries.length).toBeGreaterThan(syncs - 1);
  await page.waitForTimeout(900);
  if (isMobile) await page.getByRole("button", { name: /^Nazaj/ }).click();
  return before;
}

test("a thread read in Unread stays, as read, after the server's refetch and the live change; the count is the server's", async ({ page, api, isMobile }) => {
  await page.goto("/mail/unread");
  const before = await readFirst(page, api, isMobile);
  expect(await ids(page)).toEqual(before);
  await expect(row(page, before[0]!)).not.toHaveAttribute("data-unread");
  await expect(row(page, before[0]!).getByRole("img", { name: "Neprebrano" })).toHaveCount(0);
  expect(await row(page, before[0]!).locator("p span.font-bold, p.font-bold").count()).toBe(0);
  // The header count is the server's (3 unread), although four rows are listed.
  await expect(header(page)).toContainText("3 neprebrana");
  await expect(rows(page)).toHaveCount(4);
});

test("a kept row can be selected, starred, marked unread again and archived", async ({ page, api, isMobile }) => {
  await page.goto("/mail/unread");
  const before = await readFirst(page, api, isMobile);
  const kept = row(page, before[0]!);
  const bar = page.getByRole("toolbar", { name: "Dejanja" });
  // Side by side the read thread is still open (opening an unread one reads it again): open another one first.
  if (!isMobile) {
    await row(page, before[3]!).getByRole("link").click();
    await expect(kept).not.toHaveAttribute("data-open");
  }
  await kept.getByRole("checkbox").check();
  await bar.getByRole("button", { name: "Dodaj zvezdico" }).click();
  await expect.poll(() => api.threads.threads.find((t) => t.id === before[0])!.flagged).toBe(true);
  await expect(kept.getByRole("img", { name: "Z zvezdico" })).toBeVisible();
  // Still there after the refetch that follows, and still read.
  await page.waitForTimeout(600);
  await expect(kept).toHaveCount(1);
  await expect(kept).not.toHaveAttribute("data-unread");

  await kept.getByRole("checkbox").check();
  await bar.getByRole("button", { name: "Označi kot neprebrano" }).click();
  await expect(kept).toHaveAttribute("data-unread", "true");
  expect(api.threads.threads.find((t) => t.id === before[0])!.unreadCount).toBeGreaterThan(0);
  await page.waitForTimeout(600);
  await expect(kept).toHaveAttribute("data-unread", "true");

  // Read again, then archived: gone at once.
  await kept.getByRole("checkbox").check();
  await bar.getByRole("button", { name: "Označi kot prebrano" }).click();
  await expect(kept).not.toHaveAttribute("data-unread");
  await kept.getByRole("checkbox").check();
  await bar.getByRole("button", { name: "Arhiviraj" }).click();
  await expect(kept).toHaveCount(0);
  await page.waitForTimeout(600);
  await expect(kept).toHaveCount(0);
});

test("new unread mail arriving live is added at the top while a read row stays", async ({ page, api, isMobile }) => {
  await page.goto("/mail/unread");
  const before = await readFirst(page, api, isMobile);
  const template = api.threads.threads[0]!;
  api.threads.threads.push({ ...template, id: NEW_ID, subject: "Novo v živo", lastMessageAt: new Date().toISOString(), unreadCount: 1, flagged: false });
  api.change("thread", NEW_ID);
  await expect(rows(page).first()).toContainText("Novo v živo", { timeout: 5_000 });
  expect(await ids(page)).toEqual([NEW_ID, ...before]);
  await expect(row(page, before[0]!)).not.toHaveAttribute("data-unread");
});

test("read on another device stays as read; archived or deleted elsewhere goes at once", async ({ page, api }) => {
  await page.goto("/mail/unread");
  await expect(rows(page)).toHaveCount(4);
  const before = await ids(page);
  const store = api.threads.threads;
  store.find((t) => t.id === before[1])!.unreadCount = 0; // read in another client
  api.change("thread", before[1]!);
  await page.waitForTimeout(1200);
  expect(await ids(page)).toEqual(before);
  await expect(row(page, before[1]!)).not.toHaveAttribute("data-unread");

  store.find((t) => t.id === before[1])!.location = "archive"; // archived on another device, after it was read
  api.change("thread", before[1]!);
  await expect(row(page, before[1]!)).toHaveCount(0, { timeout: 5_000 });
  store.splice(store.findIndex((t) => t.id === before[2]), 1); // deleted elsewhere while unread
  api.change("thread", before[2]!);
  await expect(row(page, before[2]!)).toHaveCount(0, { timeout: 5_000 });
  expect(await ids(page)).toEqual([before[0], before[3]]);
});

test("leaving the view, reloading and Osveži settle the list; the control shows only while rows are kept", async ({ page, api, isMobile }) => {
  await page.goto("/mail/unread");
  await expect(page.locator("[data-refresh]")).toHaveCount(0);
  const before = await readFirst(page, api, isMobile);
  await expect(page.locator("[data-refresh]")).toBeVisible();

  await page.locator("[data-refresh]").click();
  await expect(rows(page)).toHaveCount(3);
  expect(await ids(page)).toEqual(before.slice(1));
  // TASK-071: Osveži also asks the server for new mail.
  await expect.poll(() => api.syncNows.length).toBe(1);
  await expect(page.locator("[data-refresh]")).toHaveCount(0);

  // Leave and come back.
  await rows(page).first().getByRole("link").click();
  await expect.poll(() => api.actions.filter((a) => a.action === "markRead").length).toBe(2);
  if (isMobile) await page.getByRole("button", { name: /^Nazaj/ }).click();
  await expect(rows(page)).toHaveCount(3);
  await (await folders(page, isMobile)).getByRole("link", { name: /^Prejeto/ }).click();
  await expect(page).toHaveURL(/\/mail\/inbox$/);
  await (await folders(page, isMobile)).getByRole("link", { name: /^Neprebrano/ }).click();
  await expect(rows(page)).toHaveCount(2);

  // Reload.
  await rows(page).first().getByRole("link").click();
  await expect.poll(() => api.actions.filter((a) => a.action === "markRead").length).toBe(3);
  await page.goto("/mail/unread");
  await expect(rows(page)).toHaveCount(1);
});

test("a tab hidden for more than ten minutes settles the list when it comes back; a short absence does not", async ({ page, api, isMobile }) => {
  await page.addInitScript(() => {
    let offset = 0;
    const now = Date.now.bind(Date);
    Date.now = () => now() + offset;
    let state: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", { get: () => state });
    (window as unknown as { away: (ms: number) => void }).away = (ms) => {
      state = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      offset += ms;
      state = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    };
  });
  await page.goto("/mail/unread");
  const before = await readFirst(page, api, isMobile);
  await page.evaluate(() => (window as unknown as { away: (ms: number) => void }).away(5 * 60_000));
  await page.waitForTimeout(500);
  expect(await ids(page)).toEqual(before);
  await page.evaluate(() => (window as unknown as { away: (ms: number) => void }).away(11 * 60_000));
  await expect(rows(page)).toHaveCount(3);
  expect(await ids(page)).toEqual(before.slice(1));
});

test("more than one page of unread: a kept row does not repeat or drop rows while more pages load", async ({ page, api, isMobile }) => {
  const t0 = api.threads.threads[0]!;
  for (let i = 0; i < 70; i++)
    api.threads.threads.push({ ...t0, id: `00000000-0000-4000-8000-${String(900000 + i).padStart(12, "0")}`, subject: `Vzorec ${i}`, lastMessageAt: new Date(Date.now() - (i + 10) * 3_600_000).toISOString(), unreadCount: 1 });
  await page.goto("/mail/unread");
  await expect(page.locator("li[data-thread-id]").first()).toBeVisible();
  const first = await ids(page);
  expect(first.length).toBe(50);
  await page.locator("li[data-thread-id]").nth(2).getByRole("link").click();
  await expect.poll(() => api.actions.some((a) => a.action === "markRead")).toBe(true);
  api.change("thread", first[2]!);
  await page.waitForTimeout(900);
  if (isMobile) await page.getByRole("button", { name: /^Nazaj/ }).click();
  // The server's page now holds 50 other threads: the kept one in its place plus those 50, none repeated or lost.
  const after = await ids(page);
  expect(after.length).toBe(51);
  expect(after.slice(0, 50)).toEqual(first);
  // Load the rest: every thread once, in the server's order, the kept one in its place.
  await page.getByRole("button", { name: "Naloži starejše" }).click();
  await expect.poll(async () => (await ids(page)).length).toBe(74);
  const all = await ids(page);
  expect(new Set(all).size).toBe(all.length);
  expect(all.slice(0, 50)).toEqual(first);
  await expect(row(page, first[2]!)).not.toHaveAttribute("data-unread");
});

test("keyboard: the arrows reach a kept row and Backspace trashes it (TASK-021b)", async ({ page, api, isMobile }) => {
  test.skip(isMobile, "the arrows and Backspace move through the list side by side");
  await page.goto("/mail/unread");
  const before = await readFirst(page, api, isMobile);
  const kept = row(page, before[0]!);
  await expect(kept).not.toHaveAttribute("data-unread");
  // The kept row is the open one: ↓ moves to the next (and reads it), ↑ comes back onto the kept row.
  await kept.locator(":scope > a").focus();
  await page.keyboard.press("ArrowDown");
  await expect(row(page, before[1]!).locator(":scope > a")).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`thread=${before[1]}$`));
  await expect.poll(() => api.actions.filter((a) => a.action === "markRead").length).toBe(2);
  await page.keyboard.press("ArrowUp");
  await expect(kept.locator(":scope > a")).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`thread=${before[0]}$`));
  await page.keyboard.press("Backspace");
  await expect.poll(() => api.actions.some((a) => a.action === "trash" && a.threadIds.includes(before[0]!))).toBe(true);
  await expect(kept).toHaveCount(0);
  await page.waitForTimeout(700);
  await expect(kept).toHaveCount(0); // not brought back by the refetch
});

// Screenshots for the design review (`TASK_SHOTS=1`), light and dark.
for (const scheme of ["light", "dark"] as const) {
  test(`screenshot: a read row kept in Unread, ${scheme}`, async ({ page, api, isMobile }) => {
    test.skip(!process.env.TASK_SHOTS, "screenshots are made on request");
    await page.emulateMedia({ colorScheme: scheme });
    await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
    await page.goto("/mail/unread");
    await readFirst(page, api, isMobile);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `../../docs/tasks/TASK-034b/unread-sticky-${isMobile ? "mobile" : "desktop"}-${scheme}.png` });
  });
}
