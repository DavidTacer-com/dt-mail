import { describe, expect, it } from "vitest";
import { inView } from "./api/threads";
import { ThreadStore } from "./api/fixtures";
import { canSnooze, localInputValue, snoozePresets, snoozeTime, staysAfterSnooze } from "./snooze";

// TASK-059: snooze presets in the user's (the browser's) time zone, the view rules and the fixture store the fake api and
// the e2e mock share. Local dates are built with `new Date(y, m, d, h)`, so the checks hold in any test time zone.

const local = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()];
const presets = (now: Date) => Object.fromEntries(snoozePresets(now).map((p) => [p.preset, local(p.at)]));

describe("snoozePresets", () => {
  it("a Wednesday morning: later today 18:00, tomorrow 08:00, Saturday 08:00, next Monday 08:00", () => {
    // 2026-12-09 is a Wednesday.
    expect(presets(new Date(2026, 11, 9, 9, 30))).toEqual({
      laterToday: [2026, 12, 9, 18, 0],
      tomorrow: [2026, 12, 10, 8, 0],
      weekend: [2026, 12, 12, 8, 0],
      nextWeek: [2026, 12, 14, 8, 0],
    });
  });

  it("later today only before 17:00 (at least an hour away)", () => {
    expect(presets(new Date(2026, 11, 9, 16, 59))).toHaveProperty("laterToday");
    expect(presets(new Date(2026, 11, 9, 17, 0))).not.toHaveProperty("laterToday");
  });

  it("this weekend on weekdays only; on Friday it is tomorrow", () => {
    expect(presets(new Date(2026, 11, 11, 10))).toMatchObject({ weekend: [2026, 12, 12, 8, 0], tomorrow: [2026, 12, 12, 8, 0] });
    expect(presets(new Date(2026, 11, 12, 10))).not.toHaveProperty("weekend"); // Saturday
    expect(presets(new Date(2026, 11, 13, 10))).not.toHaveProperty("weekend"); // Sunday
  });

  it("next week is the coming Monday, never today: on Sunday it is tomorrow, on Monday a week ahead", () => {
    expect(presets(new Date(2026, 11, 13, 10)).nextWeek).toEqual([2026, 12, 14, 8, 0]);
    expect(presets(new Date(2026, 11, 14, 10)).nextWeek).toEqual([2026, 12, 21, 8, 0]);
  });

  it("crosses month and year ends", () => {
    // Thursday 2026-12-31.
    expect(presets(new Date(2026, 11, 31, 20))).toEqual({ tomorrow: [2027, 1, 1, 8, 0], weekend: [2027, 1, 2, 8, 0], nextWeek: [2027, 1, 4, 8, 0] });
  });

  it("every preset is in the future", () => {
    for (let h = 0; h < 24; h++) {
      const now = new Date(2026, 11, 9, h, 59);
      for (const p of snoozePresets(now)) expect(p.at.getTime()).toBeGreaterThan(now.getTime());
    }
  });
});

describe("formatting", () => {
  it("the wake time with weekday, date and time; the year only when it is not this year", () => {
    const now = new Date(2026, 11, 9, 9).getTime();
    expect(snoozeTime(new Date(2026, 11, 12, 8), "en", now)).toMatch(/Sat.*Dec.*12.*08:00/);
    expect(snoozeTime(new Date(2027, 0, 4, 8), "en", now)).toMatch(/2027/);
    expect(snoozeTime(new Date(2026, 11, 12, 8), "sl", now)).toMatch(/sob\..*12\..*dec\..*08:00/);
  });

  it("datetime-local values in local time", () => {
    expect(localInputValue(new Date(2026, 0, 5, 7, 3))).toBe("2026-01-05T07:03");
  });
});

describe("view rules", () => {
  const th = (o: { snoozedUntil: string | null; location?: "inbox" | "archive" | "trash" | "junk"; unreadCount?: number }) => ({
    location: o.location ?? ("inbox" as const),
    flagged: false,
    sent: false,
    draftCount: 0,
    unreadCount: o.unreadCount ?? 1,
    snoozedUntil: o.snoozedUntil,
  });
  it("a snoozed thread is out of Inbox and Unread and in Snoozed, unless it is in Trash or Junk", () => {
    const s = th({ snoozedUntil: "2026-12-10T07:00:00.000Z" });
    expect([inView("inbox", s), inView("unread", s), inView("snoozed", s), inView("starred", { ...s, flagged: true })]).toEqual([false, false, true, true]);
    expect(inView("snoozed", { ...s, location: "trash" })).toBe(false);
    expect(inView("snoozed", th({ snoozedUntil: null }))).toBe(false);
    expect(inView("inbox", th({ snoozedUntil: null }))).toBe(true);
  });
  it("snooze leaves Inbox and Unread, unsnooze leaves Snoozed; offered only where the conversation is in the Inbox", () => {
    expect([staysAfterSnooze("inbox", "x"), staysAfterSnooze("unread", "x"), staysAfterSnooze("snoozed", "x"), staysAfterSnooze("starred", "x")]).toEqual([false, false, true, true]);
    expect([staysAfterSnooze("inbox", null), staysAfterSnooze("snoozed", null)]).toEqual([true, false]);
    expect((["inbox", "unread", "starred", "archive", "snoozed", "trash"] as const).filter(canSnooze)).toEqual(["inbox", "unread"]);
  });
});

describe("fixture store (fake api, e2e mock)", () => {
  it("snooze hides from the Inbox, lists in Snoozed soonest first; undo puts it back; the wake brings it back unread", () => {
    const now = Date.UTC(2026, 11, 9, 9);
    const store = new ThreadStore(now);
    const [a, b] = store.list({ view: "inbox", limit: 2 }).items.map((t) => t.id) as [string, string];
    const later = new Date(now + 5 * 3600_000).toISOString();
    const sooner = new Date(now + 3600_000).toISOString();
    const r = store.snooze([a], later, now);
    expect(r.items[0]).toMatchObject({ id: a, snoozedUntil: later });
    store.snooze([b], sooner, now);
    expect(store.list({ view: "inbox", limit: 1000 }).items.map((t) => t.id)).not.toContain(a);
    expect(store.list({ view: "snoozed" }).items.map((t) => t.id)).toEqual([b, a]);
    expect(store.restore(r.undo!.token)).toEqual([expect.objectContaining({ id: a, snoozedUntil: null })]);
    store.snooze([b], sooner, now);
    expect(store.snooze([b], sooner, now).undo).toBeNull(); // nothing changed
    store.list({ view: "inbox" });
    store.threads.find((t) => t.id === b)!.unreadCount = 0;
    expect(store.wakeDue(now + 2 * 3600_000)).toBe(1);
    const top = store.list({ view: "inbox", limit: 1 }).items[0]!;
    expect(top).toMatchObject({ id: b, snoozedUntil: null, unreadCount: 1, lastMessageAt: sooner });
  });
  it("wokeAt names the wake while the thread is in the Inbox: set by the wake and by unsnooze, cleared by a new snooze or a move out", () => {
    const now = Date.UTC(2026, 11, 9, 9);
    const store = new ThreadStore(now);
    const [a, b] = store.list({ view: "inbox", limit: 2 }).items.map((t) => t.id) as [string, string];
    expect(store.list({ view: "inbox", limit: 1 }).items[0]!.wokeAt).toBeNull();
    const until = new Date(now + 3600_000).toISOString();
    store.snooze([a], until, now);
    expect(store.list({ view: "snoozed" }).items[0]!.wokeAt).toBeNull();
    store.wakeDue(now + 2 * 3600_000);
    expect(store.list({ view: "inbox", limit: 1 }).items[0]).toMatchObject({ id: a, wokeAt: until });
    expect(store.detail(a)!.wokeAt).toBe(until);
    // Unsnooze (snoozed first) is a wake at that moment.
    store.snooze([b], until, now);
    store.snooze([b], null, now + 60_000);
    expect(store.detail(b)!.wokeAt).toBe(new Date(now + 60_000).toISOString());
    // Out of the Inbox the wake no longer explains anything.
    store.perform([a], "archive");
    expect(store.detail(a)!.wokeAt).toBeNull();
    expect(store.list({ view: "archive", limit: 1000 }).items.find((t) => t.id === a)!.wokeAt).toBeNull();
  });
  it("trash ends a snooze and its undo brings the snooze back", () => {
    const store = new ThreadStore(Date.UTC(2026, 11, 9, 9));
    const id = store.list({ view: "inbox", limit: 1 }).items[0]!.id;
    const until = new Date(Date.UTC(2026, 11, 10, 7)).toISOString();
    store.snooze([id], until);
    const r = store.perform([id], "trash");
    expect(store.list({ view: "snoozed" }).items).toEqual([]);
    store.restore(r.undo!.token);
    expect(store.list({ view: "snoozed" }).items.map((t) => t.id)).toEqual([id]);
  });
});
