import { expect, test as base, type Page } from "@playwright/test";
import { toLocalInput } from "../app/_lib/schedule";
import { mockApi, type MockState } from "./mock-api";

// TASK-065: scheduled send from the composer's arrow, Načrtovano (change time, send now, cancel), and a failure that
// surfaces like any failed send. The browser clock and the mock's clock move together. Desktop and phone.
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
const dialog = (page: Page) => page.getByRole("dialog", { name: /Načrtuj pošiljanje|Spremeni čas pošiljanja/ });
const rows = (page: Page) => page.getByRole("list", { name: "Načrtovana sporočila" }).getByRole("listitem");

async function advance(page: Page, api: MockState, ms: number) {
  api.skew += ms;
  await page.clock.fastForward(ms);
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

/** The composer's arrow → Načrtuj pošiljanje → the dialog. */
async function openSchedule(page: Page, c: ReturnType<typeof composer>) {
  await c.getByRole("button", { name: "Več možnosti pošiljanja" }).click();
  await c.getByRole("button", { name: "Načrtuj pošiljanje" }).click();
  await expect(dialog(page)).toBeVisible();
}

test("schedule with a preset, then change the time and cancel in Načrtovano: the draft opens again", async ({ page, api }) => {
  const c = await writeMessage(page);
  await openSchedule(page, c);
  // Tomorrow 08:00 local time, as the preset shows it.
  const tomorrow = new Date(Date.now() + api.skew);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);
  await dialog(page).getByRole("button", { name: /^Jutri zjutraj/ }).click();
  await expect(composer(page)).toHaveCount(0);
  await expect(toast(page)).toContainText("Pošiljanje je načrtovano:");
  expect(api.sends).toHaveLength(1);
  expect(api.sends[0]!.body).toEqual({ sendAt: tomorrow.toISOString() });
  expect(api.sends[0]!.key).toMatch(/^[0-9a-f-]{36}$/);
  await toast(page).getByRole("button", { name: "Prikaži" }).click();
  await expect(page).toHaveURL(/\/mail\/scheduled$/);
  // Nothing goes out meanwhile: no countdown, no "Pošiljanje …".
  await advance(page, api, 60_000);
  await expect(page.getByText("Sporočilo je poslano.")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: "Načrtovano" })).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Ponudba za december");
  await expect(rows(page).first()).toContainText("ana@primer.si");
  await expect(rows(page).first()).toContainText("Pošiljanje:");

  // Spremeni čas: a custom date and time.
  const later = new Date(Date.now() + api.skew + 3 * 86_400_000);
  later.setHours(9, 30, 0, 0);
  await rows(page).first().getByRole("button", { name: "Spremeni čas" }).click();
  await expect(dialog(page)).toHaveAccessibleName("Spremeni čas pošiljanja");
  await dialog(page).getByLabel("Datum in čas").fill(toLocalInput(later));
  await dialog(page).getByRole("button", { name: "Shrani" }).click();
  await expect(toast(page)).toContainText("Nov čas pošiljanja:");
  expect(api.drafts.scheduledList()[0]!.sendAt).toBe(later.toISOString());

  await rows(page).first().getByRole("button", { name: "Prekliči pošiljanje" }).click();
  await expect(toast(page)).toContainText("Pošiljanje je preklicano. Osnutek je spet odprt.");
  await expect(composer(page).last().getByRole("textbox", { name: "Zadeva" })).toHaveValue("Ponudba za december");
  expect(api.cancels).toHaveLength(1);
  expect(api.drafts.scheduledList()).toEqual([]);
});

test("a custom time in the past is refused in the dialog; Pošlji zdaj sends at once and reports it", async ({ page, api }) => {
  const c = await writeMessage(page);
  await openSchedule(page, c);
  const field = dialog(page).getByLabel("Datum in čas");
  await field.fill(toLocalInput(new Date(Date.now() + api.skew - 3_600_000)));
  await dialog(page).getByRole("button", { name: "Načrtuj" }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("Izberite čas v prihodnosti.");
  expect(api.sends).toHaveLength(0);
  await field.fill(toLocalInput(new Date(Date.now() + api.skew + 400 * 86_400_000)));
  await dialog(page).getByRole("button", { name: "Načrtuj" }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("Pošiljanje lahko načrtujete največ eno leto vnaprej.");
  await field.fill(toLocalInput(new Date(Date.now() + api.skew + 2 * 86_400_000)));
  await dialog(page).getByRole("button", { name: "Načrtuj" }).click();
  await expect(toast(page)).toContainText("Pošiljanje je načrtovano:");

  await page.goto("/mail/scheduled");
  await rows(page).first().getByRole("button", { name: "Pošlji zdaj" }).click();
  await advance(page, api, 3_000);
  await expect(toast(page)).toContainText("Sporočilo je poslano.");
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByText("Ni načrtovanih sporočil.")).toBeVisible();
});

test("a scheduled send that fails says why, stays in Načrtovano and opens its draft", async ({ page, api }) => {
  api.drafts.sendOutcome = { state: "failed", errorCode: "mailbox_paused" };
  const c = await writeMessage(page);
  await openSchedule(page, c);
  await dialog(page).getByLabel("Datum in čas").fill(toLocalInput(new Date(Date.now() + api.skew + 3 * 60_000)));
  await dialog(page).getByRole("button", { name: "Načrtuj" }).click();
  await expect(toast(page)).toContainText("Pošiljanje je načrtovano:");
  await page.goto("/mail/scheduled");
  await expect(rows(page)).toHaveCount(1);
  // Due within minutes: the list looks again on its own; the failure is announced like a failed send.
  await advance(page, api, 4 * 60_000);
  await advance(page, api, 31_000);
  await expect(page.getByRole("alert").filter({ hasText: "Načrtovano sporočilo ni bilo poslano." })).toContainText("Nabiralnik je zaustavljen");
  await expect(rows(page).first()).toContainText("Ni poslano");
  await rows(page).first().getByRole("button", { name: "Odpri osnutek" }).click();
  await expect(composer(page).last().getByRole("textbox", { name: "Zadeva" })).toHaveValue("Ponudba za december");
});

test("the sidebar lists Načrtovano only while something is scheduled", async ({ page, api, isMobile }) => {
  test.skip(isMobile, "the sidebar is in the drawer on phones; the drawer is covered by the shell specs");
  await page.goto("/mail/inbox");
  const nav = page.getByRole("navigation", { name: "Mape" });
  await expect(nav.getByRole("link", { name: "Osnutki" })).toBeVisible();
  await expect(nav.getByRole("link", { name: /Načrtovano/ })).toHaveCount(0);
  const c = await writeMessage(page);
  await openSchedule(page, c);
  await dialog(page).getByRole("button", { name: /^Jutri popoldne/ }).click();
  await expect(nav.getByRole("link", { name: /Načrtovano/ })).toContainText("1");
  await nav.getByRole("link", { name: /Načrtovano/ }).click();
  await expect(nav.getByRole("link", { name: /Načrtovano/ })).toHaveAttribute("aria-current", "page");
  expect(api.sends).toHaveLength(1);
});

// TASK-066: the dialog closes with X and with a click outside, without scheduling anything; the draft stays open.
test("Načrtuj pošiljanje closes with X and with a click outside, without scheduling", async ({ page, api }) => {
  const c = await writeMessage(page);
  for (const how of ["x", "outside"] as const) {
    await openSchedule(page, c);
    if (how === "x") await dialog(page).getByRole("button", { name: "Zapri" }).click();
    else await page.mouse.click(4, 4);
    await expect(dialog(page)).toBeHidden();
    await expect(c.getByRole("button", { name: "Več možnosti pošiljanja" })).toBeFocused();
  }
  expect(api.sends).toHaveLength(0);
  await expect(composer(page)).toHaveCount(1);
});
