import { describe, expect, it } from "vitest";
import { installState, isIos, isStandalone, shouldShowIosHint } from "./pwa";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
const IPAD_DESKTOP_MODE = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36";
const CHROME_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0 Mobile/15E148 Safari/604.1";

describe("PWA helpers (TASK-022-1)", () => {
  it("recognises iOS, also an iPad that reports a Mac, and not a Mac or Android", () => {
    expect(isIos(IPHONE, 5)).toBe(true);
    expect(isIos(CHROME_IOS, 5)).toBe(true);
    expect(isIos(IPAD_DESKTOP_MODE, 5)).toBe(true);
    expect(isIos(IPAD_DESKTOP_MODE, 0)).toBe(false); // a Mac
    expect(isIos(ANDROID, 5)).toBe(false);
  });

  it("is standalone from iOS's navigator.standalone or the display-mode query", () => {
    const win = (standalone: boolean | undefined, media: boolean) => ({ navigator: standalone === undefined ? {} : { standalone }, matchMedia: () => ({ matches: media }) as MediaQueryList });
    expect(isStandalone(win(true, false))).toBe(true);
    expect(isStandalone(win(undefined, true))).toBe(true);
    expect(isStandalone(win(false, false))).toBe(false);
    expect(isStandalone(win(undefined, false))).toBe(false);
  });

  it("picks one install state: installed first, then the browser prompt, then the iOS steps", () => {
    expect(installState({ standalone: true, ios: true, prompt: true })).toBe("installed");
    expect(installState({ standalone: false, ios: false, prompt: true })).toBe("prompt");
    expect(installState({ standalone: false, ios: true, prompt: false })).toBe("ios");
    expect(installState({ standalone: false, ios: false, prompt: false })).toBe("unsupported");
  });

  it("shows the iOS hint only on iOS, outside the Home Screen app, until dismissed", () => {
    expect(shouldShowIosHint({ ios: true, standalone: false, dismissed: false })).toBe(true);
    expect(shouldShowIosHint({ ios: true, standalone: false, dismissed: true })).toBe(false);
    expect(shouldShowIosHint({ ios: true, standalone: true, dismissed: false })).toBe(false);
    expect(shouldShowIosHint({ ios: false, standalone: false, dismissed: false })).toBe(false);
  });
});
