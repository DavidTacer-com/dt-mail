import { expect, test, type Page } from "@playwright/test";
import { mockApi, MOCK_VAPID_KEY } from "./mock-api";

/**
 * Settings → Obvestila (TASK-022-5) with a stand-in Push API: Notification permission, a service worker registration
 * whose pushManager records subscriptions. The real worker's push handling is unit-tested (`sw/script.test.ts`); the
 * server side has integration tests with a real encrypted delivery.
 */
async function fakePush(page: Page, answer: NotificationPermission = "granted") {
  await page.addInitScript((permissionAnswer) => {
    const w = window as unknown as Record<string, unknown>;
    let permission: NotificationPermission = (sessionStorage.getItem("e2e-permission") as NotificationPermission | null) ?? "default";
    let sub: unknown = null;
    w.Notification = class {
      static get permission() {
        return permission;
      }
      static async requestPermission() {
        w.e2ePermissionAsked = ((w.e2ePermissionAsked as number) ?? 0) + 1;
        permission = permissionAnswer;
        sessionStorage.setItem("e2e-permission", permission);
        return permission;
      }
    };
    w.PushManager = class {};
    const pushManager = {
      getSubscription: async () => sub,
      subscribe: async (opts: { applicationServerKey: Uint8Array }) => {
        w.e2eKeyLength = opts.applicationServerKey.length;
        sub = {
          options: { applicationServerKey: opts.applicationServerKey.buffer },
          toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/e2e-device", keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" } }),
          unsubscribe: async () => {
            sub = null;
            return true;
          },
        };
        return sub;
      },
    };
    const registration = { pushManager, waiting: null, installing: null, addEventListener: () => undefined, update: async () => undefined };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: null, ready: Promise.resolve(registration), register: async () => registration, getRegistration: async () => registration, addEventListener: () => undefined, removeEventListener: () => undefined },
    });
  }, answer);
}

async function openSettings(page: Page) {
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
  await page.getByRole("button", { name: "Nastavitve" }).click();
  return page.getByRole("dialog", { name: "Nastavitve" });
}

test("turn on for this device (permission only on the click), switches, test notification, remove the device", async ({ page }) => {
  await fakePush(page);
  const api = await mockApi(page);
  const dialog = await openSettings(page);
  const section = dialog.getByRole("region", { name: "Obvestila" });
  // Nothing was asked on load.
  expect(await page.evaluate(() => (window as unknown as { e2ePermissionAsked?: number }).e2ePermissionAsked)).toBeUndefined();
  await section.getByRole("button", { name: "Vklopi obvestila na tej napravi" }).click();
  await expect(section.getByText("Obvestila o novi pošti so vklopljena na tej napravi.")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { e2ePermissionAsked?: number; e2eKeyLength?: number }).e2eKeyLength)).toBe(65);
  expect(api.push.subscribes).toEqual([{ endpoint: "https://fcm.googleapis.com/fcm/send/e2e-device", csrf: "fixture-csrf-token" }]);
  const devices = section.getByRole("list", { name: "Naprave z obvestili" });
  await expect(devices.getByRole("listitem")).toHaveCount(1);
  await expect(devices.getByRole("listitem")).toContainText("Chrome · Linux");
  await expect(devices.getByRole("listitem")).toContainText("ta naprava");

  // One mailbox off, hide content on: each a PATCH with only what changed.
  const first = api.mailboxes.list()[0]!;
  // Keyboard: Space toggles a switch.
  await section.getByRole("switch", { name: first.address }).focus();
  await page.keyboard.press("Space");
  await expect(section.getByRole("switch", { name: first.address })).not.toBeChecked();
  // Pointer: the whole row (its label) toggles it.
  await section.getByText("Skrij vsebino v obvestilih").click();
  await expect(section.getByRole("switch", { name: "Skrij vsebino v obvestilih" })).toBeChecked();
  expect(api.push.patches).toEqual([{ mailboxes: [{ mailboxId: first.id, enabled: false }] }, { hideContent: true }]);

  await section.getByRole("button", { name: "Pošlji testno obvestilo" }).click();
  await expect(section.getByRole("status")).toHaveText("Testno obvestilo je na poti. Prispe v nekaj sekundah.");
  expect(api.push.tests).toBe(1);

  await devices.getByRole("button", { name: "Odstrani napravo Chrome · Linux" }).click();
  await expect(section.getByText("Obvestila niso vklopljena na nobeni napravi.")).toBeVisible();
  await expect(section.getByRole("button", { name: "Vklopi obvestila na tej napravi" })).toBeVisible();
  expect(api.push.targets).toEqual([]);
});

test("denied permission says how to allow it; nothing is registered", async ({ page }) => {
  await fakePush(page, "denied");
  const api = await mockApi(page);
  const section = (await openSettings(page)).getByRole("region", { name: "Obvestila" });
  await section.getByRole("button", { name: "Vklopi obvestila na tej napravi" }).click();
  await expect(section.getByText(/Obvestila so za DT Mail blokirana/)).toBeVisible();
  await expect(section.getByRole("button", { name: "Vklopi obvestila na tej napravi" })).toHaveCount(0);
  expect(api.push.subscribes).toEqual([]);
});

test("a server without a key says push is not set up", async ({ page }) => {
  await fakePush(page);
  await mockApi(page, { pushKey: null });
  const section = (await openSettings(page)).getByRole("region", { name: "Obvestila" });
  await expect(section.getByText("Obvestila na tem strežniku še niso nastavljena.")).toBeVisible();
  await expect(section.getByRole("button", { name: "Vklopi obvestila na tej napravi" })).toHaveCount(0);
});

test("signing out removes this device from the account", async ({ page }) => {
  await fakePush(page);
  const api = await mockApi(page);
  const section = (await openSettings(page)).getByRole("region", { name: "Obvestila" });
  await section.getByRole("button", { name: "Vklopi obvestila na tej napravi" }).click();
  await expect(section.getByText("Obvestila o novi pošti so vklopljena na tej napravi.")).toBeVisible();
  await page.keyboard.press("Escape");
  if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
  await page.getByRole("button", { name: "Odjava" }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  expect(api.push.targets).toEqual([]);
});

test("English", async ({ page }) => {
  await fakePush(page);
  await mockApi(page);
  await page.addInitScript(() => localStorage.setItem("dt.locale", "en"));
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Inbox", exact: true }).getByRole("listitem").first()).toBeVisible();
  if (await page.getByRole("button", { name: "Menu" }).isVisible()) await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Settings" }).click();
  const section = page.getByRole("dialog", { name: "Settings" }).getByRole("region", { name: "Notifications" });
  // Before any device is on, only the switch-on button: the account settings follow once there is a device.
  await expect(section.getByRole("switch")).toHaveCount(0);
  await section.getByRole("button", { name: "Turn on notifications on this device" }).click();
  await expect(section.getByText("New mail notifications are on for this device.")).toBeVisible();
  await expect(section.getByRole("switch", { name: "Hide content in notifications" })).toBeVisible();
  await expect(section.getByRole("button", { name: "Send a test notification" })).toBeEnabled();
});

test.describe("iOS outside the Home Screen", () => {
  test.use({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1" });
  test("points to the Home Screen steps instead of offering push", async ({ page }) => {
    await fakePush(page);
    await mockApi(page);
    await page.addInitScript(() => localStorage.setItem("dt-ios-install-hint", "seen"));
    const section = (await openSettings(page)).getByRole("region", { name: "Obvestila" });
    await expect(section.getByText(/samo v aplikaciji z začetnega zaslona/)).toBeVisible();
    await expect(section.getByRole("button", { name: "Vklopi obvestila na tej napravi" })).toHaveCount(0);
  });
});

test("the key in the mock is a 65-byte point", () => {
  expect(Buffer.from(MOCK_VAPID_KEY, "base64url")).toHaveLength(65);
});
