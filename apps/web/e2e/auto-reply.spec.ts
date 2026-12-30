import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/**
 * TASK-083 (ADR-091): Settings → Samodejni odgovor (on, days, text, mailboxes ticked, a mailbox's own text), the checks
 * before saving, and the bar on top of the list while it answers (Uredi, Izklopi). The api is mocked; synthetic text.
 */

const test = base.extend<{ api: MockState; errors: string[] }>({
  api: [async ({ page }, use) => use(await mockApi(page)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

async function openSection(page: Page) {
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
  await page.getByRole("button", { name: "Nastavitve" }).click();
  const section = page.getByRole("dialog", { name: "Nastavitve" }).getByRole("region", { name: "Samodejni odgovor" });
  await section.scrollIntoViewIfNeeded();
  return section;
}

test("switch on for one mailbox with its own text, days in the browser's zone; the bar turns it off", async ({ page, api }) => {
  const section = await openSection(page);
  const boxes = section.getByTestId("auto-reply-mailbox");
  const count = await boxes.count();
  expect(count).toBe(api.mailboxes.mailboxes.length);
  // Never set: every mailbox is ticked.
  for (let i = 0; i < count; i++) await expect(boxes.nth(i).getByRole("checkbox").first()).toBeChecked();

  // Checks before the api: no text.
  await section.getByTestId("auto-reply-enabled").check();
  await section.getByTestId("auto-reply-save").click();
  await expect(section.getByRole("alert")).toHaveText("Napišite sporočilo.");
  expect(api.autoReply.puts).toHaveLength(0);

  await section.getByTestId("auto-reply-subject").fill("Odsoten");
  await section.getByTestId("auto-reply-body").fill("Na dopustu do 6. 1.");
  const last = new Date(Date.now() + 5 * 86_400_000);
  const lastDay = `${last.getFullYear()}-${String(last.getMonth() + 1).padStart(2, "0")}-${String(last.getDate()).padStart(2, "0")}`;
  await section.getByTestId("auto-reply-last").fill(lastDay);
  // Only the first mailbox answers, with its own text.
  for (let i = 1; i < count; i++) await boxes.nth(i).getByRole("checkbox").first().uncheck();
  await boxes.nth(0).getByTestId("auto-reply-own").check();
  await expect(boxes.nth(0).getByTestId("auto-reply-own-body")).toHaveValue("Na dopustu do 6. 1.");
  await boxes.nth(0).getByTestId("auto-reply-own-body").fill("Za nujne zadeve: 041 000 000.");
  await section.getByTestId("auto-reply-save").click();
  await expect(section.getByRole("status")).toHaveText("Shranjeno. Samodejni odgovor je vklopljen.");

  const put = api.autoReply.puts.at(-1)!;
  expect(put.body).toMatchObject({
    enabled: true,
    startsAt: null,
    subject: "Odsoten",
    body: "Na dopustu do 6. 1.",
    mailboxes: [{ mailboxId: api.mailboxes.mailboxes[0]!.id, subject: "Odsoten", body: "Za nujne zadeve: 041 000 000." }],
  });
  // The end is the local midnight after the last day.
  expect(put.body.endsAt).toBe(new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1).toISOString());

  await page.keyboard.press("Escape");
  const bar = page.getByTestId("auto-reply-bar");
  await expect(bar).toContainText("Samodejni odgovor je vklopljen");
  await bar.getByRole("button", { name: "Izklopi" }).click();
  await expect(bar).toHaveCount(0);
  expect(api.autoReply.puts.at(-1)!.body).toMatchObject({ enabled: false, subject: "Odsoten" });
});

test("Uredi on the bar opens the section; the form shows the stored setting", async ({ page, api }) => {
  const id = api.mailboxes.mailboxes[0]!.id;
  api.autoReply.value = { enabled: true, startsAt: null, endsAt: null, subject: "Away", body: "Back soon.", mailboxes: [{ mailboxId: id, subject: null, body: null }], active: true };
  await page.goto("/mail/inbox");
  await page.getByTestId("auto-reply-bar").getByRole("button", { name: "Uredi" }).click();
  const section = page.getByRole("dialog", { name: "Nastavitve" }).getByRole("region", { name: "Samodejni odgovor" });
  await expect(section.getByTestId("auto-reply-enabled")).toBeChecked();
  await expect(section.getByTestId("auto-reply-body")).toHaveValue("Back soon.");
  await expect(section.getByTestId("auto-reply-mailbox").first().getByRole("checkbox").first()).toBeChecked();
});
