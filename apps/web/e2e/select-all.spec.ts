import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-045: the header checkbox selects the loaded rows (mixed when some are), the banner offers every conversation of
 * the view, the whole view takes only read and unread (by scope, `POST /threads/actions/all`, with the count's time as
 * cutoff), and "Označi vse kot prebrano" in the list's "⋯" menu marks the scope's view read (a confirm with the count
 * above one page). Fixture: 100 Inbox threads over three mailboxes, the newest 4 unread; pages of 50.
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

const rows = (page: Page) => page.locator("li[data-thread-id]");
const header = (page: Page) => page.locator("[data-list-toolbar]").getByRole("checkbox", { name: "Izberi vse" });
const bar = (page: Page) => page.getByRole("toolbar", { name: "Dejanja" });
const banner = (page: Page) => page.locator("[data-select-banner]");
const DOMAIN = "zgled-studio.si";

test("the header checkbox selects the page; the banner selects the whole view, where only read and unread work", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await expect(rows(page)).toHaveCount(50);
  await header(page).check();
  await expect(page.locator("li[data-selected]")).toHaveCount(50);
  await expect(bar(page)).toContainText("50 izbranih");
  // One row off: the header is mixed and the banner goes.
  await rows(page).nth(3).getByRole("checkbox").uncheck();
  await expect(header(page)).toHaveJSProperty("indeterminate", true);
  await expect(banner(page)).toHaveCount(0);
  await rows(page).nth(3).getByRole("checkbox").check();
  await expect(banner(page)).toContainText("Izbranih je 50 pogovorov na tej strani.");
  await banner(page).getByRole("button", { name: "Izberi vseh 100 pogovorov v »Prejeto«" }).click();
  await expect(banner(page)).toContainText("Izbranih je vseh 100 pogovorov v »Prejeto«.");
  await expect(bar(page)).toContainText("100 izbranih");
  expect(api.countQueries.at(-1)?.get("view")).toBe("inbox");

  // Everything but read and unread stays in its place, disabled, and says why; clicking it sends nothing.
  for (const name of ["Arhiviraj", "Izbriši", "Vsiljena pošta"]) await expect(bar(page).getByRole("button", { name, exact: true })).toHaveAttribute("aria-disabled", "true");
  await bar(page).getByRole("button", { name: "Arhiviraj", exact: true }).click({ force: true });
  expect(api.actions).toEqual([]);

  // Read: a confirm with the count (more than a page), plain not danger; then one request by scope with the cutoff.
  await bar(page).getByRole("button", { name: "Označi kot prebrano", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Označiti 100 pogovorov v »Prejeto« kot prebrane?");
  await expect(dialog).toContainText("Pošta, ki prispe od zdaj naprej, ostane neprebrana.");
  await expect(dialog.getByRole("button", { name: "Označi kot prebrano" })).not.toHaveAttribute("data-danger");
  await dialog.getByRole("button", { name: "Označi kot prebrano" }).click();
  await expect(page.getByRole("status").filter({ hasText: "4 pogovori so označeni kot prebrani. Razveljavitev ni mogoča." })).toBeVisible();
  expect(api.viewActions).toHaveLength(1);
  const sent = api.viewActions[0]!;
  expect(sent.body).toEqual({ action: "markRead", view: "inbox", before: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
  expect(sent.csrf).toBeTruthy();
  expect(api.actions).toEqual([]);
  await expect(rows(page).locator("[data-unread]")).toHaveCount(0);
  await expect(page.locator("li[data-thread-id][data-unread]")).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  await expect(banner(page)).toHaveCount(0);
  expect(api.threads.threads.filter((t) => t.unreadCount > 0 && t.location === "inbox")).toHaveLength(0);
});

test("leaving the whole view: a row unticked, the banner's clear, the header checkbox", async ({ page }) => {
  await page.goto("/mail/inbox");
  await header(page).check();
  await banner(page).getByRole("button", { name: /Izberi vseh 100/ }).click();
  await rows(page).nth(0).getByRole("checkbox").uncheck();
  await expect(bar(page)).toContainText("49 izbranih");
  await expect(banner(page)).toHaveCount(0);
  await rows(page).nth(0).getByRole("checkbox").check();
  await banner(page).getByRole("button", { name: /Izberi vseh 100/ }).click();
  await banner(page).getByRole("button", { name: "Počisti izbor" }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.locator("li[data-selected]")).toHaveCount(0);
  await header(page).check();
  await banner(page).getByRole("button", { name: /Izberi vseh 100/ }).click();
  await header(page).uncheck();
  await expect(bar(page)).toHaveCount(0);
});

test("“Označi vse kot prebrano” in a domain group: few unread, no confirm; the scope and the cutoff go along", async ({ page, api }) => {
  await page.goto(`/mail/inbox?domain=${DOMAIN}`);
  await expect(rows(page).first()).toBeVisible();
  await page.locator("[data-list-toolbar]").getByRole("button", { name: "Več dejanj za seznam" }).click();
  await page.getByRole("button", { name: "Označi vse kot prebrano" }).click();
  await expect(page.getByRole("status").filter({ hasText: /označen.* kot prebran.*Razveljavitev ni mogoča/ })).toBeVisible();
  expect(api.viewActions[0]!.body).toMatchObject({ action: "markRead", view: "inbox", domain: DOMAIN });
  expect(api.countQueries.at(-1)?.get("domain")).toBe(DOMAIN);
  await expect(page.locator("li[data-thread-id][data-unread]")).toHaveCount(0);
});

test("“Označi vse kot prebrano” in Unread keeps the rows, read, until the view is left", async ({ page, api }) => {
  await page.goto("/mail/unread");
  await expect(rows(page)).toHaveCount(4);
  await page.locator("[data-list-toolbar]").getByRole("button", { name: "Več dejanj za seznam" }).click();
  await page.getByRole("button", { name: "Označi vse kot prebrano" }).click();
  await expect(page.getByRole("status").filter({ hasText: "4 pogovori so označeni kot prebrani." })).toBeVisible();
  expect(api.viewActions[0]!.body).toMatchObject({ action: "markRead", view: "inbox", unread: true });
  await expect(rows(page)).toHaveCount(4);
  await expect(page.locator("li[data-thread-id][data-unread]")).toHaveCount(0);
});

test("search results have the header checkbox but no view menu and no banner", async ({ page }) => {
  await page.goto("/mail/inbox?q=ponudba");
  await expect(rows(page).first()).toBeVisible();
  await expect(page.locator("[data-list-toolbar]").getByRole("button", { name: "Več dejanj za seznam" })).toHaveCount(0);
  await header(page).check();
  await expect(banner(page)).toHaveCount(0);
});
