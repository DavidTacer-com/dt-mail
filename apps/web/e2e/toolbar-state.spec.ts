import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/**
 * TASK-049: the open thread's star button shows its state at every width, also as an icon only. Starred: aria-pressed,
 * the filled icon in the list's star colour, the label "Odstrani zvezdico"; not starred: outline, "Dodaj zvezdico".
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

const WIDTHS = { wide: { width: 1440, height: 800 }, narrow: { width: 1000, height: 800 }, tablet: { width: 768, height: 900 }, phone: { width: 412, height: 780 } };

/** The open thread's star button: not a row's hover-bar or row-star button. */
const starButton = (page: Page, name: "Dodaj zvezdico" | "Odstrani zvezdico") =>
  page.locator("button[data-toolbar-action]:not([data-action])").filter({ has: page.locator("svg") }).and(page.getByRole("button", { name, exact: true }));
const iconFill = (button: Locator) => button.locator("svg").first().evaluate((el) => getComputedStyle(el).fill);
// TASK-049b: only the icon is star-coloured; the label keeps the toolbar text colour (toolbar-polish.spec.ts).
const colour = (button: Locator) => button.locator("[data-toolbar-icon]").evaluate((el) => getComputedStyle(el).color);

async function open(page: Page, api: MockState, flagged: boolean) {
  await page.locator("li[data-thread-id]").first().waitFor();
  const t = api.threads.threads.find((x) => x.flagged === flagged)!;
  await page.goto(`/mail/inbox?thread=${t.id}`);
  return t;
}

for (const [name, size] of Object.entries(WIDTHS)) {
  test(`${name}: a starred thread's star is pressed and filled; toggling gives the outline and back`, async ({ page, api, isMobile }) => {
    test.skip(isMobile !== (name === "phone"), "phone width runs in the mobile project, the others on desktop");
    await page.setViewportSize(size);
    await page.goto("/mail/inbox");
    const t = await open(page, api, true);
    const unstar = starButton(page, "Odstrani zvezdico");
    await expect(unstar).toBeVisible();
    await expect(unstar).toHaveAttribute("aria-pressed", "true");
    const filled = await iconFill(unstar);
    expect(filled).not.toBe("none");
    // The same colour as the list's starred mark.
    const listStar = page.locator(`li[data-thread-id="${t.id}"]`).getByRole("img", { name: "Z zvezdico" });
    if (await listStar.count()) expect(await colour(unstar)).toBe(await listStar.evaluate((el) => getComputedStyle(el).color));
    expect(await colour(unstar)).toBe(filled);
    // Wide: the label is text next to the icon; narrower: icons only, the label is the accessible name and the tooltip.
    if (name === "wide") await expect(unstar.getByText("Odstrani zvezdico")).toBeVisible();
    else {
      expect((await unstar.getByText("Odstrani zvezdico").boundingBox())!.width).toBeLessThanOrEqual(1); // sr-only: read, not shown
      if (!(await page.evaluate(() => matchMedia("(hover: none)").matches))) {
        await unstar.hover();
        await expect(page.getByRole("tooltip")).toContainText("Odstrani zvezdico");
      }
    }
    await unstar.click();
    await expect.poll(() => api.actions.at(-1)).toMatchObject({ action: "unstar", threadIds: [t.id] });
    const star = starButton(page, "Dodaj zvezdico");
    await expect(star).toBeVisible();
    await expect(star).toHaveAttribute("aria-pressed", "false");
    expect(await iconFill(star)).toBe("none");
    expect(await colour(star)).not.toBe(filled);
    await star.click();
    await expect(starButton(page, "Odstrani zvezdico")).toHaveAttribute("aria-pressed", "true");
  });
}

test("an unstarred thread opens with the outline star, not pressed", async ({ page, api, isMobile }) => {
  test.skip(isMobile, "desktop is enough for the unstarred start");
  await page.setViewportSize(WIDTHS.narrow);
  await page.goto("/mail/inbox");
  await open(page, api, false);
  const star = starButton(page, "Dodaj zvezdico");
  await expect(star).toHaveAttribute("aria-pressed", "false");
  expect(await iconFill(star)).toBe("none");
});

test("mark as unread is an action, not a toggle: no aria-pressed", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await open(page, api, true);
  const unread = page.locator("button[data-toolbar-action=markUnread]");
  await expect(unread).toBeVisible();
  await expect(unread).not.toHaveAttribute("aria-pressed", /.*/);
});
