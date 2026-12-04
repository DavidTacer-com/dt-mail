import { expect, test as base } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/** TASK-050: the user's own message shows its remote images at once; a received one in the same thread stays blocked. */
const test = base.extend<{ errors: string[]; api: MockState }>({
  api: [async ({ page }, use) => use(await mockApi(page)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Blocked script execution in 'about:srcdoc'") && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const reader = (page: import("@playwright/test").Page) => page.getByRole("region", { name: "Pogovor" });

test("own copy renders its remote images; a received one in the same thread stays blocked, a forged own From included", async ({ page, api }) => {
  const t = api.threads.threads[2]!; // three messages: received, own (k=1), received (latest)
  const detail = api.threads.detail(t.id)!;
  // The latest message is received but forges the user's own address in From: isSelf true, ownCopy false (not in Sent).
  const forged = { ...detail.messages.at(-1)!, from: detail.messages[1]!.from, isSelf: true, ownCopy: false, hasRemoteImages: true };
  const withImages = { ...detail, messages: [detail.messages[0]!, { ...detail.messages[1]!, hasRemoteImages: true }, forged] };
  expect(withImages.messages.map((m) => [m.isSelf, m.ownCopy])).toEqual([[false, false], [true, true], [true, false]]);
  await page.route(new RegExp(`/api/v1/threads/${t.id}$`), (route) => route.fulfill({ json: withImages }));
  await page.route(/\/api\/v1\/messages\/[0-9a-f-]{36}\/body/, (route) => {
    const url = new URL(route.request().url());
    const shown = url.searchParams.get("images") === "shown";
    const img = shown
      ? `<img src="${url.origin}/api/v1/img/fixture-token" alt="Logotip podpisa" width="120" height="40">`
      : `<img data-dt-src="https://logo.primer.si/l.png" alt="Logotip podpisa" width="120" height="40">`;
    return route.fulfill({ json: { state: "fetched", text: null, html: `<p>Pozdravljeni</p><p>${img}</p>`, remoteImages: 1, truncated: false } });
  });
  await page.goto(`/mail/inbox?thread=${t.id}`);
  await expect(reader(page).getByText("3 sporočila")).toBeVisible();
  // The latest message (received, forged own From): blocked, with the banner.
  await expect(reader(page).getByText("Zunanje slike so skrite")).toHaveCount(1);
  expect(api.imageLoads).toEqual([]);
  // Open the own message: its images load without asking and it shows no banner.
  await reader(page).getByRole("button", { name: /Hvala, se slišimo/ }).click();
  await expect(reader(page).getByRole("article")).toHaveCount(2);
  await expect.poll(() => api.imageLoads.length).toBe(1);
  await expect(reader(page).getByText("Zunanje slike so skrite")).toHaveCount(1);
  const frames = page.frameLocator('iframe[title^="Vsebina sporočila"]');
  await expect(frames.getByRole("img", { name: "Logotip podpisa" })).toHaveCount(1);
});
