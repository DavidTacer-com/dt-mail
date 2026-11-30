import { expect, test as base, type Page } from "@playwright/test";
import { FIXTURE_DRAFT_ID } from "../app/_lib/api/fixtures";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

// TASK-018b: send with an undo window (api.md §Send). The browser clock and the mock's clock move together.
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [
    async ({ page, mockOptions }, use) => {
      await page.clock.install();
      await use(await mockApi(page, mockOptions));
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
// The toast is in the polite region, or in the alert region when it reports a failure.
const toast = (page: Page) => page.locator('[role="status"], [role="alert"]').filter({ has: page.getByRole("button", { name: "Zapri" }) });

async function advance(page: Page, api: MockState, ms: number) {
  api.skew += ms;
  await page.clock.fastForward(ms);
}

/**
 * The draft autosave after typing: the clock moves in steps while polling, because the debounce timer is set by an
 * effect after React renders the typed value; one jump made before that (a busy machine) would never fire it.
 */
function autosaved<T>(page: Page, api: MockState, read: () => T) {
  return expect.poll(async () => {
    await advance(page, api, 500);
    return read();
  });
}

/** Pošlji, and wait until the api scheduled it (the countdown is up) before the clock moves. */
async function send(page: Page, c: ReturnType<typeof composer>) {
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(toast(page)).toContainText("Sporočilo bo poslano.");
}

async function writeMessage(page: Page, to = "ana@primer.si") {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
  const c = composer(page).last();
  if (to) await c.getByRole("combobox", { name: "Za", exact: true }).fill(`${to},`);
  await c.getByRole("textbox", { name: "Zadeva" }).fill("Ponudba za december");
  await c.getByRole("textbox", { name: "Besedilo sporočila" }).click({ position: { x: 24, y: 16 } });
  await page.keyboard.type("Pozdravljeni");
  return c;
}

test("send: the window closes, the countdown offers undo, then the message is sent", async ({ page, api }) => {
  const c = await writeMessage(page);
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(composer(page)).toHaveCount(0);
  await expect(toast(page)).toContainText("Sporočilo bo poslano.");
  const undo = toast(page).getByRole("button", { name: "Razveljavi pošiljanje" });
  await expect(undo).toContainText(/Razveljavi\s*\((10|9)\s/);
  // The latest text was saved before the send; the send carries the undo window, CSRF and an Idempotency-Key.
  expect(api.draftWrites.at(-1)!.body!.text).toContain("Pozdravljeni");
  expect(api.sends).toHaveLength(1);
  expect(api.sends[0]).toMatchObject({ body: { undoSeconds: 10 }, csrf: "fixture-csrf-token" });
  expect(api.sends[0]!.key).toMatch(/^[0-9a-f-]{36}$/);
  await advance(page, api, 5_000);
  await expect(undo).toContainText(/Razveljavi\s*\([45]\s/);
  await advance(page, api, 7_000);
  await expect(toast(page)).toContainText("Sporočilo je poslano.");
  expect(api.cancels).toEqual([]);
  expect(api.drafts.drafts.has(api.sends[0]!.draftId)).toBe(false);
});

test("undo within the window cancels the send and reopens the draft, which can be edited again", async ({ page, api }) => {
  const c = await writeMessage(page);
  await send(page, c);
  await expect(composer(page)).toHaveCount(0);
  await advance(page, api, 3_000);
  // "z" outside a text field is the undo shortcut (the button does the same).
  await page.keyboard.press("z");
  await expect(toast(page)).toContainText("Pošiljanje je preklicano. Osnutek je spet odprt.");
  expect(api.cancels).toHaveLength(1);
  const reopened = composer(page).last();
  await expect(reopened.getByRole("textbox", { name: "Zadeva" })).toHaveValue("Ponudba za december");
  await expect(reopened.getByRole("textbox", { name: "Besedilo sporočila" })).toContainText("Pozdravljeni");
  await reopened.getByRole("textbox", { name: "Zadeva" }).fill("Ponudba za december – popravek");
  await autosaved(page, api, () => api.draftWrites.at(-1)).toMatchObject({ method: "PUT", body: { subject: "Ponudba za december – popravek" } });
  await expect(reopened.getByText(/^Shranjeno ob/).first()).toBeVisible();
  // Nothing goes out after the old window.
  await advance(page, api, 15_000);
  expect(api.drafts.outboxRow(api.cancels[0]!)).toMatchObject({ state: "cancelled" });
  await expect(page.getByText("Sporočilo je poslano.")).toHaveCount(0);
});

test.describe("the server's window ended first", () => {
  test.use({ mockOptions: { cancelConflict: "expired" } });
  test("undo too late says so, and the outcome still arrives", async ({ page, api }) => {
    const c = await writeMessage(page);
    await send(page, c);
    await toast(page).getByRole("button", { name: "Razveljavi pošiljanje" }).click();
    await expect(toast(page)).toContainText("Prepozno za razveljavitev: sporočilo se že pošilja.");
    await expect(composer(page)).toHaveCount(0);
    await advance(page, api, 12_000);
    await expect(toast(page)).toContainText("Sporočilo je poslano.");
  });
});

test("a failed send says why and the draft opens again for editing", async ({ page, api }) => {
  api.drafts.sendOutcome = { state: "failed", errorCode: "smtp_rejected" };
  const c = await writeMessage(page);
  await send(page, c);
  await advance(page, api, 12_000);
  await expect(page.getByRole("alert").filter({ hasText: "Sporočilo ni bilo poslano." })).toContainText("Strežnik ga je zavrnil.");
  // An error stays until acted on (no timeout).
  await advance(page, api, 30_000);
  await toast(page).getByRole("button", { name: "Odpri osnutek" }).click();
  await expect(composer(page).last().getByRole("textbox", { name: "Zadeva" })).toHaveValue("Ponudba za december");
  await composer(page).last().getByRole("textbox", { name: "Zadeva" }).fill("Ponudba za december (2)");
  await autosaved(page, api, () => api.draftWrites.at(-1)?.body?.subject).toBe("Ponudba za december (2)");
});

test.describe("send limit", () => {
  test.use({ mockOptions: { sendRateLimited: 1750 } });
  test("a rate-limited send keeps the window open with the wait", async ({ page, api }) => {
    const c = await writeMessage(page);
    await c.getByRole("button", { name: "Pošlji" }).click();
    await expect(c.getByRole("alert")).toHaveText("Dosegli ste omejitev pošiljanja. Znova lahko pošljete čez 30 minut.");
    expect(api.sends).toHaveLength(1);
    // Autosave goes on; once the limit is over the same window sends.
    api.sendLimited = null;
    await c.getByRole("textbox", { name: "Besedilo sporočila" }).pressSequentially(" in lep pozdrav");
    await expect(c.getByRole("alert")).toHaveCount(0);
    await c.getByRole("button", { name: "Pošlji" }).click();
    await expect(toast(page)).toContainText("Sporočilo bo poslano.");
    expect(api.drafts.get(api.sends[1]!.draftId)).toMatchObject({ text: expect.stringContaining("in lep pozdrav") });
  });
});

test("recipients are required and invalid ones block the send", async ({ page, api }) => {
  const c = await writeMessage(page, "");
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(c.getByRole("alert")).toHaveText("Dodajte vsaj enega prejemnika.");
  await c.getByRole("combobox", { name: "Za", exact: true }).fill("napaka,");
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(c.getByText("Popravite ali odstranite neveljavne naslove, nato pošljite.")).toBeVisible();
  expect(api.sends).toEqual([]);
});

test("Ctrl+Enter sends from the text; a lost answer is retried with the same key and not sent twice", async ({ page, api }) => {
  const c = await writeMessage(page);
  api.loseNextSendResponse = true;
  await page.keyboard.press("Control+Enter");
  // Retried by itself after a second (TASK-018c); until then the window stays and says it is still sending.
  await expect(c.getByText("Strežnik se ne odziva. Pošiljanje se nadaljuje …")).toBeVisible();
  await advance(page, api, 1000);
  await expect(toast(page)).toContainText("Sporočilo bo poslano.");
  expect(api.sends).toHaveLength(2);
  // Ctrl+Enter added no line break to the text.
  expect(api.draftWrites.at(-1)!.body!.html).toMatch(/^<p>Pozdravljeni<\/p>/);
  expect(api.sends[1]!.key).toBe(api.sends[0]!.key);
  expect([...api.drafts.outbox.values()]).toHaveLength(1);
});

test("a draft being sent elsewhere is locked: edits are not saved and the window says so", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await page.getByRole("list", { name: "Prejeto" }).getByRole("link").filter({ hasText: "Zapisnik sestanka" }).first().click();
  api.drafts.send(FIXTURE_DRAFT_ID, 30); // sent from another tab
  await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Nadaljuj z urejanjem" }).click();
  const c = composer(page).last();
  await c.getByRole("textbox", { name: "Zadeva" }).fill("Re: Zapisnik sestanka – dopolnitev");
  await expect(c.getByRole("alert")).toHaveText("To sporočilo se pošilja ali je že poslano, zato sprememb ni mogoče shraniti.");
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(c.getByRole("alert")).toHaveText("To sporočilo se že pošilja.");
  expect(api.sends).toEqual([]);
  // Closing is allowed (nothing can be saved).
  await c.getByRole("button", { name: "Shrani in zapri" }).click();
  await expect(composer(page)).toHaveCount(0);
});

test("a reply sent under its conversation and undone opens there again", async ({ page, api }, info) => {
  test.skip(info.project.name === "mobile", "replies are written full screen on a phone");
  await page.goto("/mail/inbox");
  await page.getByRole("list", { name: "Prejeto" }).getByRole("link").filter({ hasText: "Ponudba za prenovo pisarne – popravljena različica" }).first().click();
  const reader = page.getByRole("region", { name: "Pogovor" });
  await reader.getByRole("button", { name: "Odgovori", exact: true }).click();
  const reply = reader.getByRole("region").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) });
  await reply.getByRole("textbox", { name: "Besedilo sporočila" }).click({ position: { x: 24, y: 16 } });
  await page.keyboard.type("Potrjujem.");
  await reply.getByRole("button", { name: "Pošlji" }).click();
  await expect(reply).toHaveCount(0);
  expect(api.sends).toHaveLength(1);
  await toast(page).getByRole("button", { name: "Razveljavi pošiljanje" }).click();
  await expect(reader.getByRole("region").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the send request itself finds the draft already sending: the window says so and can still close", async ({ page, api }) => {
  const c = await writeMessage(page);
  await expect(c.getByText(/^Shranjeno ob/).first()).toBeVisible();
  const id = api.draftWrites.find((w) => w.method === "POST")!.id ?? [...api.drafts.drafts.keys()].at(-1)!;
  api.drafts.send(id, 30); // sent from another tab, before any autosave here noticed
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(c.getByRole("alert")).toHaveText("To sporočilo se že pošilja.");
  await expect(c.getByRole("button", { name: "Pošlji" })).toBeFocused();
  await c.getByRole("textbox", { name: "Besedilo sporočila" }).pressSequentially("!");
  await expect(c.getByRole("alert")).toHaveText("To sporočilo se pošilja ali je že poslano, zato sprememb ni mogoče shraniti.");
  await page.keyboard.press("Escape");
  await expect(composer(page)).toHaveCount(0);
});

test("a double click sends once", async ({ page, api }) => {
  const c = await writeMessage(page);
  await c.getByRole("button", { name: "Pošlji" }).dblclick();
  await expect(toast(page)).toContainText("Sporočilo bo poslano.");
  expect(api.sends).toHaveLength(1);
});

test("a replayed answer whose window is over shows no countdown", async ({ page, api }) => {
  const c = await writeMessage(page);
  api.loseNextSendResponse = true;
  // The retries after 1, 2 and 4 s find no connection either; the one after 8 more (15 s in) gets the replay.
  api.sendFailures.push({ fail: "network" }, { fail: "network" }, { fail: "network" });
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect.poll(async () => {
    await advance(page, api, 500);
    return api.sends.length;
  }, { timeout: 20_000, intervals: [100] }).toBe(5);
  await expect(composer(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Razveljavi pošiljanje" })).toHaveCount(0);
  await expect(toast(page)).toContainText("Sporočilo je poslano.");
  expect(new Set(api.sends.map((x) => x.key))).toEqual(new Set([api.sends[0]!.key]));
  expect([...api.drafts.outbox.values()]).toHaveLength(1);
});

test("a second send's countdown is not replaced by the first one's outcome", async ({ page, api }) => {
  const first = await writeMessage(page);
  await send(page, first);
  await advance(page, api, 8_000);
  await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
  const second = composer(page).last();
  await second.getByRole("combobox", { name: "Za", exact: true }).fill("bor@primer.si,");
  await second.getByRole("textbox", { name: "Zadeva" }).fill("Drugo sporočilo");
  await send(page, second);
  await advance(page, api, 4_000); // the first one is sent now
  await expect(toast(page).getByRole("button", { name: "Razveljavi pošiljanje" })).toBeVisible();
  await expect(toast(page)).toContainText("Sporočilo bo poslano.");
  await advance(page, api, 8_000); // the second countdown ends, the waiting outcome follows
  await expect(toast(page)).toContainText("Sporočilo je poslano.");
});
