/**
 * A short device label from the user agent at subscribe time ("Safari · iPhone"), shown in the user's device list so
 * they can tell their devices apart. Only this label is stored, never the user agent string.
 */
export function deviceLabel(userAgent: string | undefined): string {
  const ua = userAgent ?? "";
  const platform = /\biPhone\b/.test(ua)
    ? "iPhone"
    : /\biPad\b/.test(ua)
      ? "iPad"
      : /\bAndroid\b/.test(ua)
        ? "Android"
        : /\bWindows\b/.test(ua)
          ? "Windows"
          : /\bMac OS X\b|\bMacintosh\b/.test(ua)
            ? "macOS"
            : /\bCrOS\b/.test(ua)
              ? "ChromeOS"
              : /\bLinux\b/.test(ua)
                ? "Linux"
                : "";
  const browser = /\bEdg(A|iOS)?\//.test(ua)
    ? "Edge"
    : /\bSamsungBrowser\//.test(ua)
      ? "Samsung Internet"
      : /\b(Firefox|FxiOS)\//.test(ua)
        ? "Firefox"
        : /\b(OPR|Opera)\//.test(ua)
          ? "Opera"
          : /\b(Chrome|CriOS)\//.test(ua)
            ? "Chrome"
            : /\bSafari\//.test(ua) || /\b(iPhone|iPad)\b/.test(ua)
              ? "Safari"
              : "";
  return [browser, platform].filter(Boolean).join(" · ").slice(0, 60);
}
