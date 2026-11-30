import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

// TASK-018c: a send is shown as sent only once the api accepted it. Failures on the way are retried with the same
// Idempotency-Key ("Pošiljanje …"); a final failure keeps the window and its content, says so and offers a retry.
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
type Failure = MockState["sendFailures"][number];

async function advance(page: Page, api: MockState, ms: number) {
  api.skew += ms;
  await page.clock.fastForward(ms);
}

/** Moves the clock in steps until `read` passes (a retry's timer is set only after the failed answer arrived). */
function eventually<T>(page: Page, api: MockState, read: () => T, step = 1000) {
  return expect.poll(
    async () => {
      await advance(page, api, step);
      return read();
    },
    { timeout: 30_000, intervals: [100] },
  );
}

async function writeMessage(page: Page) {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
  const c = composer(page).last();
  await c.getByRole("combobox", { name: "Za", exact: true }).fill("ana@primer.si,");
  await c.getByRole("textbox", { name: "Zadeva" }).fill("Ponudba za december");
  await c.getByRole("textbox", { name: "Besedilo sporočila" }).click({ position: { x: 24, y: 16 } });
  await page.keyboard.type("Pozdravljeni");
  return c;
}

const once: [string, Failure][] = [
  ["a network error", { fail: "network" }],
  ["a 502 from the proxy", { fail: 502 }],
  ["a 503 during a deploy", { fail: 503 }],
  ["a 500", { fail: 500 }],
  ["409 idempotency_in_progress (a cut-off request's key)", { fail: 409, code: "idempotency_in_progress" }],
  ["a lost answer after the api scheduled it (network)", { fail: "network", applied: true }],
  ["a lost answer after the api scheduled it (503)", { fail: 503, applied: true }],
];

for (const [name, failure] of once) {
  test(`send after ${name}: "Pošiljanje …" while retrying with the same key, then sent exactly once`, async ({ page, api }) => {
    const c = await writeMessage(page);
    api.sendFailures.push(failure);
    await c.getByRole("button", { name: "Pošlji" }).click();
    await expect.poll(() => api.sends.length).toBe(1);
    // Not accepted yet: the window stays, says it is still sending, and nothing claims the message went.
    await expect(c.getByRole("button", { name: "Pošiljanje …" })).toBeVisible();
    await expect(c.getByText("Strežnik se ne odziva. Pošiljanje se nadaljuje …")).toBeVisible();
    await expect(page.getByText("Sporočilo bo poslano.")).toHaveCount(0);
    await eventually(page, api, () => api.sends.length, 500).toBe(2);
    await expect(toast(page)).toContainText("Sporočilo bo poslano.");
    await expect(composer(page)).toHaveCount(0);
    expect(api.sends[1]!.key).toBe(api.sends[0]!.key);
    expect([...api.drafts.outbox.values()]).toHaveLength(1);
    await advance(page, api, 12_000);
    await expect(toast(page)).toContainText("Sporočilo je poslano.");
  });
}

test("a send that keeps failing: the window keeps text and attachment, an error toast offers Poskusi znova, which sends once", async ({ page, api }) => {
  const c = await writeMessage(page);
  await c.locator('input[type="file"]').setInputFiles({ name: "ponudba.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 synthetic") });
  await expect.poll(() => api.draftWrites.at(-1)?.body?.attachmentIds).toEqual([expect.stringMatching(/^50000000-/)]);
  api.sendFailures.push(...Array.from({ length: 40 }, (): Failure => ({ fail: 503 })));
  await c.getByRole("button", { name: "Pošlji" }).click();
  // Retried for the whole budget (a deploy plus the api's in-progress lease), then given up.
  const alert = page.getByRole("alert").filter({ hasText: "Sporočilo ni bilo poslano." });
  await eventually(page, api, () => alert.count(), 5000).toBe(1);
  const attempts = api.sends.length;
  expect(attempts).toBeGreaterThan(8);
  expect(new Set(api.sends.map((s) => s.key)).size).toBe(1);
  await expect(alert).toContainText("Pošiljanje ni uspelo. Preverite povezavo in poskusite znova.");
  // No countdown and no undo: the undo (an outbox id) exists only after an accepted send.
  await expect(page.getByText("Sporočilo bo poslano.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Razveljavi pošiljanje" })).toHaveCount(0);
  // Nothing lost: the same window, with its fields, text and attachment, editable again.
  await expect(composer(page)).toHaveCount(1);
  await expect(c.getByRole("textbox", { name: "Zadeva" })).toHaveValue("Ponudba za december");
  await expect(c.getByRole("textbox", { name: "Besedilo sporočila" })).toContainText("Pozdravljeni");
  await expect(c.getByRole("list", { name: "Priponke" })).toContainText("ponudba.pdf");
  await expect(c.getByRole("button", { name: "Pošlji" })).toBeVisible();
  expect(api.drafts.outbox.size).toBe(0);
  // The api is back: Poskusi znova sends it, with the same key, exactly once.
  api.sendFailures.length = 0;
  await alert.getByRole("button", { name: "Poskusi znova" }).click();
  await expect(toast(page)).toContainText("Sporočilo bo poslano.");
  await expect(composer(page)).toHaveCount(0);
  expect(api.sends).toHaveLength(attempts + 1);
  expect(api.sends.at(-1)!.key).toBe(api.sends[0]!.key);
  expect([...api.drafts.outbox.values()]).toHaveLength(1);
  expect(api.drafts.get(api.sends[0]!.draftId)).toMatchObject({ attachments: [expect.objectContaining({ filename: "ponudba.pdf" })] });
});

test("a key left in progress is not shown as 'already sending' and does not lock the draft", async ({ page, api }) => {
  const c = await writeMessage(page);
  api.sendFailures.push(...Array.from({ length: 40 }, (): Failure => ({ fail: 409, code: "idempotency_in_progress" })));
  await c.getByRole("button", { name: "Pošlji" }).click();
  const alert = page.getByRole("alert").filter({ hasText: "Sporočilo ni bilo poslano." });
  await eventually(page, api, () => alert.count(), 5000).toBe(1);
  await expect(page.getByText("To sporočilo se že pošilja.")).toHaveCount(0);
  // Still saved as usual (not locked).
  await c.getByRole("textbox", { name: "Besedilo sporočila" }).pressSequentially(" in lep pozdrav");
  await eventually(page, api, () => api.draftWrites.at(-1)?.body?.text, 500).toContain("in lep pozdrav");
  api.sendFailures.length = 0;
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(toast(page)).toContainText("Sporočilo bo poslano.");
  expect([...api.drafts.outbox.values()]).toHaveLength(1);
});

test("send while an autosave is in flight: the send waits for it and goes with the latest text, once", async ({ page, api }) => {
  const c = await writeMessage(page);
  await eventually(page, api, () => api.draftWrites.length, 500).toBe(1); // the draft exists
  let release!: () => void;
  api.holdDraftWrites = new Promise((r) => (release = r));
  await c.getByRole("textbox", { name: "Besedilo sporočila" }).pressSequentially(" in hvala");
  await eventually(page, api, () => api.draftWrites.length, 500).toBe(2); // the autosave is out and not answered
  await c.getByRole("textbox", { name: "Besedilo sporočila" }).pressSequentially("!");
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(c.getByRole("button", { name: "Pošiljanje …" })).toBeVisible();
  expect(api.sends).toHaveLength(0);
  api.holdDraftWrites = null;
  release();
  await expect(toast(page)).toContainText("Sporočilo bo poslano.");
  // The held write, then the newer text, then the send.
  expect(api.draftWrites.map((w) => w.method)).toEqual(["POST", "PUT", "PUT"]);
  expect(api.drafts.get(api.sends[0]!.draftId)).toMatchObject({ text: expect.stringContaining("Pozdravljeni in hvala!") });
  expect(api.sends).toHaveLength(1);
  expect([...api.drafts.outbox.values()]).toHaveLength(1);
});

test("send while an autosave fails on the way: the save is retried first, then the send goes once", async ({ page, api }) => {
  const c = await writeMessage(page);
  await eventually(page, api, () => api.draftWrites.length, 500).toBe(1);
  api.loseNextDraftResponse = true;
  await c.getByRole("textbox", { name: "Besedilo sporočila" }).pressSequentially(" in hvala");
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(c.getByText("Strežnik se ne odziva. Pošiljanje se nadaljuje …")).toBeVisible();
  await eventually(page, api, () => api.sends.length, 500).toBe(1);
  await expect(toast(page)).toContainText("Sporočilo bo poslano.");
  expect(api.drafts.get(api.sends[0]!.draftId)).toMatchObject({ text: expect.stringContaining("Pozdravljeni in hvala") });
  // The lost write was resent with its own key (replayed, not applied twice).
  const puts = api.draftWrites.filter((w) => w.method === "PUT");
  expect(puts.length).toBeGreaterThanOrEqual(2);
  expect(puts[1]!.key).toBe(puts[0]!.key);
  expect([...api.drafts.outbox.values()]).toHaveLength(1);
});
