import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-062: swipe a row left on a phone to reveal Archive and Delete. Real touch events through CDP (Chromium).
 */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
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

test.skip(({ isMobile, browserName }) => !isMobile || browserName !== "chromium", "touch swipes (CDP)");

const rows = (page: Page) => page.locator("li[data-thread-id]");

/** One finger from (x0,y0) to (x1,y1) in steps, released at the end (or held with `release: false`). */
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, steps = 8) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchEnd" | "touchMove", p?: { x: number; y: number }) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: p ? [p] : [] });
  await send("touchStart", from);
  for (let i = 1; i <= steps; i++) await send("touchMove", { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
  // Hold still before lifting: a flick would start a fling, and the next tap would only stop it (no click).
  await page.waitForTimeout(150);
  await send("touchEnd");
  await cdp.detach();
}
async function swipeLeft(page: Page, row: ReturnType<typeof rows>, dist = 200) {
  const b = (await row.boundingBox())!;
  const y = b.y + b.height / 2;
  const x = b.x + b.width - 60;
  await drag(page, { x, y }, { x: x - dist, y });
}

test("a left swipe opens Archive and Delete; Archive runs the action with the undo toast", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  const row = rows(page).first();
  await row.waitFor();
  const id = (await row.getAttribute("data-thread-id"))!;
  await expect(row.locator("[data-swipe-action]")).toHaveCount(0);
  await swipeLeft(page, row);
  await expect(row).toHaveAttribute("data-swipe", "open");
  await expect(row.getByRole("button", { name: /^Arhiviraj:/ })).toBeVisible();
  await expect(row.getByRole("button", { name: /^Izbriši:/ })).toBeVisible();
  await expect(page).not.toHaveURL(/thread=/);
  await row.getByRole("button", { name: /^Arhiviraj:/ }).tap();
  await expect.poll(() => api.actions.at(-1)).toMatchObject({ action: "archive", threadIds: [id] });
  await expect(page.getByRole("status").getByRole("button", { name: "Razveljavi" })).toBeVisible();
});

test("Delete moves to Trash with undo", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  const row = rows(page).first();
  await row.waitFor();
  await swipeLeft(page, row);
  await row.getByRole("button", { name: /^Izbriši:/ }).tap();
  await expect.poll(() => api.actions.at(-1)).toMatchObject({ action: "trash" });
  await expect(page.getByRole("status").getByRole("button", { name: "Razveljavi" })).toBeVisible();
});

test("a short swipe snaps back; a swipe right does nothing", async ({ page }) => {
  await page.goto("/mail/inbox");
  const row = rows(page).first();
  await row.waitFor();
  await swipeLeft(page, row, 40);
  await expect(row).not.toHaveAttribute("data-swipe", /.+/);
  const b = (await row.boundingBox())!;
  await drag(page, { x: b.x + 100, y: b.y + b.height / 2 }, { x: b.x + 300, y: b.y + b.height / 2 });
  await expect(row).not.toHaveAttribute("data-swipe", /.+/);
});

test("only one row is open; a tap elsewhere or a swipe back closes it; the tap on an open row does not open the thread", async ({ page }) => {
  await page.goto("/mail/inbox");
  const a = rows(page).nth(0);
  const b = rows(page).nth(1);
  await b.waitFor();
  await swipeLeft(page, a);
  await expect(a).toHaveAttribute("data-swipe", "open");
  await swipeLeft(page, b);
  await expect(b).toHaveAttribute("data-swipe", "open");
  await expect(a).not.toHaveAttribute("data-swipe", /.+/);
  // a tap on the open row's text closes it and opens nothing
  await b.getByRole("link").tap({ position: { x: 220, y: 20 } });
  await expect(b).not.toHaveAttribute("data-swipe", /.+/);
  await page.waitForTimeout(400);
  await expect(page).not.toHaveURL(/thread=/);
  // swipe back
  await swipeLeft(page, a);
  await expect(a).toHaveAttribute("data-swipe", "open");
  const box = (await a.boundingBox())!;
  await drag(page, { x: box.x + 60, y: box.y + box.height / 2 }, { x: box.x + 260, y: box.y + box.height / 2 });
  await expect(a).not.toHaveAttribute("data-swipe", /.+/);
});

test("a vertical drag scrolls and does not swipe", async ({ page }) => {
  await page.goto("/mail/inbox");
  const row = rows(page).first();
  await row.waitFor();
  const b = (await row.boundingBox())!;
  await drag(page, { x: b.x + b.width - 80, y: b.y + b.height / 2 }, { x: b.x + b.width - 100, y: b.y + b.height / 2 + 120 });
  await expect(row).not.toHaveAttribute("data-swipe", /.+/);
});

test("Drafts offers only the discard; Archive only Delete", async ({ page }) => {
  await page.goto("/mail/drafts");
  let row = rows(page).first();
  await row.waitFor();
  await swipeLeft(page, row);
  await expect(row.locator("[data-swipe-action]")).toHaveCount(1);
  await expect(row.getByRole("button", { name: /^Zavrzi osnutek:/ })).toBeVisible();
  await page.goto("/mail/archive");
  row = rows(page).first();
  await row.waitFor();
  await swipeLeft(page, row);
  await expect(row.locator("[data-swipe-action]")).toHaveCount(1);
  await expect(row.getByRole("button", { name: /^Izbriši:/ })).toBeVisible();
});
