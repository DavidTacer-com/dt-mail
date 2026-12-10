import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/**
 * TASK-051: (1) the open conversation can be closed side by side (a button in the reading pane and Escape); the list keeps
 * its scroll position and focus returns to the row. (2) A conversation with several messages expands into them in the
 * list (newest first): mouse and keyboard, a sub-row opens that one message, Sent / Draft badges, unread in bold.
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
/** Fixture threads: 0 has one message, 1 has two, 2 has three (the middle one is the user's own, the last one unread). */
const ONE = T(0);
const TWO = T(1);
const THREE = T(2);
const list = (page: Page, name = "Prejeto") => page.getByRole("list", { name, exact: true });
const row = (page: Page, id: string) => page.locator(`li[data-thread-id="${id}"]`);
const subs = (page: Page, id: string) => page.locator(`li[data-sub-row][data-parent-thread="${id}"]`);
const reader = (page: Page) => page.getByRole("region", { name: "Pogovor" });
const urlParam = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
const messageIds = (page: Page, id: string) => subs(page, id).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.messageId!));

test.describe("close the open conversation (side by side)", () => {
  test.skip(({ isMobile }) => isMobile, "the list and the reading pane sit side by side from 1280 px");

  test("the × in the reading pane closes it: empty state, list scroll and focus kept", async ({ page }) => {
    await page.goto("/mail/inbox");
    await expect(list(page).getByRole("listitem").first()).toBeVisible();
    const scroller = page.locator("main section").first().locator("div.overflow-y-auto").first();
    await scroller.evaluate((el) => el.scrollTo(0, 700));
    const open = list(page).getByRole("listitem").nth(9);
    const id = (await open.getAttribute("data-thread-id"))!;
    await open.getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`thread=${id}`));
    const before = await scroller.evaluate((el) => el.scrollTop);
    expect(before).toBeGreaterThan(300);

    const close = reader(page).getByRole("button", { name: "Zapri pogovor" });
    await close.hover();
    await expect(page.getByRole("tooltip")).toContainText("Zapri pogovor");
    await close.click();

    await expect(page).toHaveURL(/\/mail\/inbox$/);
    await expect(page.getByRole("heading", { name: "Izberite pogovor" })).toBeVisible();
    await expect(row(page, id).getByRole("link")).not.toHaveAttribute("aria-current", "true");
    await expect(row(page, id).getByRole("checkbox")).toBeFocused();
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(before);
    await expect(row(page, id)).toBeInViewport();
  });

  test("Escape closes it, also from the sidebar; not while typing in the search field", async ({ page }) => {
    await page.goto("/mail/inbox");
    await row(page, ONE).getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`thread=${ONE}`));
    await expect(reader(page).getByRole("heading", { level: 2 })).toBeFocused();

    // Typing in the search field: Escape is the field's, the conversation stays.
    await page.getByRole("search").first().getByRole("searchbox").focus();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(new RegExp(`thread=${ONE}`));

    // From the reading pane (the subject has focus).
    await reader(page).getByRole("heading", { level: 2 }).focus();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    await expect(page.getByRole("heading", { name: "Izberite pogovor" })).toBeVisible();
    await expect(row(page, ONE).getByRole("checkbox")).toBeFocused();

    // From the sidebar: not typing, not a dialog.
    await row(page, TWO).getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`thread=${TWO}`));
    await page.getByRole("link", { name: /^Poslano/ }).first().focus();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/mail\/inbox$/);
  });

  test("Escape does nothing while a dialog is open", async ({ page }) => {
    await page.goto("/mail/inbox");
    await row(page, ONE).getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`thread=${ONE}`));
    await reader(page).getByRole("button", { name: "Izbriši" }).focus();
    await page.getByRole("button", { name: "Novo sporočilo" }).first().click();
    await expect(page.locator("[data-composer]")).toBeVisible();
    await page.locator("[data-composer] [contenteditable]").first().focus();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(new RegExp(`thread=${ONE}`));
  });
});

test.describe("conversations in the list", () => {
  test("only a conversation with several messages has a chevron; it expands newest first and collapses", async ({ page }) => {
    await page.goto("/mail/inbox");
    await expect(row(page, ONE)).toBeVisible();
    await expect(row(page, ONE).locator("[data-expand]")).toHaveCount(0);
    await expect(row(page, THREE).getByRole("button", { name: /^Razširi pogovor: / })).toHaveAttribute("aria-expanded", "false");
    await expect(subs(page, THREE)).toHaveCount(0);

    await row(page, THREE).getByRole("button", { name: /^Razširi pogovor: / }).click();
    await expect(subs(page, THREE)).toHaveCount(3);
    await expect(row(page, THREE).getByRole("button", { name: /^Strni pogovor: / })).toHaveAttribute("aria-expanded", "true");
    // The click on the chevron neither opens the conversation nor selects the row.
    expect(urlParam(page, "thread")).toBeNull();
    await expect(row(page, THREE).getByRole("checkbox")).not.toBeChecked();
    // Newest first: the detail lists the messages oldest first.
    const ids = await messageIds(page, THREE);
    expect(ids).toHaveLength(3);
    expect(ids[0]!.endsWith("0002")).toBe(true);
    expect(ids[2]!.endsWith("0000")).toBe(true);

    await row(page, THREE).getByRole("button", { name: /^Strni pogovor: / }).click();
    await expect(subs(page, THREE)).toHaveCount(0);
  });

  test("sub-rows show unread in bold, the Sent badge and the Draft badge", async ({ page, api }) => {
    // The newest message of the three-message thread is a draft; the middle one is the user's own sent message.
    api.threads.threads.find((t) => t.id === THREE)!.draftCount = 1;
    api.threads.threads.find((t) => t.id === THREE)!.unreadCount = 0;
    api.threads.threads.find((t) => t.id === TWO)!.unreadCount = 1;
    await page.goto("/mail/inbox");
    await row(page, THREE).getByRole("button", { name: /^Razširi pogovor: / }).click();
    const [newest, middle, oldest] = await messageIds(page, THREE).then((m) => m.map((id) => page.locator(`li[data-message-id="${id}"]`)));
    await expect(newest!.locator("[data-badge=draft]")).toHaveText("Osnutek");
    await expect(middle!.locator("[data-badge=sent]")).toHaveText("Poslano");
    await expect(oldest!.locator("[data-badge]")).toHaveCount(0);
    await expect(oldest!).not.toHaveAttribute("data-unread", /.*/);

    await row(page, TWO).getByRole("button", { name: /^Razširi pogovor: / }).click();
    const unread = subs(page, TWO).first();
    await expect(unread).toHaveAttribute("data-unread", "true");
    await expect(unread.locator("a > p").first().locator("span").first()).toHaveCSS("font-weight", "700");
    await expect(subs(page, TWO).last()).not.toHaveAttribute("data-unread", /.*/);
    await expect(subs(page, TWO).last().locator("a > p").first().locator("span").first()).not.toHaveCSS("font-weight", "700");
  });

  test("a sub-row opens that one message; the whole conversation is one click away", async ({ isMobile, page }) => {
    test.skip(isMobile, "needs the list and the reading pane on screen together; the phone case is below");
    await page.goto("/mail/inbox");
    await row(page, THREE).getByRole("button", { name: /^Razširi pogovor: / }).click();
    const ids = await messageIds(page, THREE);
    const middle = ids[1]!;
    await page.locator(`li[data-message-id="${middle}"] a`).click();

    await expect(page).toHaveURL(new RegExp(`thread=${THREE}&message=${middle}$`));
    await expect(reader(page).locator("article")).toHaveCount(1);
    await expect(reader(page).locator(`article[data-message-id="${middle}"]`)).toBeVisible();
    await expect(reader(page).getByText("Prikazano je eno sporočilo iz pogovora.")).toBeVisible();
    // Only that message is marked as open in the list; its conversation's row is not.
    await expect(page.locator(`li[data-message-id="${middle}"]`)).toHaveAttribute("data-open", "true");
    await expect(page.locator(`li[data-message-id="${middle}"] a`)).toHaveAttribute("aria-current", "true");
    await expect(row(page, THREE)).not.toHaveAttribute("data-open", /.*/);
    await expect(page.locator(`li[data-message-id="${ids[0]}"]`)).not.toHaveAttribute("data-open", /.*/);

    await reader(page).getByRole("button", { name: "Prikaži cel pogovor" }).click();
    await expect(reader(page).locator("article, button[data-message-id]")).toHaveCount(3);
    await expect(reader(page).locator(`article[data-message-id="${middle}"]`)).toBeInViewport();
    expect(urlParam(page, "message")).toBe(middle);

    // The conversation's own row shows the whole conversation, newest message open.
    await row(page, THREE).getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`thread=${THREE}$`));
    await expect(row(page, THREE)).toHaveAttribute("data-open", "true");
    await expect(page.locator(`li[data-message-id="${middle}"]`)).not.toHaveAttribute("data-open", /.*/);
    await expect(reader(page).getByText("Prikazano je eno sporočilo iz pogovora.")).toHaveCount(0);
    await expect(reader(page).locator("article")).toHaveCount(1); // read ones fold; the unread newest is open
  });

  test("opening a read message leaves the conversation's unread marks; opening an unread one marks it read", async ({ isMobile, page, api }) => {
    test.skip(isMobile, "needs the list and the reading pane on screen together; the phone case is below");
    await page.goto("/mail/inbox");
    await row(page, THREE).getByRole("button", { name: /^Razširi pogovor: / }).click();
    const [newest, , oldest] = await messageIds(page, THREE);
    await page.locator(`li[data-message-id="${oldest}"] a`).click();
    await expect(reader(page).locator("article")).toHaveCount(1);
    expect(api.actions.filter((a) => a.action === "markRead")).toHaveLength(0);
    await expect(row(page, THREE)).toHaveAttribute("data-unread", "true");

    await page.locator(`li[data-message-id="${newest}"] a`).click();
    await expect(reader(page).locator(`article[data-message-id="${newest}"]`)).toBeVisible();
    await expect.poll(() => api.actions.filter((a) => a.action === "markRead").length).toBe(1);
    await expect(row(page, THREE)).not.toHaveAttribute("data-unread", /.*/);
  });

  test("expanded state is kept for the session: other views, reload, and a message in the address", async ({ isMobile, page }) => {
    test.skip(isMobile, "needs the list and the reading pane on screen together; the phone case is below");
    await page.goto("/mail/inbox");
    await row(page, TWO).getByRole("button", { name: /^Razširi pogovor: / }).click();
    await expect(subs(page, TWO)).toHaveCount(2);
    await page.getByRole("link", { name: /^Neprebrano/ }).first().click();
    await expect(page).toHaveURL(/\/mail\/unread/);
    await expect(row(page, TWO)).toBeVisible();
    await expect(subs(page, TWO)).toHaveCount(2); // the Unread view, the same conversation
    await page.getByRole("link", { name: /^Prejeto/ }).first().click();
    await expect(subs(page, TWO)).toHaveCount(2);
    await page.reload();
    await expect(subs(page, TWO)).toHaveCount(2);

    // A message in the address expands its conversation (a shared link, Back).
    const msg = (await messageIds(page, THREE).catch(() => []))[0];
    expect(msg).toBeUndefined();
    await expect(subs(page, THREE)).toHaveCount(0);
    await page.goto(`/mail/inbox?thread=${THREE}&message=10000000-0000-4000-8000-${THREE.slice(-8)}0001`);
    await expect(subs(page, THREE)).toHaveCount(3);
    await expect(reader(page).locator("article")).toHaveCount(1);
  });

  test("works in search results", async ({ page }) => {
    await page.goto("/mail/inbox?q=obracun");
    const results = list(page, "Rezultati iskanja");
    await expect(results.getByRole("listitem").first()).toBeVisible();
    const multi = results.locator("li[data-thread-id]:has([data-expand])").first();
    const id = (await multi.getAttribute("data-thread-id"))!;
    await multi.getByRole("button", { name: /^Razširi pogovor: / }).click();
    await expect(subs(page, id).first()).toBeVisible();
    await subs(page, id).first().locator("a").click();
    await expect(page).toHaveURL(new RegExp(`\\?q=obracun&thread=${id}&message=`));
    await expect(reader(page).locator("article")).toHaveCount(1);
  });
});

test.describe("keys in the list (side by side)", () => {
  test.skip(({ isMobile }) => isMobile, "the keys follow the reading pane from 1280 px");

  test("→ expands, ↓ steps through the messages and the reading pane follows, ← goes back and collapses", async ({ page }) => {
    await page.goto("/mail/inbox");
    const link = row(page, THREE).getByRole("link");
    await link.focus();
    await page.keyboard.press("ArrowRight");
    await expect(subs(page, THREE)).toHaveCount(3);
    await expect(link).toBeFocused();
    const ids = await messageIds(page, THREE);

    // → on an expanded conversation steps into its newest message.
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(`li[data-message-id="${ids[0]}"] a`)).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`thread=${THREE}&message=${ids[0]}$`));
    await expect(reader(page).locator("article")).toHaveCount(1);

    await page.keyboard.press("ArrowDown");
    await expect(page.locator(`li[data-message-id="${ids[1]}"] a`)).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`message=${ids[1]}$`));
    await expect(reader(page).locator(`article[data-message-id="${ids[1]}"]`)).toBeVisible();
    // Focus stays in the list (the reading pane does not take it).
    await expect(page.locator(`li[data-message-id="${ids[1]}"] a`)).toBeFocused();

    await page.keyboard.press("ArrowDown");
    await expect(page.locator(`li[data-message-id="${ids[2]}"] a`)).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`message=${ids[2]}$`));
    await page.keyboard.press("ArrowDown"); // past the last message: the next conversation's row
    const next = (await page.locator("li[data-thread-id]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.threadId)))[3]!;
    await expect(row(page, next).getByRole("link")).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`thread=${next}$`));
    await page.keyboard.press("ArrowUp");
    await expect(page.locator(`li[data-message-id="${ids[2]}"] a`)).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`message=${ids[2]}$`));
    await page.keyboard.press("ArrowUp");
    await expect(page).toHaveURL(new RegExp(`message=${ids[1]}$`));
    await page.keyboard.press("ArrowUp");
    await expect(page.locator(`li[data-message-id="${ids[0]}"] a`)).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`message=${ids[0]}$`));

    // ← from a message: its conversation's row (whole conversation); ← again collapses.
    await page.keyboard.press("ArrowLeft");
    await expect(link).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`thread=${THREE}$`));
    await page.keyboard.press("ArrowLeft");
    await expect(subs(page, THREE)).toHaveCount(0);
    await expect(link).toBeFocused();
    // Nothing to collapse, nothing to expand on a single message: the keys leave the row alone.
    await page.keyboard.press("ArrowLeft");
    await row(page, ONE).getByRole("link").focus();
    await page.keyboard.press("ArrowRight");
    await expect(subs(page, ONE)).toHaveCount(0);
    await expect(row(page, ONE).getByRole("link")).toBeFocused();
  });

  test("quick arrow keys with slow navigation: the URL and the reading pane end on the last key's row (TASK-040c)", async ({ page }) => {
    // Every Next navigation payload takes 300–450 ms, so a replace per key resolves long after the next key.
    const delays = [450, 300, 420, 320, 380];
    let n = 0;
    await page.route(/[?&]_rsc=/, async (route) => {
      await new Promise((r) => setTimeout(r, delays[n++ % delays.length]));
      await route.continue();
    });
    await page.goto("/mail/inbox");
    await expect(list(page).getByRole("listitem").nth(6)).toBeVisible();
    const ids = await page.locator("li[data-thread-id]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.threadId!));
    const settled = async (id: string) => {
      await expect(row(page, id).getByRole("link")).toBeFocused();
      await expect(page).toHaveURL(new RegExp(`thread=${id}$`));
      await expect(reader(page).locator("article")).toHaveCount(1);
      // Nothing later moves it: leave the pending navigations time to resolve.
      await page.waitForTimeout(1500);
      await expect(row(page, id).getByRole("link")).toBeFocused();
      expect(urlParam(page, "thread")).toBe(id);
    };

    // A burst: down five rows, back up one, no waiting between the keys. The selection moves with each key at once.
    await row(page, ids[0]!).getByRole("link").focus();
    for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp"]) await page.keyboard.press(key);
    await expect(row(page, ids[4]!).getByRole("link")).toBeFocused();
    await settled(ids[4]!);

    // Away and straight back while the URL still shows the row we return to: the last key must win, not the URL on screen.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await settled(ids[4]!);
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await settled(ids[4]!);
  });

  test("Escape on a message closes it and focus returns to its sub-row", async ({ page }) => {
    await page.goto("/mail/inbox");
    const link = row(page, THREE).getByRole("link");
    await link.focus();
    await page.keyboard.press("ArrowRight");
    await expect(subs(page, THREE)).toHaveCount(3);
    await page.keyboard.press("ArrowRight");
    const [first] = await messageIds(page, THREE);
    await expect(page).toHaveURL(new RegExp(`message=${first}$`));
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    await expect(page.getByRole("heading", { name: "Izberite pogovor" })).toBeVisible();
    await expect(page.locator(`li[data-message-id="${first}"] a`)).toBeFocused();
    await expect(subs(page, THREE)).toHaveCount(3);
  });
});

test.describe("phone", () => {
  test.skip(({ isMobile }) => !isMobile, "single pane");

  test("a tap on the chevron expands; a tap on a message opens it full screen, Nazaj returns to the list", async ({ page }) => {
    await page.goto("/mail/inbox");
    await row(page, THREE).getByRole("button", { name: /^Razširi pogovor: / }).tap();
    await expect(subs(page, THREE)).toHaveCount(3);
    expect(urlParam(page, "thread")).toBeNull();
    const [first] = await messageIds(page, THREE);
    await page.locator(`li[data-message-id="${first}"] a`).tap();
    await expect(page).toHaveURL(new RegExp(`thread=${THREE}&message=${first}$`));
    await expect(reader(page).locator("article")).toHaveCount(1);
    await expect(list(page)).toBeHidden();
    await expect(reader(page).getByRole("button", { name: "Zapri pogovor" })).toBeHidden();
    await reader(page).getByRole("button", { name: "Nazaj na seznam" }).tap();
    await expect(list(page)).toBeVisible();
    await expect(subs(page, THREE)).toHaveCount(3);
  });
});

test.describe("collapse a message (TASK-051)", () => {
  test("an open message collapses by its header or by keyboard; Razširi vse becomes Strni vse", async ({ page }) => {
    await page.goto(`/mail/inbox?thread=${THREE}`);
    const articles = reader(page).locator("article");
    const lines = reader(page).locator("button[data-message-id]");
    await expect(articles).toHaveCount(1); // the unread newest one is open, the others are one line
    await expect(lines).toHaveCount(2);
    await expect(lines.first()).toHaveAttribute("aria-expanded", "false");
    await expect(articles.first().getByRole("button", { expanded: true }).first()).toBeVisible();

    await reader(page).getByRole("button", { name: "Razširi vse" }).click();
    await expect(articles).toHaveCount(3);
    await expect(reader(page).getByRole("button", { name: "Razširi vse" })).toHaveCount(0);

    // Mouse: the header's own space (the avatar) collapses that message.
    const first = articles.first();
    const id = (await first.getAttribute("data-message-id"))!;
    await first.locator("header > span").first().click();
    await expect(articles).toHaveCount(2);
    await expect(reader(page).locator(`button[data-message-id="${id}"]`)).toHaveAttribute("aria-expanded", "false");
    // A button inside the header (the actions menu) does not collapse.
    await articles.first().getByRole("button", { name: /^Več dejanj/ }).click();
    await expect(articles).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect(articles).toHaveCount(2);

    // Keyboard: Enter on the one-line button expands, Enter on the sender button collapses, focus stays on the message.
    const line = reader(page).locator(`button[data-message-id="${id}"]`);
    await line.focus();
    await page.keyboard.press("Enter");
    await expect(articles).toHaveCount(3);
    const sender = reader(page).locator(`article[data-message-id="${id}"] button[data-toggle]`);
    await expect(sender).toBeFocused();
    await expect(sender).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Space");
    await expect(articles).toHaveCount(2);
    await expect(reader(page).locator(`button[data-message-id="${id}"]`)).toBeFocused();

    // All open again, then "Strni vse" keeps only the newest.
    await page.keyboard.press("Enter");
    await expect(articles).toHaveCount(3);
    await reader(page).getByRole("button", { name: "Strni vse" }).click();
    await expect(articles).toHaveCount(1);
    await expect(articles.first()).toHaveAttribute("data-message-id", /0002$/);
    await expect(reader(page).getByRole("button", { name: "Razširi vse" })).toBeVisible();
  });
});
