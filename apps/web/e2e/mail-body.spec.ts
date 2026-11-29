import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions } from "./mock-api";
import { newsletter, PLAIN_LONG, WIDE_TABLE } from "./mail-bodies";

/**
 * TASK-016b: the message body looks like part of the message, not an embedded widget. The frame grows to its content
 * (the thread pane is the only scroller), has no card look, follows the app theme for uncoloured mail, keeps senders'
 * colours on light paper, and wide content scrolls inside the body only.
 */
const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Blocked script execution in 'about:srcdoc'") && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const FRAME = 'iframe[title^="Vsebina sporočila"]';

async function open(page: Page, options: MockOptions, marker: string | RegExp) {
  await mockApi(page, options);
  await page.goto("/mail/inbox");
  await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
  await expect(page.frameLocator(FRAME).getByText(marker).first()).toBeVisible();
}

/** Read from the parent (the frame runs no scripts; allow-same-origin lets the parent look in). */
const probe = (page: Page) =>
  page.evaluate((sel) => {
    const f = document.querySelector<HTMLIFrameElement>(sel)!;
    const doc = f.contentDocument!;
    const root = doc.getElementById("dt-mail");
    // While "show images" reloads the frame there is briefly no document of ours: report "not ready".
    if (!root || !doc.body) return null;
    const pane = f.closest<HTMLElement>(".overflow-y-auto")!;
    const fs = getComputedStyle(f);
    const bs = doc.defaultView!.getComputedStyle(doc.body);
    return {
      frameHeight: f.getBoundingClientRect().height,
      contentHeight: root.getBoundingClientRect().height,
      innerScroll: doc.documentElement.scrollHeight - doc.documentElement.clientHeight,
      overflowY: doc.defaultView!.getComputedStyle(doc.documentElement).overflowY,
      border: fs.borderTopWidth,
      radius: fs.borderTopLeftRadius,
      shadow: fs.boxShadow,
      background: bs.backgroundColor,
      color: bs.color,
      rootScroll: root.scrollWidth - root.clientWidth,
      tableScroll: [...doc.querySelectorAll<HTMLElement>(".dt-scroll")].map((b) => b.scrollWidth - b.clientWidth),
      paneScroll: pane.scrollWidth - pane.clientWidth,
      pageScroll: document.documentElement.scrollWidth - window.innerWidth,
      imagesDone: [...doc.images].every((i) => i.complete),
      zoom: Number(root.style.zoom || 1),
      // Bottom of the lowest element, in the frame's coordinates (unscrolled): the frame must reach it.
      lowest: Math.max(...[...root.querySelectorAll("*")].map((e) => e.getBoundingClientRect().bottom + root.scrollTop + doc.documentElement.scrollTop)),
      wrapperScrolled: root.scrollTop,
      sans: [...doc.fonts].some((f) => f.family.replace(/"/g, "") === "Source Sans 3" && f.status === "loaded"),
      blockedShown: [...doc.querySelectorAll("img[data-dt-src]")].some((i) => i.getBoundingClientRect().height > 0),
      placeholders: [...doc.querySelectorAll(".dt-ph")].map((p) => p.getBoundingClientRect().height),
      look: f.dataset.look,
    };
  }, FRAME);

/** Metrics once the frame shows our document (polls through a reload). */
async function metrics(page: Page) {
  let m = await probe(page);
  for (let i = 0; !m && i < 50; i++) m = (await page.waitForTimeout(100), await probe(page));
  if (!m) throw new Error("mail frame never showed its document");
  return m;
}

test("a long mail grows the frame to its content: no inner scrollbar, no card, no sideways scroll", async ({ page, isMobile }) => {
  // The pane is full width since TASK-016f: at 1440 px it holds the 600 px layout unscaled; at 1280 px it must scale.
  if (!isMobile) await page.setViewportSize({ width: 1280, height: 900 });
  await open(page, { htmlOverride: (images, origin) => newsletter(origin, { images, rows: 40 }) }, "Pisarna Plus");
  await expect.poll(async () => (await metrics(page)).frameHeight).toBeGreaterThan(2500);
  const m = await metrics(page);
  expect(Math.abs(m.frameHeight - m.contentHeight)).toBeLessThanOrEqual(1);
  expect(m.innerScroll).toBeLessThanOrEqual(0);
  expect(m.overflowY).toBe("hidden");
  expect([m.border, m.radius, m.shadow]).toEqual(["0px", "0px", "none"]);
  expect(m.blockedShown).toBe(false); // the blocked hero draws no broken-image icon…
  expect(m.placeholders.length === 1 && m.placeholders[0]! > 0).toBe(true); // …but keeps its box (TASK-016d)
  // The 600 px layout is scaled to the reading pane instead of being cut off.
  expect(m.zoom).toBeLessThan(1);
  expect(m.zoom).toBeGreaterThanOrEqual(0.5);
  expect(m.tableScroll.every((x) => x <= 0)).toBe(true);
  expect(m.rootScroll).toBeLessThanOrEqual(0);
  expect(m.paneScroll).toBeLessThanOrEqual(0);
  expect(m.pageScroll).toBeLessThanOrEqual(0);
  // The end of the mail is reached by scrolling the thread pane.
  const last = page.frameLocator(FRAME).getByText("Odjava");
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
});

test("height follows the content after images load", async ({ page }) => {
  await open(page, { htmlOverride: (images, origin) => newsletter(origin, { images }), imageDelayMs: 700 }, "Pisarna Plus");
  const before = (await metrics(page)).frameHeight;
  await page.getByRole("button", { name: "Prikaži slike" }).click();
  // The hero is 1:1 at full width: once it arrives, the frame must be taller by about its width.
  await expect.poll(async () => (await metrics(page)).imagesDone, { timeout: 5000 }).toBe(true);
  await expect.poll(async () => {
    const m = await metrics(page);
    return Math.abs(m.frameHeight - m.contentHeight) <= 1 && m.frameHeight > before + 250;
  }).toBe(true);
  expect((await metrics(page)).innerScroll).toBeLessThanOrEqual(0);
});

test("height follows the content when the width changes", async ({ page, isMobile }) => {
  test.skip(isMobile, "resizes the desktop window");
  // Fluid text with its own colour (paper, no column limit): a narrower pane makes it taller.
  // 19 px: the identical paragraphs must reflow between the two widths (they did not at 17 px in our sans, TASK-016d).
  await open(page, { htmlOverride: `<div style="color: #222222; font-size: 19px">${PLAIN_LONG}</div>` }, "Pozdravljeni");
  const wide = (await metrics(page)).frameHeight;
  await page.setViewportSize({ width: 1300, height: 900 });
  await expect.poll(async () => {
    const m = await metrics(page);
    return Math.abs(m.frameHeight - m.contentHeight) <= 1 && m.innerScroll <= 0 && m.frameHeight > wide;
  }).toBe(true);
});

test("uncoloured mail reads in the app theme; mail with its own colours is adapted in the dark (TASK-016c)", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await open(page, { htmlOverride: PLAIN_LONG }, "Pozdravljeni");
  let m = await metrics(page);
  expect(m.look).toBe("theme");
  expect([m.background, m.color]).toEqual(["rgb(29, 28, 24)", "rgb(236, 231, 220)"]); // dark surface + ink
  await expect.poll(async () => (await metrics(page)).sans).toBe(true); // our sans, self-hosted (TASK-016d, ADR-039)
  expect(m.innerScroll).toBeLessThanOrEqual(0);

  await page.unrouteAll({ behavior: "ignoreErrors" });
  await open(page, { htmlOverride: (images, origin) => newsletter(origin, { images }) }, "Pisarna Plus");
  await expect.poll(async () => (await metrics(page)).look).toBe("adapted");
  m = await metrics(page);
  expect([m.background, m.color]).toEqual(["rgb(29, 28, 24)", "rgb(236, 231, 220)"]); // no light paper block
});

test("mail with its own colours keeps them on light paper in the light theme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await open(page, { htmlOverride: (images, origin) => newsletter(origin, { images }) }, "Pisarna Plus");
  const m = await metrics(page);
  expect(m.look).toBe("paper");
  expect([m.background, m.color]).toEqual(["rgb(251, 249, 244)", "rgb(30, 28, 23)"]); // light paper + ink, 14.8:1
});

test("the app theme switch repaints uncoloured mail", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await open(page, { htmlOverride: PLAIN_LONG }, "Pozdravljeni");
  expect((await metrics(page)).background).toBe("rgb(251, 249, 244)");
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await expect.poll(async () => (await metrics(page)).background).toBe("rgb(29, 28, 24)");
});

test("a wide table scrolls sideways by itself; the text and the page stay put", async ({ page }) => {
  await open(page, { htmlOverride: WIDE_TABLE }, "Mesec 1");
  const m = await metrics(page);
  expect(m.tableScroll).toHaveLength(1);
  expect(m.tableScroll[0]).toBeGreaterThan(0);
  expect(m.rootScroll).toBeLessThanOrEqual(0);
  expect(m.paneScroll).toBeLessThanOrEqual(0);
  expect(m.pageScroll).toBeLessThanOrEqual(0);
  expect(Math.abs(m.frameHeight - m.contentHeight)).toBeLessThanOrEqual(1);
  expect(m.innerScroll).toBeLessThanOrEqual(0);
});

for (const [name, html] of [
  ["a fixed height", `<div style="height: 40px">${PLAIN_LONG}</div><p>Konec sporočila.</p>`],
  ["a negative margin", `<div style="margin-bottom: -3000px">${PLAIN_LONG}</div><p>Konec sporočila.</p>`],
  ["a fixed height on paper", `<div style="height: 40px; color: #222222">${PLAIN_LONG}</div><p>Konec sporočila.</p>`],
] as const) {
  test(`text after ${name} is not cut off`, async ({ page }) => {
    await open(page, { htmlOverride: html }, "Pozdravljeni");
    await expect.poll(async () => {
      const m = await metrics(page);
      return m.frameHeight >= m.lowest - 1 && m.wrapperScrolled === 0;
    }).toBe(true);
    expect((await metrics(page)).innerScroll).toBeLessThanOrEqual(0);
  });
}

test("a pathological mail stops at the cap and only then scrolls inside", async ({ page, isMobile }) => {
  test.skip(isMobile, "layout-independent");
  await open(page, { htmlOverride: `<div style="height: 30000px">Pozdravljeni</div><p>Konec sporočila.</p>` }, "Pozdravljeni");
  await expect.poll(async () => (await metrics(page)).frameHeight).toBe(20_000);
  const m = await metrics(page);
  expect(m.overflowY).toBe("auto");
  expect(m.innerScroll).toBeGreaterThan(0);
});
