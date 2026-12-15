import { expect, test as base, type Page } from "@playwright/test";
import { FIXTURE_DRAFT_ID } from "../app/_lib/api/fixtures";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      // Expected failures the tests provoke (the browser logs failed requests as console errors).
      page.on("console", (m) => m.type() === "error" && !/Failed to load resource|Blocked script execution in 'about:srcdoc'/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e) + (process.env.STACK ? e.stack : "")));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

// Docked, expanded or full-screen: every composer is a dialog (replies too, TASK-018e).
const composer = (page: Page) => page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();
const subject = (page: Page) => composer(page).getByRole("textbox", { name: "Zadeva" });
const body = (page: Page) => composer(page).getByRole("textbox", { name: "Besedilo sporočila" });

async function newMessage(page: Page) {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  const button = page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first();
  await button.click();
  await expect(body(page)).toBeVisible();
}

async function openThread(page: Page, subject: string) {
  await page.goto("/mail/inbox");
  await page.getByRole("list", { name: "Prejeto" }).getByRole("link").filter({ hasText: subject }).first().click();
  await expect(page.getByRole("region", { name: "Pogovor" }).getByRole("heading", { level: 2 })).toHaveText(subject);
}

test("a new message autosaves once typed: valid recipients only, formatting kept, then versioned updates", async ({ page, api }) => {
  await newMessage(page);
  const to = composer(page).getByRole("combobox", { name: "Za", exact: true });
  await expect(to).toBeFocused();
  await to.fill("Ana Novak <ana@primer.si>, napaka,");
  await expect(composer(page).getByRole("list", { name: "Za" }).getByRole("listitem")).toHaveCount(2);
  await expect(composer(page).getByText("Popravite ali odstranite: napaka")).toBeVisible();
  await composer(page).getByRole("textbox", { name: "Zadeva" }).fill("Ponudba za november");
  // A new message starts with the sender's signature, the cursor above it.
  await expect(body(page)).toContainText("Eva Zgled");
  await body(page).click({ position: { x: 24, y: 16 } }); // the empty first line
  await page.keyboard.type("Pozdravljeni, ");
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.type("nujno");
  await expect(composer(page).getByText(/^Shranjeno ob \d\d:\d\d$/).first()).toBeVisible();

  const create = api.draftWrites.find((w) => w.method === "POST")!;
  expect(create.csrf).toBe("fixture-csrf-token");
  expect(create.body).toMatchObject({ to: [{ name: "Ana Novak", address: "ana@primer.si" }], cc: [], subject: "Ponudba za november", mailboxId: "00000000-0000-4000-8000-000000000101" });
  expect(create.body!.html).toContain("<strong>nujno</strong>");
  expect(create.body!.text).toBe("Pozdravljeni, nujno\n\nEva Zgled\nZgled studio");
  // One create for the whole burst of typing (debounced), not one per key.
  expect(api.draftWrites.filter((w) => w.method === "POST")).toHaveLength(1);

  await page.keyboard.type("!");
  await expect.poll(() => api.draftWrites.at(-1)).toMatchObject({ method: "PUT", body: { version: 1 } });
  await expect(composer(page).getByText(/^Shranjeno ob/).first()).toBeVisible();
});

test("an untouched new message is not saved; Escape closes it", async ({ page, api }) => {
  await newMessage(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Focus goes back to the button that opened it.
  await expect(page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first()).toBeFocused();
  await page.waitForTimeout(2000);
  expect(api.draftWrites).toEqual([]);
});

test("typed and cleared again is still empty: not saved, and the window closes (review round 1)", async ({ page, api }) => {
  await newMessage(page);
  const subject = composer(page).getByRole("textbox", { name: "Zadeva" });
  await subject.fill("x");
  await subject.fill("");
  await page.waitForTimeout(2000);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(api.draftWrites).toEqual([]);
});

test.describe("lost response", () => {
  test.use({ mockOptions: { loseNextDraftResponse: true } });
  test("the retry resends the same request with its key: one draft, not two (review round 1)", async ({ page, api }) => {
    await newMessage(page);
    await composer(page).getByRole("textbox", { name: "Zadeva" }).fill("Enkrat");
    await expect(composer(page).getByRole("alert")).toHaveText("Ni shranjeno. Nov poskus čez nekaj sekund.");
    await expect(composer(page).getByText(/^Shranjeno ob/).first()).toBeVisible({ timeout: 10_000 });
    const posts = api.draftWrites.filter((w) => w.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[1]!.key).toBe(posts[0]!.key);
    expect(api.drafts.drafts.size).toBe(2); // the fixture draft and this one
  });
});

test("a draft deleted elsewhere is created again with the text; discarding one already gone just closes", async ({ page, api }) => {
  await newMessage(page);
  await composer(page).getByRole("textbox", { name: "Zadeva" }).fill("Ostane");
  await expect(composer(page).getByText(/^Shranjeno ob/).first()).toBeVisible();
  const first = [...api.drafts.drafts.keys()].at(-1)!;
  api.drafts.remove(first); // deleted on another device
  await composer(page).getByRole("textbox", { name: "Zadeva" }).fill("Ostane, popravljeno");
  await expect.poll(() => api.draftWrites.at(-1)).toMatchObject({ method: "POST", body: { subject: "Ostane, popravljeno" } });
  await expect(composer(page).getByText(/^Shranjeno ob/).first()).toBeVisible();
  api.drafts.drafts.clear();
  await composer(page).getByRole("button", { name: "Zavrzi osnutek" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Osnutek je zavržen.");
});

test("an untouched reply is not saved: closing leaves no quote-only draft (TASK-018f)", async ({ page, api }) => {
  await openThread(page, "Ponudba za prenovo pisarne – popravljena različica");
  await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Odgovori", exact: true }).click();
  await expect(body(page)).toContainText("Sejna miza je zdaj krajša"); // the quote is in the body
  await page.waitForTimeout(2000); // past the autosave pause
  await composer(page).getByRole("button", { name: "Shrani in zapri" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(api.draftWrites).toEqual([]);
  await expect(page.getByRole("status")).not.toContainText("Osnutek je shranjen.");
});

test("a reply typed and undone again is discarded on close: the saved draft is deleted (TASK-018f)", async ({ page, api }) => {
  await openThread(page, "Ponudba za prenovo pisarne – popravljena različica");
  await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Odgovori", exact: true }).click();
  await expect(body(page)).toBeFocused();
  await page.keyboard.type("x");
  await expect.poll(() => api.draftWrites.map((w) => w.method)).toEqual(["POST"]);
  const id = [...api.drafts.drafts.keys()].at(-1)!;
  await page.keyboard.press("Backspace");
  await expect.poll(() => api.draftWrites.map((w) => w.method)).toEqual(["POST", "PUT"]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => api.draftWrites.map((w) => [w.method, w.id])).toEqual([
    ["POST", null],
    ["PUT", id],
    ["DELETE", id],
  ]);
  expect(api.drafts.drafts.has(id)).toBe(false);
});

test("an untouched reply changed only in the subject still stores the quoted text part (review round 1)", async ({ page, api }) => {
  await openThread(page, "Ponudba za prenovo pisarne – popravljena različica");
  await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Odgovori", exact: true }).click();
  await composer(page).getByRole("textbox", { name: "Zadeva" }).fill("Re: Ponudba – potrditev");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.text).toContain("Sejna miza je zdaj krajša");
});

test("closing saves at once and says so; the draft reopens from the conversation", async ({ page, api }) => {
  await openThread(page, "Zapisnik sestanka");
  const reader = page.getByRole("region", { name: "Pogovor" });
  await expect(reader.getByText("Osnutek", { exact: true })).toBeVisible();
  await reader.getByRole("button", { name: "Nadaljuj z urejanjem" }).click();
  await expect(subject(page)).toHaveValue("Re: Zapisnik sestanka");
  await expect(composer(page).getByRole("list", { name: "Za" })).toContainText("Eva Kos");
  await expect(body(page)).toContainText("Hvala za zapisnik.");
  await body(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" še točka 4.");
  await composer(page).getByRole("button", { name: "Shrani in zapri" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Osnutek je shranjen.");
  expect(api.draftWrites.at(-1)).toMatchObject({ method: "PUT", id: FIXTURE_DRAFT_ID, body: { version: 3 } });
  expect(api.draftWrites.at(-1)!.body!.text).toContain("še točka 4.");
});

test("reply quotes the message and links it; reply all is offered only with several recipients; forward has no recipients", async ({ page, api }, info) => {
  await openThread(page, "Ponudba za prenovo pisarne – popravljena različica");
  const reader = page.getByRole("region", { name: "Pogovor" });
  await expect(reader.getByRole("button", { name: "Odgovori vsem" })).toHaveCount(0);
  await reader.getByRole("button", { name: "Odgovori", exact: true }).click();
  await expect(subject(page)).toHaveValue("Re: Ponudba za prenovo pisarne – popravljena različica");
  await expect(composer(page).getByRole("list", { name: "Za" })).toContainText("Mojca Kranjc");
  await expect(body(page).locator("blockquote")).toContainText("Sejna miza je zdaj krajša");
  // The attribution as other clients write it: "Dne … je … napisal:" (TASK-018d), and never the original's files.
  await expect(body(page).locator(".gmail_attr")).toHaveText(/^Dne .+ je Mojca Kranjc napisal:$/);
  await expect(composer(page).getByRole("list", { name: "Priponke" })).toHaveCount(0);
  await expect(body(page)).toBeFocused();
  await page.keyboard.type("Hvala, potrjujem.");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.replyToMessageId).toMatch(/^10000000-/);
  expect(api.draftWrites.at(-1)!.body!.html).toMatch(/^<p>Hvala, potrjujem\.<\/p>/);

  // Never written under the conversation (TASK-018e): the conversation keeps its reply buttons and has no editor.
  await expect(reader.getByRole("textbox", { name: "Besedilo sporočila" })).toHaveCount(0);
  await expect(reader.getByRole("button", { name: "Odgovori", exact: true })).toBeVisible();
  if (info.project.name === "desktop") await expect(composer(page).getByRole("button", { name: "Pomanjšaj", exact: true })).toBeVisible();
  await page.keyboard.press("Escape"); // saves and closes (on a phone the window covers the conversation)
  await expect(composer(page)).toHaveCount(0);
  await reader.getByRole("button", { name: "Posreduj" }).click();
  await expect(subject(page)).toHaveValue("Fwd: Ponudba za prenovo pisarne – popravljena različica");
  await expect(composer(page).getByRole("list", { name: "Za" }).getByRole("listitem")).toHaveCount(0);
  await composer(page).getByRole("combobox", { name: "Za", exact: true }).fill("bor@primer.si,");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.forwardOfMessageId).toMatch(/^10000000-/);
});

test("reply opens the docked composer: To, Re: without doubling, signature above the quote, focus at the start of the body", async ({ page, api }, info) => {
  await openThread(page, "Ponudba za prenovo pisarne – popravljena različica");
  const reader = page.getByRole("region", { name: "Pogovor" });
  await reader.getByRole("button", { name: "Odgovori", exact: true }).click();
  const c = composer(page);
  await expect(c.getByRole("heading", { name: "Odgovor" })).toBeVisible();
  await expect(c.getByRole("list", { name: "Za" })).toContainText("Mojca Kranjc");
  await expect(subject(page)).toHaveValue("Re: Ponudba za prenovo pisarne – popravljena različica");
  if (info.project.name === "desktop") {
    // The same window as "Novo sporočilo": docked bottom right, with minimise and expand.
    const box = (await c.boundingBox())!;
    const view = page.viewportSize()!;
    expect(box.x + box.width).toBeGreaterThan(view.width - 40);
    expect(box.y + box.height).toBeGreaterThan(view.height - 8);
    await expect(c.getByRole("button", { name: "Pomanjšaj", exact: true })).toBeVisible();
  } else {
    // A phone: full screen.
    const box = (await c.boundingBox())!;
    const view = page.viewportSize()!;
    expect(Math.round(box.width)).toBe(view.width);
    expect(Math.round(box.height)).toBe(view.height);
  }
  // The caret is in the empty first line: signature below it, then the quote, collapsed behind "⋯" (TASK-068).
  await expect(body(page)).toBeFocused();
  await page.keyboard.type("Hvala.");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.html).toMatch(/^<p>Hvala\.<\/p><p>Eva Zgled<br>Zgled studio<\/p><div class="gmail_quote">/);
  expect(await body(page).innerText()).not.toContain("Dne ");
  await composer(page).getByRole("button", { name: "Pokaži citirano besedilo" }).click();
  const text = await body(page).innerText();
  expect(text.indexOf("Hvala.")).toBeLessThan(text.indexOf("Eva Zgled"));
  expect(text.indexOf("Eva Zgled")).toBeLessThan(text.indexOf("Dne "));
  await body(page).locator("blockquote").click();
  await page.keyboard.type("!");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.html).toContain("!");
  expect(api.draftWrites.at(-1)!.body!.replyToMessageId).toMatch(/^10000000-/);
  if (info.project.name === "desktop") {
    // Expand and dock again, like any composer.
    await c.getByRole("button", { name: "Povečaj" }).click();
    await c.getByRole("button", { name: "Pomanjšaj v kot" }).click();
    await expect(c.getByRole("button", { name: "Povečaj" })).toBeVisible();
  }
});

test("a reply keeps its signature above the quote when Od changes (TASK-038 rule)", async ({ page, api }) => {
  await page.goto("/mail/inbox");
  await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
  await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Odgovori", exact: true }).click();
  const from = composer(page).getByRole("combobox", { name: "Od" });
  await expect(from).toBeVisible();
  await expect(body(page)).toContainText("Eva Zgled");
  const before = await body(page).locator("blockquote").textContent();
  const options = await from.locator("option").evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
  await from.selectOption(options.find((v) => v !== (api.draftWrites.at(-1)?.body?.mailboxId ?? "")) ?? options[1]!);
  // The quote is untouched whichever signature follows the new sender.
  expect(await body(page).locator("blockquote").textContent()).toBe(before);
  const text = (await body(page).textContent()) ?? "";
  expect(text.indexOf("Dne ")).toBeGreaterThan(0);
});

test("a reply draft reopens from Osnutki in the docked composer, with its quote", async ({ page }) => {
  await page.goto("/mail/drafts");
  await page.getByRole("heading", { level: 1, name: "Osnutki" }).waitFor();
  await page.getByRole("list", { name: "Osnutki" }).getByRole("link").filter({ hasText: "Zapisnik sestanka" }).first().click();
  await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Nadaljuj z urejanjem" }).click();
  await expect(subject(page)).toHaveValue("Re: Zapisnik sestanka");
  await expect(body(page)).toContainText("Hvala za zapisnik.");
  await expect(page.getByRole("region", { name: "Pogovor" }).getByRole("textbox", { name: "Besedilo sporočila" })).toHaveCount(0);
});

test("attachments upload, save with the draft and can be removed; failures are shown, nothing is lost", async ({ page, api }) => {
  await newMessage(page);
  await composer(page).getByRole("combobox", { name: "Za", exact: true }).fill("ana@primer.si,");
  const input = composer(page).locator('input[type="file"]');
  await input.setInputFiles({ name: "Ponudba – čista.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 synthetic") });
  const chip = composer(page).getByRole("list", { name: "Priponke" }).getByRole("listitem");
  await expect(chip).toContainText("Ponudba – čista.pdf");
  expect(api.uploads[0]).toMatchObject({ filename: "Ponudba – čista.pdf", csrf: "fixture-csrf-token" });
  await expect.poll(() => api.draftWrites.at(-1)?.body?.attachmentIds).toEqual([expect.stringMatching(/^50000000-/)]);

  await composer(page).getByRole("button", { name: "Odstrani prilogo Ponudba – čista.pdf" }).click();
  await expect.poll(() => api.draftWrites.at(-1)?.body?.attachmentIds).toEqual([]);

  await input.setInputFiles({ name: "velika.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(25 * 1024 * 1024 + 1) });
  await expect(composer(page).getByText("preveliko (skupaj največ 25 MB)")).toBeVisible();
  expect(api.uploads).toHaveLength(1); // refused before uploading
});

test.describe("upload failure", () => {
  test.use({ mockOptions: { uploadsFail: true } });
  test("is shown on the file and can be dismissed", async ({ page }) => {
    await newMessage(page);
    await composer(page).locator('input[type="file"]').setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: Buffer.from("x") });
    await expect(composer(page).getByText("nalaganje ni uspelo")).toBeVisible();
    await composer(page).getByRole("button", { name: "Skrij a.pdf" }).click();
    await expect(composer(page).getByRole("list", { name: "Priponke" })).toHaveCount(0);
  });
});

test("a draft saved elsewhere meanwhile: keep mine (on top of the stored version) or load the newer one", async ({ page, api }) => {
  await newMessage(page);
  await composer(page).getByRole("textbox", { name: "Zadeva" }).fill("Prva");
  await expect(composer(page).getByText(/^Shranjeno ob/).first()).toBeVisible();
  const id = api.draftWrites[0]!.method === "POST" ? [...api.drafts.drafts.keys()].at(-1)! : "";
  // Another device saves version 2 and 3.
  const stored = api.drafts.drafts.get(id)!;
  api.drafts.drafts.set(id, { ...stored, version: 3, subject: "Z druge naprave", html: "<p>Besedilo z druge naprave</p>", text: "Besedilo z druge naprave" });

  await composer(page).getByRole("textbox", { name: "Zadeva" }).fill("Prva, popravljena");
  await expect(composer(page).getByRole("alert")).toContainText("Osnutek je bil medtem spremenjen");
  const writes = api.draftWrites.length;
  await composer(page).getByRole("textbox", { name: "Zadeva" }).fill("Prva, še enkrat");
  await page.waitForTimeout(2000);
  expect(api.draftWrites).toHaveLength(writes); // nothing is saved over the other version until the user chooses

  await composer(page).getByRole("button", { name: "Obdrži mojo" }).click();
  await expect.poll(() => api.draftWrites.at(-1)).toMatchObject({ method: "PUT", body: { version: 3, subject: "Prva, še enkrat" } });
  await expect(composer(page).getByText(/^Shranjeno ob/).first()).toBeVisible();

  api.drafts.drafts.set(id, { ...api.drafts.drafts.get(id)!, version: 9, subject: "Spet drugje", html: "<p>Novejše besedilo</p>" });
  await body(page).click();
  await page.keyboard.type("x");
  await composer(page).getByRole("button", { name: "Naloži novejšo" }).click();
  await expect(composer(page).getByRole("textbox", { name: "Zadeva" })).toHaveValue("Spet drugje");
  await expect(body(page)).toHaveText("Novejše besedilo");
});

test.describe("save failure", () => {
  test.use({ mockOptions: { draftsFail: 500 } });
  test("keeps the text, says it is not saved, retries by itself; the window does not close until it is saved", async ({ page, api }) => {
    await newMessage(page);
    await composer(page).getByRole("textbox", { name: "Zadeva" }).fill("Pomembno");
    await expect(composer(page).getByRole("alert")).toHaveText("Ni shranjeno. Nov poskus čez nekaj sekund.");
    await composer(page).getByRole("button", { name: "Shrani in zapri" }).click();
    await expect(composer(page)).toBeVisible(); // not closed: it would lose the text
    api.draftsFail = null;
    await expect(composer(page).getByText(/^Shranjeno ob/).first()).toBeVisible({ timeout: 10_000 });
    expect(api.drafts.drafts.size).toBe(2);
    await composer(page).getByRole("button", { name: "Shrani in zapri" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});

test("discard deletes the stored draft", async ({ page, api }) => {
  await newMessage(page);
  await composer(page).getByRole("textbox", { name: "Zadeva" }).fill("Ne bo poslano");
  await expect(composer(page).getByText(/^Shranjeno ob/).first()).toBeVisible();
  await composer(page).getByRole("button", { name: "Zavrzi osnutek" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Osnutek je zavržen.");
  expect(api.draftWrites.at(-1)?.method).toBe("DELETE");
  expect(api.drafts.drafts.size).toBe(1); // only the fixture draft is left
});

test("links: web and mail addresses only", async ({ page }) => {
  await newMessage(page);
  await body(page).click();
  await composer(page).getByRole("button", { name: "Povezava" }).click();
  const field = composer(page).getByLabel("Naslov povezave");
  await field.fill("javascript:alert(1)");
  await field.press("Enter");
  await expect(composer(page).getByRole("alert")).toContainText("Vpišite spletni naslov");
  await field.fill("primer.si/ponudba");
  await field.press("Enter");
  await expect(body(page).locator("a")).toHaveAttribute("href", "https://primer.si/ponudba");
});

test("layout: docked on desktop (several side by side), full screen on a phone", async ({ page }, info) => {
  await newMessage(page);
  const box = (await composer(page).boundingBox())!;
  const viewport = page.viewportSize()!;
  if (info.project.name === "mobile") {
    expect(box).toMatchObject({ x: 0, y: 0, width: viewport.width, height: viewport.height });
    // Modal: the page behind is inert and the window says so.
    await expect(page.locator("#main").locator("xpath=..")).toHaveAttribute("inert", "");
    await expect(composer(page)).toHaveAttribute("aria-modal", "true");
    return;
  }
  expect(box.width).toBeLessThanOrEqual(560);
  expect(box.x + box.width).toBeGreaterThan(viewport.width - 40);
  await page.getByRole("complementary").getByRole("button", { name: "Novo sporočilo" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(2);
  await composer(page).getByRole("button", { name: "Pomanjšaj", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Besedilo sporočila" })).toHaveCount(1);
});
