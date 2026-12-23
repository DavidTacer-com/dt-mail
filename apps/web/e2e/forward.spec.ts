import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

// TASK-018d: "Posreduj" opens the same full composer as "Novo sporočilo" with the forwarded message below the text
// and the original's attachments as chips (prepared on the server, removable); send waits for them.

const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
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

const composer = (page: Page) => page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();
const chips = (page: Page) => composer(page).getByRole("list", { name: "Priponke" }).getByRole("listitem");

async function forward(page: Page, subject: string) {
  await page.goto("/mail/inbox");
  await page.getByRole("list", { name: "Prejeto" }).getByRole("link").filter({ hasText: subject }).first().click();
  const reader = page.getByRole("region", { name: "Pogovor" });
  await expect(reader.getByRole("heading", { level: 2 })).toHaveText(subject);
  await reader.getByRole("button", { name: "Posreduj" }).click();
  await expect(composer(page)).toBeVisible();
}

test("Posreduj opens the full composer: Fwd: subject, focus in Za, forwarded part, attachment chips that get ready; remove one; send", async ({ page, api }, info) => {
  await forward(page, "Fotografije z odprtja razstave");
  const c = composer(page);
  // A window like "Novo sporočilo" (docked dialog, expandable), never a small box under the conversation.
  await expect(page.getByRole("region", { name: "Pogovor" }).getByRole("textbox", { name: "Besedilo sporočila" })).toHaveCount(0);
  await expect(c.getByRole("heading", { name: "Posredovanje" })).toBeVisible();
  if (info.project.name === "desktop") await expect(c.getByRole("button", { name: "Povečaj" })).toBeVisible();
  await expect(c.getByRole("combobox", { name: "Za", exact: true })).toBeFocused();
  await expect(c.getByRole("textbox", { name: "Zadeva" })).toHaveValue("Fwd: Fotografije z odprtja razstave");
  await expect(c.getByRole("list", { name: "Za" }).getByRole("listitem")).toHaveCount(0);
  expect(api.forwards).toHaveLength(1);
  expect(api.forwards[0]).toMatchObject({ csrf: "fixture-csrf-token", body: { timeZone: expect.any(String) } });

  // The forwarded message, as it will be sent: header block and the original's text.
  const part = c.getByRole("region", { name: "Posredovano sporočilo" }).frameLocator("iframe");
  await expect(part.getByText("---------- Posredovano sporočilo ----------")).toBeVisible();
  await expect(part.getByText(/Od: Nina Golob <nina@foto-golob\.si>/)).toBeVisible();
  await expect(part.getByText(/Tukaj je povezava do vseh fotografij/)).toBeVisible();

  // Both files of the original, first being prepared on the server, then ready with their size.
  await expect(chips(page)).toHaveCount(2);
  await expect(c.getByText("Pripravljam priponke …")).toBeVisible();
  await expect(chips(page).filter({ hasText: "pripravljam …" })).toHaveCount(2);
  await expect(chips(page).filter({ hasText: "Ponudba_v2.pdf" })).toContainText(/248 KB|254 kB|248,0 KB|254 KB/);
  await expect(c.getByText("Pripravljam priponke …")).toHaveCount(0);
  await c.getByRole("button", { name: "Odstrani prilogo Tloris.png" }).click();
  await expect(chips(page)).toHaveCount(1);

  await c.getByRole("combobox", { name: "Za", exact: true }).fill("bor@primer.si,");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Za tvoj pregled.");
  await c.getByRole("button", { name: "Pošlji", exact: true }).click();
  await expect(composer(page)).toHaveCount(0);
  const sent = api.sends.at(-1)!;
  const stored = api.drafts.get(sent.draftId);
  expect(stored).not.toBe("not_found");
  if (stored !== "not_found") {
    expect(stored.attachments.map((a) => [a.filename, a.state])).toEqual([["Ponudba_v2.pdf", "ready"]]);
    expect(stored.forwardOfMessageId).toMatch(/^10000000-/);
    expect(stored.to).toEqual([{ name: null, address: "bor@primer.si" }]);
  }
});

test("send waits for attachments being prepared; a copy that failed is shown and must be removed first", async ({ page, api }) => {
  api.drafts.forwardMs = 60_000;
  await forward(page, "Fotografije z odprtja razstave");
  const c = composer(page);
  await c.getByRole("combobox", { name: "Za", exact: true }).fill("bor@primer.si,");
  await c.getByRole("button", { name: "Pošlji", exact: true }).click();
  await expect(c.getByRole("alert").filter({ hasText: "Priponke se še pripravljajo. Pošljite, ko so pripravljene." })).toBeVisible();
  expect(api.sends).toHaveLength(0);
  await c.getByRole("button", { name: "Zavrzi osnutek" }).click();
  await expect(composer(page)).toHaveCount(0);

  api.drafts.forwardMs = 300;
  api.drafts.forwardFails.add("Tloris.png");
  await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Posreduj" }).click();
  const d = composer(page);
  await expect(chips(page).filter({ hasText: "Tloris.png" })).toContainText("ni na voljo");
  await d.getByRole("combobox", { name: "Za", exact: true }).fill("bor@primer.si,");
  await d.getByRole("button", { name: "Pošlji", exact: true }).click();
  await expect(d.getByRole("alert").filter({ hasText: "Nekaterih priponk ni bilo mogoče pripraviti." })).toBeVisible();
  expect(api.sends).toHaveLength(0);
  await d.getByRole("button", { name: "Odstrani prilogo Tloris.png" }).click();
  await d.getByRole("button", { name: "Pošlji", exact: true }).click();
  await expect(composer(page)).toHaveCount(0);
  expect(api.sends).toHaveLength(1);
});

test("the original's body shows under the header block, in full: plain-text and HTML originals, docked window", async ({ page }) => {
  for (const [subject, text, last] of [
    ["Obračun za oktober", /Pošiljamo obračun DDV za oktober/, /Lep pozdrav/],
    ["Ponudba za prenovo pisarne – popravljena različica", /Sejna miza je zdaj krajša/, /Mojca/],
  ] as const) {
    await forward(page, subject);
    const frame = composer(page).getByRole("region", { name: "Posredovano sporočilo" }).frameLocator("iframe");
    await expect(frame.getByText("---------- Posredovano sporočilo ----------")).toBeVisible();
    await expect(frame.getByText(text).first()).toBeVisible();
    // The frame is as tall as its content: the last line is inside it, not cut off.
    const last_ = frame.getByText(last).last();
    await last_.scrollIntoViewIfNeeded();
    await expect(last_).toBeVisible();
    const iframe = composer(page).getByRole("region", { name: "Posredovano sporočilo" }).locator("iframe");
    const [outer, inner] = [(await iframe.boundingBox())!.height, await frame.locator("body").evaluate((b) => b.scrollHeight)];
    expect(outer).toBeGreaterThanOrEqual(inner - 2);
    await composer(page).getByRole("button", { name: "Shrani in zapri" }).click();
    await expect(composer(page)).toHaveCount(0);
  }
});

test("an HTML original is shown as it was received; a message without files has no chips", async ({ page }) => {
  await forward(page, "Obračun za oktober");
  await expect(chips(page)).toHaveCount(0);
  await composer(page).getByRole("button", { name: "Shrani in zapri" }).click();
  await forward(page, "Ponudba za prenovo pisarne – popravljena različica");
  const part = composer(page).getByRole("region", { name: "Posredovano sporočilo" }).frameLocator("iframe");
  await expect(part.getByText(/Sejna miza je zdaj krajša/)).toBeVisible();
  await expect(part.getByRole("link", { name: "spletni strani" })).toBeVisible();
  await expect(chips(page)).toHaveCount(1);
});

test("the forwarded message can be removed (TASK-078): asks first, then it is gone from the window, the draft and the send; files stay", async ({ page, api }) => {
  await forward(page, "Fotografije z odprtja razstave");
  const c = composer(page);
  const region = c.getByRole("region", { name: "Posredovano sporočilo" });
  await expect(region.frameLocator("iframe").getByText("---------- Posredovano sporočilo ----------")).toBeVisible();
  await expect(chips(page)).toHaveCount(2);

  // Cancel keeps it.
  await region.getByRole("button", { name: "Odstrani posredovano sporočilo" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Priponke ostanejo");
  await confirm.getByRole("button", { name: "Prekliči" }).click();
  await expect(region).toBeVisible();

  await region.getByRole("button", { name: "Odstrani posredovano sporočilo" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Odstrani", exact: true }).click();
  await expect(c.getByRole("region", { name: "Posredovano sporočilo" })).toHaveCount(0);
  await expect(chips(page)).toHaveCount(2);
  await expect.poll(() => api.draftWrites.at(-1)?.body).toMatchObject({ dropForwarded: true });

  await c.getByRole("combobox", { name: "Za", exact: true }).fill("bor@primer.si,");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Samo priponke.");
  await c.getByRole("button", { name: "Pošlji", exact: true }).click();
  await expect(composer(page)).toHaveCount(0);
  const stored = api.drafts.get(api.sends.at(-1)!.draftId);
  expect(stored).not.toBe("not_found");
  if (stored !== "not_found") {
    expect(stored.forwardedHtml).toBe("");
    expect(stored.forwardedText).toBe("");
    expect(stored.attachments.map((a) => a.filename).sort()).toEqual(["Ponudba_v2.pdf", "Tloris.png"]);
  }
});
