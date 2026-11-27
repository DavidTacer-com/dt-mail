import { expect, test as base } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

const test = base.extend<{ errors: string[]; api: MockState }>({
  api: [async ({ page }, use) => use(await mockApi(page)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const rows = (page: import("@playwright/test").Page) => page.getByRole("list", { name: "Prejeto" }).getByRole("listitem");

test("lists threads newest first with unread ones marked", async ({ page }) => {
  await page.goto("/mail/inbox");
  await expect(rows(page).first()).toContainText("Mojca Kranjc");
  await expect(rows(page).first()).toContainText("Ponudba za prenovo pisarne");
  await expect(rows(page).first().getByRole("img", { name: "Neprebrano" })).toBeVisible();
  await expect(page.locator("li[data-unread]")).toHaveCount(4);
});

test("loads older threads when scrolled to the end", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await expect(rows(page)).toHaveCount(50);
  await rows(page).last().scrollIntoViewIfNeeded();
  await expect.poll(async () => rows(page).count()).toBeGreaterThan(50);
  expect(api.listQueries.at(-1)?.get("cursor")).toBe("o50");
});

test("archives a selection optimistically, and undo brings it back", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  const first = rows(page).nth(0);
  const second = rows(page).nth(1);
  const ids = [await first.getAttribute("data-thread-id"), await second.getAttribute("data-thread-id")];
  await first.getByRole("checkbox").check();
  await second.getByRole("checkbox").check();
  await expect(page.getByRole("toolbar", { name: "Dejanja" })).toContainText("2 izbrana");
  await page.getByRole("toolbar").getByRole("button", { name: "Arhiviraj" }).click();

  for (const id of ids) await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Arhivirano.");
  expect(api.actions[0]).toMatchObject({ action: "archive", csrf: "fixture-csrf-token" });
  expect(api.actions[0]!.threadIds).toHaveLength(2);

  await page.getByRole("status").getByRole("button", { name: "Razveljavi" }).click();
  for (const id of ids) await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(1);
  expect(api.actions[1]).toMatchObject({ action: "moveToInbox", threadIds: api.actions[0]!.threadIds });
});

test("mark as read is sent and reflected in the row", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  const first = rows(page).first();
  await first.getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Označi kot prebrano" }).click();
  await expect(first).not.toHaveAttribute("data-unread");
  expect(api.actions[0]!.action).toBe("markRead");
  expect(api.threads.threads.find((t) => t.id === api.actions[0]!.threadIds[0])!.unreadCount).toBe(0);
});

test("a failed action puts the threads back and says so", async ({ page, errors }) => {
  await page.unrouteAll();
  await mockApi(page, { actionsFail: true });
  await page.goto("/mail/inbox");
  const id = await rows(page).first().getAttribute("data-thread-id");
  await rows(page).first().getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Arhiviraj" }).click();
  await expect(page.getByRole("status")).toContainText("Dejanje ni uspelo.");
  await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(1);
  errors.length = 0; // the browser logs the 500
});

test("select all, then clear", async ({ page }) => {
  await page.goto("/mail/inbox");
  await rows(page).first().getByRole("checkbox").check();
  await page.getByRole("checkbox", { name: "Izberi vse" }).check();
  await expect(page.getByRole("toolbar")).toContainText("50 izbranih");
  await page.getByRole("button", { name: "Počisti izbor" }).click();
  await expect(page.getByRole("toolbar")).toHaveCount(0);
});

test("filters by mailbox from the sidebar", async ({ page, api, isMobile }) => {
  test.skip(isMobile, "sidebar is in the drawer on phones");
  await page.goto("/mail/inbox");
  await page.getByRole("region", { name: "Nabiralniki" }).getByRole("link", { name: "eva@zgled-studio.si" }).click();
  await expect(page).toHaveURL(/mailbox=00000000-0000-4000-8000-000000000102/);
  await expect.poll(() => api.listQueries.at(-1)?.get("mailboxId")).toBe("00000000-0000-4000-8000-000000000102");
  await page.getByRole("link", { name: "Vsi nabiralniki" }).click();
  await expect(page).toHaveURL(/\/mail\/inbox$/);
});

test("quick actions on a row (desktop)", async ({ page, api, isMobile }) => {
  test.skip(isMobile, "hover actions are desktop only");
  await page.goto("/mail/inbox");
  const first = rows(page).first();
  const subject = await first.locator("p").nth(1).innerText();
  const id = await first.getAttribute("data-thread-id");
  await first.hover();
  await first.getByRole("button", { name: `Arhiviraj: ${subject}`, exact: true }).click();
  await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(0);
  expect(api.actions[0]!.action).toBe("archive");
});

test("empty view", async ({ page }) => {
  await page.unrouteAll();
  await mockApi(page, { noThreads: true });
  await page.goto("/mail/trash");
  await expect(page.getByText("Tukaj ni pogovorov.")).toBeVisible();
});
