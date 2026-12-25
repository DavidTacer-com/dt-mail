import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";
import type { Folder } from "../app/_lib/api/types";

/** TASK-020-2: search in the list area, the URL's `q`, empty and no-results states. Fixture mail only (synthetic). */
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
/** The visible search field (the phone header's or the list pane's). */
const field = (page: Page, name = "Išči po pošti") => page.getByRole("searchbox", { name }).locator("visible=true");
const results = (page: Page, name = "Rezultati iskanja") => page.getByRole("list", { name, exact: true }).getByRole("listitem");
const title = (page: Page) => page.locator("#list-title");

test("typing searches after a pause, the URL keeps q, Back and Forward move between list and results, × leaves", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await expect(title(page)).toHaveText("Prejeto");
  await field(page).pressSequentially("obracun", { delay: 40 });
  await expect(page).toHaveURL(/\/mail\/inbox\?q=obracun$/);
  await expect(title(page)).toHaveText("Rezultati iskanja");
  await expect(results(page)).not.toHaveCount(0);
  // The searched word is marked (diacritics ignored), in ink and weight only.
  await expect(results(page).first().locator("mark").first()).toHaveText(/^obračun$/i);
  for (const subject of await results(page).allInnerTexts()) expect(subject.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()).toContain("obracun");
  // Debounced: one request for the whole word, not one per letter; the browser's zone goes along.
  await expect.poll(() => api.searchQueries.map((q) => q.get("q"))).toEqual(["obracun"]);
  expect(api.searchQueries[0]!.get("tz")).toBeTruthy();
  expect(api.searchQueries[0]!.has("mailboxId")).toBe(false);

  // Reload keeps the search and the field's text.
  await page.reload();
  await expect(title(page)).toHaveText("Rezultati iskanja");
  await expect(field(page)).toHaveValue("obracun");

  await page.goBack();
  await expect(page).toHaveURL(/\/mail\/inbox$/);
  await expect(title(page)).toHaveText("Prejeto");
  await expect(field(page)).toHaveValue("");
  await page.goForward();
  await expect(title(page)).toHaveText("Rezultati iskanja");
  await expect(field(page)).toHaveValue("obracun");

  await page.getByRole("button", { name: "Zapri iskanje" }).click();
  await expect(page).toHaveURL(/\/mail\/inbox$/);
  await expect(title(page)).toHaveText("Prejeto");
  await expect(field(page)).toHaveValue("");
});

test("Enter searches at once; a refined query replaces the history entry instead of adding one", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await field(page).fill("pogodba");
  await field(page).press("Enter");
  await expect(page).toHaveURL(/\?q=pogodba$/);
  await expect(results(page)).not.toHaveCount(0);
  await field(page).fill("pogodba podpisana");
  await field(page).press("Enter");
  await expect(page).toHaveURL(/\?q=pogodba\+podpisana$/);
  await expect.poll(() => api.searchQueries.map((q) => q.get("q"))).toEqual(["pogodba", "pogodba podpisana"]);
  await page.goBack();
  await expect(page).toHaveURL(/\/mail\/inbox$/);
});

test("no results and the empty state with the operators; Escape leaves", async ({ page }) => {
  await page.goto("/mail/inbox");
  await field(page).fill("zzzneobstaja");
  await field(page).press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "Ni zadetkov." })).toBeVisible();
  await expect(page.getByText("Za »zzzneobstaja«")).toBeVisible();
  // TASK-080: nothing in the open view; the way to every folder, and from there to Trash.
  await expect(page.getByText("Iskali smo samo v tej mapi.", { exact: false })).toBeVisible();
  await page.getByRole("status").getByRole("link", { name: "Išči v vseh mapah" }).click();
  await expect(page).toHaveURL(/\/mail\/inbox\?q=zzzneobstaja&all=1$/);
  await expect(page.getByRole("link", { name: "Išči tudi v Smetnjaku" })).toHaveAttribute("href", "/mail/inbox?q=zzzneobstaja+in%3Atrash&all=1");
  await field(page).fill("");
  await field(page).press("Enter");
  await expect(page).toHaveURL(/\?q=&all=1$/);
  await expect(page.getByText("Kaj iščete?")).toBeVisible();
  await expect(title(page)).toHaveText("Iskanje");
  await expect(page.getByText(/from:ana/)).toBeVisible();
  await field(page).press("Escape");
  await expect(title(page)).toHaveText("Prejeto");
});

test("a result opens with q kept; closing it returns to the results", async ({ page, isMobile }) => {
  await page.goto("/mail/inbox?q=obracun");
  const first = results(page).first();
  const id = (await first.getAttribute("data-thread-id"))!;
  await first.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`\\?q=obracun&thread=${id}$`));
  if (!isMobile) {
    // Wide screens show the results next to the conversation.
    await expect(results(page)).not.toHaveCount(0);
    await expect(title(page)).toHaveText("Rezultati iskanja");
    return;
  }
  await page.getByRole("button", { name: "Nazaj na seznam" }).click();
  await expect(page).toHaveURL(/\/mail\/inbox\?q=obracun$/);
  await expect(title(page)).toHaveText("Rezultati iskanja");
});

test("follows the mailbox scope", async ({ page, api }) => {
  await page.goto(`/mail/inbox?mailbox=${EVA}`);
  await field(page).fill("a");
  await field(page).press("Enter");
  await expect(page).toHaveURL(new RegExp(`\\?mailbox=${EVA}&q=a$`));
  await expect(results(page)).not.toHaveCount(0);
  await expect.poll(() => api.searchQueries.at(-1)?.get("mailboxId")).toBe(EVA);
  for (const id of await page.locator("li[data-thread-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id"))))
    expect(api.threads.threads.find((t) => t.id === id)!.mailboxId).toBe(EVA);
});

test("Delete on a result removes it from the results and moves it to Trash", async ({ page, api, isMobile }) => {
  test.skip(isMobile, "hover actions are a desktop pointer feature");
  await page.goto("/mail/inbox?q=a");
  const row = results(page).first();
  const id = (await row.getAttribute("data-thread-id"))!;
  await row.hover();
  await row.getByRole("button", { name: /^Izbriši:/ }).click();
  await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(0);
  expect(api.actions.at(-1)).toMatchObject({ threadIds: [id], action: "trash" });
  expect(api.threads.threads.find((t) => t.id === id)!.location).toBe("trash");
});

const scope = (page: Page) => page.locator("[data-search-scope]");

test("TASK-080: a search in Sent finds only Sent; »Išči v vseh mapah« widens it and back", async ({ page, api, isMobile }) => {
  await page.goto("/mail/sent");
  await expect(title(page)).toHaveText("Poslano");
  await field(page).fill("a");
  await field(page).press("Enter");
  await expect(page).toHaveURL(/\/mail\/sent\?q=a$/);
  await expect(results(page)).not.toHaveCount(0);
  await expect.poll(() => api.searchQueries.at(-1)?.get("view")).toBe("sent");
  await expect(scope(page)).toContainText("Samo v »Poslano«");
  const ids = () => page.locator("li[data-thread-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")!));
  const inSent = await ids();
  for (const id of inSent) expect(api.threads.threads.find((t) => t.id === id)!.sent).toBe(true);
  // The view stays marked in the sidebar while searching in it.
  if (!isMobile) await expect(page.locator("aside").getByRole("link", { name: /^Poslano/ })).toHaveAttribute("aria-current", "page");

  await scope(page).getByRole("link", { name: "Išči v vseh mapah" }).click();
  await expect(page).toHaveURL(/\/mail\/sent\?q=a&all=1$/);
  await expect(scope(page)).toContainText("V vseh mapah");
  await expect.poll(() => api.searchQueries.at(-1)?.has("view")).toBe(false);
  await expect.poll(async () => (await ids()).some((id) => !api.threads.threads.find((t) => t.id === id)!.sent)).toBe(true);
  if (!isMobile) await expect(page.locator("aside").getByRole("link", { name: /^Poslano/ })).not.toHaveAttribute("aria-current", "page");
  // Refining keeps every folder; a new search from the view starts in the view again.
  await field(page).fill("ab");
  await field(page).press("Enter");
  await expect(page).toHaveURL(/\/mail\/sent\?q=ab&all=1$/);

  await scope(page).getByRole("link", { name: "Samo v »Poslano«" }).click();
  await expect(page).toHaveURL(/\/mail\/sent\?q=ab$/);
  await expect.poll(() => api.searchQueries.at(-1)?.get("view")).toBe("sent");
});

test("TASK-080: a search in a user folder stays in that folder", async ({ page, api }) => {
  const mailbox = "00000000-0000-4000-8000-000000000101";
  const folder = api.threads.createFolder({ mailboxId: mailbox, name: "Projekti" }) as Folder;
  const moved = api.threads.threads.filter((t) => t.mailboxId === mailbox && t.location === "inbox").slice(0, 2);
  api.threads.moveToFolder(moved.map((t) => t.id), folder.id);
  const word = moved[0]!.subject!.split(/\s+/)[0]!;
  await page.goto(`/mail/folder?mailbox=${mailbox}&folder=${folder.id}`);
  await expect(title(page)).toHaveText("Projekti");
  await field(page).fill(word);
  await field(page).press("Enter");
  await expect(page).toHaveURL(new RegExp(`/mail/folder\\?mailbox=${mailbox}&folder=${folder.id}&q=`));
  await expect(title(page)).toHaveText("Rezultati iskanja");
  await expect(scope(page)).toContainText("Samo v »Projekti«");
  await expect(results(page)).not.toHaveCount(0);
  const last = api.searchQueries.at(-1)!;
  expect(last.get("view")).toBe("folder");
  expect(last.get("folderId")).toBe(folder.id);
  for (const id of await page.locator("li[data-thread-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread-id")!)))
    expect(api.threads.threads.find((t) => t.id === id)!.folder).toBe(folder.id);
  // Leaving the search returns to the folder, not to the Inbox.
  await page.getByRole("button", { name: "Zapri iskanje" }).click();
  await expect(page).toHaveURL(new RegExp(`/mail/folder\\?mailbox=${mailbox}&folder=${folder.id}$`));
  await expect(title(page)).toHaveText("Projekti");
});

test("English", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dt.locale", "en"));
  await page.goto("/mail/inbox");
  await field(page, "Search mail").fill("zzznothing");
  await field(page, "Search mail").press("Enter");
  await expect(title(page)).toHaveText("Search results");
  await expect(page.getByText("No results.")).toBeVisible();
  await expect(page.getByText("For “zzznothing”")).toBeVisible();
  await expect(page.getByRole("button", { name: "Close search" })).toBeVisible();
});
