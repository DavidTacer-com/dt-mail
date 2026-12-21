import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-059: snooze from a row, the selection bar and the open conversation; the picker's presets and its own date and
 * time; the Snoozed view with wake times; unsnooze; undo; the wake bringing a conversation back on top, unread.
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

const rows = (page: Page, view = "Prejeto") => page.getByRole("list", { name: view, exact: true }).getByRole("listitem");
const row = (page: Page, id: string) => page.locator(`li[data-thread-id="${id}"]`);
const picker = (page: Page) => page.getByRole("dialog", { name: "Odloži do …" });

async function openView(page: Page, isMobile: boolean, name: string) {
  if (isMobile) {
    await page.getByRole("button", { name: "Meni" }).click();
    await page.getByRole("dialog", { name: "Meni" }).getByRole("navigation", { name: "Mape" }).getByRole("link", { name }).click();
  } else await page.locator("aside").getByRole("navigation", { name: "Mape" }).getByRole("link", { name }).click();
}

test.describe("snooze from the list (desktop pointer)", () => {
  test.skip(({ isMobile }) => isMobile, "hover actions are a desktop pointer feature");

  test("a row's Snooze opens the picker; Tomorrow hides it from the Inbox; Snoozed lists it with its wake time; unsnooze puts it back on top", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const id = (await rows(page).nth(2).getAttribute("data-thread-id"))!;
    await row(page, id).hover();
    // Between the read state and the star; the read/move/delete order of the bar is unchanged.
    expect(await row(page, id).locator("[data-row-bar] button").evaluateAll((els) => els.map((e) => e.getAttribute("data-action") ?? e.getAttribute("data-snooze")))).toEqual(["archive", "trash", expect.stringMatching(/^mark/), "on", expect.stringMatching(/star$/)]);
    await row(page, id).getByRole("button", { name: /^Odloži: / }).click();
    const dialog = picker(page);
    await expect(dialog).toBeVisible();
    // Presets show their times; the first one has focus.
    await expect(dialog.getByRole("button", { name: /^Jutri/ })).toContainText("08:00");
    await expect(dialog.getByRole("button", { name: /^Naslednji teden/ })).toContainText("08:00");
    await expect(dialog.locator("[data-preset]").first()).toBeFocused();
    await dialog.getByRole("button", { name: /^Jutri/ }).click();

    await expect(dialog).toBeHidden();
    await expect(row(page, id)).toHaveCount(0);
    await expect(page.getByRole("status")).toContainText("Odloženo do");
    const sent = api.actions.at(-1)!;
    expect(sent).toMatchObject({ action: "snooze", threadIds: [id], csrf: "fixture-csrf-token" });
    const until = new Date(sent.until!);
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    // 08:00 tomorrow in the browser's time zone (the test runs the browser in the runner's zone).
    expect(await page.evaluate((iso) => [new Date(iso).getDate(), new Date(iso).getHours(), new Date(iso).getMinutes()], sent.until!)).toEqual([tomorrow.getDate(), 8, 0]);
    expect(until.getTime()).toBeGreaterThan(Date.now());

    await openView(page, false, "Odloženo");
    await expect(page).toHaveURL(/\/mail\/snoozed/);
    const listed = rows(page, "Odloženo");
    await expect(listed).toHaveCount(1);
    await expect(listed.first().locator("time[data-snoozed-until]")).toHaveAttribute("datetime", sent.until!);
    await listed.first().hover();
    await listed.first().getByRole("button", { name: /^Prekliči odložitev: / }).click();
    await expect(listed).toHaveCount(0);
    await expect(page.getByText("Ni odloženih pogovorov.", { exact: false })).toBeVisible();
    expect(api.actions.at(-1)).toMatchObject({ action: "unsnooze", threadIds: [id] });

    await openView(page, false, "Prejeto");
    await expect(rows(page).first()).toHaveAttribute("data-thread-id", id);
  });

  test("undo in the toast brings the row back; Escape closes the picker without snoozing", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const id = (await rows(page).first().getAttribute("data-thread-id"))!;
    await row(page, id).hover();
    await row(page, id).getByRole("button", { name: /^Odloži: / }).click();
    await page.keyboard.press("Escape");
    await expect(picker(page)).toBeHidden();
    expect(api.actions.filter((a) => a.action === "snooze")).toHaveLength(0);
    // Focus is back on the control that opened it.
    await expect(row(page, id).getByRole("button", { name: /^Odloži: / })).toBeFocused();

    await row(page, id).getByRole("button", { name: /^Odloži: / }).click();
    await picker(page).getByRole("button", { name: /^Naslednji teden/ }).click();
    await expect(row(page, id)).toHaveCount(0);
    await page.getByRole("status").getByRole("button", { name: "Razveljavi" }).click();
    await expect(row(page, id)).toHaveCount(1);
    expect(api.actions.at(-1)).toMatchObject({ action: "restore" });
    expect(api.threads.threads.find((t) => t.id === id)!.snoozedUntil).toBeNull();
  });
});

test("several selected conversations snooze at once from the selection bar, to a date and time of one's own", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  const ids = await Promise.all([0, 1].map(async (i) => (await rows(page).nth(i).getAttribute("data-thread-id"))!));
  for (const id of ids) await row(page, id).getByRole("checkbox").check();
  await page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Odloži" }).click();
  await picker(page).getByRole("button", { name: "Izberi datum in čas" }).click();
  const input = picker(page).getByLabel("Datum in čas");
  await expect(input).toBeFocused();
  // A time in the past is refused in the dialog.
  await input.fill("2020-01-01T09:00");
  await picker(page).getByRole("button", { name: "Odloži", exact: true }).click();
  await expect(picker(page).getByRole("alert")).toHaveText("Izberite čas v prihodnosti.");
  const year = new Date().getFullYear() + 1;
  await input.fill(`${year}-03-02T14:30`);
  await picker(page).getByRole("button", { name: "Odloži", exact: true }).click();
  await expect(picker(page)).toBeHidden();
  for (const id of ids) await expect(row(page, id)).toHaveCount(0);
  const sent = api.actions.at(-1)!;
  expect(sent).toMatchObject({ action: "snooze", threadIds: expect.arrayContaining(ids) });
  expect(await page.evaluate((iso) => { const d = new Date(iso); return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]; }, sent.until!)).toEqual([year, 3, 2, 14, 30]);
  await expect(page.getByRole("toolbar", { name: "Dejanja" })).toHaveCount(0);
});

test("at the wake time the conversation is back on top of the Inbox, unread", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  const id = (await rows(page).nth(5).getAttribute("data-thread-id"))!;
  api.threads.threads.find((t) => t.id === id)!.unreadCount = 0;
  api.threads.snooze([id], new Date(Date.now() + 1500).toISOString());
  await page.reload();
  await expect(row(page, id)).toHaveCount(0);
  await page.waitForTimeout(1600);
  await page.reload();
  await expect(rows(page).first()).toHaveAttribute("data-thread-id", id);
  await expect(rows(page).first()).toHaveAttribute("data-unread", "true");
});

test("snooze and unsnooze from the open conversation (phone and desktop)", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  const first = rows(page).first();
  const id = (await first.getAttribute("data-thread-id"))!;
  await first.getByRole("link").click();
  const toolbar = page.locator("[data-thread-toolbar]");
  await toolbar.getByRole("button", { name: "Odloži" }).click();
  await picker(page).getByRole("button", { name: /^Jutri/ }).click();
  await expect(page.getByRole("status")).toContainText("Odloženo do");
  expect(api.actions.at(-1)).toMatchObject({ action: "snooze", threadIds: [id] });
  // Gone from the Inbox: on a phone back to the list, side by side the next conversation opens.
  await expect(row(page, id)).toHaveCount(0);
  if (isMobile) await expect(toolbar).toHaveCount(0);

  await openView(page, isMobile, "Odloženo");
  const listed = rows(page, "Odloženo");
  await expect(listed).toHaveCount(1);
  await listed.first().getByRole("link").click();
  await expect(page.locator("[data-thread-content] [data-snoozed-until]")).toContainText("Odloženo do");
  await page.locator("[data-thread-toolbar]").getByRole("button", { name: "Prekliči odložitev" }).click();
  await expect(page.getByRole("status")).toContainText("Vrnjeno v Prejeto.");
  expect(api.actions.at(-1)).toMatchObject({ action: "unsnooze", threadIds: [id] });
  await expect(listed).toHaveCount(0);
});

// TASK-066: the picker closes with the X and with a click or tap on the backdrop, without snoozing; focus goes back to
// the control that opened it. Also from the custom date-time step.
test("the picker closes with X and with a click outside, without snoozing; focus returns to the opener", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await rows(page).first().getByRole("link").click();
  const opener = page.locator("[data-thread-toolbar]").getByRole("button", { name: "Odloži" });
  await expect(opener).toBeVisible();
  for (const step of ["preset", "custom"] as const) {
    for (const how of ["x", "outside"] as const) {
      await opener.click();
      await expect(picker(page)).toBeVisible();
      if (step === "custom") await picker(page).getByRole("button", { name: "Izberi datum in čas" }).click();
      if (how === "x") await picker(page).getByRole("button", { name: "Zapri" }).click();
      else await page.mouse.click(4, 4);
      await expect(picker(page)).toBeHidden();
      await expect(opener).toBeFocused();
    }
  }
  expect(api.actions.filter((a) => a.action === "snooze" || a.action === "unsnooze")).toEqual([]);
  await expect(page.getByText("Odloženo do")).toHaveCount(0);
});

test("a woken conversation shows the clock mark with a tooltip in the list and the wake line in the open conversation", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  const id = (await rows(page).nth(5).getAttribute("data-thread-id"))!;
  api.threads.snooze([id], new Date(Date.now() + 1500).toISOString());
  await page.reload();
  await page.waitForTimeout(1600);
  api.threads.wakeDue();
  await page.reload();
  const top = rows(page).first();
  await expect(top).toHaveAttribute("data-thread-id", id);
  const mark = top.locator("[data-woke-mark]");
  await expect(mark).toHaveCount(1);
  await expect(mark.getByRole("img", { name: /^Vrnjeno iz odloženega · / })).toBeVisible();
  // No other row has it.
  await expect(page.locator("[data-woke-mark]")).toHaveCount(1);
  if (!isMobile) {
    await mark.hover();
    await expect(page.getByRole("tooltip")).toContainText("Vrnjeno iz odloženega · ");
  }
  await top.getByRole("link").click();
  await expect(page.locator("[data-woke-at]")).toContainText("Vrnjeno iz odloženega · ");
});
