import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/** TASK-023-1: Delete forever in Trash (rows and selection) and Empty Trash, each after a confirm dialog. */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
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

const EVA = "00000000-0000-4000-8000-000000000102";
const rows = (page: Page, view = "Smetnjak") => page.getByRole("list", { name: view, exact: true }).getByRole("listitem");
const dialog = (page: Page) => page.getByRole("alertdialog");
const inTrash = (api: MockState) => api.threads.threads.filter((t) => t.location === "trash");
const color = (page: Page, token: string) => page.evaluate((t) => getComputedStyle(document.documentElement).getPropertyValue(`--dt-color-${t}`).trim(), token);
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
/** The design's focus ring: 2 px solid ink, 2 px offset. */
async function expectRing(page: Page, name: string) {
  const button = dialog(page).getByRole("button", { name, exact: true });
  await expect(button).toBeFocused();
  const ring = await button.evaluate((el) => {
    const cs = getComputedStyle(el);
    return [cs.outlineStyle, cs.outlineWidth, cs.outlineOffset, cs.outlineColor];
  });
  expect(ring).toEqual(["solid", "2px", "2px", rgb(await color(page, "ink"))]);
}

test.describe("hover action", () => {
  test.skip(({ isMobile }) => isMobile, "hover actions are a desktop pointer feature");

  test("a Trash row offers Restore, Delete forever, read state; Cancel keeps it, confirm deletes it for good", async ({ page, api }) => {
    await page.goto("/mail/trash");
    await expect(rows(page)).toHaveCount(6);
    const row = rows(page).nth(1);
    const id = (await row.getAttribute("data-thread-id"))!;
    await row.hover();
    expect(await row.locator("button[data-action]").evaluateAll((els) => els.map((e) => e.getAttribute("data-action")))).toEqual(["untrash", "deleteForever", "markRead"]);
    const subject = await row.locator("p").nth(1).innerText();
    const button = row.getByRole("button", { name: /^Trajno izbriši: / });
    // Ink at rest like its neighbours, the danger colour under the pointer.
    await expect(button).toHaveCSS("color", rgb(await color(page, "ink")));
    await button.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Trajno izbriši");
    await expect(button).toHaveCSS("color", rgb(await color(page, "danger")));
    await button.click();

    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toHaveAccessibleName("Trajno izbrišem pogovor?");
    await expect(dialog(page)).toHaveAccessibleDescription(`»${subject}« bo izbrisan tudi s strežnika. Tega ni mogoče razveljaviti.`);
    // Focus starts on the safe button, with the visible ring although the dialog was opened with the mouse.
    await expectRing(page, "Prekliči");
    // Enter cancels: it never triggers the destructive button.
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeHidden();
    expect(api.actions).toEqual([]);
    await row.hover();
    await button.click();
    await dialog(page).getByRole("button", { name: "Prekliči" }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(1);
    expect(api.actions).toEqual([]);
    await expect(row.locator("button[data-action='deleteForever']")).toBeFocused();

    await row.hover();
    await button.click();
    await dialog(page).getByRole("button", { name: "Trajno izbriši", exact: true }).click();
    await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(0);
    expect(api.actions).toEqual([{ threadIds: [id], action: "deleteForever", view: "trash", csrf: "fixture-csrf-token" }]);
    expect(api.threads.threads.some((t) => t.id === id)).toBe(false);
    await expect(page.getByRole("status")).toContainText("Trajno izbrisano.");
    await expect(page.getByRole("status").getByRole("button", { name: "Razveljavi" })).toHaveCount(0);
    await expect(rows(page)).toHaveCount(5);
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  });

  test("Delete forever is not offered outside Trash", async ({ page }) => {
    for (const [path, name] of [["/mail/inbox", "Prejeto"], ["/mail/archive", "Arhiv"], ["/mail/starred", "Z zvezdico"], ["/mail/unread", "Neprebrano"]] as const) {
      await page.goto(path);
      const row = rows(page, name).first();
      await row.hover();
      await expect(row.locator("button[data-action]").first()).toBeVisible();
      await expect(row.locator("button[data-action='deleteForever']"), path).toHaveCount(0);
      await row.getByRole("checkbox").check();
      await expect(page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button").first()).toBeVisible();
      await expect(page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Trajno izbriši" }), path).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Izprazni smetnjak" })).toHaveCount(0);
    }
  });
});

test("a selection in Trash is deleted forever after the confirm (plural title)", async ({ page, api }) => {
  await page.goto("/mail/trash");
  const ids: string[] = [];
  for (const i of [0, 2, 3]) {
    const row = rows(page).nth(i);
    ids.push((await row.getAttribute("data-thread-id"))!);
    await row.getByRole("checkbox").check();
  }
  const bar = page.getByRole("toolbar", { name: "Dejanja" });
  await expect(bar).toContainText("3 izbrani");
  await bar.getByRole("button", { name: "Trajno izbriši" }).click();
  await expect(dialog(page)).toHaveAccessibleName("Trajno izbrišem 3 pogovore?");
  await dialog(page).getByRole("button", { name: "Trajno izbriši", exact: true }).click();
  for (const id of ids) await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(3);
  expect(api.actions).toHaveLength(1);
  expect(api.actions[0]).toEqual({ threadIds: ids, action: "deleteForever", view: "trash", csrf: "fixture-csrf-token" });
  expect(inTrash(api)).toHaveLength(3);
  await expect(page.getByRole("status")).toContainText("Trajno izbrisano.");
  await expect(page.locator("#list-title")).toBeFocused();
});

test("Empty Trash in one mailbox names it and its message count, sends that mailbox and leaves the others' Trash", async ({ page, api }) => {
  await page.goto(`/mail/trash?mailbox=${EVA}`);
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByText("V smetnjaku so 4 sporočila.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Izprazni smetnjak" }).click();
  await expect(dialog(page)).toHaveAccessibleName("Izpraznim smetnjak v nabiralniku eva@zgled-studio.si?");
  await expect(dialog(page)).toHaveAccessibleDescription("4 sporočila bodo trajno izbrisana, tudi s strežnika. Tega ni mogoče razveljaviti.");
  await expectRing(page, "Prekliči");
  await dialog(page).getByRole("button", { name: "Izprazni smetnjak" }).click();
  await expect(page.getByText("Tukaj ni pogovorov.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Izprazni smetnjak" })).toHaveCount(0);
  expect(api.trashEmpties).toEqual([{ body: { mailboxId: EVA }, csrf: "fixture-csrf-token" }]);
  expect(inTrash(api)).toHaveLength(4);
  expect(inTrash(api).every((t) => t.mailboxId !== EVA)).toBe(true);
  await expect(page.getByRole("status")).toContainText("Smetnjak izpraznjen.");
  await expect(page.locator("#list-title")).toBeFocused();
});

test("Empty Trash in All inboxes sends no mailbox and empties every Trash", async ({ page, api }) => {
  await page.goto("/mail/trash");
  await expect(rows(page)).toHaveCount(6);
  await expect(page.getByText("V smetnjakih vseh nabiralnikov je 12 sporočil.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Izprazni smetnjak" }).click();
  await expect(dialog(page)).toHaveAccessibleName("Izpraznim smetnjak v vseh nabiralnikih?");
  await expect(dialog(page)).toHaveAccessibleDescription("12 sporočil bo trajno izbrisanih, tudi s strežnika. Tega ni mogoče razveljaviti.");
  await dialog(page).getByRole("button", { name: "Izprazni smetnjak" }).click();
  await expect(page.getByText("Tukaj ni pogovorov.")).toBeVisible();
  expect(api.trashEmpties).toEqual([{ body: {}, csrf: "fixture-csrf-token" }]);
  expect(inTrash(api)).toHaveLength(0);
  // The rest of the mail is untouched.
  expect(api.threads.threads).toHaveLength(120);
});

test("keyboard: Escape closes the dialog without sending, and focus returns to the opener", async ({ page, api }) => {
  await page.goto("/mail/trash");
  const empty = page.getByRole("button", { name: "Izprazni smetnjak" });
  await empty.focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "Prekliči" })).toBeFocused();
  // Tab stays inside the modal dialog: the page behind is inert.
  await page.keyboard.press("Tab");
  await expect(dialog(page).getByRole("button", { name: "Izprazni smetnjak" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await expect(empty).toBeFocused();
  await expect(rows(page)).toHaveCount(6);
  expect(api.trashEmpties).toEqual([]);
  // Enter on the focused Cancel closes it too.
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeHidden();
  expect(api.trashEmpties).toEqual([]);
});

test("no Empty Trash on an empty Trash", async ({ page }) => {
  await page.unrouteAll();
  await mockApi(page, { noThreads: true });
  await page.goto("/mail/trash");
  await expect(page.getByText("Tukaj ni pogovorov.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Izprazni smetnjak" })).toHaveCount(0);
});

test.describe("failures", () => {
  test.use({ mockOptions: { actionsFail: true } });

  test("a refused delete forever or empty Trash shows the error and brings the rows back", async ({ page, errors }) => {
    await page.goto("/mail/trash");
    const id = (await rows(page).first().getAttribute("data-thread-id"))!;
    await rows(page).first().getByRole("checkbox").check();
    await page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Trajno izbriši" }).click();
    await dialog(page).getByRole("button", { name: "Trajno izbriši", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Dejanje ni uspelo." })).toBeVisible();
    await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(1);

    await page.getByRole("button", { name: "Izprazni smetnjak" }).click();
    await dialog(page).getByRole("button", { name: "Izprazni smetnjak" }).click();
    await expect(rows(page)).toHaveCount(6);
    await expect(page.getByRole("alert").filter({ hasText: "Dejanje ni uspelo." })).toBeVisible();
    expect(errors.every((e) => e.includes("500"))).toBe(true);
    errors.length = 0; // the browser logs the 500s
  });
});

test("English texts", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dt.locale", "en"));
  await page.goto("/mail/trash");
  await rows(page, "Trash").nth(0).getByRole("checkbox").check();
  await expect(page.getByText("There are 12 messages in Trash across all mailboxes.", { exact: true })).toBeVisible();
  await rows(page, "Trash").nth(1).getByRole("checkbox").check();
  await page.getByRole("toolbar", { name: "Actions" }).getByRole("button", { name: "Delete forever" }).click();
  await expect(dialog(page)).toHaveAccessibleName("Delete 2 conversations forever?");
  await expect(dialog(page)).toHaveAccessibleDescription("The messages will also be deleted from the server. This can't be undone.");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("toolbar", { name: "Actions" }).getByRole("button", { name: "Clear selection" }).click();
  await page.getByRole("button", { name: "Empty Trash" }).click();
  await expect(dialog(page)).toHaveAccessibleName("Empty Trash in all mailboxes?");
  await expect(dialog(page)).toHaveAccessibleDescription("12 messages will be deleted forever, also from the server. This can't be undone.");
  await dialog(page).getByRole("button", { name: "Empty Trash" }).click();
  await expect(page.getByRole("status")).toContainText("Trash emptied.");
});

test("the dialog fits the screen: no sideways scroll, buttons at least 44 px tall (stacked on phones)", async ({ page, isMobile }) => {
  await page.goto("/mail/trash");
  await page.getByRole("button", { name: "Izprazni smetnjak" }).click();
  const box = (await dialog(page).boundingBox())!;
  const vp = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(8);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width - 8);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const cancel = (await dialog(page).getByRole("button", { name: "Prekliči" }).boundingBox())!;
  const ok = (await dialog(page).getByRole("button", { name: "Izprazni smetnjak" }).boundingBox())!;
  for (const b of [cancel, ok]) expect(b.height).toBeGreaterThanOrEqual(44);
  if (isMobile) {
    expect(ok.y).toBeLessThan(cancel.y); // the action on top, Cancel under it, both full width
    expect(Math.round(ok.width)).toBe(Math.round(cancel.width));
  } else expect(ok.x).toBeGreaterThan(cancel.x); // Cancel, then the action on the right
});

test("one mailbox only: plain texts without 'all mailboxes'; a single selection is named by its subject", async ({ page }) => {
  await page.unrouteAll();
  await mockApi(page, { mailboxes: (b) => b.slice(0, 1) });
  await page.goto("/mail/trash");
  // The mock still lists every fixture thread; Trash's total is 12 messages.
  await expect(page.getByText("V smetnjaku je 12 sporočil.", { exact: true })).toBeVisible();
  const row = rows(page).first();
  const subject = await row.locator("p").nth(1).innerText();
  await row.getByRole("checkbox").check();
  await page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Trajno izbriši" }).click();
  await expect(dialog(page)).toHaveAccessibleName("Trajno izbrišem pogovor?");
  await expect(dialog(page)).toHaveAccessibleDescription(new RegExp(`^»${subject.replace(/[()]/g, "\\$&")}« bo izbrisan`));
  await page.keyboard.press("Escape");
  await page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Počisti izbor" }).click();
  await page.getByRole("button", { name: "Izprazni smetnjak" }).click();
  await expect(dialog(page)).toHaveAccessibleName("Izpraznim smetnjak?");
  await expect(dialog(page)).toHaveAccessibleDescription("12 sporočil bo trajno izbrisanih, tudi s strežnika. Tega ni mogoče razveljaviti.");
});

test("a long subject stays on one line in the dialog, cut with an ellipsis", async ({ page, api }) => {
  const t = inTrash(api)[0]!;
  t.subject = "Zelo dolga zadeva ".repeat(12).trim();
  await page.goto("/mail/trash");
  await page.locator(`li[data-thread-id="${t.id}"]`).getByRole("checkbox").check();
  await page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Trajno izbriši" }).click();
  const subject = dialog(page).locator("[data-subject]");
  const [lines, clipped] = await subject.evaluate((el) => [Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)), el.scrollWidth > el.clientWidth]);
  expect(lines).toBe(1);
  expect(clipped).toBe(true);
  await expect(subject).toHaveCSS("text-overflow", "ellipsis");
});

test("Empty Trash has a 44 px hit area at 390 px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/mail/trash");
  const box = (await page.getByRole("button", { name: "Izprazni smetnjak" }).boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeGreaterThanOrEqual(44);
});
