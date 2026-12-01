import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

// TASK-029: the assistant panel against a mocked event stream (no model; synthetic fixture text only).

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

const panel = (page: Page) => page.getByRole("dialog", { name: "AI pomočnik" });
const openButton = (page: Page) => page.getByRole("button", { name: "AI pomočnik" }).filter({ visible: true });

async function ask(page: Page, question: string) {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await openButton(page).click();
  const input = panel(page).getByRole("textbox", { name: "Vprašanje za pomočnika" });
  await expect(input).toBeFocused();
  await input.fill(question);
  await input.press("Enter");
  await expect(panel(page).getByTestId("assistant-answer").last()).toHaveAttribute("aria-busy", "false");
}

test("asks, shows the tool steps, the answer and the threads it used", async ({ page, api, isMobile }) => {
  await ask(page, "Kaj mi je Ana pisala glede termina?");
  const answer = panel(page).getByTestId("assistant-answer");
  await expect(answer).toContainText("predlaga termin v četrtek ob desetih. Osnutek odgovora je pripravljen.");
  // A finished turn folds its steps into one line; opened, each step reads as done.
  await answer.getByText("Koraki: 4").click();
  await expect(answer.locator("[data-step]")).toHaveText(["Iskanje po pošti", "Branje pogovora", "Priprava osnutka", "Priprava predloga"]);
  expect(api.ai.streams).toHaveLength(1);
  expect(api.ai.streams[0]!.body).toMatchObject({ messages: [{ role: "user", text: "Kaj mi je Ana pisala glede termina?" }] });
  expect(api.ai.streams[0]!.body.tz).toEqual(expect.any(String));
  // No provider name anywhere in the panel (ADR-060).
  await expect(panel(page)).not.toContainText(/Anthropic|Claude/);

  // The citation opens the thread; on desktop the panel stays, a phone's sheet gives way (opened again here).
  const sources = answer.getByRole("navigation", { name: "Viri" }).getByRole("link");
  await expect(sources).toHaveCount(1);
  const subject = (await sources.textContent())!;
  await sources.click();
  await expect(page).toHaveURL(/thread=/);
  await expect(page.getByRole("region", { name: "Pogovor" }).getByRole("heading", { level: 2 })).toHaveText(subject);
  if (isMobile) {
    await expect(panel(page)).toHaveCount(0);
    await openButton(page).click();
  }
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByTestId("assistant-answer")).toHaveCount(1);

  // A follow-up sends the conversation so far (text only).
  const input = panel(page).getByRole("textbox", { name: "Vprašanje za pomočnika" });
  await input.fill("Kdaj točno?");
  await panel(page).getByRole("button", { name: "Vprašaj" }).click();
  await expect.poll(() => api.ai.streams.length).toBe(2);
  expect((api.ai.streams[1]!.body.messages as { role: string }[]).map((m) => m.role)).toEqual(["user", "assistant", "user"]);

  // "Nov pogovor" clears it; closing keeps nothing open.
  await panel(page).getByRole("button", { name: "Nov pogovor" }).click();
  await expect(panel(page).getByTestId("assistant-answer")).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Zapri pomočnika" }).click();
  await expect(panel(page)).toHaveCount(0);
});

test("a prepared draft is shown with its new recipient and opens in the composer", async ({ page, api }) => {
  await ask(page, "Pripravi odgovor Ani, da se dogovorim za torek.");
  const card = panel(page).getByTestId("assistant-draft");
  await expect(card).toContainText("Osnutek · ni poslan");
  await expect(card).toContainText("novi.naslov@zunanji.testnov naslov");
  await expect(card).toContainText("četrtek ob desetih mi ustreza.");
  await expect(card.getByRole("note")).toHaveText("Temu naslovu še niste pisali. Preverite ga, preden pošljete.");
  await card.getByRole("button", { name: "Odpri osnutek" }).click();
  const composer = page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();
  await expect(composer.getByRole("list", { name: "Za" })).toContainText("novi.naslov@zunanji.test");
  await expect(composer.getByRole("textbox", { name: "Zadeva" })).toHaveValue(/^Re: .*Termin/);
  // Nothing was sent.
  expect(api.sends).toEqual([]);
});

test("a proposed action runs only after Potrdi; Prekliči leaves the mail alone", async ({ page, api }) => {
  await ask(page, "Arhiviraj to.");
  const card = panel(page).getByTestId("assistant-proposal");
  await expect(card).toContainText("Predlog · čaka na potrditev");
  await expect(card).toContainText("Arhiviraj");
  await expect(card.getByRole("link")).toHaveText("Obračun za oktober");
  await expect(card).toContainText("Nič se ne zgodi, dokler ne potrdite.");
  expect(api.actions).toEqual([]);
  await card.getByRole("button", { name: "Prekliči" }).click();
  await expect(card.getByRole("status")).toHaveText("Predlog · preklicano");
  expect(api.actions).toEqual([]);

  await panel(page).getByRole("textbox", { name: "Vprašanje za pomočnika" }).fill("Vseeno arhiviraj.");
  await panel(page).getByRole("textbox", { name: "Vprašanje za pomočnika" }).press("Enter");
  const second = panel(page).getByTestId("assistant-proposal").last();
  await second.getByRole("button", { name: "Potrdi" }).click();
  await expect(second.getByRole("status")).toHaveText("Predlog · opravljeno");
  expect(api.actions).toEqual([expect.objectContaining({ action: "archive", threadIds: [expect.any(String)] })]);
  // The usual toast with undo.
  await expect(page.getByRole("status").filter({ hasText: "Arhivirano." })).toBeVisible();
  await page.getByRole("button", { name: "Razveljavi" }).click();
  await expect.poll(() => api.actions.at(-1)?.action).toBe("restore");
});

test.describe("AI off", () => {
  test.use({ options: { aiOn: false } });
  test("no assistant button", async ({ page }) => {
    await page.goto("/mail/inbox");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await expect(page.getByRole("button", { name: "AI pomočnik" })).toHaveCount(0);
  });
});

test.describe("quota", () => {
  test.use({ options: { aiOn: true, aiStreamErrors: [{ status: 429, code: "ai_quota_exceeded" }] } });
  test("says the quota is used up", async ({ page }) => {
    await ask(page, "Kaj je novega?");
    await expect(panel(page).getByRole("alert")).toContainText("Mesečna kvota AI je porabljena.");
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("a full-screen sheet that gives way to the thread it cites", async ({ page }) => {
    await ask(page, "Kaj mi je Ana pisala?");
    const box = (await panel(page).boundingBox())!;
    expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, 390, 844]);
    // Touch targets of the sheet's controls: at least 44 × 44 px.
    for (const control of [panel(page).getByRole("button", { name: "Nov pogovor" }), panel(page).getByRole("button", { name: "Zapri pomočnika" }), panel(page).getByRole("button", { name: "Odpri osnutek" }), panel(page).getByRole("button", { name: "Potrdi" })]) {
      const b = (await control.boundingBox())!;
      expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44);
    }
    await panel(page).getByRole("navigation", { name: "Viri" }).getByRole("link").click();
    await expect(panel(page)).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Pogovor" })).toBeVisible();
  });
});
