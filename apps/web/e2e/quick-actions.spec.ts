import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/** TASK-034: Delete among a row's hover actions, the Unread view, instant tooltips. Delete forever: delete-forever.spec.ts. */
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

const EVA = "00000000-0000-4000-8000-000000000102";
const rows = (page: Page, view = "Prejeto") => page.getByRole("list", { name: view, exact: true }).getByRole("listitem");
const threadIds = (page: Page) => page.locator("li[data-thread-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")));

async function sidebar(page: Page, isMobile: boolean) {
  if (isMobile) {
    await page.getByRole("button", { name: "Meni" }).click();
    return page.getByRole("dialog", { name: "Meni" });
  }
  return page.locator("aside");
}
const folders = async (page: Page, isMobile: boolean) => (await sidebar(page, isMobile)).getByRole("navigation", { name: "Mape" });

test.describe("hover actions", () => {
  test.skip(({ isMobile }) => isMobile, "hover actions are a desktop pointer feature (phones select by tapping the block)");

  test("a row offers Archive, Delete, Mark read, Star in this order; Delete moves to Trash and undo restores it", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    const row = rows(page).nth(1);
    const id = (await row.getAttribute("data-thread-id"))!;
    await row.hover();
    const buttons = row.locator("button[data-action]");
    await expect(buttons).toHaveCount(4);
    expect(await buttons.evaluateAll((els) => els.map((e) => e.getAttribute("data-action")))).toEqual(["archive", "trash", "markRead", "star"]);
    await row.getByRole("button", { name: /^Izbriši: / }).click();

    await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(0);
    await expect(page.getByRole("status")).toContainText("Premaknjeno v smetnjak.");
    expect(api.actions.at(-1)).toMatchObject({ action: "trash", threadIds: [id], csrf: "fixture-csrf-token" });
    expect(api.threads.threads.find((t) => t.id === id)!.location).toBe("trash");
    // Focus went to a neighbour, not to <body>.
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");

    await page.getByRole("status").getByRole("button", { name: "Razveljavi" }).click();
    await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(1);
    expect(api.actions.at(-1)).toMatchObject({ action: "restore", undoToken: expect.any(String) });
    expect(api.threads.threads.find((t) => t.id === id)!.location).toBe("inbox");
    await expect(page.getByRole("status")).toContainText("Razveljavljeno.");
  });

  test("rows in Trash have no Delete (to Trash) but Delete forever (TASK-023-1) between Restore and the read state", async ({ page }) => {
    await page.goto("/mail/inbox");
    const id = (await rows(page).first().getAttribute("data-thread-id"))!;
    await rows(page).first().hover();
    await rows(page).first().getByRole("button", { name: /^Izbriši: / }).click();
    await page.goto("/mail/trash");
    const row = page.locator(`li[data-thread-id="${id}"]`);
    await row.hover();
    expect(await row.locator("button[data-action]").evaluateAll((els) => els.map((e) => e.getAttribute("data-action")))).toEqual(["untrash", "deleteForever", "markRead"]);
  });
});

test.describe("Unread view", () => {
  test("sits under Prejeto with the Inbox's unread count and lists only unread Inbox threads (All inboxes)", async ({ page, api, isMobile }) => {
    await page.goto("/mail/inbox");
    const nav = await folders(page, isMobile);
    const links = nav.getByRole("link");
    await expect(links.nth(0)).toHaveAccessibleName("Prejeto 4");
    await expect(links.nth(1)).toHaveAccessibleName("Neprebrano 4");
    await links.nth(1).click();
    await expect(page).toHaveURL(/\/mail\/unread$/);
    await expect(page.getByRole("heading", { level: 1, name: "Neprebrano" })).toBeVisible();
    await expect(rows(page, "Neprebrano")).toHaveCount(4);
    await expect(page.locator("li[data-unread]")).toHaveCount(4);
    const q = api.listQueries.at(-1)!;
    expect([q.get("view"), q.get("unread"), q.get("mailboxId")]).toEqual(["inbox", "true", null]);
    await expect(page.getByRole("region", { name: "Neprebrano" }).locator("header")).toContainText("4 neprebrana");
  });

  test("follows the mailbox switcher: one mailbox's unread threads only", async ({ page, api }) => {
    await page.goto(`/mail/unread?mailbox=${EVA}`);
    await expect(rows(page, "Neprebrano")).toHaveCount(1);
    expect(api.listQueries.at(-1)!.get("mailboxId")).toBe(EVA);
    expect(api.listQueries.at(-1)!.get("unread")).toBe("true");
    const id = (await rows(page, "Neprebrano").first().getAttribute("data-thread-id"))!;
    expect(api.threads.threads.find((t) => t.id === id)!.mailboxId).toBe(EVA);
    await expect(page.getByRole("region", { name: "Neprebrano" }).locator("header")).toContainText("eva@zgled-studio.si");
  });

  test("a thread read while open stays listed until the view is left; archiving removes it at once", async ({ page, api, isMobile }) => {
    await page.goto("/mail/unread");
    await expect(rows(page, "Neprebrano")).toHaveCount(4);
    const before = await threadIds(page);
    const first = rows(page, "Neprebrano").first();
    await first.getByRole("link").click();
    await expect(page.getByRole("region", { name: "Pogovor" }).getByRole("heading", { level: 2 })).toBeVisible();
    await expect.poll(() => api.actions.some((a) => a.action === "markRead")).toBe(true);
    // The server no longer lists it (refetch after the action), the view keeps it, now read, in its place.
    await expect.poll(() => api.listQueries.length).toBeGreaterThan(1);
    if (isMobile) await page.getByRole("button", { name: /^Nazaj/ }).click();
    await expect(page.locator("li[data-unread]")).toHaveCount(3);
    expect(await threadIds(page)).toEqual(before);

    // Archive the kept (read) row from its hover actions or selection: it leaves at once.
    const kept = page.locator(`li[data-thread-id="${before[0]}"]`);
    await kept.getByRole("checkbox").check();
    await page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Arhiviraj" }).click();
    await expect(kept).toHaveCount(0);
    // Side by side the next conversation opens in its place (TASK-035-1). It stays unread until the reader does something
    // in it (TASK-058, ADR-077); then it is read and kept, read.
    if (!isMobile) {
      await expect(page).toHaveURL(new RegExp(`thread=${before[1]}$`));
      const next = page.locator(`li[data-thread-id="${before[1]}"]`);
      await expect(page.getByRole("region", { name: "Pogovor" }).getByRole("heading", { level: 2 })).toBeVisible();
      await expect(next).toHaveAttribute("data-unread", "true");
      await page.getByRole("region", { name: "Pogovor" }).getByRole("heading", { level: 2 }).click();
      await expect(next).not.toHaveAttribute("data-unread");
    }
    const left = isMobile ? before.slice(1) : before.slice(2);

    // Mark another read via selection, then leave and come back: only the unread ones remain.
    const second = page.locator(`li[data-thread-id="${left[0]}"]`);
    await second.getByRole("checkbox").check();
    await page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Označi kot prebrano" }).click();
    await expect(page.getByRole("status")).toContainText("Označeno kot prebrano.");
    await expect(second).toHaveCount(1);
    await expect(second).not.toHaveAttribute("data-unread");
    await (await folders(page, isMobile)).getByRole("link", { name: /^Prejeto/ }).click();
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    await (await folders(page, isMobile)).getByRole("link", { name: /^Neprebrano/ }).click();
    await expect(rows(page, "Neprebrano")).toHaveCount(left.length - 1);
    expect(await threadIds(page)).toEqual(left.slice(1));
  });

  test("English: the view is called Unread", async ({ page, isMobile }) => {
    await page.addInitScript(() => localStorage.setItem("dt.locale", "en"));
    await page.goto("/mail/unread");
    await expect(page.getByRole("heading", { level: 1, name: "Unread" })).toBeVisible();
    if (isMobile) await page.getByRole("button", { name: "Menu" }).click();
    await expect(page.getByRole("navigation", { name: "Folders" }).getByRole("link", { name: "Unread 4" })).toBeVisible();
  });
});

test.describe("tooltips", () => {
  test.skip(({ isMobile }) => isMobile, "tooltips are for mouse and keyboard; touch shows none (separate test)");

  test("a row's action tooltip sits beside its hover bar: it covers no button, no date and nothing of the next row (TASK-034d)", async ({ page }) => {
    if (process.env.TASK_SCHEME === "dark") await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/mail/inbox");
    const row = rows(page).first();
    await row.hover();
    const bar = (await row.locator("[data-row-bar]").boundingBox())!;
    const buttons = row.locator("button[data-action]");
    for (let i = 0; i < (await buttons.count()); i++) {
      await buttons.nth(i).hover();
      await expect(page.getByRole("tooltip")).toBeVisible();
      if (process.env.TASK_SHOTS && i === 3) {
        await page.waitForTimeout(200); // past the 80 ms fade-in
        const dark = await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
        await page.screenshot({ path: `../../docs/tasks/TASK-034d/tooltip-beside-${dark ? "dark" : "light"}.png`, clip: { x: 248, y: 140, width: 440, height: 180 } });
      }
      const tip = (await page.getByRole("tooltip").boundingBox())!;
      expect(tip.x + tip.width, `tooltip ${i} ends before the bar`).toBeLessThanOrEqual(bar.x);
      const rowBox = (await row.boundingBox())!;
      expect(tip.y, "inside the row, vertically").toBeGreaterThanOrEqual(rowBox.y);
      expect(tip.y + tip.height).toBeLessThanOrEqual(rowBox.y + rowBox.height);
      // No row's date is under it.
      for (const time of await page.locator("li[data-thread-id] time").all()) {
        const t = (await time.boundingBox())!;
        const overlap = tip.x < t.x + t.width && tip.x + tip.width > t.x && tip.y < t.y + t.height && tip.y + tip.height > t.y;
        expect(overlap, "tooltip over a date").toBe(false);
      }
    }
  });

  test("appear within 100 ms on hover, describe the button, close on leave; no native title", async ({ page }) => {
    await page.goto("/mail/inbox");
    const row = rows(page).first();
    await row.hover();
    const del = row.getByRole("button", { name: /^Izbriši: / });
    await expect(del).not.toHaveAttribute("title");
    // Time from the pointer entering the button to the tooltip being shown (placed), measured in the page.
    await page.evaluate(() => {
      const w = window as unknown as { dtEnter?: number; dtShown?: number };
      document.addEventListener("pointerover", (e) => (e.target as Element).closest?.("button[data-action='trash']") && (w.dtEnter ??= performance.now()), true);
      new MutationObserver(() => {
        if (w.dtEnter !== undefined && document.querySelector('[role="tooltip"]:not([style*="hidden"])')) w.dtShown ??= performance.now();
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style"] });
    });
    await del.hover();
    await expect(page.getByRole("tooltip")).toBeVisible();
    const elapsed = await page.evaluate(() => {
      const w = window as unknown as { dtEnter?: number; dtShown?: number };
      return (w.dtShown ?? Infinity) - (w.dtEnter ?? 0);
    });
    test.info().annotations.push({ type: "tooltip-ms", description: elapsed.toFixed(1) });
    console.log(`tooltip shown ${elapsed.toFixed(1)} ms after pointer enter`);
    expect(elapsed).toBeLessThanOrEqual(100);
    const tip = page.getByRole("tooltip");
    await expect(tip).toHaveText("Izbriši⌫"); // the Backspace/Delete key hint (TASK-021b)
    const describedBy = await del.getAttribute("aria-describedby");
    expect(describedBy).toBe(await tip.getAttribute("id"));
    await expect(del).toHaveAccessibleName(/^Izbriši: /);
    await page.mouse.move(5, 5);
    await expect(tip).toHaveCount(0);
    // Hidden again with the row's hover state, so no longer in the accessibility tree: found by its data attribute.
    await expect(row.locator("button[data-action='trash']")).not.toHaveAttribute("aria-describedby");
  });

  test("appear on keyboard focus and Escape closes them without closing anything else", async ({ page }) => {
    await page.goto("/mail/inbox");
    await page.getByRole("button", { name: "Nastavitve" }).click();
    const theme = page.getByRole("radiogroup", { name: "Tema" }).getByRole("radio", { checked: true });
    await theme.focus(); // programmatic focus after a key press counts as keyboard focus
    await page.keyboard.press("ArrowRight");
    const focused = page.getByRole("radiogroup", { name: "Tema" }).getByRole("radio", { checked: true });
    await expect(page.getByRole("tooltip")).toHaveText(await focused.getAttribute("aria-label") ?? "");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(focused).toBeFocused();
  });

  test("stay inside the viewport and show a shortcut where the action has one", async ({ page }) => {
    await page.goto("/mail/inbox");
    // The rightmost hover action sits near the list's right edge; the sun/moon switch is in the Settings dialog.
    for (const where of ["list", "settings"] as const) {
      if (where === "settings") await page.getByRole("button", { name: "Nastavitve" }).click();
      const target = where === "list" ? rows(page).first().locator("button[data-action]").last() : page.getByRole("radio", { name: "Temna" });
      if (where === "list") await rows(page).first().hover();
      await target.hover();
      const box = (await page.getByRole("tooltip").boundingBox())!;
      const vp = page.viewportSize()!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
      expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
      await page.mouse.move(5, 5);
    }
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape"); // the first closes the tooltip, the second the dialog
    await expect(page.getByRole("dialog", { name: "Nastavitve" })).toHaveCount(0);
    await page.getByRole("button", { name: "Novo sporočilo" }).click();
    await page.getByRole("button", { name: "Krepko" }).hover();
    await expect(page.getByRole("tooltip")).toHaveText(/^Krepko(⌘B|Ctrl\+B)$/);
    await expect(page.getByRole("button", { name: "Krepko" })).not.toHaveAttribute("title");
  });

  test("the thread toolbar's icon-only buttons get one below 1280 px", async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.goto("/mail/inbox");
    await rows(page).first().getByRole("link").click();
    const archive = page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Arhiviraj" });
    await expect(archive).not.toHaveAttribute("title");
    await archive.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Arhiviraj");
  });
});

test("touch shows no tooltip", async ({ page, isMobile }) => {
  test.skip(!isMobile, "touch device only");
  await page.goto("/mail/inbox");
  await page.getByRole("button", { name: "Meni" }).tap();
  await page.getByRole("dialog", { name: "Meni" }).getByRole("button", { name: "Nastavitve" }).tap();
  await page.getByRole("dialog", { name: "Nastavitve" }).getByRole("radio", { name: "Temna" }).tap();
  await page.waitForTimeout(700); // longer than a long-press would take to show anything
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});
