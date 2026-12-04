import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/** TASK-050: the app shell is exactly the window; only the panes scroll, never the document. */
const test = base.extend<{ errors: string[]; api: MockState }>({
  api: [async ({ page }, use) => use(await mockApi(page)), { auto: true }],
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
test.skip(({ isMobile }) => isMobile, "sizes are set per case");

const SIZES = [
  { name: "desktop", width: 1440, height: 640 },
  { name: "tablet", width: 820, height: 640 },
  { name: "phone", width: 390, height: 700 },
] as const;

const docScroll = (page: Page) => page.evaluate(() => ({ top: document.scrollingElement!.scrollTop, scrollHeight: document.scrollingElement!.scrollHeight, inner: innerHeight }));

/** Scrolls an element to its end, then wheels past it, and checks nothing else moved. */
async function pastEnd(page: Page, selector: string) {
  const el = page.locator(selector).first();
  await el.evaluate((n) => n.scrollTo(0, n.scrollHeight));
  const box = (await el.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 600);
  await page.waitForTimeout(100);
  const d = await docScroll(page);
  expect(d.top).toBe(0);
  expect(d.scrollHeight).toBeLessThanOrEqual(d.inner);
  // A trackpad's momentum past the end must not chain to the window (macOS rubber band in the installed app): the pane
  // contains its scroll and the root never takes it. Headless wheel events cannot show the bounce, so this is asserted.
  expect(await el.evaluate((n) => getComputedStyle(n).overscrollBehaviorY)).toBe("contain");
}

async function rootIsFixed(page: Page) {
  const s = await page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY + "|" + getComputedStyle(document.body).overscrollBehaviorY + "|" + getComputedStyle(document.documentElement).overflowY + "|" + getComputedStyle(document.body).overflowY);
  expect(s).toBe("none|none|hidden|hidden");
}

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("list and thread end: the document stays put and the compose button stays visible", async ({ page, api }) => {
      await page.goto("/mail/inbox");
      await expect(page.getByRole("list", { name: "Prejeto" }).getByRole("listitem").first()).toBeVisible();
      const compose = size.name === "phone" ? page.getByRole("button", { name: "Novo", exact: false }).last() : page.locator("aside").getByRole("button", { name: "Novo sporočilo" });
      await expect(compose).toBeInViewport();
      await rootIsFixed(page);
      await pastEnd(page, "section[aria-labelledby=list-title] .overflow-y-auto");
      await expect(compose).toBeInViewport();

      const long = api.threads.threads.find((t) => t.messageCount === 4)!;
      await page.goto(`/mail/inbox?thread=${long.id}`);
      await expect(page.getByRole("region", { name: "Pogovor" }).getByRole("heading", { level: 2 })).toBeVisible();
      await pastEnd(page, 'section[aria-label="Pogovor"] .overflow-y-auto');
      await expect(compose).toBeInViewport();
      if (size.name !== "phone") await pastEnd(page, '[data-testid="sidebar-scroll"]');
      // The shell is the window: no taller, no shorter.
      expect(await page.locator("body > div[class*=h-dvh]").evaluate((n) => n.getBoundingClientRect().height)).toBe(size.height);
      const d = await docScroll(page);
      expect(d.scrollHeight).toBe(d.inner);
    });
  });
}
