import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

// TASK-061: "Odjava od prejemanja" next to the sender of a received message with List-Unsubscribe. Always asks first;
// one-click and mail are done by the api, a plain https page opens in a new tab without an opener.

const test = base.extend<{ errors: string[]; api: MockState }>({
  api: [async ({ page }, use) => use(await mockApi(page)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && !/Failed to load resource|Blocked script execution in 'about:srcdoc'/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const reader = (page: Page) => page.getByRole("region", { name: "Pogovor" });
const dialog = (page: Page) => page.getByRole("alertdialog");

/** Opens the fixture thread of `address` (its newest message is from that sender) and returns that message's id. */
async function open(page: Page, api: MockState, address: string): Promise<string> {
  const t = api.threads.threads.find((x) => x.participants[0]!.address === address && x.location === "inbox")!;
  const last = api.threads.detail(t.id)!.messages.at(-1)!;
  await page.goto(`/mail/inbox?thread=${t.id}`);
  await expect(reader(page).locator(`article[data-message-id="${last.id}"]`)).toBeVisible();
  return last.id;
}

test("one-click: asks, the api unsubscribes, the header then says so (also after a reload)", async ({ page, api }) => {
  const id = await open(page, api, "narocila@polica-primer.si");
  const article = reader(page).locator(`article[data-message-id="${id}"]`);
  const button = article.getByRole("button", { name: "Odjava od prejemanja sporočil pošiljatelja Spletna trgovina Polica" });
  await expect(button).toHaveText("Odjava od prejemanja");

  // Cancel sends nothing.
  await button.click();
  await expect(dialog(page)).toContainText("Se odjavim od prejemanja sporočil pošiljatelja Spletna trgovina Polica?");
  await dialog(page).getByRole("button", { name: "Prekliči" }).click();
  await expect(dialog(page)).toBeHidden();
  expect(api.unsubscribes).toEqual([]);

  await button.click();
  await expect(dialog(page)).toContainText("ne želite več prejemati");
  await dialog(page).getByRole("button", { name: "Odjavi me" }).click();
  await expect(page.getByText("Odjavljeni ste od prejemanja sporočil pošiljatelja Spletna trgovina Polica.")).toBeVisible();
  await expect(article.getByText("Odjavljeno od prejemanja")).toBeVisible();
  await expect(article.getByRole("button", { name: /Odjava od prejemanja/ })).toHaveCount(0);
  expect(api.unsubscribes.map((u) => [u.messageId, Boolean(u.csrf)])).toEqual([[id, true]]);

  await page.reload();
  await expect(reader(page).locator(`article[data-message-id="${id}"]`).getByText("Odjavljeno od prejemanja")).toBeVisible();
  expect(api.unsubscribes).toHaveLength(1);
});

test("a refused one-click shows an error and keeps the button for another try", async ({ page, api }) => {
  api.unsubscribeFails = 1;
  const id = await open(page, api, "narocila@polica-primer.si");
  const button = reader(page).locator(`article[data-message-id="${id}"]`).getByRole("button", { name: /^Odjava od prejemanja/ });
  await button.click();
  await dialog(page).getByRole("button", { name: "Odjavi me" }).click();
  await expect(page.getByText("Pošiljatelj odjave ni sprejel. Poskusite znova kasneje.")).toBeVisible();
  await expect(button).toBeEnabled();
  await button.click();
  await dialog(page).getByRole("button", { name: "Odjavi me" }).click();
  await expect(reader(page).getByText("Odjavljeno od prejemanja")).toBeVisible();
  expect(api.unsubscribes).toHaveLength(2);
});

test("mailto: the dialog names where the mail goes", async ({ page, api }) => {
  const id = await open(page, api, "obvestila@kurir-primer.si");
  await reader(page).locator(`article[data-message-id="${id}"]`).getByRole("button", { name: /^Odjava od prejemanja/ }).click();
  await expect(dialog(page)).toContainText("sporočilo za odjavo na odjava@kurir-primer.si");
  await dialog(page).getByRole("button", { name: "Odjavi me" }).click();
  await expect(page.getByText("Sporočilo za odjavo je poslano pošiljatelju Kurirska služba.")).toBeVisible();
  expect(api.unsubscribes.map((u) => u.messageId)).toEqual([id]);
});

test("a plain page opens in a new tab without an opener; the user's own message in the thread has no button", async ({ page, api, context }) => {
  await context.route("https://kd-primer.si/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>Odjava</title><p>ok</p>" }));
  const id = await open(page, api, "info@kd-primer.si");
  const t = api.threads.threads.find((x) => x.participants[0]!.address === "info@kd-primer.si" && x.location === "inbox")!;
  const own = api.threads.detail(t.id)!.messages.find((m) => m.ownCopy)!;
  await reader(page).getByRole("button", { name: /Hvala, se slišimo/ }).first().click();
  await expect(reader(page).locator(`article[data-message-id="${own.id}"]`)).toBeVisible();
  await expect(reader(page).locator(`article[data-message-id="${own.id}"]`).getByRole("button", { name: /Odjava od prejemanja/ })).toHaveCount(0);

  await reader(page).locator(`article[data-message-id="${id}"]`).getByRole("button", { name: /^Odjava od prejemanja/ }).click();
  await expect(dialog(page)).toContainText("odprla v novem zavihku");
  const [tab] = await Promise.all([context.waitForEvent("page"), dialog(page).getByRole("button", { name: "Odpri stran za odjavo" }).click()]);
  await tab.waitForLoadState();
  expect(tab.url()).toBe("https://kd-primer.si/odjava?u=fixture");
  expect(await tab.evaluate(() => window.opener)).toBeNull();
  await expect(reader(page).locator(`article[data-message-id="${id}"]`).getByText("Stran za odjavo odprta")).toBeVisible();
  expect(api.unsubscribes.map((u) => u.messageId)).toEqual([id]);
});
