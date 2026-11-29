import { expect, test as base } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/** TASK-017: changes from elsewhere (worker sync, another tab) reach an open tab through the event stream. */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{ live: true }, { option: true }],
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

const NEW_ID = "00000000-0000-4000-8000-000000009001";

test("new mail and a read elsewhere show in the open tab without a reload; counts follow", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  const list = page.getByRole("list", { name: "Prejeto", exact: true });
  await expect(list.getByRole("listitem").first()).toBeVisible();
  await expect.poll(() => api.streamOpens).toBeGreaterThan(0);
  const summary = page.getByRole("region", { name: "Prejeto" }).getByText(/neprebran/);
  await expect(summary).toHaveText("4 neprebrana");
  const navigations: string[] = [];
  page.on("framenavigated", (f) => f === page.mainFrame() && navigations.push(f.url()));

  // A new message arrives (the worker's sync): a thread and a change record.
  const template = api.threads.threads[0]!;
  api.threads.threads.push({ ...template, id: NEW_ID, subject: "Sinhronizirano v živo", lastMessageAt: new Date().toISOString(), unreadCount: 1, flagged: false });
  api.change("thread", NEW_ID);
  await expect(list.getByRole("listitem").first()).toContainText("Sinhronizirano v živo", { timeout: 5_000 });
  await expect(summary).toHaveText("5 neprebranih");
  if (!isMobile) await expect(page.locator("aside").getByRole("link", { name: /Prejeto/ }).first()).toContainText("5");

  // Read in another tab or client.
  api.threads.threads.find((t) => t.id === NEW_ID)!.unreadCount = 0;
  api.change("thread", NEW_ID);
  await expect(summary).toHaveText("4 neprebrana", { timeout: 5_000 });
  expect(navigations).toEqual([]); // never reloaded
  // Replays follow the cursor: after the first change the next replay starts at it.
  expect(api.syncQueries).toContain("c1");
});

test.describe("without a live stream", () => {
  test.use({ mockOptions: { live: false } });
  test("the app works as before and logs no error", async ({ page, api }) => {
    await page.goto("/mail/inbox");
    await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
    await expect.poll(() => api.streamOpens).toBeGreaterThan(0);
    expect(api.syncQueries).toEqual([]);
  });
});

test("open search results refresh with the stream: new matching mail appears (TASK-020)", async ({ page, api }) => {
  await page.goto("/mail/inbox?q=zivo");
  await expect(page.getByText("Ni zadetkov za »zivo«.")).toBeVisible();
  await expect.poll(() => api.streamOpens).toBeGreaterThan(0);
  const template = api.threads.threads[0]!;
  api.threads.threads.push({ ...template, id: NEW_ID, subject: "Sinhronizirano v živo", location: "inbox", lastMessageAt: new Date().toISOString(), unreadCount: 1, flagged: false });
  api.change("thread", NEW_ID);
  const results = page.getByRole("list", { name: "Rezultati iskanja", exact: true });
  await expect(results.locator(`li[data-thread-id="${NEW_ID}"]`)).toBeVisible();
});
