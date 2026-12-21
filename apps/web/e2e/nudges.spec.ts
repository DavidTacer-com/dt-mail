import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-064 (ADR-082): reply reminders. A conversation the user wrote last and nobody answered comes back to the top of
 * the Inbox with "Poslano pred 3 dnevi. Odgovora še ni.", Opomni (reply all to the user's message) and Opusti; archiving
 * closes it; Settings set the days or turn it off. The api decides which conversations; the mock serves `threads.nudged`.
 */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [
    async ({ page, mockOptions }, use) => {
      const api = await mockApi(page, mockOptions);
      api.threads.nudged.set(LUNCH, { id: NUDGE, days: 3 });
      await use(api);
    },
    { auto: true },
  ],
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

/** "Kosilo naslednji teden?" (fixture thread 8, Inbox, three messages). */
const LUNCH = "00000000-0000-4000-8000-000000001008";
const NUDGE = "50000000-0000-4000-8000-000000000001";
const rows = (page: Page) => page.locator("li[data-thread-id]");
const lunch = (page: Page) => page.locator(`li[data-thread-id="${LUNCH}"]`);
/** The reminders sit behind the bar, collapsed by default (TASK-074): open it. */
const expand = async (page: Page) => {
  const bar = page.getByTestId("nudges-toggle");
  if ((await bar.getAttribute("aria-expanded")) !== "true") await bar.click();
  await expect(bar).toHaveAttribute("aria-expanded", "true");
};
const composer = (page: Page) => page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();

test("the reminded conversation is behind the bar, once, with the reminder and its two buttons", async ({ page }) => {
  await page.goto("/mail/inbox");
  await expect(rows(page).first()).toBeVisible();
  await expect(page.getByTestId("nudges-toggle")).toHaveText("Čaka na odgovor (1)");
  await expect(lunch(page)).toHaveCount(0);
  await expand(page);
  await expect(rows(page).first()).toHaveAttribute("data-thread-id", LUNCH);
  await expect(lunch(page)).toHaveCount(1);
  await expect(lunch(page)).toHaveAttribute("data-nudged", "true");
  await expect(lunch(page)).toContainText("Poslano pred 3 dnevi. Odgovora še ni.");
  await expect(lunch(page).getByRole("button", { name: "Opomni: Kosilo naslednji teden?" })).toBeVisible();
  await expect(lunch(page).getByRole("button", { name: "Opusti: Kosilo naslednji teden?" })).toBeVisible();
  // Only one row carries a reminder.
  await expect(page.locator("[data-nudge]")).toHaveCount(1);
});

test("Opomni opens a reply all to the reminded message", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await expand(page);
  await lunch(page).getByRole("button", { name: /^Opomni/ }).click();
  const c = composer(page);
  await expect(c.getByRole("textbox", { name: "Zadeva" })).toHaveValue("Re: Kosilo naslednji teden?");
  await expect(c.getByRole("list", { name: "Za" })).toContainText("Marko Jereb");
  await page.keyboard.type("Ste že utegnili pogledati?");
  const messageId = api.threads.nudges({}).find((n) => n.thread.id === LUNCH)!.messageId;
  await expect.poll(() => api.draftWrites.at(-1)?.body?.replyToMessageId).toBe(messageId);
});

test("Opusti closes the reminder for good: the PUT carries the CSRF token, the row goes back to its place", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await expand(page);
  await lunch(page).getByRole("button", { name: /^Opusti/ }).click();
  await expect(page.locator("[data-nudge]")).toHaveCount(0);
  await expect(page.getByText("Opomnik opuščen")).toBeVisible();
  expect(api.nudges.puts).toEqual([{ path: `/api/v1/nudges/${NUDGE}/dismissal`, body: null, csrf: "fixture-csrf-token" }]);
  await expect(rows(page).first()).not.toHaveAttribute("data-thread-id", LUNCH);
  await page.reload();
  await expect(rows(page).first()).toBeVisible();
  await expect(page.locator("[data-nudge]")).toHaveCount(0);
});

test("not in Unread, Sent or search results", async ({ page }) => {
  for (const path of ["/mail/unread", "/mail/sent", "/mail/inbox?q=Kosilo"]) {
    await page.goto(path);
    await expect(rows(page).first()).toBeVisible();
    await expect(page.locator("[data-nudge]")).toHaveCount(0);
  }
});

test("Settings: the days can be changed; off removes the reminder", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await expect(page.getByTestId("nudges-toggle")).toBeVisible();
  if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
  await page.getByRole("button", { name: "Nastavitve" }).click();
  const dialog = page.getByRole("dialog", { name: "Nastavitve" });
  const select = dialog.getByRole("combobox", { name: "Opomni me po" });
  await expect(select).toHaveValue("3");
  await select.selectOption({ label: "5 dneh" });
  await expect.poll(() => api.nudges.days).toBe(5);
  await select.selectOption({ label: "Izklopljeno" });
  await expect.poll(() => api.nudges.days).toBe(0);
  expect(api.nudges.puts.map((p) => [p.body, p.csrf])).toEqual([
    [{ days: 5 }, "fixture-csrf-token"],
    [{ days: 0 }, "fixture-csrf-token"],
  ]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.goto("/mail/inbox");
  await expect(rows(page).first()).toBeVisible();
  await expect(page.getByTestId("nudges-toggle")).toHaveCount(0);
});

test.describe("desktop", () => {
  test.skip(({ isMobile }) => isMobile, "the hover bar is for a mouse");

  test("archiving the reminded conversation closes the reminder too", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    await expand(page);
    await lunch(page).hover();
    await lunch(page).locator("button[data-action=archive]").click();
    await expect(lunch(page)).toHaveCount(0);
    await expect.poll(() => api.threads.nudged.size).toBe(0);
    await page.reload();
    await expect(rows(page).first()).toBeVisible();
    await expect(page.locator("[data-nudge]")).toHaveCount(0);
  });
});
