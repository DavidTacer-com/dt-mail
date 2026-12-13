import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/** TASK-033: mailbox switcher, All inboxes cues, the sender of replies and new messages. */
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

const INFO = "00000000-0000-4000-8000-000000000101";
const EVA = "00000000-0000-4000-8000-000000000102";
const PRODAJA = "00000000-0000-4000-8000-000000000103";

/** The sidebar: on a phone it is in the drawer, opened first. */
async function sidebar(page: Page, isMobile: boolean) {
  if (isMobile) {
    await page.getByRole("button", { name: "Meni" }).click();
    return page.getByRole("dialog", { name: "Meni" });
  }
  return page.locator("aside");
}
const switcher = (scope: import("@playwright/test").Locator) => scope.getByRole("navigation", { name: "Nabiralniki" });
const rows = (page: Page, view = "Prejeto") => page.getByRole("list", { name: view, exact: true }).getByRole("listitem");
const composer = (page: Page) => page.locator('[role="dialog"], [role="region"]:not([aria-label="Pogovor"])').filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();
const from = (page: Page) => composer(page).getByRole("combobox", { name: "Od" });

test("the switcher lists All inboxes and every mailbox with its inbox unread count", async ({ page, isMobile }) => {
  await page.goto("/mail/inbox");
  const nav = switcher(await sidebar(page, isMobile));
  const links = nav.getByRole("link");
  await expect(links).toHaveCount(5);
  await expect(links.nth(0)).toHaveAccessibleName("Vsi nabiralniki 4 neprebrana");
  await expect(links.nth(0)).toHaveAttribute("aria-current", "true");
  // Fixture threads 0–3 are unread and spread over the mailboxes in turn: info 0 and 3, eva 1, prodaja 2.
  // Grouped by domain (TASK-033-3): zgled-studio.si (its group view link, TASK-035-2, then eva, info), then
  // prodaja@primer.si as a plain row.
  await expect(links.nth(1)).toHaveAccessibleName("zgled-studio.si 3 neprebrana");
  await expect(links.nth(2)).toHaveAccessibleName("eva@zgled-studio.si 1 neprebrano");
  await expect(links.nth(3)).toHaveAccessibleName("info@zgled-studio.si 2 neprebrani");
  await expect(links.nth(4)).toHaveAccessibleName("prodaja@primer.si 1 neprebrano");
});

test("choosing a mailbox scopes every view until All inboxes is chosen again", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  await switcher(await sidebar(page, isMobile)).getByRole("link", { name: /^eva@zgled-studio\.si/ }).click();
  await expect(page).toHaveURL(new RegExp(`/mail/inbox\\?mailbox=${EVA}$`));
  await expect.poll(() => api.listQueries.at(-1)?.get("mailboxId")).toBe(EVA);
  const header = page.getByRole("region", { name: "Prejeto" }).locator("header");
  await expect(header).toContainText("eva@zgled-studio.si");
  await expect(header).toContainText("1 neprebrano");
  // Only that mailbox's threads, so no mailbox cue on the rows.
  await expect(rows(page).first()).toContainText("Računovodstvo Zgled");
  await expect(rows(page).first().getByText("Nabiralnik", { exact: false })).toHaveCount(0);

  // The folder links keep the scope: Sent of eva's mailbox.
  const side = await sidebar(page, isMobile);
  await expect(switcher(side).getByRole("link", { name: /^eva@zgled-studio\.si/ })).toHaveAttribute("aria-current", "true");
  await side.getByRole("navigation", { name: "Mape" }).getByRole("link", { name: /^Poslano/ }).click();
  await expect(page).toHaveURL(new RegExp(`/mail/sent\\?mailbox=${EVA}$`));
  await expect.poll(() => [api.listQueries.at(-1)?.get("view"), api.listQueries.at(-1)?.get("mailboxId")]).toEqual(["sent", EVA]);

  await switcher(await sidebar(page, isMobile)).getByRole("link", { name: /^Vsi nabiralniki/ }).click();
  await expect(page).toHaveURL(/\/mail\/sent$/);
  await expect.poll(() => api.listQueries.at(-1)?.has("mailboxId")).toBe(false);
});

test("the switcher works with the keyboard", async ({ page, isMobile }) => {
  test.skip(isMobile, "the drawer's keyboard handling is covered in shell.spec");
  await page.goto("/mail/inbox");
  await switcher(page.locator("aside")).getByRole("link", { name: /^prodaja@primer\.si/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`mailbox=${PRODAJA}$`));
  await expect(page.getByRole("region", { name: "Prejeto" }).locator("header")).toContainText("prodaja@primer.si");
});

test("in All inboxes each row says which mailbox it is in", async ({ page, isMobile }) => {
  await page.goto("/mail/inbox");
  // The scope is stated under the title, also on a phone where the switcher is in the drawer.
  await expect(page.getByRole("region", { name: "Prejeto" }).locator("header")).toContainText("Vsi nabiralniki");
  const label = (i: number) => rows(page).nth(i).locator("[data-mailbox-label]");
  await expect(label(0)).toHaveText("info");
  await expect(label(1)).toHaveText("eva");
  await expect(label(2)).toHaveText("prodaja");
  await expect(rows(page).nth(0).getByText("Nabiralnik info@zgled-studio.si")).toBeAttached();
  await expect(rows(page).nth(1).getByText("Nabiralnik eva@zgled-studio.si")).toBeAttached();
  await expect(rows(page).nth(2).getByText("Nabiralnik prodaja@primer.si")).toBeAttached();
  // Each mailbox has its own colour, the same in the row and in the switcher.
  const bg = (l: import("@playwright/test").Locator) => l.locator("[style]").first().evaluate((el) => getComputedStyle(el).backgroundColor);
  const [a, b, c] = [await bg(rows(page).nth(0)), await bg(rows(page).nth(1)), await bg(rows(page).nth(2))];
  expect(new Set([a, b, c]).size).toBe(3);
  const nav = switcher(await sidebar(page, isMobile));
  expect(await bg(nav.getByRole("link", { name: /^eva@zgled-studio\.si/ }))).toBe(b);
});

test("an unknown mailbox in the address goes back to All inboxes, keeping the open conversation", async ({ page, api }) => {
  const unknown = "00000000-0000-4000-8000-000000000999";
  const thread = api.threads.threads[100]!.id; // an archived fixture thread
  await page.goto(`/mail/archive?mailbox=${unknown}&thread=${thread}`);
  await expect(page).toHaveURL(new RegExp(`/mail/archive\\?thread=${thread}$`));
  // The conversation stays open (on a phone it takes the list's place).
  await expect(page.getByRole("region", { name: "Pogovor" }).getByRole("heading", { level: 2 })).toBeVisible();
  // Nothing was asked for the unknown mailbox (no 404 from the api).
  expect(api.listQueries.every((q) => q.get("mailboxId") !== unknown)).toBe(true);
  expect(api.folderQueries).not.toContain(unknown);
});

test("a reply in All inboxes is sent from the thread's mailbox; the sender can be changed", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await rows(page).nth(1).getByRole("link").click(); // eva's thread
  const reader = page.getByRole("region", { name: "Pogovor" });
  await expect(reader).toContainText("V nabiralniku eva@zgled-studio.si");
  await reader.getByRole("button", { name: "Odgovori", exact: true }).click();
  await expect(from(page)).toHaveValue(EVA);
  await page.keyboard.type("Hvala.");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.mailboxId).toBe(EVA);
  await from(page).selectOption(PRODAJA);
  await expect.poll(() => api.draftWrites.at(-1)?.body?.mailboxId).toBe(PRODAJA);
});

test("a new message starts from the default identity in All inboxes and from the chosen mailbox otherwise", async ({ page, api, isMobile }) => {
  const compose = page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first();
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await compose.click();
  await expect(from(page)).toHaveValue(INFO);
  await page.keyboard.press("Escape");
  await expect(composer(page)).toHaveCount(0);

  await switcher(await sidebar(page, isMobile)).getByRole("link", { name: /^prodaja@primer\.si/ }).click();
  await expect(page).toHaveURL(new RegExp(`mailbox=${PRODAJA}$`));
  await compose.click();
  await expect(from(page)).toHaveValue(PRODAJA);
  await composer(page).getByRole("textbox", { name: "Zadeva" }).fill("Ponudba");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.mailboxId).toBe(PRODAJA);
});

test.describe("a mailbox whose password the server refused", () => {
  test.use({ mockOptions: { mailboxes: (b) => b.map((m) => (m.id === PRODAJA ? { ...m, syncState: "error" } : m.id === EVA ? { ...m, syncState: "syncing" } : m)) } });
  test("shows that it needs a new password, and one still syncing says so", async ({ page, isMobile }) => {
    await page.goto("/mail/inbox");
    const side = await sidebar(page, isMobile);
    const nav = switcher(side);
    await expect(nav.getByRole("link", { name: /^prodaja@primer\.si/ })).toContainText("Potrebno je novo geslo");
    await expect(nav.getByRole("link", { name: /^eva@zgled-studio\.si/ })).toContainText("Sinhronizacija …");
    // One message for one problem: the footer does not repeat the failure without a name.
    await expect(side.getByText("Potrebno je novo geslo")).toHaveCount(1);
    await expect(side.getByText("Sinhronizacija ni uspela")).toHaveCount(0);
    await expect(side.getByText(/^Sinhronizacija/)).toHaveCount(1);
    await expect(side.getByText(/^Sinhronizirano/)).toHaveCount(0);
  });

  test("with both state lines the states and their actions are in view without scrolling (desktop sidebar, phone drawer)", async ({ page, isMobile }) => {
    await page.goto("/mail/inbox");
    const side = await sidebar(page, isMobile);
    const nav = switcher(side);
    const viewport = page.viewportSize()!;
    const action = nav.getByRole("button", { name: /^Vnesi novo geslo/ });
    // Odloženo (TASK-059) and Načrtovano (TASK-065) add two rows above the mailboxes: in the phone drawer the state line and
    // its action are reached by scrolling (like "Dodaj nabiralnik" below).
    if (isMobile) await action.scrollIntoViewIfNeeded();
    for (const target of [nav.getByText("Potrebno je novo geslo"), action]) {
      const box = (await target.boundingBox())!;
      expect(box.y + box.height, await target.innerText()).toBeLessThanOrEqual(viewport.height);
    }
    // The domain group's header (TASK-033-3) adds one row: on a phone "Dodaj nabiralnik" is now reached by scrolling.
    const add = nav.getByRole("button", { name: "Dodaj nabiralnik" });
    await add.scrollIntoViewIfNeeded();
    const box = (await add.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  });

  test("the sidebar's foot stays reachable with both state lines (desktop 1440×900)", async ({ page, isMobile }) => {
    test.skip(isMobile, "desktop sidebar");
    await page.goto("/mail/inbox");
    const aside = page.locator("aside > div");
    await aside.getByRole("button", { name: "Odjava" }).waitFor();
    await aside.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const box = (await aside.boundingBox())!;
    const signOut = (await aside.getByRole("button", { name: "Odjava" }).boundingBox())!;
    expect(box.y + box.height - (signOut.y + signOut.height)).toBeGreaterThanOrEqual(16);
  });
});

test.describe("one mailbox", () => {
  test.use({ mockOptions: { mailboxes: (b) => b.slice(0, 1) } });
  test("has no All inboxes entry and no mailbox cues", async ({ page, isMobile }) => {
    await page.goto("/mail/inbox");
    const nav = switcher(await sidebar(page, isMobile));
    // The mailbox list has loaded (cues would show by now), then: no cue, no All inboxes, the one mailbox is current.
    await expect(nav.getByRole("link")).toHaveCount(1);
    await expect(nav.getByRole("link")).toHaveAttribute("aria-current", "true");
    await expect(rows(page).first()).toBeVisible();
    await expect(page.getByText(/^Nabiralnik /)).toHaveCount(0);
    await expect(page.locator("[data-mailbox-label]")).toHaveCount(0);
    await expect(nav.getByRole("link", { name: /^Vsi nabiralniki/ })).toHaveCount(0);
  });
});
