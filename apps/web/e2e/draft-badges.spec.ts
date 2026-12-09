import { expect, test as base } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/**
 * TASK-054: a draft is marked "Osnutek" (word + red outline, not colour alone) in the open conversation's collapsed row,
 * in its expanded header and in the thread list row, in every view; a conversation without a draft shows none.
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
const WITH = T(2); // three messages, the newest becomes the user's draft
const WITHOUT = T(1);
const reader = (page: import("@playwright/test").Page) => page.getByRole("region", { name: "Pogovor" });
const row = (page: import("@playwright/test").Page, id: string) => page.locator(`li[data-thread-id="${id}"]`);

test("the list row of a conversation with a draft carries the badge, in the inbox too; one without has none", async ({ page, api }) => {
  api.threads.threads.find((t) => t.id === WITH)!.draftCount = 1;
  await page.goto("/mail/inbox");
  await expect(row(page, WITH).locator("[data-draft-badge]")).toHaveText("Osnutek");
  await expect(row(page, WITHOUT).locator("[data-draft-badge]")).toHaveCount(0);
});

test("open conversation: the draft shows the badge expanded and, folded to one line, collapsed; other messages none", async ({ page, api }) => {
  api.threads.threads.find((t) => t.id === WITH)!.draftCount = 1;
  await page.goto(`/mail/inbox?thread=${WITH}`);
  // The newest message (the draft) opens by default; the older two are one-line rows without a badge.
  const article = reader(page).locator("article").filter({ has: page.locator("[data-draft-badge]") });
  await expect(article.locator("header [data-draft-badge]")).toHaveText("Osnutek");
  await expect(article.getByRole("button", { name: "Nadaljuj z urejanjem" })).toBeVisible();
  const folded = reader(page).locator("button[data-message-id][aria-expanded=false]");
  const before = await folded.count();
  expect(before).toBeGreaterThan(0);
  await expect(reader(page).locator("button[data-message-id] [data-draft-badge]")).toHaveCount(0);

  // Fold the draft to its row: the badge stays, before the snippet, and is part of the button's accessible name.
  await article.locator("button[data-toggle]").click();
  const draftRow = folded.filter({ has: page.locator("[data-draft-badge]") });
  await expect(folded).toHaveCount(before + 1);
  await expect(draftRow).toHaveCount(1);
  await expect(draftRow).toContainText("jaz");
  await expect(draftRow).toHaveAccessibleName(/Osnutek/);
  await expect(reader(page).locator("[data-draft-badge]")).toHaveCount(1);
});

test("a conversation without a draft shows no badge in the reading pane, open or folded", async ({ page }) => {
  await page.goto(`/mail/inbox?thread=${WITHOUT}`);
  await expect(reader(page).getByRole("heading", { level: 3 }).first()).toBeVisible();
  await expect(reader(page).locator("[data-draft-badge]")).toHaveCount(0);
  await reader(page).locator("article button[data-toggle]").first().click();
  await expect(reader(page).locator("button[data-message-id][aria-expanded=false]")).not.toHaveCount(0);
  await expect(reader(page).locator("[data-draft-badge]")).toHaveCount(0);
});
