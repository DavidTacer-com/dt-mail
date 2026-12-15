import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

// TASK-028: thread summary and composer assist against a mocked event stream (no model, synthetic text only).

const test = base.extend<{ errors: string[]; options: MockOptions; api: MockState }>({
  options: [{ aiOn: true }, { option: true }],
  api: [async ({ page, options }, use) => use(await mockApi(page, options)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Blocked script execution in 'about:srcdoc'") && !/status of (403|429)/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const SUBJECT = "Ponudba za prenovo pisarne – popravljena različica";
const reader = (page: Page) => page.getByRole("region", { name: "Pogovor" });
const composer = (page: Page) => page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();
const body = (page: Page) => composer(page).getByRole("textbox", { name: "Besedilo sporočila" });
const assist = (page: Page) => composer(page).getByTestId("ai-assist");

async function openThread(page: Page): Promise<string> {
  await page.goto("/mail/inbox");
  const row = page.getByRole("list", { name: "Prejeto" }).getByRole("listitem").filter({ hasText: SUBJECT }).first();
  const id = (await row.getAttribute("data-thread-id"))!;
  await row.getByRole("link").click();
  await expect(reader(page).getByRole("heading", { level: 2 })).toHaveText(SUBJECT);
  return id;
}

async function newMessage(page: Page) {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
  await expect(body(page)).toBeVisible();
}

test("Povzetek streams a summary above the messages; collapse, copy and regenerate", async ({ page, api, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const id = await openThread(page);
  await reader(page).getByRole("button", { name: "Povzetek" }).click();
  const panel = reader(page).getByRole("region", { name: "Povzetek pogovora" });
  await expect(panel.getByRole("listitem")).toHaveText(["Ana predlaga sestanek v torek ob 9h.", "Prosi za ponudbo do petka.", "Potrdite termin."]);
  await expect(panel.getByText("Odprta vprašanja / naslednji koraki", { exact: true })).toBeVisible();
  await expect(panel.getByText("Povzetek je pripravil AI pomočnik in lahko vsebuje napake.")).toBeVisible();
  expect(api.ai.streams).toEqual([{ feature: "summarize", body: { threadId: id, locale: "sl" } }]);
  // Above the messages.
  const panelBox = (await panel.boundingBox())!;
  const firstMessage = (await reader(page).getByRole("article").first().boundingBox())!;
  expect(panelBox.y).toBeLessThan(firstMessage.y);

  await panel.getByRole("button", { name: "Kopiraj" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Povzetek je kopiran." })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("- Ana predlaga sestanek v torek ob 9h.");

  await panel.getByRole("button", { name: "Skrij povzetek" }).click();
  await expect(panel.getByRole("listitem")).toHaveCount(0);
  await panel.getByRole("button", { name: "Pokaži povzetek" }).click();
  await panel.getByRole("button", { name: "Ponovno ustvari" }).click();
  await expect.poll(() => api.ai.streams.length).toBe(2);
  await expect(panel.getByRole("listitem")).toHaveCount(3);
  await panel.getByRole("button", { name: "Zapri povzetek" }).click();
  await expect(panel).toHaveCount(0);
});

test("a finished summary stays: after another thread and a reload, without a new call; collapsed is remembered (TASK-028b)", async ({ page, api, isMobile }) => {
  // In-app navigation, as the Owner did: on a phone the conversation covers the list, so back to it first.
  const toList = async () => {
    if (isMobile) await reader(page).getByRole("button", { name: "Nazaj na seznam" }).click();
  };
  const id = await openThread(page);
  await reader(page).getByRole("button", { name: "Povzetek" }).click();
  const panel = reader(page).getByRole("region", { name: "Povzetek pogovora" });
  await expect(panel.getByRole("listitem")).toHaveCount(3);
  await expect.poll(() => api.ai.summaries.has(id)).toBe(true);

  // Another thread, then back: the stored summary, with its date; the model is not asked again.
  await toList();
  await page.getByRole("list", { name: "Prejeto" }).getByRole("listitem").filter({ hasNotText: SUBJECT }).first().getByRole("link").click();
  await expect(reader(page).getByRole("heading", { level: 2 })).not.toHaveText(SUBJECT);
  await expect(panel).toHaveCount(0);
  await toList();
  await page.getByRole("list", { name: "Prejeto" }).getByRole("listitem").filter({ hasText: SUBJECT }).first().getByRole("link").click();
  await expect(reader(page).getByRole("heading", { level: 2 })).toHaveText(SUBJECT);
  await expect(panel.getByRole("listitem")).toHaveText(["Ana predlaga sestanek v torek ob 9h.", "Prosi za ponudbo do petka.", "Potrdite termin."]);
  await expect(panel.getByText(/^Povzetek z dne /)).toBeVisible();
  await expect(panel.getByText("Na voljo so nova sporočila")).toHaveCount(0);
  await expect(reader(page).getByRole("button", { name: "Povzetek", exact: true })).toHaveAttribute("aria-pressed", "true");

  // Collapsed, then reloaded: still there, still collapsed.
  await panel.getByRole("button", { name: "Skrij povzetek" }).click();
  await page.reload();
  await expect(panel.getByText(/^Povzetek z dne /)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Pokaži povzetek" })).toBeVisible();
  await expect(panel.getByRole("listitem")).toHaveCount(0);
  await panel.getByRole("button", { name: "Pokaži povzetek" }).click();
  await expect(panel.getByRole("listitem")).toHaveCount(3);
  // Zapri hides it; "Povzetek" shows the stored one again, still without a call.
  await panel.getByRole("button", { name: "Zapri povzetek" }).click();
  await expect(panel).toHaveCount(0);
  await reader(page).getByRole("button", { name: "Povzetek", exact: true }).click();
  await expect(panel.getByRole("listitem")).toHaveCount(3);
  expect(api.ai.streams.filter((s) => s.feature === "summarize")).toHaveLength(1);
});

test("newer mail than the stored summary: Na voljo so nova sporočila — Osveži povzetek asks again only when pressed (TASK-028b)", async ({ page, api }) => {
  const id = await openThread(page);
  api.ai.summaries.set(id, { text: "- Star povzetek.", createdAt: "2026-11-28T09:15:00.000Z", language: "sl", basedOnMessageId: "older", omittedBlocks: 0, newMessages: 2 });
  await page.reload();
  const panel = reader(page).getByRole("region", { name: "Povzetek pogovora" });
  await expect(panel.getByRole("listitem")).toHaveText(["Star povzetek."]);
  await expect(panel.getByText(/^Povzetek z dne .*28\. nov\./)).toBeVisible();
  await expect(panel.getByText("Na voljo so nova sporočila")).toBeVisible();
  await page.waitForTimeout(500);
  expect(api.ai.streams).toEqual([]); // never regenerated by itself
  await panel.getByRole("button", { name: "Osveži povzetek" }).click();
  await expect(panel.getByRole("listitem")).toHaveCount(3);
  expect(api.ai.streams).toEqual([{ feature: "summarize", body: { threadId: id, locale: "sl" } }]);
  await expect(panel.getByText("Na voljo so nova sporočila")).toHaveCount(0);
});

test.describe("long thread", () => {
  test.use({ options: { aiOn: true, aiOmitted: 3 } });
  test("says when the summary covers only the newer messages", async ({ page }) => {
    await openThread(page);
    await reader(page).getByRole("button", { name: "Povzetek" }).click();
    await expect(reader(page).getByText("Pogovor je dolg, zato povzetek zajema le novejša sporočila.")).toBeVisible();
  });
});

test.describe("quota", () => {
  test.use({ options: { aiOn: true, aiStreamErrors: [{ status: 429, code: "ai_quota_exceeded" }, { status: 502, code: "ai_provider_error", stream: true }] } });
  test("errors are clear sentences; a failure mid-stream keeps the error and offers a retry", async ({ page }) => {
    await openThread(page);
    await reader(page).getByRole("button", { name: "Povzetek" }).click();
    const panel = reader(page).getByRole("region", { name: "Povzetek pogovora" });
    await expect(panel.getByRole("alert")).toContainText("Mesečna kvota AI je porabljena.");
    await panel.getByRole("button", { name: "Poskusi znova" }).click();
    await expect(panel.getByRole("alert")).toContainText("AI trenutno ni na voljo. Poskusite znova čez nekaj minut.");
    await panel.getByRole("button", { name: "Poskusi znova" }).click();
    await expect(panel.getByRole("listitem")).toHaveCount(3);
    await expect(page.getByText(/Anthropic/)).toHaveCount(0); // no provider name in the UI (ADR-060)
  });
});

test("draft reply: streamed into a preview, inserted above the quote, undone", async ({ page, api }) => {
  await openThread(page);
  await reader(page).getByRole("button", { name: "Odgovori", exact: true }).click();
  await expect(body(page)).toBeVisible();
  await composer(page).getByRole("button", { name: "AI" }).click();
  await assist(page).getByRole("button", { name: "Osnutek odgovora …" }).click();
  await assist(page).getByRole("textbox", { name: "Kaj naj odgovor pove?" }).fill("potrdi termin, predlagaj torek");
  await assist(page).getByRole("combobox", { name: "Ton" }).selectOption("formal");
  await assist(page).getByRole("button", { name: "Napiši osnutek" }).click();
  await expect(assist(page).getByTestId("ai-preview")).toContainText("Torek ob 9h mi ustreza.");
  const req = api.ai.streams.at(-1)!;
  expect(req.feature).toBe("draft-reply");
  expect(req.body).toMatchObject({ instruction: "potrdi termin, predlagaj torek", tone: "formal", messageId: expect.any(String) });

  await assist(page).getByRole("button", { name: "Vstavi" }).click();
  // Paragraphs above the quote; the quote is still there.
  const paragraphs = body(page).locator(":scope > p");
  await expect(paragraphs.nth(0)).toHaveText("Pozdravljeni,");
  await expect(paragraphs.nth(1)).toHaveText("hvala za sporočilo. Torek ob 9h mi ustreza.");
  await expect(body(page).locator("[data-quoted-history]")).toContainText("Sejna miza je zdaj krajša");
  const html = await body(page).innerHTML();
  expect(html.indexOf("Torek ob 9h")).toBeLessThan(html.indexOf("<blockquote"));
  await expect(assist(page).getByText("Besedilo AI je vstavljeno.")).toBeVisible();
  await expect(assist(page).getByRole("button", { name: "Skrajšaj" })).toHaveCount(0); // one status row after an insert

  await assist(page).getByRole("button", { name: "Razveljavi" }).click();
  await expect(body(page)).not.toContainText("Torek ob 9h mi ustreza.");
  await expect(body(page).locator("[data-quoted-history]")).toContainText("Sejna miza je zdaj krajša");
});

test("rewrite applies to the selection only, with undo; without a selection to the whole own text", async ({ page, api }) => {
  await newMessage(page);
  await body(page).locator("p").first().click(); // the empty line above the signature
  await page.keyboard.type("Prvi odstavek ostane.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Drugi");
  await body(page).getByText("Drugi").dblclick();
  await composer(page).getByRole("button", { name: "AI" }).click();
  await expect(assist(page).getByText("Uredi izbrano besedilo:")).toBeVisible();
  await expect(assist(page).getByRole("button", { name: "Osnutek odgovora …" })).toHaveCount(0); // a new message has nothing to answer
  await assist(page).getByRole("button", { name: "Skrajšaj" }).click();
  await expect(assist(page).getByTestId("ai-preview")).toHaveText("PREOBLIKOVANO: Drugi");
  expect(api.ai.streams.at(-1)).toEqual({ feature: "rewrite", body: { text: "Drugi", action: "shorten" } });
  // The editor is read-only while the answer waits.
  await expect(body(page)).toHaveAttribute("contenteditable", "false");
  await assist(page).getByRole("button", { name: "Zamenjaj" }).click();
  await expect(body(page).locator("p")).toHaveText(["Prvi odstavek ostane.", "PREOBLIKOVANO: Drugi", "Eva ZgledZgled studio"]);
  await expect(body(page)).toHaveAttribute("contenteditable", "true");
  await assist(page).getByRole("button", { name: "Razveljavi" }).click();
  await expect(body(page).locator("p")).toHaveText(["Prvi odstavek ostane.", "Drugi", "Eva ZgledZgled studio"]);

  // No selection: the whole own text, translated.
  await body(page).click();
  await page.keyboard.press("End");
  await assist(page).getByRole("button", { name: "Prevedi v …" }).click();
  await assist(page).getByRole("combobox", { name: "Jezik prevoda" }).selectOption("de");
  await assist(page).getByRole("button", { name: "Prevedi", exact: true }).click();
  await expect(assist(page).getByTestId("ai-preview")).toContainText("PREOBLIKOVANO:");
  expect(api.ai.streams.at(-1)).toEqual({ feature: "rewrite", body: { text: "Prvi odstavek ostane.\n\nDrugi", action: "translate", targetLanguage: "de" } });
  await assist(page).getByRole("button", { name: "Zavrzi" }).click();
  await expect(body(page).locator("p")).toHaveText(["Prvi odstavek ostane.", "Drugi", "Eva ZgledZgled studio"]);
});

test.describe("AI off", () => {
  test.use({ options: {} });
  test("no Povzetek; the composer's AI panel links to Settings → AI pomočnik", async ({ page, api }) => {
    await openThread(page);
    await expect(reader(page).getByRole("button", { name: "Povzetek" })).toHaveCount(0);
    await reader(page).getByRole("button", { name: "Odgovori", exact: true }).click();
    await composer(page).getByRole("button", { name: "AI" }).click();
    await expect(assist(page)).toContainText("AI pomočnik je izklopljen.");
    await expect(assist(page).getByRole("button", { name: "Skrajšaj" })).toHaveCount(0);
    await assist(page).getByRole("button", { name: "Vklopi AI v nastavitvah" }).click();
    const settings = page.getByRole("dialog", { name: "Nastavitve" });
    await expect(settings).toBeVisible();
    await expect(settings.locator("#settings-ai")).toBeInViewport();
    await expect(settings.locator("#settings-ai h3")).toBeFocused();
    expect(api.ai.streams).toEqual([]);
  });
});
