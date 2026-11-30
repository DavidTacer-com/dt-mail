import { describe, expect, it } from "vitest";
import { keyBytes, pushSupport, sameKey, subscriptionBody } from "./push";

const KEY = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";

describe("web push helpers (TASK-022-5)", () => {
  it("decodes the base64url server key to the 65-byte point", () => {
    const bytes = keyBytes(KEY);
    expect(bytes).toHaveLength(65);
    expect(bytes[0]).toBe(4);
    expect(Buffer.from(bytes).toString("base64url")).toBe(KEY);
  });

  it("compares a subscription's key with the server's", () => {
    expect(sameKey(keyBytes(KEY).buffer, KEY)).toBe(true);
    const other = keyBytes(KEY);
    other[10] = (other[10]! + 1) % 256;
    expect(sameKey(other.buffer, KEY)).toBe(false);
    expect(sameKey(null, KEY)).toBe(false);
  });

  it("builds the api body from PushSubscription.toJSON() and refuses incomplete ones", () => {
    expect(subscriptionBody({ endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "p", auth: "a" } })).toEqual({ endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "p", auth: "a" } });
    expect(subscriptionBody({ endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "p" } })).toBeNull();
    expect(subscriptionBody({ keys: { p256dh: "p", auth: "a" } })).toBeNull();
  });

  it("support: iOS needs the Home Screen app; elsewhere the APIs must exist", () => {
    const win = (ua: string, extra: Record<string, unknown>, standalone = false) =>
      ({ navigator: { userAgent: ua, maxTouchPoints: 5, ...(standalone ? { standalone: true } : {}), serviceWorker: {} } as unknown as Navigator, matchMedia: () => ({ matches: false }) as MediaQueryList, ...extra });
    expect(pushSupport(win(IPHONE, { PushManager: {}, Notification: {} }))).toBe("ios-install");
    expect(pushSupport(win(IPHONE, { PushManager: {}, Notification: {} }, true))).toBe("ok");
    expect(pushSupport(win("Mozilla/5.0 (X11; Linux x86_64) Chrome/142.0", { PushManager: {}, Notification: {} }))).toBe("ok");
    expect(pushSupport(win("Mozilla/5.0 (X11; Linux x86_64) Chrome/142.0", { Notification: {} }))).toBe("unsupported");
  });
});
