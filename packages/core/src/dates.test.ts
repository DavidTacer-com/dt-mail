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
  it("finds yesterday by calendar across DST changes", () => {
    // 2026-10-25 has 25 hours in Ljubljana; at 23:30 CET (22:30Z) "now − 24 h" would still be the 25th.
    expect(listDate("2026-10-24T10:00:00Z", new Date("2026-10-25T22:30:00Z"), "sl", "Europe/Ljubljana")).toBe("včeraj");
    // 2026-03-29 has 23 hours; at 00:30 CEST on the 30th (22:30Z on the 29th) yesterday is the 29th.
    expect(listDate("2026-03-29T10:00:00Z", new Date("2026-03-29T22:30:00Z"), "sl", "Europe/Ljubljana")).toBe("včeraj");
    expect(listDate("2026-03-28T10:00:00Z", new Date("2026-03-29T22:30:00Z"), "sl", "Europe/Ljubljana")).not.toBe("včeraj");
  });

  it("uses day and month within the year, full date before", () => {
    expect(f("2026-11-24T10:00:00Z")).toMatch(/^24\. nov/);
    expect(f("2026-11-24T10:00:00Z", "en")).toBe("Nov 24");
    expect(f("2025-11-24T10:00:00Z")).toMatch(/^24\. 11\. 2025$/);
  });
});
