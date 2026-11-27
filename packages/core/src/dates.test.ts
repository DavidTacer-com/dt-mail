import { describe, expect, it } from "vitest";
import { listDate } from "./dates.js";

const now = new Date("2026-11-27T12:00:00Z");
const f = (iso: string, locale: "sl" | "en" = "sl") => listDate(iso, now, locale, "Europe/Ljubljana");

describe("listDate", () => {
  it("shows the time for today, in the user's time zone", () => {
    expect(f("2026-11-27T08:42:00Z")).toBe("09:42");
    expect(f("2026-11-26T23:30:00Z")).toBe("00:30"); // already the 27th in Ljubljana
  });
  it("says yesterday", () => {
    expect(f("2026-11-26T10:00:00Z")).toBe("včeraj");
    expect(f("2026-11-26T10:00:00Z", "en")).toBe("yesterday");
  });
  it("uses day and month within the year, full date before", () => {
    expect(f("2026-11-24T10:00:00Z")).toMatch(/^24\. nov/);
    expect(f("2026-11-24T10:00:00Z", "en")).toBe("Nov 24");
    expect(f("2025-11-24T10:00:00Z")).toMatch(/^24\. 11\. 2025$/);
  });
});
