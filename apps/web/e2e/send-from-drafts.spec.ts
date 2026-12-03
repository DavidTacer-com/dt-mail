import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/**
 * TASK-047 (Owner, iPhone): a draft sent from the conversation opened in Osnutki left Drafts, and the page behind the
 * toast said "Pogovora ni bilo mogoče najti." Now the view goes back to its list (as Gmail), undo brings the draft back, a
 * conversation that is gone says so calmly, and only a real failure is an error. Synthetic fixtures only.
 */
const test = base.extend<{ errors: string[]; api: MockState }>({
  api: [
    async ({ page }, use) => {
      await page.clock.install();
      await use(await mockApi(page));
    },
    { auto: true },
  ],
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

const composer = (page: Page) => page.locator('[role="dialog"], [role="region"]:not([aria-label="Pogovor"])').filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) });
const toast = (page: Page) => page.locator('[role="status"], [role="alert"]').filter({ has: page.getByRole("button", { name: "Zapri" }) });
const reader = (page: Page) => page.getByRole("region", { name: "Pogovor" });
const list = (page: Page) => page.getByRole("list", { name: "Osnutki", exact: true });
const NOT_FOUND = "Pogovora ni bilo mogoče najti.";

async function advance(page: Page, api: MockState, ms: number) {
  api.skew += ms;
  await page.clock.fastForward(ms);
}

/** A new message saved as a draft: its conversation holds only that draft (the api's shape). */
function newDraft(api: MockState) {
  const draft = api.drafts.create({
    mailboxId: api.threads.threads[0]!.mailboxId, to: [{ name: null, address: "ana@primer.si" }], cc: [], bcc: [], subject: "Osnutek za sestanek",
    html: "<p>Pozdravljeni</p>", text: "Pozdravljeni", attachmentIds: [], replyToMessageId: null, forwardOfMessageId: null,
  });
  return { draft, thread: api.threads.addDraftThread(draft, Date.now() + 60_000) };
}

/** Opens the draft's conversation from the Osnutki list and sends it from its composer. */
async function sendFromDrafts(page: Page, threadId: string) {
  await page.goto("/mail/drafts");
  const row = page.locator(`li[data-thread-id="${threadId}"]`);
  await row.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`thread=${threadId}`));
  await reader(page).getByRole("button", { name: "Nadaljuj z urejanjem" }).click();
  const c = composer(page).last();
  await expect(c.getByRole("textbox", { name: "Zadeva" })).toHaveValue("Osnutek za sestanek");
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(toast(page)).toContainText("Sporočilo bo poslano.");
  return row;
}

test("sending a new-message draft opened in Osnutki lands on the Osnutki list, with no error", async ({ page, api, isMobile }) => {
  const { thread } = newDraft(api);
  const row = await sendFromDrafts(page, thread.id);
  // At once: the conversation is closed, the list of Osnutki is what is behind the toast.
  await expect(page).not.toHaveURL(/thread=/);
  await expect(page.getByRole("heading", { level: 1, name: "Osnutki" })).toBeVisible();
  await expect(list(page)).toBeVisible();
  if (!isMobile) await expect(page.getByRole("region", { name: "Izberite pogovor" })).toBeVisible();
  // Through the undo window and the send itself: the draft leaves Osnutki and nothing says "not found".
  await advance(page, api, 12_000);
  await expect(toast(page)).toContainText("Sporočilo je poslano.");
  await expect(row).toHaveCount(0);
  await expect(page).not.toHaveURL(/thread=/);
  await expect(page.getByText(NOT_FOUND)).toHaveCount(0);
  await expect(page.getByRole("alert").filter({ hasText: "Pogovor" })).toHaveCount(0);
  await expect(page.getByText("Pogovor ni več na voljo")).toHaveCount(0);
});

test("undo brings the draft back and it opens again in a composer", async ({ page, api }) => {
  const { thread } = newDraft(api);
  const row = await sendFromDrafts(page, thread.id);
  await expect(page).not.toHaveURL(/thread=/);
  await advance(page, api, 3_000);
  await toast(page).getByRole("button", { name: "Razveljavi pošiljanje" }).click();
  await expect(toast(page)).toContainText("Pošiljanje je preklicano. Osnutek je spet odprt.");
  await expect(composer(page).last().getByRole("textbox", { name: "Zadeva" })).toHaveValue("Osnutek za sestanek");
  expect(api.cancels).toHaveLength(1);
  // Nothing went out, the draft is still in Osnutki and its conversation still opens.
  await advance(page, api, 15_000);
  await expect(row).toHaveCount(1);
  await expect(page.getByText(NOT_FOUND)).toHaveCount(0);
  // The reopened composer is the page on a phone: close it (nothing changed, nothing to save), then open the row.
  await composer(page).last().getByRole("button", { name: "Zapri" }).click();
  await expect(composer(page)).toHaveCount(0);
  await row.getByRole("link").click();
  await expect(reader(page).getByRole("heading", { level: 2, name: "Osnutek za sestanek" })).toBeVisible();
});

test("a reply sent from a conversation opened in Osnutki keeps the conversation, no not-found", async ({ page, api }) => {
  // A three-message Inbox conversation whose last message is a reply draft (the fixture draft).
  const reply = api.threads.threads[2]!;
  reply.draftCount = 1;
  await page.goto(`/mail/drafts?thread=${reply.id}`);
  await reader(page).getByRole("button", { name: "Nadaljuj z urejanjem" }).click();
  await composer(page).last().getByRole("button", { name: "Pošlji" }).click();
  await expect(toast(page)).toContainText("Sporočilo bo poslano.");
  await advance(page, api, 12_000);
  await expect(toast(page)).toContainText("Sporočilo je poslano.");
  // Still valid in the Inbox: it stays open and shows its conversation.
  await expect(reader(page).getByRole("heading", { level: 2 })).toBeVisible();
  await expect(page.getByText(NOT_FOUND)).toHaveCount(0);
  await expect(page.getByText("Pogovor ni več na voljo")).toHaveCount(0);
});

test("a conversation that no longer exists says so calmly, with a way back", async ({ page, api }) => {
  const gone = api.threads.threads[3]!;
  const id = gone.id;
  await page.goto(`/mail/inbox?thread=${id}`);
  await expect(reader(page).getByRole("heading", { level: 2 })).toBeVisible();
  // Deleted elsewhere while it is open: the next fetch answers 404.
  api.threads.threads.splice(api.threads.threads.indexOf(gone), 1);
  await page.reload();
  const note = reader(page).getByRole("status");
  await expect(note).toContainText("Pogovor ni več na voljo");
  await expect(reader(page).getByRole("alert")).toHaveCount(0);
  await expect(page.getByText(NOT_FOUND)).toHaveCount(0);
  await note.getByRole("button", { name: "Nazaj na seznam" }).click();
  await expect(page).not.toHaveURL(/thread=/);
  await expect(page.getByRole("list", { name: "Prejeto", exact: true })).toBeVisible();
});

test("a real failure (500) is still an error, with a retry", async ({ page, api }) => {
  const id = api.threads.threads[3]!.id;
  let fail = true;
  await page.route(new RegExp(`/api/v1/threads/${id}$`), (route) => (fail ? route.fulfill({ status: 500, json: { error: { code: "internal", message: "x", requestId: "00000000-0000-4000-8000-000000000000" } } }) : route.fallback()));
  await page.goto(`/mail/inbox?thread=${id}`);
  const alert = reader(page).getByRole("alert");
  await expect(alert).toContainText("Pogovora ni bilo mogoče naložiti.");
  await expect(page.getByText("Pogovor ni več na voljo")).toHaveCount(0);
  fail = false;
  await alert.getByRole("button", { name: "Poskusi znova" }).click();
  await expect(reader(page).getByRole("heading", { level: 2 })).toBeVisible();
});
