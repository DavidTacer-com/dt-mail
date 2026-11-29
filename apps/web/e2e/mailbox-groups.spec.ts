import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";
import { manyMailboxes } from "./many-mailboxes";

/** TASK-033-3: the mailbox switcher grouped by domain (synthetic example domains only). */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{ mailboxes: (b) => manyMailboxes(b) }, { option: true }],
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

async function sidebar(page: Page, isMobile: boolean) {
  if (isMobile) {
    await page.getByRole("button", { name: "Meni" }).click();
    return page.getByRole("dialog", { name: "Meni" });
  }
  return page.locator("aside");
}
const switcher = (scope: Locator) => scope.getByRole("navigation", { name: "Nabiralniki" });
/** The group's chevron: a button that opens and closes it (TASK-035-2 split the header into two controls). */
const header = (nav: Locator, domain: string) => nav.getByRole("button", { name: `Nabiralniki v ${domain}`, exact: true });
/** The group's name and sum: a link to the group view (TASK-035-2). */
const groupLink = (nav: Locator, domain: string) => nav.getByRole("link", { name: new RegExp(`^${domain.replace(/\./g, "\\.")}`) });
/** The header row around both (it takes the current look). */
const headerRow = (nav: Locator, domain: string) => nav.locator("[data-group-header]").filter({ has: nav.page().getByRole("button", { name: `Nabiralniki v ${domain}`, exact: true }) });

test("mailboxes are grouped by domain: the primary's domain first, then alphabetically, addresses sorted inside", async ({ page, isMobile }) => {
  await page.goto("/mail/inbox");
  const nav = switcher(await sidebar(page, isMobile));
  const headers = nav.getByRole("button", { expanded: true });
  // demo.example and alfa.example have one mailbox each: plain rows, no header.
  await expect.poll(() => headers.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))).toEqual(["Nabiralniki v zgled-studio.si", "Nabiralniki v primer.si", "Nabiralniki v test-trgovina.si", "Nabiralniki v vzorec.com"]);
  for (const h of await headers.all()) await expect(h).toHaveAttribute("aria-expanded", "true");
  const links = nav.getByRole("link");
  await expect(links).toHaveCount(20);
  // The visible name: the local part (its full address is screen-reader text), the group's domain or the whole label.
  const names = await links.evaluateAll((els) => els.map((e) => (e.querySelector("[data-name], [data-domain]") ?? e.children[1])?.textContent?.trim()));
  expect(names).toEqual([
    "Vsi nabiralniki",
    // zgled-studio.si (primary): local parts only, sorted by address case-insensitively
    "zgled-studio.si",
    "eva",
    "Hello",
    "info",
    "partners",
    "racuni",
    // the rest alphabetically by domain; single-mailbox domains as full addresses
    "zeta@alfa.example",
    "office@demo.example",
    "primer.si",
    "novice",
    "podpora",
    "prodaja",
    "test-trgovina.si",
    "blagajna",
    "narocila",
    "skladisce",
    "vzorec.com",
    "ana",
    "info",
  ]);
  // Accessible names keep the full address.
  await expect(nav.getByRole("link", { name: /^hello@zgled-studio\.si/i })).toHaveCount(1);
  await expect(nav.getByRole("list", { name: "zgled-studio.si" }).getByRole("link", { name: "info@zgled-studio.si 2 neprebrani" })).toBeVisible();
});

test("a group header shows the sum of its mailboxes' unread counts", async ({ page, isMobile }) => {
  await page.goto("/mail/inbox");
  const nav = switcher(await sidebar(page, isMobile));
  await expect(groupLink(nav, "zgled-studio.si")).toHaveAccessibleName("zgled-studio.si 3 neprebrana");
  await expect(groupLink(nav, "primer.si")).toHaveAccessibleName("primer.si 1 neprebrano");
  await expect(groupLink(nav, "vzorec.com")).toHaveAccessibleName("vzorec.com");
  await expect(nav.getByRole("link", { name: /^Vsi nabiralniki/ })).toHaveAccessibleName("Vsi nabiralniki 4 neprebrana");
});

test("a collapsed group keeps its sum, hides its rows and stays collapsed after a reload", async ({ page, isMobile }) => {
  await page.goto("/mail/inbox");
  let nav = switcher(await sidebar(page, isMobile));
  await header(nav, "zgled-studio.si").click();
  await expect(header(nav, "zgled-studio.si")).toHaveAttribute("aria-expanded", "false");
  await expect(groupLink(nav, "zgled-studio.si")).toHaveAccessibleName("zgled-studio.si 3 neprebrana");
  await expect(nav.getByRole("link", { name: /^eva@zgled-studio\.si/ })).toBeHidden();
  await expect(nav.getByRole("link", { name: /^podpora@primer\.si/ })).toBeVisible();

  await page.reload();
  nav = switcher(await sidebar(page, isMobile));
  await expect(header(nav, "zgled-studio.si")).toHaveAttribute("aria-expanded", "false");
  await expect(header(nav, "primer.si")).toHaveAttribute("aria-expanded", "true");
  await expect(nav.getByRole("link", { name: /^eva@zgled-studio\.si/ })).toBeHidden();

  await header(nav, "zgled-studio.si").click();
  await expect(nav.getByRole("link", { name: /^eva@zgled-studio\.si/ })).toBeVisible();
  await page.reload();
  nav = switcher(await sidebar(page, isMobile));
  await expect(nav.getByRole("link", { name: /^eva@zgled-studio\.si/ })).toBeVisible();
});

test("blocked storage: groups still open and close, expanded by default", async ({ page, isMobile }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new Error("blocked");
    };
  });
  await page.goto("/mail/inbox");
  const nav = switcher(await sidebar(page, isMobile));
  await expect(header(nav, "primer.si")).toHaveAttribute("aria-expanded", "true");
  await header(nav, "primer.si").click();
  await expect(header(nav, "primer.si")).toHaveAttribute("aria-expanded", "false");
});

test("choosing a mailbox inside a group scopes the list; collapsed, the header shows the selection", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  await switcher(await sidebar(page, isMobile)).getByRole("link", { name: /^eva@zgled-studio\.si/ }).click();
  await expect(page).toHaveURL(new RegExp(`/mail/inbox\\?mailbox=${EVA}$`));
  await expect.poll(() => api.listQueries.at(-1)?.get("mailboxId")).toBe(EVA);
  await expect(page.getByRole("region", { name: "Prejeto" }).locator("header")).toContainText("eva@zgled-studio.si");

  const nav = switcher(await sidebar(page, isMobile));
  await expect(nav.getByRole("link", { name: /^eva@zgled-studio\.si/ })).toHaveAttribute("aria-current", "true");
  const h = header(nav, "zgled-studio.si");
  await expect(headerRow(nav, "zgled-studio.si")).not.toHaveAttribute("data-current");
  await h.click();
  await expect(headerRow(nav, "zgled-studio.si")).toHaveAttribute("data-current", "true");
  await expect(groupLink(nav, "zgled-studio.si")).toHaveAccessibleName("zgled-studio.si Izbrani nabiralnik je v tej skupini 3 neprebrana");
  // The group view itself is not current: a mailbox is.
  await expect(groupLink(nav, "zgled-studio.si")).not.toHaveAttribute("aria-current");
  // Another group collapsed does not claim the selection.
  await header(nav, "primer.si").click();
  await expect(headerRow(nav, "primer.si")).not.toHaveAttribute("data-current");
});

test("headers work with the keyboard: Tab reaches the chevron, the group link and rows; Enter and Space toggle", async ({ page, isMobile }) => {
  test.skip(isMobile, "the drawer's keyboard handling is covered in shell.spec");
  await page.goto("/mail/inbox");
  const nav = switcher(page.locator("aside"));
  const h = header(nav, "primer.si");
  await h.focus();
  await page.keyboard.press("Enter");
  await expect(h).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press(" ");
  await expect(h).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  await expect(groupLink(nav, "primer.si")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("link", { name: /^novice@primer\.si/ })).toBeFocused();
  // Collapsed, Tab skips the hidden rows to the next control.
  await h.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(groupLink(nav, "primer.si")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(header(nav, "test-trgovina.si")).toBeFocused();
});

test("a row inside a group shows the full address in a tooltip on hover", async ({ page, isMobile }) => {
  test.skip(isMobile, "no tooltips on touch");
  await page.goto("/mail/inbox");
  const link = switcher(page.locator("aside")).getByRole("link", { name: /^partners@zgled-studio\.si/ });
  await link.hover();
  await expect(page.getByRole("tooltip")).toHaveText("partners@zgled-studio.si");
  await expect(link).not.toHaveAttribute("title");
});

test.describe("states inside a group", () => {
  test.use({
    mockOptions: {
      mailboxes: (b) => manyMailboxes(b).map((m) => (m.address === "info@zgled-studio.si" ? { ...m, syncState: "error" as const } : m.address === "eva@zgled-studio.si" ? { ...m, syncState: "syncing" as const } : m)),
    },
  });
  test("syncing, needs a new password and its action work inside a group", async ({ page, isMobile }) => {
    await page.goto("/mail/inbox");
    const nav = switcher(await sidebar(page, isMobile));
    const group = nav.getByRole("list", { name: "zgled-studio.si" });
    await expect(group.getByRole("link", { name: /^eva@zgled-studio\.si/ })).toContainText("Sinhronizacija …");
    await expect(group.getByRole("link", { name: /^info@zgled-studio\.si/ })).toContainText("Potrebno je novo geslo");
    await group.getByRole("button", { name: "Vnesi novo geslo: info@zgled-studio.si" }).click();
    await expect(page.getByRole("dialog", { name: /geslo/i })).toBeVisible();
  });
});
