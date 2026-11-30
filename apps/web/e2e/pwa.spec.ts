import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "./mock-api";

/** Installable app (TASK-022-1): manifest, service worker, offline screen, update offer, install UX. */
test.use({ serviceWorkers: "allow" });

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";

/** Waits until the worker controls the page (the first visit installs it; `clients.claim` takes the page over). */
async function controlled(page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
}

test("the app is installable: manifest, icons and a controlling worker; Chrome reports no installability errors", async ({ page }) => {
  await mockApi(page);
  await page.goto("/mail/inbox");
  await controlled(page);
  const manifest = await (await page.request.get("/manifest.webmanifest")).json();
  expect(manifest).toMatchObject({ id: "/", name: "DT Mail", short_name: "DT Mail", start_url: "/mail/inbox", scope: "/", display: "standalone" });
  expect(manifest.icons.map((i: { purpose: string; sizes: string }) => `${i.purpose} ${i.sizes}`)).toEqual(["any 192x192", "any 512x512", "maskable 192x192", "maskable 512x512"]);
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
  expect(installabilityErrors).toEqual([]);

  const sw = await page.request.get("/sw.js");
  expect(sw.headers()["cache-control"]).toBe("no-cache");
  expect(sw.headers()["content-type"]).toContain("javascript");
  expect(await page.locator('meta[name="apple-mobile-web-app-capable"], meta[name="mobile-web-app-capable"]').count()).toBeGreaterThan(0);
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);
});

test("nothing from the api ever lands in Cache Storage; pages and static files do", async ({ page }) => {
  await mockApi(page);
  await page.goto("/mail/inbox");
  await controlled(page);
  // A second load runs under the worker: the api calls (threads, counts, me) pass by it.
  await page.reload();
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  await page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first().click();
  await expect(page).toHaveURL(/thread=/);
  const cached = await page.evaluate(async () => {
    const out: string[] = [];
    for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) out.push(`${name} ${new URL(r.url).pathname}`);
    return out;
  });
  expect(cached.some((c) => /^dt-shell-\S+ \/mail\/inbox$/.test(c))).toBe(true);
  expect(cached.some((c) => /^dt-static-\S+ \/_next\/static\//.test(c))).toBe(true);
  expect(cached.filter((c) => c.includes("/api"))).toEqual([]);
});

test("offline: a page never opened shows the offline screen; a kept page still opens", async ({ page, context }) => {
  await mockApi(page);
  await page.goto("/mail/inbox");
  await controlled(page);
  await page.reload(); // kept under the worker
  await context.setOffline(true);
  await page.goto("/mail/archive");
  await expect(page.getByRole("heading", { name: "Brez povezave" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Poskusi znova" })).toBeVisible();
  await page.goto("/mail/inbox");
  await expect(page.getByRole("heading", { name: "Brez povezave" })).toHaveCount(0);
  await context.setOffline(false);
});

/**
 * A deploy's new worker cannot be served by this test server (one build, one /sw.js, and Playwright does not route
 * the worker script), so the registration is a stand-in with a waiting worker. The worker side (skip-waiting on the
 * message, old caches deleted on activate) is covered by `sw/script.test.ts`.
 */
test("a new version is offered and applied only when the user asks", async ({ page }) => {
  await page.addInitScript(() => {
    const updated = sessionStorage.getItem("e2e-updated") === "1";
    const handlers: Record<string, ((e: Event) => void)[]> = {};
    const container = {
      controller: {},
      addEventListener: (type: string, fn: (e: Event) => void) => (handlers[type] ??= []).push(fn),
      removeEventListener: () => undefined,
      register: async () => registration,
    };
    const waiting = {
      state: "installed",
      postMessage: (m: { type: string }) => {
        sessionStorage.setItem("e2e-posted", m.type);
        sessionStorage.setItem("e2e-updated", "1");
        setTimeout(() => (handlers.controllerchange ?? []).forEach((fn) => fn(new Event("controllerchange"))), 10);
      },
    };
    const registration = { waiting: updated ? null : waiting, installing: null, addEventListener: () => undefined, update: async () => undefined };
    Object.defineProperty(navigator, "serviceWorker", { value: container, configurable: true });
  });
  await mockApi(page);
  await page.goto("/mail/inbox");
  const toast = page.getByText("Na voljo je nova različica DT Mail.");
  await expect(toast).toBeVisible();
  // Nothing happens until asked.
  expect(await page.evaluate(() => sessionStorage.getItem("e2e-posted"))).toBeNull();
  const reload = page.waitForEvent("load");
  await page.getByRole("button", { name: "Osveži" }).click();
  await reload;
  expect(await page.evaluate(() => sessionStorage.getItem("e2e-posted"))).toBe("skip-waiting");
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  await expect(toast).toHaveCount(0);
});

test("Settings offers the browser's install prompt", async ({ page }) => {
  await mockApi(page);
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  await page.evaluate(() => {
    const e = new Event("beforeinstallprompt", { cancelable: true }) as Event & { prompt(): Promise<void>; userChoice: Promise<unknown> };
    e.prompt = async () => void ((window as unknown as { prompted: number }).prompted = 1);
    e.userChoice = Promise.resolve({ outcome: "accepted" });
    window.dispatchEvent(e);
  });
  if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
  await page.getByRole("button", { name: "Nastavitve" }).click();
  const dialog = page.getByRole("dialog", { name: "Nastavitve" });
  await dialog.getByRole("button", { name: "Namesti DT Mail" }).click();
  expect(await page.evaluate(() => (window as unknown as { prompted?: number }).prompted)).toBe(1);
  // The prompt is spent: no button any more.
  await expect(dialog.getByRole("button", { name: "Namesti DT Mail" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test.describe("iOS", () => {
  test.use({ userAgent: IPHONE });

  test("shows the Home Screen hint once, and Settings keeps the steps", async ({ page }) => {
    await mockApi(page);
    await page.goto("/mail/inbox");
    const hint = page.getByRole("complementary", { name: "Obvestila o novi pošti na iPhonu in iPadu" });
    await expect(hint).toContainText("Deli → Dodaj na začetni zaslon");
    await hint.getByRole("button", { name: "V redu" }).click();
    await expect(hint).toBeHidden();
    await page.reload();
    await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
    await expect(hint).toHaveCount(0);
    if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
    await page.getByRole("button", { name: "Nastavitve" }).click();
    await expect(page.getByTestId("settings-ios-steps").getByRole("listitem")).toHaveText(["V Safariju pritisnite Deli.", "Izberite Dodaj na začetni zaslon.", "Odprite DT Mail z začetnega zaslona."]);
  });
});
