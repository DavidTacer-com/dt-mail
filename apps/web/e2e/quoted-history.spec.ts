import { expect, test as base, type Page } from "@playwright/test";
import { FIXTURE_DRAFT_ID } from "../app/_lib/api/fixtures";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-068: quoted history, Gmail-like. A reply's quote is collapsed behind "⋯" in the composer but saved and sent in
 * Gmail's structure; the reading view hides the quote a message carries below its new text. Synthetic text only.
 */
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
const body = (page: Page) => composer(page).getByRole("textbox", { name: "Besedilo sporočila" });
const reader = (page: Page) => page.getByRole("region", { name: "Pogovor" });
const SHOW = "Pokaži citirano besedilo";
const HIDE = "Skrij citirano besedilo";
/**
 * Gmail's structure. The browser writes the rule's style in its own normal form (`margin: 0px 0px 0px 0.8ex;
 * border-left: 1px solid rgb(204, 204, 204); …`), which is what Gmail itself sends; TipTap may add an empty paragraph after it.
 */
const GMAIL_QUOTE =
  /<div class="gmail_quote"><div class="gmail_attr">Dne .+ je Mojca Kranjc napisal:<\/div><blockquote class="gmail_quote" style="margin: 0px 0px 0px 0\.8ex; border-left: 1px solid rgb\(204, 204, 204\); padding-left: 1ex;">.*Sejna miza je zdaj krajša.*<\/blockquote><\/div>(<p><\/p>)?$/s;

async function openThread(page: Page, subject: string) {
  await page.goto("/mail/inbox");
  await page.getByRole("list", { name: "Prejeto" }).getByRole("link").filter({ hasText: subject }).first().click();
  await expect(reader(page).getByRole("heading", { level: 2 })).toHaveText(subject);
}

test.describe("composer", () => {
  test("the × beside ⋯ removes a reply's whole quote; Ctrl+Z brings it back (TASK-078)", async ({ page, api }) => {
    await openThread(page, "Ponudba za prenovo pisarne – popravljena različica");
    await reader(page).getByRole("button", { name: "Odgovori", exact: true }).click();
    await expect(composer(page).getByRole("button", { name: SHOW })).toBeVisible();
    await page.keyboard.type("Hvala.");
    await composer(page).getByRole("button", { name: "Odstrani citirano besedilo" }).click();
    await expect(body(page).locator("[data-quoted-history]")).toHaveCount(0);
    await expect(composer(page).getByRole("button", { name: SHOW })).toHaveCount(0);
    // Saved without the quote (html and text).
    await expect.poll(() => { const h = api.draftWrites.at(-1)?.body?.html ?? ""; return h.includes("Hvala.") && !h.includes("gmail_quote"); }).toBe(true);
    expect(api.draftWrites.at(-1)!.body!.text).not.toContain("Sejna miza");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(body(page).locator("[data-quoted-history]")).toHaveCount(1);
    await expect.poll(() => api.draftWrites.at(-1)?.body?.html ?? "").toContain("gmail_quote");
  });

  test("a reply shows ⋯ in place of the quote; it opens and closes in the editor; the draft and the sent mail carry Gmail's quote", async ({ page, api }) => {
    await openThread(page, "Ponudba za prenovo pisarne – popravljena različica");
    await reader(page).getByRole("button", { name: "Odgovori", exact: true }).click();
    const toggle = composer(page).getByRole("button", { name: SHOW });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    // Collapsed: the quote is in the editor (and the draft) but not on screen.
    await expect(body(page).locator("blockquote")).toBeHidden();
    expect(await body(page).innerText()).not.toContain("Sejna miza");
    await expect(body(page)).toBeFocused();

    // Opening and closing it is no edit: an untouched reply is still not stored (TASK-018f).
    await toggle.click();
    await expect(composer(page).getByRole("button", { name: HIDE })).toHaveAttribute("aria-expanded", "true");
    await expect(body(page).locator("blockquote")).toBeVisible();
    await expect(body(page).locator(".gmail_attr")).toHaveText(/^Dne .+ je Mojca Kranjc napisal:$/);
    await composer(page).getByRole("button", { name: HIDE }).click();
    await expect(body(page).locator("blockquote")).toBeHidden();
    await page.waitForTimeout(2200); // past the autosave pause
    expect(api.draftWrites).toEqual([]);

    // Open again and edit inside the quote: it is the user's to change.
    await composer(page).getByRole("button", { name: SHOW }).click();
    await body(page).locator("blockquote p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" [opomba]");
    await expect.poll(() => api.draftWrites.at(-1)?.body?.html).toContain("[opomba]");
    // Undo still undoes the edit (the toggle never entered the history).
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => api.draftWrites.at(-1)?.body?.html ?? "").not.toContain("[opomba]");

    await body(page).locator("p").first().click();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("Hvala, potrjujem.");
    await expect.poll(() => api.draftWrites.at(-1)?.body?.html).toMatch(/^<p>Hvala, potrjujem\.<\/p>/);
    const draft = api.draftWrites.at(-1)!.body!;
    expect(draft.html).toMatch(GMAIL_QUOTE);
    // The text part: the attribution, then the quoted message with "> " (TASK-068).
    expect(draft.text).toMatch(/^Hvala, potrjujem\.\n\n(?:.|\n)*\nDne .+ je Mojca Kranjc napisal:\n> /);
    expect(draft.text).toMatch(/\n> .*Sejna miza je zdaj krajša/);

    await composer(page).getByRole("button", { name: "Pošlji", exact: true }).click();
    await expect(composer(page)).toHaveCount(0);
    const sent = api.drafts.get(api.sends.at(-1)!.draftId);
    if (sent === "not_found") throw new Error("the sent draft is gone");
    expect(sent.html).toMatch(GMAIL_QUOTE);
  });

  test("a reopened reply draft starts with its quote collapsed again", async ({ page, api }) => {
    const draft = api.drafts.drafts.get(FIXTURE_DRAFT_ID)!;
    draft.html = `<p>Hvala za zapisnik.</p><div class="gmail_quote"><div class="gmail_attr">Dne 1. dec. 2026 je Eva Kos napisal:</div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex"><p>Pošiljam zapisnik.</p></blockquote></div>`;
    await openThread(page, "Zapisnik sestanka");
    await reader(page).getByRole("button", { name: "Nadaljuj z urejanjem" }).click();
    await expect(body(page)).toContainText("Hvala za zapisnik.");
    await expect(composer(page).getByRole("button", { name: SHOW })).toHaveAttribute("aria-expanded", "false");
    await expect(body(page).getByText("Pošiljam zapisnik.")).toBeHidden();
    await body(page).getByText("Hvala za zapisnik.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Lp");
    await expect.poll(() => api.draftWrites.at(-1)?.id).toBe(FIXTURE_DRAFT_ID);
    // The quote's structure and text round-trip through the editor (the style in the browser's normal form).
    expect(api.draftWrites.at(-1)!.body!.html).toMatch(
      /^<p>Hvala za zapisnik\. Lp<\/p><div class="gmail_quote"><div class="gmail_attr">Dne 1\. dec\. 2026 je Eva Kos napisal:<\/div><blockquote class="gmail_quote" style="[^"]*border-left: 1px solid[^"]*"><p>Pošiljam zapisnik\.<\/p><\/blockquote><\/div>(<p><\/p>)?$/,
    );
  });
});

test.describe("reading view", () => {
  const frame = (page: Page) => page.locator('iframe[title^="Vsebina sporočila"]').last().contentFrame();

  test.describe("HTML", () => {
    // As the sanitiser stores a Gmail reply (TASK-068 markers).
    test.use({
      mockOptions: {
        htmlOverride:
          '<div>Velja, vidimo se v torek.</div><div data-dt-quote="quote"><div data-dt-quote="attr">Dne 14. dec. 2026 je Ana napisal:</div><blockquote data-dt-quote="quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex"><div>Se dobiva v torek ob desetih?</div></blockquote></div>',
      },
    });
    test("the quote under a message is behind ⋯; it opens and closes", async ({ page }) => {
      await page.goto("/mail/inbox");
      await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
      await expect(frame(page).getByText("Velja, vidimo se v torek.")).toBeVisible();
      await expect(frame(page).getByText("Se dobiva v torek ob desetih?")).toHaveCount(0);
      const card = reader(page).getByRole("article").last();
      const toggle = card.getByRole("button", { name: SHOW });
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await toggle.click();
      await expect(frame(page).getByText("Se dobiva v torek ob desetih?")).toBeVisible();
      await expect(frame(page).getByText("Dne 14. dec. 2026 je Ana napisal:")).toBeVisible();
      await card.getByRole("button", { name: HIDE }).click();
      await expect(frame(page).getByText("Se dobiva v torek ob desetih?")).toHaveCount(0);
      await expect(frame(page).getByText("Velja, vidimo se v torek.")).toBeVisible();
    });
  });

  test.describe("only a quote", () => {
    test.use({ mockOptions: { htmlOverride: '<div data-dt-quote="quote"><blockquote data-dt-quote="quote">Samo citat.</blockquote></div>' } });
    test("is shown whole, without ⋯", async ({ page }) => {
      await page.goto("/mail/inbox");
      await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
      await expect(frame(page).getByText("Samo citat.")).toBeVisible();
      await expect(reader(page).getByRole("button", { name: SHOW })).toHaveCount(0);
    });
  });

  test.describe("plain text", () => {
    test.use({ mockOptions: { textOverride: "Velja, torek.\n\nAna\n\nDne 14. dec. 2026 je Bor napisal:\n> Se dobiva v torek?\n> Bor\n" } });
    test("the > lines and their attribution are behind ⋯", async ({ page }) => {
      await page.goto("/mail/inbox");
      await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
      const card = reader(page).getByRole("article").last();
      await expect(card.getByText("Velja, torek.")).toBeVisible();
      await expect(card.getByText("Se dobiva v torek?")).toHaveCount(0);
      await card.getByRole("button", { name: SHOW }).click();
      await expect(card.getByText("> Se dobiva v torek?")).toBeVisible();
    });
  });
});
