import { expect, test as base, type Page } from "@playwright/test";
import { fixtureDetail, fixtureInvitation } from "../app/_lib/api/fixtures";
import type { AttachmentMeta, Invitation } from "../app/_lib/api/types";
import { mockApi, type MockState } from "./mock-api";

// Meeting invitations (TASK-063, ADR-081): the card above the message, Accept / Tentative / Decline through the outbox
// with the undo window, a changed answer, a cancellation and a REPLY. The reader is in New York, the organizer in
// Ljubljana. Every invitation is synthetic.

const ICS: AttachmentMeta = {
  id: "70000000-0000-4000-8000-000000000001", filename: "invite.ics", mime: "text/calendar", size: 1_200, inline: false, contentId: null,
  downloadUrl: "/api/v1/attachments/70000000-0000-4000-8000-000000000001/content?disposition=attachment&t=fixture-token", previewUrl: null, previewKind: null,
};

/** A thread whose latest message is someone else's, not a draft, in the Inbox. */
const pick = (api: MockState) =>
  api.threads.threads.find((x) => {
    const last = fixtureDetail(x).messages.at(-1)!;
    return !last.draft && !last.isSelf && x.location === "inbox";
  })!;

const test = base.extend<{ api: MockState; thread: string; message: string; invite: (over?: Partial<Invitation>) => void }>({
  api: [
    async ({ page }, use) => {
      await page.clock.install();
      const target = { id: "" };
      const state = await mockApi(page, { extraAttachments: (id) => (id === target.id ? [ICS] : []) });
      target.id = pick(state).id;
      await use(state);
    },
    { auto: true },
  ],
  thread: async ({ api }, use) => use(pick(api).id),
  message: async ({ api }, use) => use(fixtureDetail(pick(api)).messages.at(-1)!.id),
  invite: async ({ api, message }, use) =>
    use((over = {}) => void api.invitations.invitations.set(message, fixtureInvitation({ recurrence: { kind: "simple", freq: "weekly", interval: 2, byDay: ["MO", "WE"], count: null, until: null }, ...over }))),
});
test.use({ timezoneId: "America/New_York" });

const card = (page: Page) => page.locator("section[data-invitation]");
const toast = (page: Page) => page.locator('[role="status"], [role="alert"]').filter({ has: page.getByRole("button", { name: "Zapri" }) });

async function advance(page: Page, api: MockState, ms: number) {
  api.skew += ms;
  await page.clock.fastForward(ms);
}

test("the card shows the event in the reader's zone with the organizer's time, people, place and recurrence", async ({ page, thread, invite }) => {
  invite();
  await page.goto(`/mail/inbox?thread=${thread}`);
  const c = card(page);
  await expect(c.getByRole("heading", { name: "Pregled ponudbe za sejno sobo" })).toBeVisible();
  await expect(c).toContainText("04:00–05:00");
  await expect(c).toContainText("Po času organizatorja:");
  await expect(c).toContainText("10:00–11:00 (Europe/Ljubljana)");
  await expect(c).toContainText("Sejna soba, 2. nadstropje");
  await expect(c).toContainText("Organizator: Mojca Primer · 3 povabljenci");
  await expect(c).toContainText("Vsaka 2 tedna: ponedeljek in sreda");
  await expect(c.getByRole("group", { name: "Se boste udeležili?" }).getByRole("button")).toHaveText(["Sprejmi", "Morda", "Zavrni"]);
  await expect(c.getByRole("link", { name: "Dodaj v koledar" })).toHaveAttribute("href", /\/attachments\/70000000-0000-4000-8000-000000000001\/content/);
  const google = c.getByRole("link", { name: "Odpri v Google Koledarju" });
  await expect(google).toHaveAttribute("target", "_blank");
  await expect(google).toHaveAttribute("rel", "noopener noreferrer");
  const href = new URL((await google.getAttribute("href"))!);
  expect(href.searchParams.get("dates")).toBe("20261216T090000Z/20261216T100000Z");
  expect(href.searchParams.get("recur")).toBe("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE");
});

test("Accept goes through the outbox with undo; undo forgets it; Decline replaces an answer still in its window; then it is sent", async ({ page, api, thread, message, invite }) => {
  invite();
  await page.goto(`/mail/inbox?thread=${thread}`);
  const c = card(page);
  await c.getByRole("button", { name: "Sprejmi" }).click();
  await expect(toast(page)).toContainText("Odgovor bo poslan.");
  await expect(c.getByRole("button", { name: "Sprejmi" })).toHaveAttribute("aria-pressed", "true");
  await expect(c.locator("[data-response]")).toHaveText("Odgovor se pošilja …");
  expect(api.responds).toEqual([{ messageId: message, body: { partstat: "ACCEPTED", undoSeconds: 10 }, key: expect.stringMatching(/^[0-9a-f-]{36}$/) }]);

  await toast(page).getByRole("button", { name: "Razveljavi pošiljanje" }).click();
  await expect(toast(page)).toContainText("Odgovor je preklican.");
  await expect(c.getByRole("button", { name: "Sprejmi" })).toHaveAttribute("aria-pressed", "false");
  await expect(c.locator("[data-response]")).toHaveCount(0);

  // Two answers in a row: the first, still in its window, is cancelled by the second.
  await c.getByRole("button", { name: "Morda" }).click();
  await expect(c.getByRole("button", { name: "Morda" })).toHaveAttribute("aria-pressed", "true");
  await c.getByRole("button", { name: "Zavrni" }).click();
  await expect(c.getByRole("button", { name: "Zavrni" })).toHaveAttribute("aria-pressed", "true");
  await expect(c.getByRole("button", { name: "Morda" })).toHaveAttribute("aria-pressed", "false");
  expect(api.responds.map((r) => r.body.partstat)).toEqual(["ACCEPTED", "TENTATIVE", "DECLINED"]);

  await advance(page, api, 12_000);
  await expect(toast(page)).toContainText("Odgovor je poslan.");
  await expect(c.locator("[data-response]")).toHaveText("Povabilo ste zavrnili.");
  // The answer can still be changed.
  await expect(c.getByRole("button", { name: "Sprejmi" })).toBeEnabled();
});

test("no buttons when no answer is asked; a cancellation says so; a REPLY lists who answered what", async ({ page, thread, invite }) => {
  invite({ canRespond: false, respondAs: null });
  await page.goto(`/mail/inbox?thread=${thread}`);
  await expect(card(page).getByRole("heading", { name: "Pregled ponudbe za sejno sobo" })).toBeVisible();
  await expect(card(page).getByRole("group", { name: "Se boste udeležili?" })).toHaveCount(0);
  await expect(card(page).getByRole("link", { name: "Dodaj v koledar" })).toBeVisible();

  invite({ method: "CANCEL", cancelled: true, canRespond: false, respondAs: null });
  await page.reload();
  await expect(card(page).getByRole("status").first()).toHaveText("Dogodek je odpovedan.");
  await expect(card(page).getByRole("link", { name: "Dodaj v koledar" })).toHaveCount(0);

  invite({ method: "REPLY", canRespond: false, respondAs: null, answers: [{ name: "Bor Gost", address: "bor@primer.si", partstat: "TENTATIVE" }] });
  await page.reload();
  await expect(card(page).locator("[data-answers]")).toHaveText("Bor Gost — morda");
});

test("a message whose calendar part the api cannot read shows no card, only the attachment", async ({ page, thread }) => {
  await page.goto(`/mail/inbox?thread=${thread}`);
  await expect(page.getByRole("region", { name: "Pogovor" }).getByRole("region", { name: "Priponke" })).toContainText("invite.ics");
  await expect(card(page)).toHaveCount(0);
});
