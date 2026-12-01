import { mkdirSync } from "node:fs";
import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/** TASK-043: the undo toast stays clear of the assistant sheet's input; the editor stays usable with the AI panel open. */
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

const SHOTS = process.env.SHOTS; // "before" | "after": writes screenshots to docs/tasks/TASK-043/
async function shot(page: Page, name: string, theme: string) {
  if (!SHOTS) return;
  mkdirSync("../../docs/tasks/TASK-043", { recursive: true });
  await page.screenshot({ path: `../../docs/tasks/TASK-043/${SHOTS}-${name}-${theme}.png` });
}

const panel = (page: Page) => page.getByRole("dialog", { name: "AI pomočnik" });

for (const theme of ["light", "dark"] as const) {
  test(`the undo toast sits above the assistant's input and buttons (${theme})`, async ({ page, isMobile }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/mail/inbox");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.getByRole("button", { name: "AI pomočnik" }).filter({ visible: true }).click();
    const input = panel(page).getByRole("textbox", { name: "Vprašanje za pomočnika" });
    await input.fill("Arhiviraj to.");
    await input.press("Enter");
    const card = panel(page).getByTestId("assistant-proposal").last();
    await card.getByRole("button", { name: "Potrdi" }).click();
    const toast = page.getByRole("status").filter({ hasText: "Arhivirano." });
    await expect(toast).toBeVisible();
    await shot(page, `toast-assistant${isMobile ? "-phone" : ""}`, theme);
    const t = (await toast.boundingBox())!;
    const form = (await panel(page).locator("form").boundingBox())!;
    await expect(page.getByRole("button", { name: "Razveljavi" })).toBeInViewport({ ratio: 1 });
    if (isMobile) {
      expect(t.y + t.height).toBeLessThanOrEqual(form.y); // never over the input row or its buttons
      expect(t.y + t.height).toBeGreaterThan(form.y - 40); // sits right above the form, not floating mid-sheet
    } else {
      // Desktop: the panel is a 400 px column on the right, the toast sits bottom left; they never meet.
      expect(t.x + t.width).toBeLessThanOrEqual(form.x);
    }
    // The variable is the sheet's alone: closing it gives the toast its usual place back.
    await panel(page).getByRole("button", { name: "Zapri pomočnika" }).click();
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue("--dt-toast-bottom"))).toBe("");
  });

  test(`the editor keeps room with the AI panel open (${theme})`, async ({ page, isMobile }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/mail/inbox");
    await page.getByRole("heading", { level: 1 }).waitFor();
    // The tallest state of the panel: a reply with the streamed draft preview open.
    const row = page.getByRole("list", { name: "Prejeto" }).getByRole("listitem").filter({ hasText: "Ponudba za prenovo pisarne" }).first();
    await row.getByRole("link").click();
    await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Odgovori", exact: true }).click();
    const c = page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();
    const body = c.getByRole("textbox", { name: "Besedilo sporočila" });
    await expect(body).toBeVisible();
    await c.getByRole("button", { name: "AI" }).click();
    const assist = c.getByTestId("ai-assist");
    await assist.getByRole("button", { name: "Osnutek odgovora …" }).click();
    await assist.getByRole("textbox", { name: "Kaj naj odgovor pove?" }).fill("potrdi termin, predlagaj torek");
    await assist.getByRole("button", { name: "Napiši osnutek" }).click();
    await expect(assist.getByTestId("ai-preview")).toContainText("Torek ob 9h mi ustreza.");
    await shot(page, `composer-ai${isMobile ? "-phone" : ""}`, theme);
    // Visible part of the editor (its own scroller clips the quote below): about five lines, not two.
    const visible = await body.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const clip = el.parentElement!.getBoundingClientRect();
      return Math.min(r.bottom, clip.bottom, innerHeight) - Math.max(r.top, clip.top, 0);
    });
    expect(visible).toBeGreaterThanOrEqual(130);
    await expect(c.getByRole("button", { name: "Pošlji" })).toBeInViewport({ ratio: 1 }); // the send row is not pushed out
    // The panel still shows its own controls, and typing reaches the editor.
    await body.click();
    await page.keyboard.type("Pozdravljeni");
    await expect(body).toContainText("Pozdravljeni");
  });
}
