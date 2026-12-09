import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

const test = base.extend<{ errors: string[]; api: MockState }>({
  api: [async ({ page }, use) => use(await mockApi(page)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      // Chromium logs "Blocked script execution in 'about:srcdoc'" when the test runner probes the sandboxed mail frame
      // (no script is in these bodies); that line is the sandbox working, not an app error.
      page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Blocked script execution in 'about:srcdoc'") && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const rows = (page: Page) => page.getByRole("list", { name: "Prejeto" }).getByRole("listitem");
const reader = (page: Page) => page.getByRole("region", { name: "Pogovor" });

test("opening an unread conversation shows it and marks it read without a toast", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  const first = rows(page).first();
  const id = await first.getAttribute("data-thread-id");
  await first.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`thread=${id}`));
  await expect(reader(page).getByRole("heading", { level: 2 })).toHaveText("Ponudba za prenovo pisarne – popravljena različica");
  await expect.poll(() => api.actions.at(-1)).toMatchObject({ action: "markRead", threadIds: [id] });
  await expect(page.getByRole("status")).not.toContainText("Označeno");
});

test("remote images stay blocked until asked, then load through our proxy", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await rows(page).first().getByRole("link").click();
  const frame = page.frameLocator('iframe[title^="Vsebina sporočila"]');
  await expect(frame.getByText("Sejna miza je zdaj krajša")).toBeVisible();
  await expect(reader(page).getByText("Zunanje slike so skrite")).toBeVisible();
  expect(api.imageLoads).toEqual([]);
  await reader(page).getByRole("button", { name: "Prikaži slike" }).click();
  await expect.poll(() => api.imageLoads.length).toBe(1);
  await expect(reader(page).getByText("Zunanje slike so skrite")).toHaveCount(0);
  await expect(frame.getByRole("img", { name: "Tloris pisarne" })).toBeVisible();
});

test("older read messages are collapsed and open on click; text mail keeps its lines", async ({ page, api }) => {
  const t = api.threads.threads[2]!; // three messages
  await page.goto(`/mail/inbox?thread=${t.id}`);
  await expect(reader(page).getByText("3 sporočila")).toBeVisible();
  await expect(reader(page).getByRole("article")).toHaveCount(1);
  const collapsed = reader(page).getByRole("button", { name: /Pošiljam še nekaj podrobnosti/ });
  await expect(collapsed).toBeVisible();
  await collapsed.click();
  await expect(reader(page).getByRole("article")).toHaveCount(2);
  await expect(reader(page).getByText("Lep pozdrav").first()).toBeVisible();
});

test("several unread messages all stay open after being marked read", async ({ page, api }) => {
  const t = api.threads.threads[2]!; // three messages
  t.unreadCount = 3;
  await page.goto(`/mail/inbox?thread=${t.id}`);
  await expect(reader(page).getByRole("article")).toHaveCount(3);
  await expect.poll(() => api.actions.at(-1)?.action).toBe("markRead");
  await page.waitForTimeout(500); // the thread refetches after the action
  await expect(reader(page).getByRole("article")).toHaveCount(3);
});

test("focus lands on the subject when a conversation opens, and Back does not reopen it", async ({ page, isMobile }) => {
  await page.goto("/mail/inbox");
  await rows(page).first().getByRole("link").click();
  await expect(reader(page).getByRole("heading", { level: 2 })).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(/\/mail\/inbox$/);
  await rows(page).first().getByRole("link").click();
  await expect(reader(page).getByRole("heading", { level: 2 })).toBeFocused();
  await page.keyboard.press("Escape");
  if (isMobile) {
    // A single pane: Escape closes the conversation back to the list (TASK-021b).
    await expect(page).toHaveURL(/\/mail\/inbox$/);
    await expect(rows(page).first().getByRole("checkbox")).toBeFocused();
  } else {
    // Side by side the list is already there: Escape leaves the conversation open.
    const close = reader(page).getByRole("button", { name: /Nazaj na seznam|Arhiviraj/ }).first();
    await expect(close).toBeVisible();
  }
});

test("archive from the conversation opens the next one and removes the row (TASK-035-1)", async ({ page, api, isMobile }) => {
  test.skip(isMobile, "phones go back to the list (open-next.spec.ts)");
  await page.goto("/mail/inbox");
  const first = rows(page).first();
  const id = await first.getAttribute("data-thread-id");
  const next = await rows(page).nth(1).getAttribute("data-thread-id");
  await first.getByRole("link").click();
  await reader(page).getByRole("button", { name: "Arhiviraj" }).click();
  await expect(page).toHaveURL(new RegExp(`thread=${next}$`));
  await expect(page.locator(`li[data-thread-id="${id}"]`)).toHaveCount(0);
  expect(api.threads.threads.find((t) => t.id === id)!.location).toBe("archive");
});

test("attachments are listed with name and size", async ({ page }) => {
  await page.goto("/mail/inbox");
  await rows(page).first().getByRole("link").click();
  const files = reader(page).getByRole("region", { name: "Priponke" });
  await expect(files).toContainText("Ponudba_v2.pdf");
  await expect(files).toContainText("254 KB");
  const download = page.waitForEvent("download");
  await files.getByRole("link", { name: /Ponudba_v2\.pdf/ }).click();
  expect((await download).suggestedFilename()).toBe("Ponudba_v2.pdf");
});

test("image attachments show a thumbnail from the session preview and open the preview (TASK-053)", async ({ page, api }) => {
  const t = api.threads.threads[4]!; // flagged, with attachments
  await page.goto(`/mail/inbox?thread=${t.id}`);
  const files = reader(page).getByRole("region", { name: "Priponke" });
  await expect(files).toContainText("Tloris.png");
  await expect.poll(() => api.imageLoads.some((p) => p.startsWith("/api/v1/attachments/30000000") && p.endsWith("/preview"))).toBe(true);
  // No new-tab link to a signed inline URL any more: the card opens the preview in the app.
  await expect(files.getByRole("link", { name: "Predogled" })).toHaveCount(0);
  await files.getByRole("button", { name: "Predogled Tloris.png" }).click();
  await expect(page.getByRole("dialog", { name: "Predogled priponke Tloris.png" })).toBeVisible();
});

test("on phones the conversation replaces the list and Back returns", async ({ page, isMobile }) => {
  test.skip(!isMobile, "phone layout");
  await page.goto("/mail/inbox");
  await rows(page).first().getByRole("link").click();
  await expect(page.getByRole("list", { name: "Prejeto" })).toBeHidden();
  await reader(page).getByRole("button", { name: "Nazaj na seznam" }).click();
  await expect(page.getByRole("list", { name: "Prejeto" })).toBeVisible();
  await page.goBack(); // Back after closing must not reopen the conversation
  await expect(page).not.toHaveURL(/thread=/);
});

test("an unknown conversation says so, calmly (TASK-047)", async ({ page, errors }) => {
  await page.goto("/mail/inbox?thread=00000000-0000-4000-8000-00000000ffff");
  await expect(reader(page).getByRole("status")).toContainText("Pogovor ni več na voljo");
  await expect(reader(page).getByRole("alert")).toHaveCount(0);
  errors.length = 0; // the browser logs the 404
});
