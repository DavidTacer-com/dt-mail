import { mkdirSync } from "node:fs";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { FIXTURE_DRAFT_ID } from "../app/_lib/api/fixtures";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-041: a signature per mailbox, set from the mailbox row's "⋯" → "Podpis", inserted by the composer below the
 * typing area and above the quoted history (new, reply, reply all, forward, a message's own reply), swapped with "Od"
 * while unedited, never inserted again into a reopened draft. Synthetic example content only.
 */
const FIRST = "00000000-0000-4000-8000-000000000101"; // the default identity: "Eva Zgled / Zgled studio" (fixture)
const SECOND = "00000000-0000-4000-8000-000000000102";
const THIRD = "00000000-0000-4000-8000-000000000103"; // prodaja@primer.si
const THREAD = "00000000-0000-4000-8000-000000001098"; // four messages, in the third mailbox
const THIRD_SIG = "Ekipa Primer\nPrimer d.o.o.";

const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [
    {
      // The second mailbox signs with a link and an image, the third (the conversation's) with two lines; the first
      // keeps the fixture signature.
      identities: (ids) =>
        ids.map((i) =>
          i.mailboxId === SECOND
            ? { ...i, signatureHtml: '<p>Eva osebno<br><a href="https://zgled.example/eva">spletna stran</a></p><p><img src="https://zgled.example/logo.png" alt="Logo Zgled"></p>' }
            : i.mailboxId === THIRD
              ? { ...i, signatureHtml: "<p>Ekipa Primer<br>Primer d.o.o.</p>" }
              : i,
        ),
    },
    { option: true },
  ],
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

// Images by https address must not reach a network from the tests: a small synthetic logo stands in.
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="36"><rect width="120" height="36" rx="6" fill="#92F90A"/><text x="60" y="24" font-family="sans-serif" font-size="16" font-weight="700" text-anchor="middle" fill="#1e1c17">ZGLED</text></svg>';
test.beforeEach(async ({ page }) => {
  await page.route("https://zgled.example/**", (route) => route.fulfill({ contentType: "image/svg+xml", body: LOGO }));
});

// SHOTS=light|dark writes the review screenshots to docs/tasks/TASK-041/ in that colour scheme.
const SHOTS = process.env.SHOTS;
if (SHOTS) test.use({ colorScheme: SHOTS === "dark" ? "dark" : "light" });
async function shot(page: Page, name: string, project: string) {
  if (!SHOTS) return;
  mkdirSync("../../docs/tasks/TASK-041", { recursive: true });
  await page.waitForTimeout(300); // tooltips and toasts settle
  await page.screenshot({ path: `../../docs/tasks/TASK-041/${name}-${project}-${SHOTS}.png` });
}

const composer = (page: Page) => page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();
const body = (page: Page) => composer(page).getByRole("textbox", { name: "Besedilo sporočila" });
const reader = (page: Page) => page.getByRole("region", { name: "Pogovor" });

async function newMessage(page: Page) {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
  await expect(body(page)).toBeVisible();
}

/** The cursor on the empty first line (a new message focuses "Za" first). */
const writeAtTop = (page: Page) => body(page).locator("p").first().click();

async function openThread(page: Page) {
  await page.goto(`/mail/inbox?thread=${THREAD}`);
  await expect(reader(page).getByRole("heading", { level: 2 })).toHaveText("Kosilo naslednji teden? (10)");
}

/**
 * The editor's blocks in order, as text: what the user sees from top to bottom. A reply's quote (collapsed behind "⋯",
 * TASK-068) as `quote:` and its text.
 */
const blocks = (editor: Locator) =>
  editor.evaluate((el) =>
    Array.from(el.children, (c) =>
      c.querySelector("[data-quoted-history]") ? `quote:${c.querySelector(".gmail_quote")?.textContent?.trim() ?? ""}` : `${c.tagName.toLowerCase()}:${(c as HTMLElement).innerText.trim()}`,
    ),
  );

async function signatureDialog(page: Page, isMobile: boolean, address: string): Promise<Locator> {
  if (isMobile) await page.getByRole("button", { name: "Meni" }).click();
  const nav = isMobile ? page.getByRole("dialog", { name: "Meni" }).getByRole("navigation", { name: "Nabiralniki" }) : page.locator("aside").getByRole("navigation", { name: "Nabiralniki" });
  await nav.getByRole("button", { name: `Možnosti: ${address}`, exact: true }).click();
  await nav.getByRole("button", { name: "Podpis" }).click();
  const dialog = page.getByRole("dialog", { name: "Podpis" });
  await expect(dialog.getByRole("textbox", { name: "Besedilo podpisa" })).toBeVisible();
  return dialog;
}

test.describe("settings", () => {
  test.use({ mockOptions: {} });

test("set a signature from the mailbox menu: formatting, https link and image, options, preview; the composer uses it", async ({ page, api, isMobile }, info) => {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  const dialog = await signatureDialog(page, isMobile, "prodaja@primer.si");
  const editor = dialog.getByRole("textbox", { name: "Besedilo podpisa" });
  await expect(editor).toHaveText("");
  await expect(dialog.getByRole("switch", { name: "Dodaj v nova sporočila" })).toBeChecked();
  await expect(dialog.getByRole("switch", { name: "Dodaj v odgovore in posredovana sporočila" })).toBeChecked();
  await expect(dialog.locator("[data-signature-preview]")).toContainText("Brez podpisa.");

  await editor.click();
  await page.keyboard.type("Prodaja Primer");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Tel. 01 000 00 00");
  // The first line in bold: selected, then the toolbar.
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("Shift+End");
  const bold = dialog.getByRole("button", { name: "Krepko" });
  await bold.click();
  await expect(bold).toHaveAttribute("aria-pressed", "true");
  // The toolbar hands the focus back to the text after the tap and the editor takes the moved caret a moment later: an
  // Enter pressed before that replaces the still selected line (seen on the phone project). Wait for the editor's own
  // selection, not only the page's.
  await expect(editor).toBeFocused();
  await expect(async () => {
    await page.keyboard.press("ControlOrMeta+End");
    expect(await editor.evaluate((el) => (el as unknown as { editor: { state: { selection: { empty: boolean } } } }).editor.state.selection.empty)).toBe(true);
  }).toPass();
  await page.keyboard.press("Enter");
  await expect(editor.locator("strong")).toHaveText("Prodaja Primer");

  // A link: http is refused (signatures keep https and mailto only), https is taken.
  await dialog.getByRole("button", { name: "Povezava" }).click();
  const link = dialog.getByRole("textbox", { name: "Naslov povezave" });
  await link.fill("http://primer.example");
  await link.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText("Vpišite spletni naslov (https://…) ali e-poštni naslov.");
  await link.fill("https://primer.example");
  await link.press("Enter");
  await page.keyboard.press("Enter");

  // An image by https address with alt text; data: and http: are refused.
  await dialog.getByRole("button", { name: "Slika" }).click();
  const src = dialog.getByRole("textbox", { name: "Naslov slike" });
  for (const bad of ["http://zgled.example/logo.png", "data:image/png;base64,AAAA"]) {
    await src.fill(bad);
    await src.press("Enter");
    await expect(dialog.getByRole("alert")).toHaveText("Vpišite naslov slike, ki se začne s https://.");
  }
  await src.fill("https://zgled.example/logo.png");
  await dialog.getByRole("textbox", { name: "Opis slike" }).fill("Logo Primer");
  await dialog.getByRole("button", { name: "Vstavi" }).click();
  await expect(editor.locator('img[src="https://zgled.example/logo.png"]')).toHaveAttribute("alt", "Logo Primer");

  const preview = dialog.locator("[data-signature-preview]");
  await expect(preview).toContainText("Pozdravljeni, …");
  await expect(preview.locator("strong")).toHaveText("Prodaja Primer");
  await expect(preview.getByRole("link", { name: "https://primer.example" })).toHaveAttribute("href", "https://primer.example/");
  await expect(preview.getByRole("img", { name: "Logo Primer" })).toBeVisible();
  await dialog.getByRole("switch", { name: "Dodaj v odgovore in posredovana sporočila" }).click({ force: true });
  await shot(page, "settings", info.project.name);

  await dialog.getByRole("button", { name: "Shrani podpis" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "Podpis za prodaja@primer.si je shranjen." })).toBeVisible();
  const write = api.signatureWrites.at(-1)!;
  expect(write).toMatchObject({ id: "00000000-0000-4000-8000-000000000103", csrf: "fixture-csrf-token", body: { onNew: true, onReply: false } });
  // (Android's Enter can leave a trailing <br> in the line it ends: not part of what is checked here.)
  expect(String(write.body.html).replace(/<br><\/p>/g, "</p>")).toBe(
    '<p><strong>Prodaja Primer</strong><br>Tel. 01 000 00 00</p><p><a target="_blank" rel="noopener noreferrer nofollow" href="https://primer.example/">https://primer.example</a></p><p><img src="https://zgled.example/logo.png" alt="Logo Primer"></p>',
  );

  // Reopened: the stored signature and options.
  const again = await signatureDialog(page, isMobile, "prodaja@primer.si");
  await expect(again.getByRole("textbox", { name: "Besedilo podpisa" })).toContainText("Prodaja Primer");
  await expect(again.getByRole("switch", { name: "Dodaj v odgovore in posredovana sporočila" })).not.toBeChecked();
  await again.getByRole("button", { name: "Prekliči" }).click();

  // A new message from that mailbox gets it (onNew), with its text part readable.
  await newMessage(page);
  await composer(page).getByRole("combobox", { name: /^Od/ }).selectOption("00000000-0000-4000-8000-000000000103");
  await expect(body(page)).toContainText("Prodaja Primer");
  await writeAtTop(page);
  await page.keyboard.type("x");
  await expect.poll(() => String(api.draftWrites.at(-1)?.body?.text).replace(/\n(?=\n\n)/g, "")).toContain("Prodaja Primer\nTel. 01 000 00 00\n\nhttps://primer.example\n\n[Logo Primer]");
});

test("a signature over 10 KB, or one the api refuses, is shown as too large; clearing saves no signature", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  let dialog = await signatureDialog(page, isMobile, "info@zgled-studio.si");
  const editor = dialog.getByRole("textbox", { name: "Besedilo podpisa" });
  await expect(editor).toContainText("Eva Zgled");
  // Pasted text larger than the limit: refused before any request.
  await editor.click();
  await editor.evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text/plain", "x".repeat(10_300));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await dialog.getByRole("button", { name: "Shrani podpis" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Podpis je prevelik (največ 10 KB). Skrajšajte ga ali odstranite kakšno sliko.");
  await expect(editor).toHaveAttribute("aria-invalid", "true");
  expect(api.signatureWrites).toEqual([]);

  // Emptied: saved as no signature.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  await expect(dialog.locator("[data-signature-preview]")).toContainText("Brez podpisa.");
  await dialog.getByRole("button", { name: "Shrani podpis" }).click();
  await expect(dialog).toBeHidden();
  expect(api.signatureWrites.at(-1)!.body).toEqual({ html: null, mode: "simple", onNew: true, onReply: true });
  await expect(page.getByRole("status").filter({ hasText: "Podpis za info@zgled-studio.si je odstranjen." })).toBeVisible();

  // The api's own refusal (bytes after cleaning) is shown the same way.
  await page.route(/\/api\/v1\/mailboxes\/[0-9a-f-]{36}\/signature$/, (route) =>
    route.request().method() === "PUT" ? route.fulfill({ status: 400, json: { error: { code: "validation_failed", message: "x", requestId: "00000000-0000-4000-8000-000000000000", details: [{ field: "html", issue: "too_large" }] } } }) : route.fallback(),
  );
  dialog = await signatureDialog(page, isMobile, "info@zgled-studio.si");
  await dialog.getByRole("textbox", { name: "Besedilo podpisa" }).click();
  await page.keyboard.type("Nov podpis");
  await dialog.getByRole("button", { name: "Shrani podpis" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Podpis je prevelik (največ 10 KB). Skrajšajte ga ali odstranite kakšno sliko.");
  await expect(dialog).toBeVisible();
});

});

test("new message: an empty line to write on, then the signature", async ({ page, api }, info) => {
  await newMessage(page);
  expect(await blocks(body(page))).toEqual(["p:", "p:Eva Zgled\nZgled studio"]);
  await shot(page, "composer-new", info.project.name);
  await writeAtTop(page);
  await page.keyboard.type("Pozdravljeni");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.html).toBe("<p>Pozdravljeni</p><p>Eva Zgled<br>Zgled studio</p>");
  expect(api.draftWrites.at(-1)!.body!.text).toBe("Pozdravljeni\n\nEva Zgled\nZgled studio");
});

for (const mode of ["Odgovori", "Odgovori vsem"] as const) {
  test(`${mode}: the signature sits between the typing line and the quote`, async ({ page, api }, info) => {
    await openThread(page);
    if (mode === "Odgovori") await reader(page).getByRole("button", { name: mode, exact: true }).click();
    else {
      // The latest message has no Cc: reply all from the third message's menu (it has one).
      await reader(page).getByRole("button", { expanded: false }).nth(2).click();
      const card = reader(page).getByRole("article").filter({ hasText: "Pošiljam še nekaj podrobnosti." }).first();
      await card.getByRole("button", { name: /^Več dejanj: / }).click();
      await card.getByRole("button", { name: "Odgovori vsem" }).click();
    }
    const order = await blocks(body(page));
    expect(order[0]).toBe("p:");
    expect(order[1]).toBe(`p:${THIRD_SIG}`);
    expect(order[2]).toMatch(/^quote:Dne .+ napisal:/);
    if (mode === "Odgovori") await shot(page, "composer-reply", info.project.name);
    await page.keyboard.type("Hvala.");
    await expect.poll(() => api.draftWrites.at(-1)?.body?.html).toMatch(/^<p>Hvala\.<\/p><p>Ekipa Primer<br>Primer d\.o\.o\.<\/p><div class="gmail_quote">/);
  });
}

test("a message's own reply (an earlier message) gets the signature above its quote", async ({ page }) => {
  await openThread(page);
  await reader(page).getByRole("button", { expanded: false }).nth(1).click();
  await reader(page).getByRole("article").nth(0).getByRole("button", { name: /^Odgovori: jaz/ }).click();
  const order = await blocks(body(page));
  expect(order.slice(0, 2)).toEqual(["p:", `p:${THIRD_SIG}`]);
  expect(order[2]).toMatch(/^quote:.*Hvala, se slišimo\./s);
});

test("forward: the api's draft starts with the signature above the forwarded part; Od swaps it while unedited", async ({ page, api }, info) => {
  await openThread(page);
  await reader(page).getByRole("button", { name: "Posreduj", exact: true }).click();
  await expect(composer(page).getByRole("heading", { name: "Posredovanje" })).toBeVisible();
  expect(await blocks(body(page))).toEqual(["p:", `p:${THIRD_SIG}`]);
  await expect(composer(page).getByRole("region", { name: "Posredovano sporočilo" })).toBeVisible();
  await shot(page, "composer-forward", info.project.name);
  // Another identity: its signature (link and image) replaces the first one; the text part keeps the link address.
  await composer(page).getByRole("combobox", { name: /^Od/ }).selectOption(SECOND);
  await expect(body(page)).toContainText("Eva osebno");
  await expect(body(page)).not.toContainText("Ekipa Primer");
  await expect(body(page).getByRole("img", { name: "Logo Zgled" })).toBeVisible();
  await expect.poll(() => api.draftWrites.at(-1)?.body?.mailboxId).toBe(SECOND);
  expect(api.draftWrites.at(-1)!.body!.text).toBe("\n\nEva osebno\nspletna stran <https://zgled.example/eva>\n\n[Logo Zgled]");
});

test("Od in a reply swaps the signature and keeps the quote; once edited the block stays", async ({ page }) => {
  await openThread(page);
  await reader(page).getByRole("button", { name: "Odgovori", exact: true }).click();
  const from = composer(page).getByRole("combobox", { name: /^Od/ });
  await from.selectOption(SECOND);
  let order = await blocks(body(page));
  expect(order.slice(0, 2)).toEqual(["p:", "p:Eva osebno\nspletna stran"]);
  expect(order.some((b) => b.startsWith("quote:Dne "))).toBe(true);
  expect(order.join("|")).not.toContain("Ekipa Primer");
  // Edit the block: changing Od again leaves it as the user made it.
  await body(page).getByText("Eva osebno").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" (urejeno)");
  await from.selectOption(THIRD);
  order = await blocks(body(page));
  expect(order.join("|")).toContain("Eva osebno (urejeno)");
  expect(order.join("|")).not.toContain("Ekipa Primer");
});

test.describe("options per mailbox", () => {
  test.use({
    mockOptions: {
      identities: (ids) =>
        ids.map((i) =>
          i.mailboxId === FIRST
            ? { ...i, signatureOnNew: false, signatureOnReply: true }
            : i.mailboxId === SECOND
              ? { ...i, signatureHtml: "<p>Samo nova</p>", signatureOnReply: false }
              : { ...i, signatureHtml: "<p>Ekipa Primer<br>Primer d.o.o.</p>" },
        ),
    },
  });

  test("off for new messages: none in a new one, present in a reply; off for replies: none in a reply or forward", async ({ page }) => {
    await newMessage(page);
    await expect(body(page)).not.toContainText("Eva Zgled");
    // Od to an identity that signs new messages: inserted there.
    await composer(page).getByRole("combobox", { name: /^Od/ }).selectOption(SECOND);
    await expect(body(page)).toContainText("Samo nova");
    await composer(page).getByRole("button", { name: "Zavrzi osnutek" }).click();
    await expect(composer(page)).toHaveCount(0);

    await openThread(page);
    await reader(page).getByRole("button", { name: "Odgovori", exact: true }).click();
    await expect(body(page)).toContainText("Ekipa Primer");
    // An identity without the reply option gives the reply no signature.
    await composer(page).getByRole("combobox", { name: /^Od/ }).selectOption(SECOND);
    await expect(body(page)).not.toContainText("Ekipa Primer");
    await expect(body(page)).not.toContainText("Samo nova");
    // The quote stays, collapsed behind "⋯" (TASK-068).
    await expect(body(page).locator("blockquote")).toHaveCount(1);
    await expect(composer(page).getByRole("button", { name: "Pokaži citirano besedilo" })).toBeVisible();
  });
});

test("a reopened draft keeps what it had: no second signature", async ({ page, api }) => {
  // The fixture draft of the first mailbox (which has a signature) was stored without one.
  await page.goto("/mail/inbox");
  await page.getByRole("list", { name: "Prejeto" }).getByRole("link").filter({ hasText: "Zapisnik sestanka" }).first().click();
  await reader(page).getByRole("button", { name: "Nadaljuj z urejanjem" }).click();
  await expect(body(page)).toContainText("Hvala za zapisnik.");
  await expect(body(page)).not.toContainText("Eva Zgled");
  // A draft saved with its signature keeps exactly one after a reopen.
  await body(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Konec.");
  await expect.poll(() => api.draftWrites.at(-1)?.id).toBe(FIXTURE_DRAFT_ID);
  expect(api.draftWrites.at(-1)!.body!.html).not.toContain("Eva Zgled");
});
