import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/**
 * TASK-082: a star on one message of an expanded conversation (Owner's user: several clients answer one conversation and
 * only the whole conversation could be starred). The star sits at the sub-row's right edge: filled while starred, an
 * outline on hover (always on touch screens); the "s" key stars the focused message. The conversation is starred while
 * any of its messages is.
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

const T = (i: number) => `00000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`;
/** Three messages, not starred. */
const THREE = T(2);
const row = (page: Page, id: string) => page.locator(`li[data-thread-id="${id}"]`);
const subs = (page: Page, id: string) => page.locator(`li[data-sub-row][data-parent-thread="${id}"]`);
const expand = (page: Page, id: string) => row(page, id).getByRole("button", { name: /^Razširi pogovor: / }).click();
const starOf = (sub: ReturnType<typeof subs>) => sub.locator("button[data-message-star]");

test("a star on one message stars it alone; the conversation follows; unstarring the last one takes it out of Z zvezdico", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  await expand(page, THREE);
  await expect(subs(page, THREE)).toHaveCount(3);
  const oldest = subs(page, THREE).last();
  const id = (await oldest.getAttribute("data-message-id"))!;

  // At rest the outline is hidden on a desktop (shown on hover) and visible on a touch screen.
  const star = starOf(oldest);
  if (isMobile) await expect(star).not.toHaveCSS("opacity", "0");
  else {
    await expect(star).toHaveCSS("opacity", "0");
    await oldest.hover();
    await expect(star).toHaveCSS("opacity", "1");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await star.hover();
    await expect(page.getByRole("tooltip")).toContainText("Dodaj zvezdico");
  }
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await star.click();

  await expect.poll(() => api.messageActions.map((a) => [a.messageIds, a.action])).toEqual([[[id], "star"]]);
  expect(api.messageActions[0]!.csrf).toBeTruthy();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  // Only that message; the URL did not change (the click is not the row's link).
  await expect(starOf(subs(page, THREE).first())).toHaveAttribute("aria-pressed", "false");
  expect(new URL(page.url()).searchParams.get("thread")).toBeNull();
  // The conversation row shows its star.
  await expect(row(page, THREE).locator("button[data-row-star]")).toHaveCount(1);
  expect(api.threads.detail(THREE)!.messages.map((m) => m.flagged)).toEqual([true, false, false]);

  // In Z zvezdico the conversation is listed, and its message keeps the star.
  await page.goto("/mail/starred");
  await expect(row(page, THREE)).toBeVisible();
  await expect(subs(page, THREE)).toHaveCount(3); // expanded state is kept for the session
  await starOf(subs(page, THREE).last()).click();
  await expect.poll(() => api.messageActions.at(-1)?.action).toBe("unstar");
  await expect(row(page, THREE)).toHaveCount(0);
});

test("the s key stars the focused message, not the conversation", async ({ page, api, isMobile }) => {
  test.skip(isMobile, "keyboard");
  await page.goto("/mail/inbox");
  await expand(page, THREE);
  const middle = subs(page, THREE).nth(1);
  const id = (await middle.getAttribute("data-message-id"))!;
  await middle.getByRole("link").focus();
  await page.keyboard.press("s");
  await expect.poll(() => api.messageActions.map((a) => [a.messageIds, a.action])).toEqual([[[id], "star"]]);
  expect(api.actions).toEqual([]);
  await expect(starOf(middle)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("s");
  await expect.poll(() => api.messageActions.at(-1)?.action).toBe("unstar");
  await expect(starOf(middle)).toHaveAttribute("aria-pressed", "false");
});

test("a conversation's star (on its latest message, as the api) shows on that sub-row; no star buttons in Trash", async ({ page, api }) => {
  api.threads.perform([THREE], "star");
  await page.goto("/mail/inbox");
  await expand(page, THREE);
  await expect(starOf(subs(page, THREE).first())).toHaveAttribute("aria-pressed", "true");
  await expect(starOf(subs(page, THREE).last())).toHaveAttribute("aria-pressed", "false");

  await page.goto("/mail/trash");
  const multi = page.locator("li[data-thread-id]").filter({ has: page.getByRole("button", { name: /^Razširi pogovor: / }) }).first();
  const tid = (await multi.getAttribute("data-thread-id"))!;
  await multi.getByRole("button", { name: /^Razširi pogovor: / }).click();
  await expect(subs(page, tid).first()).toBeVisible();
  await expect(subs(page, tid).locator("button[data-message-star]")).toHaveCount(0);
});
