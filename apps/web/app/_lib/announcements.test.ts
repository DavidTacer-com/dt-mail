import { describe, expect, it, vi } from "vitest";
import { ANNOUNCEMENTS, announcementWindow, isActive, pickAnnouncement, previewAnnouncement, zonedInstant, type Announcement } from "./announcements";

const holiday = ANNOUNCEMENTS.find((a) => a.id === "holiday-2026")!;
const iso = (ms: number) => new Date(ms).toISOString();

describe("zonedInstant (Europe/Ljubljana)", () => {
  it("winter time is UTC+1, summer time UTC+2", () => {
    expect(iso(zonedInstant("2026-12-20T00:00"))).toBe("2026-12-19T23:00:00.000Z");
    expect(iso(zonedInstant("2027-07-01T12:00"))).toBe("2027-07-01T10:00:00.000Z");
  });
  it("the DST change days: 2027-03-28 02:00 does not exist, 2027-10-31 02:30 happens twice", () => {
    expect(iso(zonedInstant("2027-03-28T01:59"))).toBe("2027-03-28T00:59:00.000Z");
    expect(iso(zonedInstant("2027-03-28T03:00"))).toBe("2027-03-28T01:00:00.000Z");
    // 02:30 in the gap maps to the instant after the gap (03:30 CEST = 01:30Z), never to one before 01:59.
    expect(zonedInstant("2027-03-28T02:30")).toBeGreaterThan(zonedInstant("2027-03-28T01:59"));
    // Overlap: the first 02:30 (CEST, +2) is 00:30Z.
    expect(iso(zonedInstant("2027-10-31T02:30"))).toBe("2027-10-31T00:30:00.000Z");
    expect(iso(zonedInstant("2027-10-31T03:00"))).toBe("2027-10-31T02:00:00.000Z");
  });
  it("another zone works too and a bad string throws", () => {
    expect(iso(zonedInstant("2026-12-20T00:00", "America/New_York"))).toBe("2026-12-20T05:00:00.000Z");
    expect(() => zonedInstant("2026-12-20")).toThrow();
  });
});

describe("the holiday window: 20 Dec 2026 00:00 to 6 Jan 2027 23:59, Ljubljana", () => {
  const at = (z: string) => Date.parse(z);
  it("the exact edges", () => {
    expect(iso(announcementWindow(holiday).start)).toBe("2026-12-19T23:00:00.000Z");
    expect(iso(announcementWindow(holiday).end)).toBe("2027-01-06T23:00:00.000Z");
    expect(isActive(holiday, at("2026-12-19T22:59:59.999Z"))).toBe(false); // 19 Dec 23:59:59.999 in Ljubljana
    expect(isActive(holiday, at("2026-12-19T23:00:00.000Z"))).toBe(true); // 20 Dec 00:00:00
    expect(isActive(holiday, at("2027-01-06T22:59:59.999Z"))).toBe(true); // 6 Jan 23:59:59.999
    expect(isActive(holiday, at("2027-01-06T23:00:00.000Z"))).toBe(false); // 7 Jan 00:00:00
  });
  it("a viewer in New York or Auckland gets the same instants (the window is the Owner's calendar)", () => {
    // 19 Dec 18:30 in New York is 20 Dec 00:30 in Ljubljana: inside. 19 Dec 17:30 New York is 23:30 Ljubljana: outside.
    expect(isActive(holiday, at("2026-12-19T23:30:00-05:00"))).toBe(true);
    expect(isActive(holiday, at("2026-12-19T17:30:00-05:00"))).toBe(false);
    // 7 Jan 11:00 in Auckland (UTC+13) is 6 Jan 23:00 in Ljubljana: still inside.
    expect(isActive(holiday, at("2027-01-07T11:00:00+13:00"))).toBe(true);
  });
  it("outside: today (7 Dec) and the summer", () => {
    expect(isActive(holiday, at("2026-12-07T10:00:00Z"))).toBe(false);
    expect(isActive(holiday, at("2027-07-01T10:00:00Z"))).toBe(false);
  });
});

describe("pickAnnouncement", () => {
  const later: Announcement = { ...holiday, id: "later", from: "2027-02-01T00:00", to: "2027-02-02T23:59" };
  const inside = Date.parse("2026-12-24T12:00:00Z");
  it("returns the active one, nothing once it was closed, nothing outside", () => {
    expect(pickAnnouncement([later, holiday], inside, new Set())?.id).toBe("holiday-2026");
    expect(pickAnnouncement([later, holiday], inside, new Set(["holiday-2026"]))).toBeNull();
    expect(pickAnnouncement([later, holiday], inside, new Set(["other"]))?.id).toBe("holiday-2026");
    expect(pickAnnouncement([later, holiday], Date.parse("2026-12-07T10:00:00Z"), new Set())).toBeNull();
  });
});

describe("previewAnnouncement", () => {
  it("development: ?announce=<id> picks it; unknown or missing id is null", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(previewAnnouncement("?announce=holiday-2026")?.id).toBe("holiday-2026");
    expect(previewAnnouncement("?announce=nope")).toBeNull();
    expect(previewAnnouncement("")).toBeNull();
    vi.unstubAllEnvs();
  });
  it("production: never, even for a known id", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(previewAnnouncement("?announce=holiday-2026")).toBeNull();
    vi.unstubAllEnvs();
  });
});
