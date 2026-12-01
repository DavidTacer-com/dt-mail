import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/**
 * TASK-018g (prod bug 2026-12-01): in Osnutki, Delete discards the drafts only, after a confirm (no undo exists). It never
 * moves the conversation: its received mail stays in Prejeto and the draft does not come back after a refetch. The hover
 * row, the bulk bar, Backspace/Delete and the reading pane's toolbar all do the same; Archive and Spam are not offered.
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
test.skip(({ isMobile }) => isMobile, "hover, the keys and the side-by-side toolbar are desktop features");

const rows = (page: Page, view: string) => page.getByRole("list", { name: view, exact: true }).getByRole("listitem");
const dialog = (page: Page) => page.getByRole("alertdialog");
/** The one fixture thread with a reply draft (in the Inbox). */
const draftThread = (api: MockState) => api.threads.threads.find((t) => t.draftCount > 0)!;
const moves = (api: MockState) => api.actions.filter((a) => ["trash", "archive", "spam", "moveToInbox", "untrash", "notSpam"].includes(a.action));

/** After the discard: gone from Osnutki also after a reload (a refetch), still in Prejeto, nothing moved. */
async function expectDiscarded(page: Page, api: MockState, id: string) {
  await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(0);
  await expect.poll(() => api.actions.filter((a) => a.action === "discardDrafts")).toEqual([expect.objectContaining({ threadIds: [id], view: "drafts", csrf: "fixture-csrf-token" })]);
  expect(moves(api)).toEqual([]);
  expect(api.threads.threads.find((t) => t.id === id)).toMatchObject({ location: "inbox", draftCount: 0 });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Osnutki" })).toBeVisible();
  await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(0);
  await page.goto("/mail/inbox");
  await expect(rows(page, "Prejeto").first()).toBeVisible();
  await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(1);
}

test("hover: the row offers Zavrzi osnutek (no Archive), asks first, and discards only the draft", async ({ page, api }) => {
  const th = draftThread(api);
  await page.goto("/mail/drafts");
  const row = page.locator(`li[data-thread-id="${th.id}"]`);
  await row.hover();
  expect(await row.locator("button[data-action]").evaluateAll((els) => els.map((e) => e.getAttribute("data-action")))).toEqual(["discardDrafts", th.unreadCount ? "markRead" : "markUnread", th.flagged ? "unstar" : "star"]);
  const button = row.getByRole("button", { name: /^Zavrzi osnutek: / });
  await button.hover();
  await expect(page.getByRole("tooltip")).toContainText("Zavrzi osnutek");

  // Cancel keeps it and sends nothing.
  await button.click();
  await expect(dialog(page)).toHaveAccessibleName("Zavržem osnutek?");
  await dialog(page).getByRole("button", { name: "Prekliči" }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(row).toHaveCount(1);
  expect(api.actions).toEqual([]);

  await row.hover();
  await button.click();
  await dialog(page).getByRole("button", { name: "Zavrzi osnutek" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Osnutek zavržen." })).toBeVisible();
  // No undo: nothing is kept to put back.
  await expect(page.getByRole("button", { name: "Razveljavi" })).toHaveCount(0);
  await expectDiscarded(page, api, th.id);
});

test("bulk bar: Zavrzi osnutek for the selection, no Archive or Spam", async ({ page, api }) => {
  const th = draftThread(api);
  await page.goto("/mail/drafts");
  await page.locator(`li[data-thread-id="${th.id}"]`).getByRole("checkbox").check();
  const bar = page.getByRole("toolbar", { name: "Dejanja" });
  await expect(bar.getByRole("button", { name: "Zavrzi osnutek" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Arhiviraj" })).toHaveCount(0);
  await expect(bar.getByRole("button", { name: "Vsiljena pošta" })).toHaveCount(0);
  await expect(bar.getByRole("button", { name: "Izbriši" })).toHaveCount(0);
  await bar.getByRole("button", { name: "Zavrzi osnutek" }).click();
  await dialog(page).getByRole("button", { name: "Zavrzi osnutek" }).click();
  await expectDiscarded(page, api, th.id);
});

test("Backspace on the open draft thread asks, then discards; the toolbar offers no Archive", async ({ page, api }) => {
  const th = draftThread(api);
  await page.goto("/mail/drafts");
  await rows(page, "Osnutki").first().waitFor();
  await page.keyboard.press("ArrowDown");
  await expect(page).toHaveURL(new RegExp(`thread=${th.id}$`));
  const pane = page.getByRole("region", { name: "Pogovor" });
  await expect(pane.getByRole("button", { name: "Zavrzi osnutek" })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Arhiviraj" })).toHaveCount(0);
  await expect(pane.getByRole("button", { name: "Izbriši" })).toHaveCount(0);

  await page.keyboard.press("Backspace");
  await expect(dialog(page)).toHaveAccessibleName("Zavržem osnutek?");
  // Escape cancels (Enter on the safe button is covered by delete-forever.spec.ts).
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  expect(api.actions.filter((a) => a.action !== "markRead")).toEqual([]);
  // Focus is back on the row the key was pressed on.
  await expect(page.locator(`li[data-thread-id="${th.id}"] > a`)).toBeFocused();

  // At once after the cancel (TASK-018g found a race here: the cancelled dialog's late `close` event shut the new one).
  await page.keyboard.press("Delete");
  await dialog(page).getByRole("button", { name: "Zavrzi osnutek" }).click();
  await expectDiscarded(page, api, th.id);
});
