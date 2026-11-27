import { describe, expect, it } from "vitest";
import { relativeTime } from "./i18n";
import { resolveTheme } from "./ui-store";

describe("relativeTime", () => {
  const now = Date.parse("2026-11-27T12:00:00Z");
  it("formats recent times per locale", () => {
    expect(relativeTime("en", "2026-11-27T11:59:00Z", now)).toBe("1 min. ago");
    expect(relativeTime("sl", "2026-11-27T11:59:50Z", now)).toBe("zdaj");
    expect(relativeTime("sl", "2026-11-27T10:00:00Z", now)).toMatch(/^pred 2/);
  });
});

describe("resolveTheme", () => {
  it("follows the system only for 'system'", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

describe("tenantCss", async () => {
  const { tenantCss } = await import("./tenant-theme");
  it("puts brand in both themes and the rest in light only", () => {
    expect(tenantCss({ brand: "#FF6600", ink: "#102030" })).toBe(
      ':root[data-theme="light"], :root[data-theme="dark"] { --dt-color-brand: #FF6600; }\n:root[data-theme="light"] { --dt-color-ink: #102030; }',
    );
  });
  it("emits nothing for empty or invalid input", () => {
    expect(tenantCss({})).toBe("");
    expect(tenantCss({ ink: "red}body{display:none" })).toBe("");
    expect(tenantCss(undefined)).toBe("");
  });
});
