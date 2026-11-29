import { expect, test as base } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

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
  expect(api.listQueries.at(-1)?.get("cursor")).toBeTruthy();
  const ids = await page.locator("li[data-thread-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")));
  expect(new Set(ids).size).toBe(ids.length); // no duplicates across pages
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
  for (const id of ids) expect(api.threads.threads.find((t) => t.id === id)!.location).toBe("archive");

  // Undo sends the server's token from the archive answer (ADR-031), not an inverse move.
  await page.getByRole("status").getByRole("button", { name: "Razveljavi" }).click();
  for (const id of ids) await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(1);
  expect(api.actions[1]).toMatchObject({ action: "restore", undoToken: "undo-1", csrf: "fixture-csrf-token" });
  expect(api.actions[1]!.threadIds).toBeUndefined();
  for (const id of ids) expect(api.threads.threads.find((t) => t.id === id)!.location).toBe("inbox");
  await expect(page.getByRole("status")).toContainText("Razveljavljeno.");
});

test("undo of a star with a token that was already used says it can no longer be undone", async ({ page, api, errors }) => {
  await page.goto("/mail/inbox");
  const row = rows(page).nth(1);
  const id = (await row.getAttribute("data-thread-id"))!;
  await row.getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Dodaj zvezdico" }).click();
  await expect(page.getByRole("status")).toContainText("Zvezdica dodana.");
  expect(api.threads.threads.find((t) => t.id === id)!.flagged).toBe(true);
  const token = [...api.threads.snapshots.keys()].at(-1)!;
  api.threads.restore(token); // undone in another tab first
  api.threads.threads.find((t) => t.id === id)!.flagged = true;
  await page.getByRole("status").getByRole("button", { name: "Razveljavi" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Razveljavitev ni več mogoča." }).or(page.getByRole("status").filter({ hasText: "Razveljavitev ni več mogoča." }))).toBeVisible();
  expect(api.actions.at(-1)).toMatchObject({ action: "restore", undoToken: token });
  expect(errors.every((e) => e.includes("404"))).toBe(true);
  errors.length = 0; // the browser logs the 404
});

test("counts drop with the action, before the server answers", async ({ page, isMobile }) => {
  test.skip(isMobile, "sidebar is in the drawer on phones");
  await page.goto("/mail/inbox");
  await expect(page.getByRole("region", { name: "Prejeto" }).getByText("4 neprebrana")).toBeVisible();
  await page.route("**/api/v1/threads/actions", async (route) => {
    await new Promise((r) => setTimeout(r, 1500)); // slow server: the count must already be down
    await route.fallback();
  });
  await rows(page).first().getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Arhiviraj" }).click();
  await expect(page.getByRole("region", { name: "Prejeto" }).getByText("3 neprebrana")).toBeVisible({ timeout: 1000 });
});

test("undo in Junk puts a deleted thread back in Junk, not in the Inbox", async ({ page, api }) => {
  const spam = api.threads.threads[5]!;
  spam.location = "junk";
  await page.goto("/mail/junk");
  const row = page.locator(`li[data-thread-id="${spam.id}"]`);
  await row.getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Izbriši" }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole("status").getByRole("button", { name: "Razveljavi" }).click();
  await expect.poll(() => api.actions.at(-1)?.action).toBe("restore");
  await expect(row).toHaveCount(1);
  expect(spam.location).toBe("junk");
});

test("mark read and undo by token puts back the unread state", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  const row = rows(page).first();
  await row.getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Označi kot prebrano" }).click();
  await expect(page.locator("li[data-unread]")).toHaveCount(3);
  await page.getByRole("status").getByRole("button", { name: "Razveljavi" }).click();
  await expect(page.locator("li[data-unread]")).toHaveCount(4);
  expect(api.actions.at(-1)).toMatchObject({ action: "restore", undoToken: "undo-1" });
});

test.describe("before TASK-013-2 (the api refuses moves)", () => {
  test.use({ mockOptions: { movesNotSupported: true } });
  test("an archive the api refuses comes back and says so; no undo is offered", async ({ page, errors }) => {
    await page.goto("/mail/inbox");
    const row = rows(page).first();
    const id = await row.getAttribute("data-thread-id");
    await row.getByRole("checkbox").check();
    await page.getByRole("toolbar").getByRole("button", { name: "Arhiviraj" }).click();
    await expect(page.getByText("Dejanje ni uspelo.")).toBeVisible();
    await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Razveljavi" })).toHaveCount(0);
    errors.length = 0; // the browser logs the 400
  });
});


test("undo with the z key", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await rows(page).first().getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Arhiviraj" }).click();
  await expect(page.getByRole("status")).toContainText("Arhivirano.");
  await page.keyboard.press("z");
  await expect.poll(() => api.actions.at(-1)).toMatchObject({ action: "restore", undoToken: "undo-1" });
  await expect(page.getByRole("status")).toContainText("Razveljavljeno.");
});

test("a failed next page keeps the loaded rows and offers retry", async ({ page, errors }) => {
  await page.unrouteAll();
  await mockApi(page, { failNextPages: true });
  await page.goto("/mail/inbox");
  await expect(rows(page)).toHaveCount(50);
  await rows(page).last().scrollIntoViewIfNeeded();
  await expect(page.getByRole("alert").filter({ hasText: "Podatkov ni bilo mogoče naložiti." })).toBeVisible();
  await expect(rows(page)).toHaveCount(50);
  errors.length = 0; // the browser logs the 503s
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
  await expect(page.getByRole("alert").filter({ hasText: "Dejanje ni uspelo." })).toBeVisible();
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
  await page.getByRole("navigation", { name: "Nabiralniki" }).getByRole("link", { name: /^eva@zgled-studio\.si/ }).click();
  await expect(page).toHaveURL(/mailbox=00000000-0000-4000-8000-000000000102/);
  await expect.poll(() => api.listQueries.at(-1)?.get("mailboxId")).toBe("00000000-0000-4000-8000-000000000102");
  await page.getByRole("link", { name: /^Vsi nabiralniki/ }).first().click();
  await expect(page).toHaveURL(/\/mail\/inbox$/);
});

test("quick actions on a row (desktop)", async ({ page, api, isMobile }) => {
  test.skip(isMobile, "hover actions are desktop only");
  await page.goto("/mail/inbox");
  const first = rows(page).first();
  const subject = await first.locator("p").nth(1).innerText();
  const id = await first.getAttribute("data-thread-id");
  await first.hover();
  const nextId = await rows(page).nth(1).getAttribute("data-thread-id");
  await first.getByRole("button", { name: `Arhiviraj: ${subject}`, exact: true }).click();
  await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(0);
  expect(api.actions[0]!.action).toBe("archive");
  // keyboard focus moves to the next row, not to the page
  await expect(page.locator(`li[data-thread-id="${nextId}"] input[type=checkbox]`)).toBeFocused();
});

test.describe("a Trash folder the server refused to create (ADR-044)", () => {
  test.use({ mockOptions: { trashRefused: true } });
  test("hover Delete says why, not the generic failure, and the row comes back", async ({ page, isMobile, errors }) => {
    test.skip(isMobile, "hover actions are desktop only");
    await page.goto("/mail/inbox");
    const first = rows(page).first();
    const subject = await first.locator("p").nth(1).innerText();
    const id = await first.getAttribute("data-thread-id");
    await first.hover();
    await first.getByRole("button", { name: `Izbriši: ${subject}`, exact: true }).click();
    const alert = page.getByRole("alert").filter({ hasText: "Mape Smetnjak ni bilo mogoče ustvariti na strežniku" });
    await expect(alert).toBeVisible();
    await expect(page.getByText("Dejanje ni uspelo.")).toHaveCount(0);
    await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(1);
    errors.length = 0; // the browser logs the 409
  });
});

test("empty view", async ({ page }) => {
  await page.unrouteAll();
  await mockApi(page, { noThreads: true });
  await page.goto("/mail/trash");
  await expect(page.getByText("Tukaj ni pogovorov.")).toBeVisible();
});

test("selecting does not move the rows, and the leading slot is a full-height touch target", async ({ page }) => {
  await page.goto("/mail/inbox");
  const first = rows(page).first();
  const before = (await first.boundingBox())!.y;
  await first.getByRole("checkbox").check();
  await expect(page.getByRole("toolbar")).toBeVisible();
  expect((await first.boundingBox())!.y).toBe(before);
  const slot = (await first.locator("label").boundingBox())!;
  const row = (await first.boundingBox())!;
  expect(slot.width).toBeGreaterThanOrEqual(40);
  expect(slot.height).toBeGreaterThanOrEqual(Math.min(44, row.height - 1));
  expect(row.height).toBeLessThanOrEqual(81);
});
