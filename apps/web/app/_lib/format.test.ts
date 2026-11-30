import { describe, expect, it } from "vitest";
import { ago, messageDate } from "./format";

const NOW = Date.parse("2026-11-30T12:00:00Z");

describe("ago", () => {
  it("uses the largest whole unit, in Slovenian and English", () => {
    expect(ago("2026-11-29T09:12:00Z", "sl", NOW)).toBe("pred 1 dnevom");
    expect(ago("2026-11-28T09:12:00Z", "en", NOW)).toBe("2 days ago");
    expect(ago("2026-11-30T09:00:00Z", "en", NOW)).toBe("3 hours ago");
    expect(ago("2026-11-30T11:50:00Z", "en", NOW)).toBe("10 minutes ago");
    expect(ago("2024-05-01T00:00:00Z", "en", NOW)).toBe("2 years ago");
  });
  it("is 'now' under a minute and never in the future", () => {
    expect(ago("2026-11-30T11:59:40Z", "en", NOW)).toBe("now");
    expect(ago("2026-11-30T13:00:00Z", "en", NOW)).toBe("now");
  });
});

describe("messageDate", () => {
  it("has weekday, date and time; the year only for another year", () => {
    expect(messageDate("2026-11-29T09:12:00", "en", NOW)).toMatch(/^Sun, Nov 29, 0?9:12/);
    expect(messageDate("2025-11-29T09:12:00", "en", NOW)).toContain("2025");
  });
});
