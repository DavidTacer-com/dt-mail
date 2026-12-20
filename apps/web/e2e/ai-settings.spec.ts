import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "./mock-api";

/**
 * Settings → AI pomočnik (TASK-027) with a mocked api. The key is a made-up string, never a real one. The point of the
 * security checks: after a save the key is nowhere but in the body of the PUT (not in the URL, storage or the page).
 */
const KEY = "sk-ant-fake-valid-0000000000001234";
const BAD = "sk-ant-fake-wrong-0000000000009999";

async function openSettings(page: Page) {
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
  await page.getByRole("button", { name: "Nastavitve" }).click();
  const section = page.getByRole("dialog", { name: "Nastavitve" }).getByRole("region", { name: "AI pomočnik" });
  await section.scrollIntoViewIfNeeded();
  return section;
}

async function keyTraces(page: Page, secret: string) {
  return page.evaluate((k) => {
    const store = (s: Storage) => Object.keys(s).some((n) => n.includes(k) || (s.getItem(n) ?? "").includes(k));
    const inputs = [...document.querySelectorAll("input")].some((i) => i.value.includes(k));
    return { local: store(localStorage), session: store(sessionStorage), dom: document.documentElement.outerHTML.includes(k), inputs, url: location.href.includes(k) };
  }, secret);
}

test("AI is off by default and says what it does, with a privacy link and no provider name", async ({ page }) => {
  const api = await mockApi(page);
  const section = await openSettings(page);
  await expect(section.getByRole("switch", { name: "Vklopi AI pomočnika" })).not.toBeChecked();
  await expect(section.getByText("AI pomočnik obdela sporočila, ki jih izberete, npr. za povzetek ali osnutek odgovora.")).toBeVisible();
  await expect(section.getByRole("link", { name: "Politika zasebnosti" })).toHaveAttribute("rel", /noopener/);
  await expect(section.getByText(/Anthropic/)).toHaveCount(0);
  await expect(section.getByLabel("Anthropic API ključ")).toHaveCount(0);
  expect(api.ai.puts).toEqual([]);
});

test("own key: invalid key is refused, a valid one is saved and cleared from the page, then test, replace, remove", async ({ page }) => {
  const api = await mockApi(page);
  const section = await openSettings(page);
  await section.getByText("Vklopi AI pomočnika", { exact: true }).click();
  // Nothing is ready: the screen says what is missing and offers the key field (own key is the only mode here).
  await expect(section.getByText("Vnesite svoj API ključ, da AI pomočnik začne delovati.")).toBeVisible();
  const field = section.getByLabel("Anthropic API ključ");
  await expect(field).toHaveAttribute("type", "password");
  await expect(field).toHaveAttribute("autocomplete", "off");
  await expect(field).toHaveValue("");
  await expect(section.getByRole("button", { name: "Shrani ključ" })).toBeDisabled();

  await field.fill(BAD);
  await section.getByRole("button", { name: "Shrani ključ" }).click();
  await expect(section.getByRole("alert")).toHaveText("Ključ ni veljaven. Preverite, ali ste ga kopirali v celoti.");
  expect(api.ai.key).toBeNull();

  await field.fill(KEY);
  await section.getByRole("button", { name: "Shrani ključ" }).click();
  await expect(section.getByRole("status")).toHaveText("Ključ je veljaven.");
  await expect(section.getByTestId("ai-key-label")).toHaveText("Anthropic ••••1234");
  await expect(section.getByLabel("Anthropic API ključ")).toHaveCount(0);
  await expect(section.getByRole("switch", { name: "Vklopi AI pomočnika" })).toBeChecked();

  // The key travelled once, in a PUT body with the CSRF token; nowhere else.
  const withKey = api.ai.puts.filter((p) => p.body.apiKey === KEY);
  expect(withKey).toHaveLength(1);
  expect(withKey[0]).toMatchObject({ body: { apiKey: KEY, mode: "byok" }, csrf: "fixture-csrf-token" });
  expect(api.ai.urls.some((u) => u.includes(KEY) || u.includes("sk-ant"))).toBe(false);
  expect(await keyTraces(page, KEY)).toEqual({ local: false, session: false, dom: false, inputs: false, url: false });

  await section.getByRole("button", { name: "Preizkusi" }).click();
  await expect(section.getByRole("status")).toHaveText("Ključ deluje.");
  expect(api.ai.tests.map((t) => t.body)).toEqual([{}]); // the stored key is checked, nothing is sent

  // Replace: the field opens empty (never prefilled), a bad key keeps the old one, a good one replaces it.
  await section.getByRole("button", { name: "Zamenjaj" }).click();
  await expect(section.getByLabel("Anthropic API ključ")).toHaveValue("");
  await section.getByLabel("Anthropic API ključ").fill(BAD);
  await section.getByRole("button", { name: "Shrani ključ" }).click();
  await expect(section.getByRole("alert")).toContainText("Ključ ni veljaven");
  await section.getByLabel("Anthropic API ključ").fill("sk-ant-fake-valid-0000000000005678");
  await section.getByRole("button", { name: "Shrani ključ" }).click();
  await expect(section.getByTestId("ai-key-label")).toHaveText("Anthropic ••••5678");
  expect(await keyTraces(page, "sk-ant-fake-valid-0000000000005678")).toEqual({ local: false, session: false, dom: false, inputs: false, url: false });

  // Remove: own-key mode turns off with the last key.
  await section.getByRole("button", { name: "Odstrani" }).click();
  await expect(section.getByRole("status")).toHaveText("Ključ je odstranjen.");
  await expect(section.getByRole("switch", { name: "Vklopi AI pomočnika" })).not.toBeChecked();
  expect(api.ai.puts.at(-1)?.body).toEqual({ removeKey: true });
  expect(api.ai.key).toBeNull();
});

test("a stored key turns AI on again without asking for it, and off with the switch", async ({ page }) => {
  const api = await mockApi(page);
  api.ai.key = KEY;
  api.ai.choice = "off";
  const section = await openSettings(page);
  await section.getByText("Vklopi AI pomočnika", { exact: true }).click();
  await expect(section.getByTestId("ai-key-label")).toHaveText("Anthropic ••••1234");
  expect(api.ai.puts.map((p) => p.body)).toEqual([{ mode: "byok" }]);
  await section.getByText("Vklopi AI pomočnika", { exact: true }).click();
  await expect(section.getByRole("switch", { name: "Vklopi AI pomočnika" })).not.toBeChecked();
  expect(api.ai.puts.map((p) => p.body)).toEqual([{ mode: "byok" }, { mode: "off" }]);
});

test("errors are clear: rate limit and provider error on save, key check refused", async ({ page }) => {
  const api = await mockApi(page, { aiErrors: [{ status: 429, code: "rate_limited" }, { status: 502, code: "ai_provider_error" }] });
  const section = await openSettings(page);
  await section.getByText("Vklopi AI pomočnika", { exact: true }).click();
  await section.getByLabel("Anthropic API ključ").fill(KEY);
  await section.getByRole("button", { name: "Shrani ključ" }).click();
  await expect(section.getByRole("alert")).toHaveText("Preveč preverjanj ključa. Poskusite znova čez nekaj časa.");
  // The key stays in the field after a failure so it can be sent again; it is gone once saved.
  await section.getByRole("button", { name: "Shrani ključ" }).click();
  await expect(section.getByRole("alert")).toHaveText("Storitev AI trenutno ne odgovarja. Poskusite znova čez nekaj minut.");
  await section.getByRole("button", { name: "Shrani ključ" }).click();
  await expect(section.getByTestId("ai-key-label")).toBeVisible();
  expect(api.ai.puts).toHaveLength(3);
});

test("managed plan: starts at once, usage bar and numbers, no provider name; own key stays an option", async ({ page }) => {
  const api = await mockApi(page, { aiManaged: { used: 240_000, quota: 2_000_000 } });
  const section = await openSettings(page);
  await section.getByText("Vklopi AI pomočnika", { exact: true }).click();
  // The plan is the only mode that works, so turning on selects it (no extra step).
  await expect(section.getByRole("radio", { name: /Paket DT Mail/ })).toBeChecked();
  await expect(section.getByText("Porabljeno 12 % mesečne kvote")).toBeVisible();
  await expect(section.getByRole("progressbar", { name: "Poraba AI ta mesec" })).toHaveAttribute("aria-valuenow", "12");
  await expect(section.getByText(/240\.000 od 2\.000\.000 žetonov/)).toBeVisible();
  await expect(section.getByText(/Anthropic/)).toHaveCount(0);
  expect(api.ai.puts.map((p) => p.body)).toEqual([{ mode: "managed" }]);
  const fill = await section.getByTestId("ai-usage-fill").boundingBox();
  const bar = await section.getByRole("progressbar").boundingBox();
  expect(fill!.width / bar!.width).toBeCloseTo(0.12, 1);

  // Own key without a key: what is missing is explained, the field opens, and nothing is written yet.
  await section.getByRole("radio", { name: /Lasten ključ/ }).check();
  await expect(section.getByText("Vnesite svoj API ključ, da AI pomočnik začne delovati.")).toBeVisible();
  await expect(section.getByLabel("Anthropic API ključ")).toBeVisible();
  expect(api.ai.puts).toHaveLength(1);
  await section.getByLabel("Anthropic API ključ").fill(KEY);
  await section.getByRole("button", { name: "Shrani ključ" }).click();
  await expect(section.getByTestId("ai-key-label")).toHaveText("Anthropic ••••1234");
  await expect(section.getByRole("radio", { name: /Lasten ključ/ })).toBeChecked();
  // The plan can be chosen again; both modes work now, so a fresh turn-on asks.
  await section.getByText("Vklopi AI pomočnika", { exact: true }).click();
  await section.getByText("Vklopi AI pomočnika", { exact: true }).click();
  await expect(section.getByText("Izberite način, da AI pomočnik začne delovati.")).toBeVisible();
  expect(api.ai.puts.at(-1)?.body).toEqual({ mode: "off" });
});

test("English copy, phone layout fits without sideways scroll", async ({ page }) => {
  await mockApi(page, { aiManaged: { used: 500, quota: 1000 } });
  await page.addInitScript(() => localStorage.setItem("dt.locale", "en"));
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Inbox", exact: true }).getByRole("listitem").first()).toBeVisible();
  if (await page.getByRole("button", { name: "Menu" }).isVisible()) await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const section = dialog.getByRole("region", { name: "AI assistant" });
  await section.getByText("Turn on the AI assistant", { exact: true }).click();
  await section.getByRole("radio", { name: /DT Mail plan/ }).check();
  await expect(section.getByText("50% of the monthly quota used")).toBeVisible();
  await expect(section.getByRole("link", { name: "Privacy policy" })).toBeVisible();
  await section.getByRole("radio", { name: /Own key/ }).check();
  await expect(section.getByLabel("Anthropic API key")).toBeVisible();
  const overflow = await dialog.evaluate((d) => d.scrollWidth - d.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  for (const b of await section.getByRole("button").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(39);
});

test("own key with an OpenAI-compatible endpoint (TASK-073): private host refused, then saved with models; connection edited later", async ({ page }) => {
  const OPENAI_KEY = "sk-proj-fake-valid-00000000000005678";
  const api = await mockApi(page);
  const section = await openSettings(page);
  await section.getByText("Vklopi AI pomočnika", { exact: true }).click();
  await expect(section.getByLabel("Anthropic API ključ")).toBeVisible(); // Anthropic stays the default
  await expect(section.getByLabel("Osnovni URL API-ja")).toHaveCount(0);

  await section.getByText("OpenAI / združljiv", { exact: true }).click();
  const url = section.getByLabel("Osnovni URL API-ja");
  await expect(url).toHaveAttribute("placeholder", "https://api.openai.com/v1");
  await expect(section.getByLabel("Model za hitre naloge (povzetki)")).toHaveAttribute("placeholder", "gpt-5.6-luna");
  await expect(section.getByLabel("Model za zahtevnejše naloge (osnutki, pomočnik)")).toHaveAttribute("placeholder", "gpt-5.6-terra");
  const field = section.getByLabel("API ključ (OpenAI / združljiv)");
  await expect(field).toHaveAttribute("type", "password");

  // A private host is refused by the api's SSRF guard; nothing is stored.
  await url.fill("https://ollama.internal.test/v1");
  await field.fill(OPENAI_KEY);
  await section.getByRole("button", { name: "Shrani ključ" }).click();
  await expect(section.getByRole("alert")).toHaveText("Ta naslov ni dovoljen. Uporabite https in strežnik, ki je dosegljiv z interneta.");
  expect(api.ai.key).toBeNull();

  await url.fill("https://openrouter.ai/api/v1/");
  await section.getByLabel("Model za zahtevnejše naloge (osnutki, pomočnik)").fill("mistralai/mistral-large");
  await section.getByRole("button", { name: "Shrani ključ" }).click();
  await expect(section.getByRole("status")).toHaveText("Ključ je veljaven.");
  await expect(section.getByTestId("ai-key-label")).toHaveText("openrouter.ai ••••5678");
  await expect(section.getByTestId("ai-endpoint-models")).toHaveText("Modela: gpt-5.6-luna · mistralai/mistral-large");
  expect(api.ai.puts.at(-1)!.body).toEqual({ apiKey: OPENAI_KEY, mode: "byok", provider: "openai", baseUrl: "https://openrouter.ai/api/v1/", modelFast: null, modelSmart: "mistralai/mistral-large" });
  expect(await keyTraces(page, OPENAI_KEY)).toEqual({ local: false, session: false, dom: false, inputs: false, url: false });

  // The connection is edited without the key: the stored values are prefilled, an empty field is the default.
  await section.getByRole("button", { name: "Uredi povezavo" }).click();
  const form = section.getByRole("form", { name: "Povezava" });
  await expect(form.getByLabel("Osnovni URL API-ja")).toHaveValue("https://openrouter.ai/api/v1");
  await form.getByLabel("Model za hitre naloge (povzetki)").fill("openai/gpt-5.6-luna");
  await form.getByLabel("Model za zahtevnejše naloge (osnutki, pomočnik)").fill("");
  await form.getByRole("button", { name: "Shrani povezavo" }).click();
  await expect(section.getByRole("status")).toHaveText("Povezava je shranjena.");
  await expect(section.getByTestId("ai-endpoint-models")).toHaveText("Modela: openai/gpt-5.6-luna · gpt-5.6-terra");
  expect(api.ai.puts.at(-1)!.body).toEqual({ baseUrl: "https://openrouter.ai/api/v1", modelFast: "openai/gpt-5.6-luna", modelSmart: null });

  // Back to Anthropic needs that provider's key (the field switches with the provider).
  await section.getByRole("button", { name: "Zamenjaj" }).click();
  await section.getByText("Anthropic", { exact: true }).click();
  await expect(section.getByLabel("Anthropic API ključ")).toBeVisible();
  await expect(section.getByLabel("Osnovni URL API-ja")).toHaveCount(0);
  await section.getByLabel("Anthropic API ključ").fill(KEY);
  await section.getByRole("button", { name: "Shrani ključ" }).click();
  await expect(section.getByTestId("ai-key-label")).toHaveText("Anthropic ••••1234");
  await expect(section.getByTestId("ai-endpoint-models")).toHaveCount(0);
});
