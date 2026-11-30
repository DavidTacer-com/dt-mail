import { mkdirSync } from "node:fs";
import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";
import { manyMailboxes } from "./many-mailboxes";

/**
 * TASK-038: sidebar footer stays visible at small heights, the signature follows "Od", toasts stay clear of the
 * composer's bottom bar. Synthetic example domains only.
 */
const test = base.extend<{
  errors: string[];
  api: MockState;
  mockOptions: MockOptions;
}>({
  mockOptions: [
    {
      mailboxes: (b) => manyMailboxes(b),
      identities: (ids) =>
        ids.map((i, n) =>
          n === 1
            ? { ...i, signatureHtml: "<p>Ana Primer<br>Primer d.o.o.</p>" }
            : i,
        ),
    },
    { option: true },
  ],
  api: [
    async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)),
    { auto: true },
  ],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on(
        "console",
        (m) =>
          m.type() === "error" &&
          !/Failed to load resource|Blocked script execution in 'about:srcdoc'/.test(
            m.text(),
          ) &&
          errors.push(m.text()),
      );
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const SHOTS = process.env.SHOTS; // "before" | "after": writes screenshots to docs/tasks/TASK-038/
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync("../../docs/tasks/TASK-038", { recursive: true });
  await page.screenshot({
    path: `../../docs/tasks/TASK-038/${SHOTS}-${name}.png`,
  });
}

async function openSidebar(page: Page, isMobile: boolean) {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  if (isMobile) {
    await page.getByRole("button", { name: "Meni" }).click();
    return page.getByRole("dialog", { name: "Meni" });
  }
  return page.locator("aside");
}

/** Every domain group open (6 domains, 15 mailboxes). */
async function expandAll(side: ReturnType<Page["locator"]>) {
  const nav = side.getByRole("navigation", { name: "Nabiralniki" });
  const closed = nav.getByRole("button", {
    name: /^Nabiralniki v /,
    expanded: false,
  });
  for (let n = await closed.count(); n > 0; n = await closed.count())
    await closed.first().click();
}

for (const height of [900, 600]) {
  test(`sidebar at ${height} px: the list scrolls on its own, the footer stays in view`, async ({
    page,
    isMobile,
  }) => {
    const width = isMobile ? 412 : 1440;
    await page.setViewportSize({ width, height });
    const side = await openSidebar(page, isMobile);
    await expandAll(side);
    await shot(page, `sidebar-${height}${isMobile ? "-phone" : ""}`);
    const footer = side.getByTestId("sidebar-footer");
    const signOut = side.getByRole("button", { name: "Odjava" });
    await expect(signOut).toBeVisible();
    await expect(footer.getByText(/^Sinhronizirano/)).toBeVisible();
    const box = (await footer.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(height);
    expect(box.y).toBeGreaterThan(0);
    // The scroller holds the navigation and the mailboxes; at 600 px it is taller than its box and scrolls.
    const scroller = side.getByTestId("sidebar-scroll");
    const m = await scroller.evaluate((el) => ({
      scroll: el.scrollHeight,
      client: el.clientHeight,
    }));
    if (height === 600) expect(m.scroll).toBeGreaterThan(m.client);
    await scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(signOut).toBeVisible();
    await expect(
      side.getByRole("link", { name: /^zeta@alfa\.example/ }),
    ).toBeVisible();
  });
}

async function newMessage(page: Page) {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page
    .getByRole("button", { name: /^(Novo sporočilo|Novo)$/ })
    .filter({ visible: true })
    .first()
    .click();
  const c = page
    .getByRole("dialog")
    .filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) })
    .last();
  await expect(
    c.getByRole("textbox", { name: "Besedilo sporočila" }),
  ).toBeVisible();
  return c;
}

test("the signature follows Od: swapped while unedited, left alone once edited", async ({
  page,
  api,
}) => {
  void api;
  const c = await newMessage(page);
  const body = c.getByRole("textbox", { name: "Besedilo sporočila" });
  const from = c.getByRole("combobox", { name: /^Od/ });
  await expect(body).toContainText("Eva Zgled");
  // Text above the signature does not count as editing it.
  await body.click({ position: { x: 24, y: 16 } });
  await page.keyboard.type("Pozdravljeni");
  const second = (await from.locator("option").nth(1).getAttribute("value"))!;
  await from.selectOption(second);
  await expect(body).toContainText("Ana Primer");
  await expect(body).not.toContainText("Eva Zgled");
  await expect(body).toContainText("Pozdravljeni");
  expect(await body.locator("p", { hasText: "Pozdravljeni" }).count()).toBe(1);
  // Back to the first: the second's signature goes, the first's returns; nothing is duplicated.
  await from.selectOption({ index: 0 });
  await expect(body).toContainText("Eva Zgled");
  await expect(body).not.toContainText("Ana Primer");
  expect((await body.innerText()).match(/Eva Zgled/g)).toHaveLength(1);
  // The change is saved with the draft.
  await expect
    .poll(() => api.draftWrites.at(-1)?.body?.html)
    .toContain("Eva Zgled");
  expect(api.draftWrites.at(-1)!.body!.html).not.toContain("Ana Primer");

  // Edit the signature block: From still changes, the block stays as the user left it.
  await body.getByText("Zgled studio").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" (moj podpis)");
  await from.selectOption(second);
  await expect(body).toContainText("Eva Zgled");
  await expect(body).toContainText("(moj podpis)");
  await expect(body).not.toContainText("Ana Primer");
  await expect.poll(() => api.draftWrites.at(-1)?.body?.mailboxId).toBe(second);
});

test("a deleted signature is not brought back by changing Od", async ({
  page,
}) => {
  const c = await newMessage(page);
  const body = c.getByRole("textbox", { name: "Besedilo sporočila" });
  await body.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  await page.keyboard.type("Samo besedilo");
  const from = c.getByRole("combobox", { name: /^Od/ });
  await from.selectOption({ index: 1 });
  await expect(body).toHaveText("Samo besedilo");
});

test("a toast over a full-screen composer sits above its bottom bar and the safe area", async ({
  page,
  api,
  isMobile,
}) => {
  test.skip(!isMobile, "phones only");
  const c = await newMessage(page);
  await c
    .getByRole("combobox", { name: "Za", exact: true })
    .fill("ana@primer.si,");
  await c.getByRole("textbox", { name: "Zadeva" }).fill("Ponudba");
  await expect.poll(() => api.draftWrites.length).toBeGreaterThan(0);
  // A failed discard is a toast raised while the composer is open.
  await page.route(/\/api\/v1\/drafts\/[0-9a-f-]{36}$/, (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({
          status: 500,
          json: {
            error: {
              code: "internal",
              message: "x",
              requestId: "0",
              details: [],
            },
          },
        })
      : route.fallback(),
  );
  await c.getByRole("button", { name: "Zavrzi osnutek" }).click();
  const toast = page
    .locator('[role="alert"]')
    .filter({ has: page.getByRole("button", { name: "Zapri" }) });
  await expect(toast).toBeVisible();
  await shot(page, "toast-composer-phone");
  const dock = (await c.locator("[data-compose-dock]").boundingBox())!;
  const t = (await toast.locator("div").first().boundingBox())!;
  expect(t.y + t.height).toBeLessThanOrEqual(dock.y); // clear of the formatting and send rows
  expect(t.y).toBeGreaterThan(0);
});
