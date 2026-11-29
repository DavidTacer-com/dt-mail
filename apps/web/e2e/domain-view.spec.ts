import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";
import { manyMailboxes } from "./many-mailboxes";

/**
 * TASK-035-2: a domain group's header selects the group view (`?domain=`): the mail of the user's mailboxes in that
 * domain together, like All inboxes but limited to the group. Fixture mailboxes: info@ and eva@zgled-studio.si (a
 * group), prodaja@primer.si (a plain row). Synthetic example data only.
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

const INFO = "00000000-0000-4000-8000-000000000101";
const EVA = "00000000-0000-4000-8000-000000000102";
const PRODAJA = "00000000-0000-4000-8000-000000000103";
const DOMAIN = "zgled-studio.si";

async function sidebar(page: Page, isMobile: boolean) {
  if (isMobile) {
    await page.getByRole("button", { name: "Meni" }).click();
    return page.getByRole("dialog", { name: "Meni" });
  }
  return page.locator("aside");
}
const switcher = (scope: Locator) => scope.getByRole("navigation", { name: "Nabiralniki" });
const folders = (scope: Locator) => scope.getByRole("navigation", { name: "Mape" });
const groupLink = (nav: Locator) => nav.getByRole("link", { name: /^zgled-studio\.si/ });
const chevron = (nav: Locator) => nav.getByRole("button", { name: `Nabiralniki v ${DOMAIN}`, exact: true });
const rows = (page: Page, view = "Prejeto") => page.getByRole("list", { name: view, exact: true }).getByRole("listitem");
const listHeader = (page: Page, view = "Prejeto") => page.getByRole("region", { name: view }).locator("header");
const composer = (page: Page) => page.locator('[role="dialog"], [role="region"]:not([aria-label="Pogovor"])').filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();
const mailboxesOfRows = (page: Page, api: MockState) =>
  page.locator("li[data-thread-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")!)).then((ids) => new Set(ids.map((id) => api.threads.threads.find((t) => t.id === id)!.mailboxId)));

test("the group's name selects the group view: its mailboxes' mail with chips, the domain as the scope, the group sum", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  const nav = switcher(await sidebar(page, isMobile));
  await expect(groupLink(nav)).toHaveAccessibleName("zgled-studio.si 3 neprebrana");
  await groupLink(nav).click();
  await expect(page).toHaveURL(new RegExp(`/mail/inbox\\?domain=${DOMAIN.replace(".", "\\.")}$`));
  await expect.poll(() => api.listQueries.at(-1)?.get("domain")).toBe(DOMAIN);
  expect(api.listQueries.at(-1)?.get("mailboxId")).toBeNull();

  await expect(listHeader(page)).toContainText(DOMAIN);
  await expect(listHeader(page)).toContainText("2 nabiralnika");
  await expect(listHeader(page)).toContainText("3 neprebrana");
  await expect(rows(page).first()).toBeVisible();
  expect(await mailboxesOfRows(page, api)).toEqual(new Set([INFO, EVA]));
  // Each row says which mailbox it is in, as in All inboxes.
  await expect(rows(page).first().locator("[data-mailbox-label]")).toBeVisible();

  const side = await sidebar(page, isMobile);
  await expect(groupLink(switcher(side))).toHaveAttribute("aria-current", "true");
  await expect(switcher(side).getByRole("link", { name: /^Vsi nabiralniki/ })).not.toHaveAttribute("aria-current");
  // The group stays expanded (choosing it does not toggle it); the folders count the group.
  await expect(chevron(switcher(side))).toHaveAttribute("aria-expanded", "true");
  await expect(folders(side).getByRole("link", { name: /^Prejeto/ })).toHaveAccessibleName("Prejeto 3");
  await expect(folders(side).getByRole("link", { name: /^Neprebrano/ })).toHaveAccessibleName("Neprebrano 3");
});

test("the chevron only opens and closes the group; the URL and the list stay", async ({ page, isMobile }) => {
  await page.goto("/mail/inbox");
  const nav = switcher(await sidebar(page, isMobile));
  await chevron(nav).click();
  await expect(chevron(nav)).toHaveAttribute("aria-expanded", "false");
  await expect(nav.getByRole("link", { name: /^eva@zgled-studio\.si/ })).toBeHidden();
  await expect(page).toHaveURL(/\/mail\/inbox$/);
  await chevron(nav).click();
  await expect(chevron(nav)).toHaveAttribute("aria-expanded", "true");
  await expect(page).toHaveURL(/\/mail\/inbox$/);
});

test("folder views keep the group scope; reload, Back and Forward keep it too", async ({ page, api, isMobile }) => {
  await page.goto(`/mail/inbox?domain=${DOMAIN}`);
  await expect(rows(page).first()).toBeVisible();
  const side = await sidebar(page, isMobile);
  await folders(side).getByRole("link", { name: /^Arhiv/ }).click();
  await expect(page).toHaveURL(new RegExp(`/mail/archive\\?domain=${DOMAIN}$`));
  await expect.poll(() => api.listQueries.at(-1)?.get("view")).toBe("archive");
  expect(api.listQueries.at(-1)?.get("domain")).toBe(DOMAIN);
  await expect(rows(page, "Arhiv").first()).toBeVisible();
  expect(await mailboxesOfRows(page, api)).toEqual(new Set([INFO, EVA]));

  await page.reload();
  await expect(listHeader(page, "Arhiv")).toContainText(DOMAIN);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/mail/inbox\\?domain=${DOMAIN}$`));
  await expect(listHeader(page)).toContainText(DOMAIN);
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`/mail/archive\\?domain=${DOMAIN}$`));

  // "Vsi nabiralniki" in the header leaves the group.
  await listHeader(page, "Arhiv").getByRole("link", { name: "Vsi nabiralniki" }).click();
  await expect(page).toHaveURL(/\/mail\/archive$/);
});

test("the Unread view and the search work within the group", async ({ page, api }) => {
  await page.goto(`/mail/unread?domain=${DOMAIN}`);
  await expect(rows(page, "Neprebrano")).toHaveCount(3);
  expect(api.listQueries.at(-1)?.get("unread")).toBe("true");
  expect(api.listQueries.at(-1)?.get("domain")).toBe(DOMAIN);

  await page.goto(`/mail/inbox?domain=${DOMAIN}`);
  const field = page.getByRole("searchbox", { name: "Išči po pošti" }).filter({ visible: true });
  await field.fill("obracun");
  await field.press("Enter");
  await expect(page).toHaveURL(new RegExp(`\\?domain=${DOMAIN}&q=obracun$`));
  await expect.poll(() => api.searchQueries.at(-1)?.get("domain")).toBe(DOMAIN);
  await expect(rows(page, "Rezultati iskanja").first()).toBeVisible();
  const found = await mailboxesOfRows(page, api);
  expect(found.has(PRODAJA)).toBe(false);
  // A conversation opened from the results keeps both in the URL.
  await rows(page, "Rezultati iskanja").first().getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`\\?domain=${DOMAIN}&q=obracun&thread=`));
});

test("a reply from the group view is sent from the thread's mailbox", async ({ page, api }) => {
  await page.goto(`/mail/inbox?domain=${DOMAIN}`);
  const evas = page.locator("li[data-thread-id]").filter({ has: page.locator("[data-mailbox-label]", { hasText: "eva" }) });
  await evas.first().getByRole("link").click();
  const reader = page.getByRole("region", { name: "Pogovor" });
  await expect(reader).toContainText("V nabiralniku eva@zgled-studio.si");
  await reader.getByRole("button", { name: "Odgovori", exact: true }).click();
  await expect(composer(page).getByRole("combobox", { name: "Od" })).toHaveValue(EVA);
  await page.keyboard.type("Hvala.");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.mailboxId).toBe(EVA);
});

test("Empty Trash in the group empties only its mailboxes' Trash", async ({ page, api }) => {
  await page.goto(`/mail/trash?domain=${DOMAIN}`);
  await expect(rows(page, "Smetnjak")).toHaveCount(4);
  await page.getByRole("button", { name: "Izprazni smetnjak" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toHaveAccessibleName("Izpraznim smetnjak v nabiralnikih zgled-studio.si?");
  await dialog.getByRole("button", { name: "Izprazni smetnjak" }).click();
  await expect(page.getByText("Tukaj ni pogovorov.")).toBeVisible();
  expect(api.trashEmpties.at(-1)?.body).toEqual({ domain: DOMAIN });
  expect(api.threads.threads.filter((t) => t.location === "trash").map((t) => t.mailboxId)).toEqual([PRODAJA, PRODAJA]);
});

test("a domain the user has no mailbox in goes back to All inboxes without asking the api for it", async ({ page, api }) => {
  await page.goto("/mail/archive?domain=nowhere.example");
  await expect(page).toHaveURL(/\/mail\/archive$/);
  await expect(rows(page, "Arhiv").first()).toBeVisible();
  expect(api.listQueries.every((q) => q.get("domain") === null)).toBe(true);
});

test("keyboard: the chevron and the group link are separate stops; Enter on the link opens the group view", async ({ page, isMobile }) => {
  test.skip(isMobile, "the drawer's keyboard handling is covered in shell.spec");
  await page.goto("/mail/inbox");
  const nav = switcher(page.locator("aside"));
  await chevron(nav).hover();
  await expect(page.getByRole("tooltip")).toHaveText(`Nabiralniki v ${DOMAIN}`);
  await groupLink(nav).hover();
  await expect(page.getByRole("tooltip")).toHaveText(`Pošta vseh nabiralnikov v ${DOMAIN}`);
  await page.mouse.move(700, 5);
  await chevron(nav).focus();
  await page.keyboard.press("Tab");
  await expect(groupLink(nav)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`\\?domain=${DOMAIN}$`));
});

test("English names", async ({ page, isMobile }) => {
  test.skip(isMobile, "same strings on phones");
  await page.addInitScript(() => localStorage.setItem("dt.locale", "en"));
  await page.goto(`/mail/inbox?domain=${DOMAIN}`);
  await expect(listHeader(page, "Inbox")).toContainText("2 mailboxes");
  await expect(page.locator("aside").getByRole("button", { name: `Mailboxes in ${DOMAIN}`, exact: true })).toBeVisible();
});

test("row chips in a group show the local part even where it is not unique across domains (design review)", async ({ page }) => {
  // info@ exists in two domains here, so All inboxes shows the full address; the group's header names the domain.
  await page.unrouteAll();
  await mockApi(page, { mailboxes: (b) => manyMailboxes(b) });
  await page.goto("/mail/inbox");
  await expect(rows(page).first()).toBeVisible();
  expect(await page.locator("[data-mailbox-label]").allTextContents()).toContain("info@zgled-studio.si");
  await page.goto(`/mail/inbox?domain=${DOMAIN}`);
  await expect(rows(page).first()).toBeVisible();
  const labels = new Set(await page.locator("[data-mailbox-label]").allTextContents());
  expect(labels).toEqual(new Set(["info", "eva"]));
  await expect(page.locator("li[data-thread-id]").filter({ has: page.locator("[data-mailbox-label]", { hasText: /^info$/ }) }).first()).toContainText("Nabiralnik info@zgled-studio.si");
});
