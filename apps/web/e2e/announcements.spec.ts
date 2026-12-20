import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-052: the holiday greeting (20 Dec 2026 00:00 to 6 Jan 2027 23:59, Ljubljana). The browser's clock is fixed per
 * test, so the window is exercised whatever day the suite runs. Desktop and phone.
 */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{ dismissed: [] }, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && !/Failed to load resource|Blocked script execution in 'about:srcdoc'/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const INSIDE = "2026-12-24T12:00:00+01:00";
const greeting = (page: Page) => page.getByRole("dialog", { name: "Vesele praznike!" });

async function inbox(page: Page, at: string = INSIDE) {
  await page.clock.setFixedTime(new Date(at));
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
}

test("inside the window it shows once: centred dialog with the texts, closed with Hvala, never again after a reload", async ({ page, api }) => {
  await inbox(page);
  const d = greeting(page);
  await expect(d).toBeVisible();
  await expect(d).toHaveAttribute("aria-describedby", /.+/);
  await expect(d.getByRole("heading", { name: "Vesele praznike!" })).toBeVisible();
  await expect(d.getByText("Mirne božične praznike ter srečno, zdravo in uspešno leto 2027.")).toBeVisible();
  await expect(d.getByText("Želi vam David Tacer")).toBeVisible();
  await expect(d.locator("[data-announcement-art='holiday-tree']")).toBeVisible();
  // Centred in the viewport.
  const box = (await d.boundingBox())!;
  const view = page.viewportSize()!;
  expect(Math.abs(box.x + box.width / 2 - view.width / 2)).toBeLessThan(2);
  expect(Math.abs(box.y + box.height / 2 - view.height / 2)).toBeLessThan(2);
  // The primary button has the focus; closing stores the dismissal once, with the CSRF header.
  await expect(d.getByRole("button", { name: "Hvala" })).toBeFocused();
  await d.getByRole("button", { name: "Hvala" }).click();
  await expect(d).toHaveCount(0);
  await expect.poll(() => api.announcements.puts).toEqual([{ id: "holiday-2026", csrf: "fixture-csrf-token" }]);
  // Reload: the api now lists it as closed.
  await page.reload();
  await page.getByRole("heading", { level: 1 }).waitFor();
  await expect.poll(() => api.announcements.reads).toBeGreaterThan(1);
  await page.waitForTimeout(500);
  await expect(greeting(page)).toHaveCount(0);
});

test("English text when the language is English", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dt.locale", "en"));
  await inbox(page);
  const d = page.getByRole("dialog", { name: "Happy holidays!" });
  await expect(d.getByText("Peaceful Christmas holidays and a happy, healthy and successful 2027.")).toBeVisible();
  await expect(d.getByText("With best wishes, David Tacer")).toBeVisible();
  await expect(d.getByRole("button", { name: "Thanks" })).toBeVisible();
});

test("the X and Escape close it and store the dismissal like Hvala does", async ({ page, api }) => {
  await inbox(page);
  await greeting(page).getByRole("button", { name: "Zapri" }).click();
  await expect(greeting(page)).toHaveCount(0);
  await expect.poll(() => api.announcements.puts.length).toBe(1);

  // A fresh browser session (new tab storage) with nothing closed: Escape does the same.
  api.announcements.dismissed.clear();
  api.announcements.puts.length = 0;
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(greeting(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(greeting(page)).toHaveCount(0);
  await expect.poll(() => api.announcements.puts).toEqual([{ id: "holiday-2026", csrf: "fixture-csrf-token" }]);
});

test("focus stays inside while it is open and returns to the page when it closes", async ({ page }) => {
  await inbox(page);
  const d = greeting(page);
  await expect(d).toBeVisible();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("Tab");
    expect(await d.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Shift+Tab");
  expect(await d.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(d).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.closest("dialog"))).toBeNull();
});

test("never twice in one session: when storing the dismissal fails, a reload in the same tab does not bring it back", async ({ page, api }) => {
  await page.route("**/api/v1/announcements/*/dismissal", (route) => route.abort());
  await inbox(page);
  await greeting(page).getByRole("button", { name: "Hvala" }).click();
  await expect(greeting(page)).toHaveCount(0);
  expect(api.announcements.dismissed.size).toBe(0);
  await page.reload();
  await page.getByRole("heading", { level: 1 }).waitFor();
  await expect.poll(() => api.announcements.reads).toBeGreaterThan(1);
  await page.waitForTimeout(500);
  await expect(greeting(page)).toHaveCount(0);
});

test("not shown before the window opens or after it ends (Ljubljana edges)", async ({ page }) => {
  for (const at of ["2026-12-19T23:59:00+01:00", "2027-01-07T00:00:00+01:00", "2026-12-07T10:00:00+01:00", "2027-06-01T12:00:00+02:00"]) {
    await inbox(page, at);
    await page.waitForTimeout(400);
    await expect(greeting(page), at).toHaveCount(0);
  }
});

test("shown at the first and last minute of the window", async ({ page }) => {
  await inbox(page, "2026-12-20T00:00:00+01:00");
  await expect(greeting(page)).toBeVisible();
  await page.evaluate(() => sessionStorage.clear());
  await inbox(page, "2027-01-06T23:59:30+01:00");
  await expect(greeting(page)).toBeVisible();
});

test.describe("already closed", () => {
  test.use({ mockOptions: { dismissed: ["holiday-2026"] } });
  test("a user who closed it earlier (any device) never sees it", async ({ page, api }) => {
    await inbox(page);
    await expect.poll(() => api.announcements.reads).toBeGreaterThan(0);
    await page.waitForTimeout(400);
    await expect(greeting(page)).toHaveCount(0);
    expect(api.announcements.puts).toEqual([]);
  });
});

test.describe("api unreachable", () => {
  test.use({ mockOptions: { announcementsFail: true, dismissed: [] } });
  test("it never nags: no answer from the api means no dialog", async ({ page, api }) => {
    await inbox(page);
    await expect.poll(() => api.announcements.reads).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    await expect(greeting(page)).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
});

test.describe("slow answer", () => {
  test.use({ mockOptions: { announcementsDelayMs: 1500, dismissed: [] } });
  test("it waits while a composer holds typed text, and appears once the composer is closed", async ({ page }) => {
    await page.clock.setFixedTime(new Date(INSIDE));
    await page.goto("/mail/inbox");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
    const body = page.getByRole("textbox", { name: "Besedilo sporočila" });
    await body.click();
    await page.keyboard.type("Osnutek, ki ga ne smem izgubiti");
    // The answer (1.5 s) arrives while the composer is open: no dialog over it, the text is still there.
    await page.waitForTimeout(2500);
    await expect(greeting(page)).toHaveCount(0);
    await expect(body).toContainText("Osnutek, ki ga ne smem izgubiti");
    await page.getByRole("button", { name: "Shrani in zapri" }).click();
    await expect(greeting(page)).toBeVisible();
  });
});

test("not on the sign-in page, and it asks the api nothing there", async ({ page, api }) => {
  api.signedIn = false;
  await page.clock.setFixedTime(new Date(INSIDE));
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Prijava" })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(greeting(page)).toHaveCount(0);
  expect(api.announcements.reads).toBe(0);
});

test("the preview parameter does nothing in the shipped (production) build", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-06-01T12:00:00+02:00"));
  await page.goto("/mail/inbox?announce=holiday-2026");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.waitForTimeout(500);
  await expect(greeting(page)).toHaveCount(0);
});
