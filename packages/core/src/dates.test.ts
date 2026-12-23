import { describe, expect, it } from "vitest";
import { DATE_GROUPS, dateGroup, listDate } from "./dates.js";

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

describe("dateGroup", () => {
  // Wednesday 2026-12-23, 10:00 in Ljubljana.
  const now = new Date("2026-12-23T09:00:00Z");
  const g = (iso: string) => dateGroup(iso, now, "Europe/Ljubljana");
  it("sorts dates into Outlook-like sections", () => {
    expect(g("2026-12-23T06:00:00Z")).toBe("today");
    expect(g("2026-12-22T23:30:00Z")).toBe("today"); // already the 23rd in Ljubljana
    expect(g("2026-12-22T10:00:00Z")).toBe("yesterday");
    expect(g("2026-12-21T10:00:00Z")).toBe("thisWeek"); // Monday
    expect(g("2026-12-20T10:00:00Z")).toBe("lastWeek"); // Sunday
    expect(g("2026-12-14T10:00:00Z")).toBe("lastWeek");
    expect(g("2026-12-13T10:00:00Z")).toBe("thisMonth");
    expect(g("2026-12-01T10:00:00Z")).toBe("thisMonth");
    expect(g("2026-11-30T10:00:00Z")).toBe("lastMonth");
    expect(g("2026-11-01T10:00:00Z")).toBe("lastMonth");
    expect(g("2026-10-31T10:00:00Z")).toBe("older");
    expect(g("2027-01-01T10:00:00Z")).toBe("today");
  });
  it("never repeats a section when last week reaches into last month", () => {
    // Wednesday 2026-12-02: last week is 23–29 Nov, so "this month" before last week is empty.
    const early = new Date("2026-12-02T09:00:00Z");
    const order = ["2026-12-02", "2026-12-01", "2026-11-30", "2026-11-29", "2026-11-23", "2026-11-22", "2026-11-01", "2026-10-31"].map((d) => dateGroup(`${d}T10:00:00Z`, early, "Europe/Ljubljana"));
    expect(order).toEqual(["today", "yesterday", "thisWeek", "lastWeek", "lastWeek", "lastMonth", "lastMonth", "older"]);
    expect(order.map((o) => DATE_GROUPS.indexOf(o))).toEqual([...order.map((o) => DATE_GROUPS.indexOf(o))].sort((a, b) => a - b));
  });
});
