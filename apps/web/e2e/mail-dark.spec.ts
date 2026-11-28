import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions } from "./mock-api";
import { BRIGHT, FLUSH, newsletter, RECEIPT } from "./mail-bodies";

/**
 * TASK-016c (ADR-036): in the dark theme, HTML mail with its own colours is adapted (light grounds dark, dark text light,
 * hues kept, AA contrast), with a per-message toggle back to the original colours remembered per sender; nothing flashes
 * in its light version first; boxes whose text touches their edge get inner padding.
 */
// The flash counter below is an init script; the browser also tries it in the sandboxed frames and logs a block.
const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && !/^Blocked script execution in 'about:(srcdoc|blank)'/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const FRAME = 'iframe[title^="Vsebina sporočila"]';
const TOGGLE = { name: "Prikaži v izvirnih barvah" };

async function open(page: Page, scheme: "light" | "dark", options: MockOptions, marker: string | RegExp) {
  await page.emulateMedia({ colorScheme: scheme });
  // Counts animation frames in which the frame shows a coloured mail that is not adapted yet (a flash).
  await page.addInitScript(() => {
    const w = window as unknown as { __flash: number };
    w.__flash = 0;
    const tick = () => {
      const f = document.querySelector<HTMLIFrameElement>('iframe[title^="Vsebina sporočila"]');
      if (f && f.dataset.look === "adapted" && getComputedStyle(f).visibility !== "hidden") {
        const root = f.contentDocument?.getElementById("dt-mail");
        if (root && !root.hasAttribute("data-dt-adapted")) w.__flash++;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await mockApi(page, options);
  await page.goto("/mail/inbox");
  await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
  await expect(page.frameLocator(FRAME).getByText(marker).first()).toBeVisible();
}

/** Every text in the frame against the background actually behind it (WCAG contrast), read from the parent. */
const report = (page: Page) =>
  page.evaluate((sel) => {
    const f = document.querySelector<HTMLIFrameElement>(sel)!;
    const doc = f.contentDocument!;
    const win = doc.defaultView!;
    const root = doc.getElementById("dt-mail");
    if (!root) return null;
    const parse = (v: string) => {
      const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(v);
      return m ? { r: +m[1]!, g: +m[2]!, b: +m[3]!, a: m[4] === undefined ? 1 : +m[4] } : null;
    };
    type C = { r: number; g: number; b: number; a: number };
    const over = (t: C, b: C): C => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
    const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const lum = (c: C) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    const ratio = (a: C, b: C) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
      return (x + 0.05) / (y + 0.05);
    };
    const ground = (el: Element): C => {
      const layers: C[] = [];
      for (let at: Element | null = el; at; at = at.parentElement) {
        const c = parse(win.getComputedStyle(at).backgroundColor);
        if (c && c.a > 0) layers.push(c);
        if (c && c.a >= 1) break;
      }
      let acc: C = { r: 255, g: 255, b: 255, a: 1 };
      for (const c of layers.reverse()) acc = over(c, acc);
      return acc;
    };
    const texts: { text: string; ratio: number }[] = [];
    for (const el of [root, ...root.querySelectorAll("*")]) {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
      if (!own) continue;
      const bg = ground(el);
      texts.push({ text: el.textContent!.trim().slice(0, 30), ratio: ratio(over(parse(win.getComputedStyle(el).color)!, bg), bg) });
    }
    const body = parse(win.getComputedStyle(doc.body).backgroundColor)!;
    return {
      look: f.dataset.look,
      adapted: root.hasAttribute("data-dt-adapted"),
      body: `rgb(${body.r}, ${body.g}, ${body.b})`,
      lowest: Math.min(...texts.map((t) => t.ratio)),
      worst: texts.sort((a, b) => a.ratio - b.ratio)[0],
      backed: [...doc.images].map((i) => i.style.backgroundColor),
      flushBox: (() => {
        const box = root.querySelector<HTMLElement>("div[style]");
        return box ? win.getComputedStyle(box).paddingLeft : null;
      })(),
    };
  }, FRAME);

async function metrics(page: Page) {
  let m = await report(page);
  for (let i = 0; (!m || (m.look === "adapted" && !m.adapted)) && i < 50; i++) m = (await page.waitForTimeout(100), await report(page));
  if (!m) throw new Error("mail frame never showed its document");
  return m;
}

const flashes = (page: Page) => page.evaluate(() => (window as unknown as { __flash: number }).__flash);

for (const [name, html, marker] of [
  ["an order confirmation (white card on grey, logo, button, table)", RECEIPT, "Hvala za naročilo"],
  ["a promotion (bright button, pastel box, dark band)", BRIGHT, "Jesenska razprodaja"],
  ["plain business mail (dark text on white)", FLUSH, "Pozdravljeni"],
] as const) {
  test(`dark theme adapts ${name}: dark ground, every text at least AA`, async ({ page }) => {
    await open(page, "dark", { htmlOverride: html }, marker);
    const m = await metrics(page);
    expect(m.look).toBe("adapted");
    expect(m.adapted).toBe(true);
    expect(m.body).toBe("rgb(29, 28, 24)"); // the app's dark surface, no paper block
    expect(m.lowest, `lowest contrast: ${JSON.stringify(m.worst)}`).toBeGreaterThanOrEqual(4.5);
    expect(await flashes(page)).toBe(0);
  });
}

test("a dark transparent logo gets a light backing; the button keeps its colour", async ({ page }) => {
  await open(page, "dark", { htmlOverride: RECEIPT }, "Hvala za naročilo");
  const m = await metrics(page);
  expect(m.backed[0]).toBe("rgb(236, 231, 220)"); // a soft ink-coloured tile (padding 6 px)
  const button = await page.frameLocator(FRAME).getByRole("link", { name: "Poglej naročilo" }).evaluate((a) => getComputedStyle(a).backgroundColor);
  expect(button).toBe("rgb(91, 43, 209)"); // #5b2bd1 is dark already: kept
});

test("a bright button keeps its fill and its own readable label", async ({ page }) => {
  await open(page, "dark", { htmlOverride: BRIGHT }, "Jesenska razprodaja");
  await metrics(page);
  const style = await page.frameLocator(FRAME).getByRole("link", { name: "Na razprodajo" }).evaluate((a) => [getComputedStyle(a).backgroundColor, getComputedStyle(a).color]);
  expect(style).toEqual(["rgb(255, 212, 0)", "rgb(27, 27, 27)"]);
});

test("show images re-adapts the new document without a light flash", async ({ page }) => {
  await open(page, "dark", { htmlOverride: (images, origin) => newsletter(origin, { images }), imageDelayMs: 300 }, "Pisarna Plus");
  await page.getByRole("button", { name: "Prikaži slike" }).click();
  await expect.poll(async () => (await page.frameLocator(FRAME).locator("img[src*='/api/v1/img/']").count())).toBe(1);
  const m = await metrics(page);
  expect(m.adapted).toBe(true);
  expect(m.lowest).toBeGreaterThanOrEqual(4.5);
  expect(await flashes(page)).toBe(0);
});

test("the toggle shows the original colours, is remembered per sender and switches back", async ({ page }) => {
  await open(page, "dark", { htmlOverride: RECEIPT }, "Hvala za naročilo");
  const toggle = page.getByRole("button", TOGGLE);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await metrics(page)).look).toBe("paper");
  let m = await metrics(page);
  expect(m.body).toBe("rgb(251, 249, 244)"); // light paper, the mail's own colours
  expect(m.adapted).toBe(false);
  // Remembered for this sender (hashed, no address stored).
  const stored = await page.evaluate(() => localStorage.getItem("dt.mailColours"));
  expect(stored).not.toContain("@");
  await page.reload(); // the URL keeps the open conversation
  await expect(page.getByRole("button", TOGGLE)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await metrics(page)).look).toBe("paper");
  await page.getByRole("button", TOGGLE).click();
  await expect.poll(async () => (await metrics(page)).look).toBe("adapted");
  m = await metrics(page);
  expect(m.lowest).toBeGreaterThanOrEqual(4.5);
  expect(await flashes(page)).toBe(0);
});

test("light theme keeps the mail's colours, has no toggle, and adapts after a switch to dark", async ({ page }) => {
  await open(page, "light", { htmlOverride: RECEIPT }, "Hvala za naročilo");
  expect((await metrics(page)).look).toBe("paper");
  await expect(page.getByRole("button", TOGGLE)).toHaveCount(0);
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await expect.poll(async () => (await metrics(page)).look).toBe("adapted");
  await expect(page.getByRole("button", TOGGLE)).toBeVisible();
  expect((await metrics(page)).lowest).toBeGreaterThanOrEqual(4.5);
});

test("a theme switch while the body arrives still ends adapted and measured (srcdoc race)", async ({ page }) => {
  for (let i = 0; i < 4; i++) {
    await page.emulateMedia({ colorScheme: "light" });
    await mockApi(page, { htmlOverride: RECEIPT });
    await page.goto("/mail/inbox");
    await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
    // Flip to dark as soon as the frame exists, before or while its first document commits.
    await page.waitForFunction(() => {
      const f = document.querySelector('iframe[title^="Vsebina sporočila"]');
      if (f) document.documentElement.dataset.theme = "dark";
      return !!f;
    }, undefined, { polling: "raf" });
    await expect.poll(async () => {
      const m = await report(page);
      return m && m.look === "adapted" && m.adapted;
    }, { timeout: 2500 }).toBe(true);
    const visible = await page.locator(FRAME).evaluate((f) => getComputedStyle(f).visibility);
    expect(visible).toBe("visible");
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
});

test("a box whose text touches its edge gets inner padding; adapted to the surface it needs none", async ({ page }) => {
  await open(page, "light", { htmlOverride: FLUSH }, "Pozdravljeni");
  await expect.poll(async () => (await metrics(page)).flushBox).toBe("16px");
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await expect.poll(async () => (await metrics(page)).look).toBe("adapted");
  expect((await metrics(page)).flushBox).toBe("0px"); // white became the app's surface: no box, aligned with the header
});

test("original colours in the dark theme: inner padding inside the mail's own box when it has none", async ({ page }) => {
  await open(page, "dark", { htmlOverride: FLUSH }, "Pozdravljeni");
  await page.getByRole("button", TOGGLE).click();
  await expect.poll(async () => (await metrics(page)).look).toBe("paper");
  // The padding sits inside the sender's own white box, not as a second band of paper around it.
  expect((await metrics(page)).flushBox).toBe("16px");
  const pad = await page.frameLocator(FRAME).locator("#dt-mail").evaluate((r) => getComputedStyle(r).paddingLeft);
  expect(pad).toBe("0px");
});

test("uncoloured mail keeps the theme rendering and shows no toggle", async ({ page }) => {
  await open(page, "dark", { htmlOverride: "<p>Pozdravljeni, brez barv.</p>" }, "Pozdravljeni");
  const m = await metrics(page);
  expect(m.look).toBe("theme");
  await expect(page.getByRole("button", TOGGLE)).toHaveCount(0);
});
