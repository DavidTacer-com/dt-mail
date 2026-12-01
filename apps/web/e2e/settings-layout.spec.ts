import { expect, test, type Page } from "@playwright/test";
import { mockApi, type MockOptions } from "./mock-api";

/**
 * Settings dialog layout (TASK-027b): the dialog is as tall as its content up to a maximum, only it scrolls, the header
 * stays, and no state (AI off / on / own key / managed, notifications, app) clips a control or leaves a blank area.
 * Run with `SETTINGS_SHOTS=<dir>` to write a screenshot of every state (the before/after images of the task).
 */
const SIZES = [
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1440x900", width: 1440, height: 900 },
];
const MAX_GAP = 48; // blank space allowed under the last section, px

async function open(page: Page, options: MockOptions = {}) {
  await mockApi(page, options);
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
  await page.getByRole("button", { name: "Nastavitve" }).click();
  const dialog = page.getByRole("dialog", { name: "Nastavitve" });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Geometry of the open dialog and its parts, after layout settled. */
async function geometry(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(() => {
    const d = document.querySelector<HTMLElement>("dialog[open]")!;
    const header = d.querySelector("header")!.getBoundingClientRect();
    const sections = [...d.querySelectorAll("section")];
    const last = sections[sections.length - 1]!;
    const box = d.getBoundingClientRect();
    return {
      vw: innerWidth,
      vh: innerHeight,
      dialog: { top: box.top, bottom: box.bottom, left: box.left, right: box.right },
      headerBottom: header.bottom,
      scrolls: d.scrollHeight > d.clientHeight + 1,
      // content height vs dialog height: with no scrolling the dialog is exactly its content
      contentBottom: sections.length ? last.getBoundingClientRect().bottom : 0,
      scrollTop: d.scrollTop,
      scrollHeight: d.scrollHeight,
      clientHeight: d.clientHeight,
      lastBottomInContent: last.getBoundingClientRect().bottom - box.top + d.scrollTop,
      sideways: d.scrollWidth > d.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth,
    };
  });
}

/** Every control is inside the dialog's visible area (below the sticky header) once scrolled to, and not cut off. */
async function expectNotClipped(page: Page, targets: ReturnType<Page["locator"]>[]) {
  for (const target of targets) {
    await target.scrollIntoViewIfNeeded();
    await expect(target).toBeVisible();
    const g = await geometry(page);
    const box = (await target.boundingBox())!;
    expect(box.y, "not under the header").toBeGreaterThanOrEqual(g.headerBottom - 1);
    expect(box.y + box.height, "not below the dialog").toBeLessThanOrEqual(g.dialog.bottom + 1);
    expect(box.x).toBeGreaterThanOrEqual(g.dialog.left);
    expect(box.x + box.width).toBeLessThanOrEqual(g.dialog.right + 1);
  }
}

/** Dialog fits the viewport; fits its content (no big blank area) at the end; no sideways scroll. */
async function expectTight(page: Page) {
  const dialog = page.locator("dialog[open]");
  await dialog.evaluate((d) => d.scrollTo({ top: d.scrollHeight }));
  const g = await geometry(page);
  expect(g.dialog.top).toBeGreaterThanOrEqual(0);
  expect(g.dialog.bottom).toBeLessThanOrEqual(g.vh);
  expect(g.sideways).toBe(false);
  // At the end of the scroll the last section is followed by at most MAX_GAP px of dialog.
  // A phone shows it as a full-screen sheet: spare room under short content is the sheet, not a layout fault.
  const fullScreen = g.dialog.bottom - g.dialog.top >= g.vh - 1;
  const gap = g.dialog.bottom - g.contentBottom;
  expect(gap).toBeGreaterThanOrEqual(0);
  if (!fullScreen) expect(gap, `blank space under the last section (${Math.round(gap)} px)`).toBeLessThanOrEqual(MAX_GAP);
}

async function shot(page: Page, name: string) {
  const dir = process.env.SETTINGS_SHOTS;
  if (!dir) return;
  await page.evaluate(() => document.fonts.ready);
  await page.locator("dialog[open]").evaluate((d) => d.scrollTo({ top: 0 }));
  await page.screenshot({ path: `${dir}/${name}.png` });
}

const label = (info: { project: { name: string } }, size: string, scheme: string, state: string) => `${info.project.name === "mobile" ? "phone" : size}-${scheme}-${state}`;

for (const scheme of ["light", "dark"] as const) {
  for (const size of SIZES) {
    test(`toggling AI on keeps every control visible and the dialog tight, ${size.name} ${scheme}`, async ({ page }, info) => {
      test.skip(info.project.name === "mobile", "desktop sizes");
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme });
      const dialog = await open(page);
      const ai = dialog.getByRole("region", { name: "AI pomočnik" });
      await expectTight(page);
      await shot(page, label(info, size.name, scheme, "1-off"));

      await ai.getByText("Vklopi AI pomočnika", { exact: true }).click();
      await expect(ai.getByLabel("Anthropic API ključ")).toBeVisible();
      await expectNotClipped(page, [ai.getByRole("button", { name: "Shrani ključ" }), dialog.getByRole("region", { name: "Aplikacija" })]);
      await expectTight(page);
      await shot(page, label(info, size.name, scheme, "2-on-no-mode"));
    });
  }

  test(`phone: toggle, key, managed and the last section stay reachable, ${scheme}`, async ({ page }, info) => {
    test.skip(info.project.name !== "mobile", "phone project");
    await page.emulateMedia({ colorScheme: scheme });
    const dialog = await open(page);
    const ai = dialog.getByRole("region", { name: "AI pomočnik" });
    await expectTight(page);
    await ai.getByText("Vklopi AI pomočnika", { exact: true }).click();
    await expectNotClipped(page, [ai.getByRole("button", { name: "Shrani ključ" }), dialog.getByRole("region", { name: "Aplikacija" })]);
    await expectTight(page);
    await shot(page, label(info, "", scheme, "2-on-no-mode"));
  });

  test(`own key with and without a key, managed with the usage bar, notifications and app, ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    if (info.project.name !== "mobile") await page.setViewportSize(SIZES[0]!);
    const size = SIZES[0]!.name;

    // Own key saved: key label, Preizkusi / Zamenjaj / Odstrani.
    let dialog = await open(page, { aiOn: true });
    let ai = dialog.getByRole("region", { name: "AI pomočnik" });
    await expectNotClipped(page, [ai.getByRole("button", { name: "Odstrani", exact: true }), dialog.getByRole("region", { name: "Aplikacija" })]);
    await expectTight(page);
    await shot(page, label(info, size, scheme, "3-byok-key"));
    // Replace opens the key field: the dialog grows, nothing is cut.
    await ai.getByRole("button", { name: "Zamenjaj" }).click();
    await expectNotClipped(page, [ai.getByRole("button", { name: "Shrani ključ" }), dialog.getByRole("region", { name: "Aplikacija" })]);
    await expectTight(page);
    // Remove the key: the dialog shrinks again and keeps no blank area.
    await ai.getByRole("button", { name: "Prekliči" }).click();
    await ai.getByRole("button", { name: "Odstrani", exact: true }).click();
    await expect(ai.getByRole("status")).toContainText("odstranjen");
    await expectTight(page);

    // Managed plan: both modes, usage bar; choosing a mode must not clip.
    dialog = await open(page, { aiManaged: { used: 240_000, quota: 2_000_000 } });
    ai = dialog.getByRole("region", { name: "AI pomočnik" });
    await ai.getByText("Vklopi AI pomočnika", { exact: true }).click();
    await expect(ai.getByRole("progressbar")).toBeVisible();
    await expectNotClipped(page, [ai.getByRole("progressbar"), dialog.getByRole("region", { name: "Aplikacija" })]);
    await expectTight(page);
    await shot(page, label(info, size, scheme, "4-managed"));
    await ai.getByRole("radio", { name: /Lasten ključ/ }).check();
    await expectNotClipped(page, [ai.getByRole("button", { name: "Shrani ključ" }), dialog.getByRole("region", { name: "Aplikacija" })]);
    await expectTight(page);
    await ai.getByRole("radio", { name: /Paket DT Mail/ }).check();
    await expectNotClipped(page, [ai.getByRole("progressbar"), dialog.getByRole("region", { name: "Aplikacija" })]);
    await expectTight(page);
    await expectNotClipped(page, [dialog.getByRole("region", { name: "Obvestila" })]);
  });
}
