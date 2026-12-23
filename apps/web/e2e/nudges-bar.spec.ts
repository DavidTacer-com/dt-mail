import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-074 (ADR-088): ten reply reminders (an outreach day) must not bury new mail. They sit behind one collapsed bar
 * "Čaka na odgovor (N)"; the newest incoming mail is the first row and visible without scrolling, on desktop and the phone.
 * Expanded, the rows and "Opusti vse" show; the choice is remembered on this device.
 */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [
    async ({ page, mockOptions }, use) => {
      const api = await mockApi(page, mockOptions);
      // Ten fixture threads older than the newest (1000) all wait for an answer (1009 is the fixture's draft, no reminder).
      for (const i of [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1010, 1011]) api.threads.nudged.set(id(i), { id: `50000000-0000-4000-8000-${String(i).padStart(12, "0")}`, days: 3 });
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

function id(n: number) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}
const NEWEST = id(1000);
const rows = (page: Page) => page.locator("li[data-thread-id]");
const toggle = (page: Page) => page.getByTestId("nudges-toggle");

test("ten reminders are one collapsed bar and the newest mail is visible without scrolling", async ({ page }) => {
  await page.goto("/mail/inbox");
  await expect(toggle(page)).toHaveText("Čaka na odgovor (10)");
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
  // Closed: the chevron points right (rotated), like the collapsed »Moje mape«.
  await expect(page.getByTestId("nudges-chevron")).toHaveClass(/-rotate-90/);
  await expect(page.locator("[data-nudge]")).toHaveCount(0);
  await expect(page.locator("[data-nudge-group]")).toHaveCount(0);
  await expect(rows(page).first()).toHaveAttribute("data-thread-id", NEWEST);
  await expect(rows(page).first()).toBeInViewport({ ratio: 1 });
  // No reminded conversation is among the rows.
  await expect(page.locator(`li[data-thread-id="${id(1005)}"]`)).toHaveCount(0);
});

test("expanding shows the ten reminders, remembered after a reload; Opusti vse closes them all", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");
  // Open: the chevron points down; the ten reminders are one marked group, closed by a divider before the normal list.
  await expect(page.getByTestId("nudges-chevron")).not.toHaveClass(/-rotate-90/);
  await expect(page.locator("[data-nudge]")).toHaveCount(10);
  await expect(page.locator("li[data-nudge-group]")).toHaveCount(10);
  await expect(page.locator("[data-nudges-end]")).toHaveCount(1);
  // The normal list starts after the divider, under its first date section (TASK-079).
  await expect(page.locator("[data-nudges-end] + li[data-date-group] + li[data-thread-id]:not([data-nudge-group])")).toHaveCount(1);
  await page.reload();
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("[data-nudge]")).toHaveCount(10);
  await page.getByRole("button", { name: "Opusti vse" }).click();
  await expect(page.getByText("Opomniki opuščeni")).toBeVisible();
  await expect(toggle(page)).toHaveCount(0);
  await expect.poll(() => api.threads.nudged.size).toBe(0);
  expect(api.nudges.puts).toHaveLength(10);
  expect(api.nudges.puts.every((p) => p.csrf === "fixture-csrf-token")).toBe(true);
  await expect(rows(page).first()).toHaveAttribute("data-thread-id", NEWEST);
});

test("a mouse click leaves no focus ring on the toggle; keyboard focus shows it", async ({ page }) => {
  await page.goto("/mail/inbox");
  await toggle(page).click();
  const outline = () => toggle(page).evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(await outline()).toBe("none");
  await page.keyboard.press("Tab");
  await toggle(page).focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(toggle(page)).toBeFocused();
  expect(await outline()).not.toBe("none");
});
