import { describe, expect, it } from "vitest";
import { customTime, MAX_AHEAD_MS, schedulePresets, toLocalInput } from "./schedule";

// Local times: the test runs in the machine's zone like the browser would; the presets are wall-clock hours.
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const keys = (now: Date) => schedulePresets(now).map((p) => `${p.key} ${toLocalInput(p.at)}`);

describe("schedulePresets", () => {
  it("tomorrow morning and afternoon, and next Monday morning", () => {
    // Wednesday 16 Dec 2026, 21:30
    expect(keys(at(2026, 12, 16, 21, 30))).toEqual(["tomorrowMorning 2026-12-17T08:00", "tomorrowAfternoon 2026-12-17T13:00", "mondayMorning 2026-12-21T08:00"]);
  });
  it("on Sunday Monday is tomorrow: no third preset; on Monday it is a week ahead", () => {
    expect(keys(at(2026, 12, 13, 10))).toEqual(["tomorrowMorning 2026-12-14T08:00", "tomorrowAfternoon 2026-12-14T13:00"]);
    expect(keys(at(2026, 12, 14, 7))).toContain("mondayMorning 2026-12-21T08:00");
    // Saturday: Monday is two days ahead.
    expect(keys(at(2026, 12, 19, 23, 59))).toContain("mondayMorning 2026-12-21T08:00");
  });
  it("across a month and a year end", () => {
    expect(keys(at(2026, 12, 31, 12))[0]).toBe("tomorrowMorning 2027-01-01T08:00");
  });
});

describe("customTime", () => {
  const now = at(2026, 12, 13, 10, 0);
  it("a future local time", () => {
    expect(customTime("2026-12-13T10:01", now)).toEqual(at(2026, 12, 13, 10, 1));
  });
  it("now or earlier is past; one year ahead is the last allowed", () => {
    expect(customTime("2026-12-13T10:00", now)).toBe("past");
    expect(customTime("2026-12-12T23:59", now)).toBe("past");
    const last = new Date(now.getTime() + MAX_AHEAD_MS);
    expect(customTime(toLocalInput(last), now)).toEqual(last);
    expect(customTime(toLocalInput(new Date(last.getTime() + 60_000)), now)).toBe("too_far");
  });
  it("anything else is invalid", () => {
    for (const v of ["", "2026-12-13", "2026-02-30T08:00", "tomorrow", "2026-12-13T25:00"]) expect(customTime(v, now)).toBe("invalid");
  });
});
