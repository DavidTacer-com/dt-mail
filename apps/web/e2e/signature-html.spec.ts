import { mkdirSync } from "node:fs";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { SIGNATURE_TABLE } from "@dt-mail/mail-html/fixtures";
import { sanitizeHtmlSignature, signatureBlock } from "@dt-mail/mail-html";
import { FIXTURE_DRAFT_ID } from "../app/_lib/api/fixtures";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-041b: HTML signatures. The settings' "HTML koda" mode (code field, live preview cleaned by the api's rules in a
 * sandboxed frame, a note on what was removed), and the composer's one non-editable signature block: inserted like a
 * simple signature, swapped by "Od", removed as a whole, kept once in a reopened draft. Synthetic content only.
 */
const FIRST = "00000000-0000-4000-8000-000000000101"; // the default identity: simple fixture signature "Eva Zgled"
const SECOND = "00000000-0000-4000-8000-000000000102";
const THIRD = "00000000-0000-4000-8000-000000000103"; // prodaja@primer.si, no signature in the store

/** The generator-made table signature as the api stores it. */
const TABLE = sanitizeHtmlSignature(SIGNATURE_TABLE).html;
const BLOCK = signatureBlock(TABLE, "html");

const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{ identities: (ids) => ids.map((i) => (i.mailboxId === SECOND ? { ...i, signatureHtml: TABLE, signatureMode: "html" as const } : i)) }, { option: true }],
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

// The signature's https images never reach a network: one small synthetic tile stands in for all of them.
const TILE = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" rx="40" fill="#1d6f5f"/><text x="40" y="48" font-family="sans-serif" font-size="20" font-weight="700" text-anchor="middle" fill="#fff">P</text></svg>';
test.beforeEach(async ({ page }) => {
  await page.route("https://cdn.primer.example/**", (route) => route.fulfill({ contentType: "image/svg+xml", body: TILE }));
});

// SHOTS=light|dark writes the review screenshots to docs/tasks/TASK-041b/ in that colour scheme.
const SHOTS = process.env.SHOTS;
if (SHOTS) test.use({ colorScheme: SHOTS === "dark" ? "dark" : "light" });
async function shot(page: Page, name: string, project: string) {
  if (!SHOTS) return;
  mkdirSync("../../docs/tasks/TASK-041b", { recursive: true });
  await page.waitForTimeout(400); // frames, tooltips and toasts settle
  await page.screenshot({ path: `../../docs/tasks/TASK-041b/${name}-${project}-${SHOTS}.png` });
}

const composer = (page: Page) => page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();
const body = (page: Page) => composer(page).getByRole("textbox", { name: "Besedilo sporočila" });
const sigBlocks = (page: Page) => body(page).locator("[data-dt-signature-view]");
const sigFrame = (scope: Locator) => scope.frameLocator('iframe[title="Podpis (HTML)"]');
const lastDraft = (api: MockState) => api.draftWrites.at(-1)?.body;
/**
 * HTML compared as markup, not bytes: the editor serialises with the browser (`<img …>` without " /") and TipTap keeps
 * an empty paragraph after a block at the end of the body.
 */
const markup = (html: string | undefined) => (html ?? "").replace(/\s*\/>/g, ">").replace(/&nbsp;/g, "\u00a0").replace(/(?:<p><\/p>)+$/, "");

async function newMessage(page: Page) {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
  await expect(body(page)).toBeVisible();
}

async function signatureDialog(page: Page, isMobile: boolean, address: string): Promise<Locator> {
  if (isMobile) await page.getByRole("button", { name: "Meni" }).click();
  const nav = isMobile ? page.getByRole("dialog", { name: "Meni" }).getByRole("navigation", { name: "Nabiralniki" }) : page.locator("aside").getByRole("navigation", { name: "Nabiralniki" });
  await nav.getByRole("button", { name: `Možnosti: ${address}`, exact: true }).click();
  await nav.getByRole("button", { name: "Podpis" }).click();
  const dialog = page.getByRole("dialog", { name: "Podpis" });
  await expect(dialog.getByRole("radio", { name: "HTML koda" })).toBeVisible();
  return dialog;
}

test("settings: HTML code with a live preview and a note on what was removed; saved as html; the composer inserts it as one block", async ({ page, api, isMobile }, info) => {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  const dialog = await signatureDialog(page, isMobile, "prodaja@primer.si");
  // The simple editor stays the default.
  await expect(dialog.getByRole("radio", { name: "Urejevalnik" })).toBeChecked();
  await expect(dialog.getByRole("textbox", { name: "Besedilo podpisa" })).toBeVisible();
  await dialog.getByRole("radio", { name: "HTML koda" }).check();
  const code = dialog.getByRole("textbox", { name: "HTML koda podpisa" });
  await expect(code).toHaveValue("");
  await expect(dialog.locator("[data-signature-preview]")).toContainText("Brez podpisa.");

  // Pasted code with things that must go: a script, an event handler, positioning, an http image.
  const pasted = SIGNATURE_TABLE.replace("<table ", '<table onclick="steal()" ').replace("padding-left: 16px;", "padding-left: 16px; position: fixed;") + '<script>alert(1)</script><img src="http://insecure.example/x.png">';
  await code.fill(pasted);
  const frame = dialog.frameLocator('iframe[title="Predogled podpisa"]');
  await expect(frame.getByText("Vodja prodaje")).toBeVisible();
  await expect(frame.locator("table").first()).toHaveAttribute("cellpadding", "0");
  await expect(frame.getByRole("img", { name: "Primer d.o.o." })).toBeVisible();
  const removed = dialog.locator("[data-signature-removed]");
  await expect(removed).toContainText("Pri čiščenju odstranjeno:");
  for (const name of ["<script>", "class", "onclick", "position:", "1 slika (samo https)"]) await expect(removed).toContainText(name);
  // The preview is the api's own cleaning (the request carried the code and the mode).
  expect(api.signaturePreviews.at(-1)).toMatchObject({ id: THIRD, body: { mode: "html" }, csrf: "fixture-csrf-token" });
  await removed.scrollIntoViewIfNeeded();
  await shot(page, "settings-html", info.project.name);

  await dialog.getByRole("button", { name: "Shrani podpis" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "Podpis za prodaja@primer.si je shranjen." })).toBeVisible();
  expect(api.signatureWrites.at(-1)).toMatchObject({ id: THIRD, body: { mode: "html", html: pasted.trim(), onNew: true, onReply: true } });

  // Reopened: HTML mode with the stored (cleaned) code.
  const again = await signatureDialog(page, isMobile, "prodaja@primer.si");
  await expect(again.getByRole("radio", { name: "HTML koda" })).toBeChecked();
  const stored = await again.getByRole("textbox", { name: "HTML koda podpisa" }).inputValue();
  expect(stored).toContain('<table cellpadding="0" cellspacing="0" border="0"');
  expect(stored).not.toMatch(/script|onclick|position|http:/);
  await expect(again.locator("[data-signature-removed]")).toHaveText("Nič ni bilo odstranjeno.");
  await again.getByRole("button", { name: "Prekliči" }).click();

  // A new message from that mailbox: one signature block below the typing line, in a sandboxed frame.
  await newMessage(page);
  await composer(page).getByRole("combobox", { name: /^Od/ }).selectOption(THIRD);
  await expect(sigBlocks(page)).toHaveCount(1);
  await expect(sigFrame(sigBlocks(page)).getByText("Vodja prodaje")).toBeVisible();
  await body(page).locator("p").first().click();
  await page.keyboard.type("Pozdravljeni");
  await expect.poll(() => lastDraft(api)?.html).toMatch(/^<p>Pozdravljeni<\/p><div data-dt-signature="html"><table cellpadding="0" cellspacing="0" border="0"/);
  expect(lastDraft(api)!.text).toContain("Pozdravljeni\n\n[Primer d.o.o.] Ana Zgled\nVodja prodaje");
  expect(lastDraft(api)!.text).toContain("[T] +386 1 000 00 00 <+38610000000>");
});

test("settings: HTML code larger than 32 KB after cleaning is refused before any save; switching modes keeps each one's content", async ({ page, api, isMobile }) => {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  const dialog = await signatureDialog(page, isMobile, "prodaja@primer.si");
  await dialog.getByRole("textbox", { name: "Besedilo podpisa" }).click();
  await page.keyboard.type("Preprosto");
  await dialog.getByRole("radio", { name: "HTML koda" }).check();
  const code = dialog.getByRole("textbox", { name: "HTML koda podpisa" });
  // The simple signature is where the code starts.
  await expect(code).toHaveValue("<p>Preprosto</p>");
  await code.fill(`<div style="color:#333">${"a".repeat(33_000)}</div>`);
  await expect(dialog.getByRole("textbox", { name: "HTML koda podpisa" })).toHaveAttribute("aria-invalid", "true");
  await dialog.getByRole("button", { name: "Shrani podpis" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Podpis je prevelik (največ 32 KB po čiščenju). Skrajšajte kodo ali odstranite kakšen del.");
  expect(api.signatureWrites).toEqual([]);
  // Back to the editor: its text is still there; saved as a simple signature.
  await dialog.getByRole("radio", { name: "Urejevalnik" }).check();
  await expect(dialog.getByRole("textbox", { name: "Besedilo podpisa" })).toHaveText("Preprosto");
  await dialog.getByRole("button", { name: "Shrani podpis" }).click();
  await expect(dialog).toBeHidden();
  expect(api.signatureWrites.at(-1)!.body).toMatchObject({ mode: "simple", html: "<p>Preprosto</p>" });
});

test("composer: Od swaps an HTML signature block and a simple one while untouched; the block is removed as a whole", async ({ page, api }, info) => {
  await newMessage(page);
  // The default identity's simple signature.
  await expect(body(page)).toContainText("Eva Zgled");
  const from = composer(page).getByRole("combobox", { name: /^Od/ });
  await from.selectOption(SECOND);
  await expect(sigBlocks(page)).toHaveCount(1);
  await expect(body(page)).not.toContainText("Eva Zgled");
  await expect(sigFrame(sigBlocks(page)).getByText("Vodja prodaje")).toBeVisible();
  await expect.poll(() => markup(lastDraft(api)?.html)).toBe(markup(`<p></p>${BLOCK}`));
  await shot(page, "composer-html", info.project.name);
  // Back to the simple one, then again to the HTML block: exactly one block each time.
  await from.selectOption(FIRST);
  await expect(sigBlocks(page)).toHaveCount(0);
  await expect(body(page)).toContainText("Eva Zgled");
  await from.selectOption(SECOND);
  await expect(sigBlocks(page)).toHaveCount(1);
  // The × removes the block; nothing of it stays in the draft.
  await sigBlocks(page).hover();
  await sigBlocks(page).getByRole("button", { name: "Odstrani podpis" }).click();
  await expect(sigBlocks(page)).toHaveCount(0);
  await page.keyboard.type("Brez podpisa");
  await expect.poll(() => lastDraft(api)?.html).toContain("<p>Brez podpisa</p>");
  expect(lastDraft(api)!.html).not.toContain("data-dt-signature");
  expect(lastDraft(api)!.text).not.toContain("Vodja prodaje");
  // Removed, the block is the user's choice: Od no longer brings one back.
  await from.selectOption(FIRST);
  await expect(body(page)).not.toContainText("Eva Zgled");
});

test("composer: a reply gets the block between the typing line and the quote; Backspace on the selected block removes it", async ({ page, api }) => {
  await page.goto("/mail/inbox?thread=00000000-0000-4000-8000-000000001098");
  const reader = page.getByRole("region", { name: "Pogovor" });
  await expect(reader.getByRole("heading", { level: 2 })).toHaveText("Kosilo naslednji teden? (10)");
  await reader.getByRole("button", { name: "Odgovori", exact: true }).click();
  await composer(page).getByRole("combobox", { name: /^Od/ }).selectOption(SECOND);
  await expect(sigBlocks(page)).toHaveCount(1);
  const order = await body(page).evaluate((el) =>
    Array.from(el.children, (c) => (c.querySelector("[data-dt-signature-view]") ? "signature" : c.querySelector("[data-quoted-history]") ? "quote" : c.tagName.toLowerCase())),
  );
  expect(order.slice(0, 3)).toEqual(["p", "signature", "quote"]);
  await expect.poll(() => lastDraft(api)?.html).toMatch(/^<p><\/p><div data-dt-signature="html">.*<\/div><div class="gmail_quote">/s);
  // A click selects the block (the frame does not take it); Backspace removes it, the quote stays.
  await sigBlocks(page).click();
  await page.keyboard.press("Backspace");
  await expect(sigBlocks(page)).toHaveCount(0);
  await expect(body(page).locator("blockquote")).toHaveCount(1);
});

test("a reopened draft with an HTML signature shows the one block and keeps it: no second insert", async ({ page, api }) => {
  const draft = api.drafts.drafts.get(FIXTURE_DRAFT_ID)!;
  draft.html = `<p>Hvala za zapisnik.</p>${BLOCK}`;
  await page.goto("/mail/inbox");
  await page.getByRole("list", { name: "Prejeto" }).getByRole("link").filter({ hasText: "Zapisnik sestanka" }).first().click();
  await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Nadaljuj z urejanjem" }).click();
  await expect(body(page)).toContainText("Hvala za zapisnik.");
  await expect(sigBlocks(page)).toHaveCount(1);
  await body(page).getByText("Hvala za zapisnik.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Konec.");
  await expect.poll(() => api.draftWrites.at(-1)?.id).toBe(FIXTURE_DRAFT_ID);
  expect(markup(lastDraft(api)!.html)).toBe(markup(`<p>Hvala za zapisnik. Konec.</p>${BLOCK}`));
});

test("pasted HTML with the signature marker never becomes a signature block", async ({ page }) => {
  await newMessage(page);
  await body(page).locator("p").first().click();
  await body(page).evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text/html", '<div data-dt-signature="html"><table><tr><td>Vstavljeno</td></tr></table></div>');
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(body(page)).toContainText("Vstavljeno");
  await expect(sigBlocks(page)).toHaveCount(0);
});
