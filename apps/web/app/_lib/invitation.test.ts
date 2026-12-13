import { describe, expect, it } from "vitest";
import { t as translate, tn as translatePlural, type MessageKey, type Params, type PluralKey } from "@dt-mail/i18n";
import { fixtureInvitation } from "./api/fixtures";
import type { AttachmentMeta, InvitationRecurrence } from "./api";
import { googleCalendarUrl, hasCalendarPart, recurrenceText, whenOf } from "./invitation";

// TASK-063: the card's formatting. Synthetic invitations only.

const t = (k: MessageKey, p?: Params) => translate("en", k, p);
const tn = (k: PluralKey, n: number, p?: Params) => translatePlural("en", k, n, p);
const tSl = (k: MessageKey, p?: Params) => translate("sl", k, p);
const tnSl = (k: PluralKey, n: number, p?: Params) => translatePlural("sl", k, n, p);
const att = (mime: string, filename: string | null): AttachmentMeta => ({ id: "a", filename, mime, size: 1, inline: false, contentId: null, downloadUrl: null, previewUrl: null, previewKind: null });

describe("hasCalendarPart", () => {
  it("takes calendar types, and generic types only with a .ics name", () => {
    expect(hasCalendarPart([att("text/calendar", null)])).toBe(true);
    expect(hasCalendarPart([att("Application/ICS", "x.ics")])).toBe(true);
    expect(hasCalendarPart([att("application/octet-stream", "invite.ICS")])).toBe(true);
    expect(hasCalendarPart([att("application/octet-stream", "invite.pdf")])).toBe(false);
    expect(hasCalendarPart([att("application/pdf", "cal.ics.pdf")])).toBe(false);
    expect(hasCalendarPart([])).toBe(false);
  });
});

describe("whenOf", () => {
  const inv = fixtureInvitation();
  it("shows the time in the reader's zone and notes the organizer's when it reads differently", () => {
    const here = whenOf(inv.start, inv.end, "en-GB", "Europe/Ljubljana", "all day");
    expect(here).toEqual({ text: "Wed, 16 Dec 2026 · 10:00–11:00", original: null, floatingZone: null });
    const ny = whenOf(inv.start, inv.end, "en-GB", "America/New_York", "all day");
    expect(ny.text).toBe("Wed, 16 Dec 2026 · 04:00–05:00");
    expect(ny.original).toEqual({ time: "Wed, 16 Dec 2026 · 10:00–11:00", zone: "Europe/Ljubljana" });
    // Another zone with the same clock: nothing to note.
    expect(whenOf(inv.start, inv.end, "en-GB", "Europe/Berlin", "all day").original).toBeNull();
  });
  it("crosses midnight in the reader's zone", () => {
    expect(whenOf(inv.start, inv.end, "en-GB", "Pacific/Kiritimati", "all day").text).toBe("Wed, 16 Dec 2026, 23:00 – Thu, 17 Dec 2026, 00:00");
  });
  it("all-day events: one day, or a range ending the day before the exclusive end; never shifted by the zone", () => {
    const one = fixtureInvitation({ start: { allDay: true, at: null, local: "2026-12-24T00:00:00", timeZone: null, iana: null }, end: { allDay: true, at: null, local: "2026-12-25T00:00:00", timeZone: null, iana: null } });
    expect(whenOf(one.start, one.end, "en-GB", "Pacific/Honolulu", "all day").text).toBe("Thu, 24 Dec 2026 · all day");
    const three = { ...one.end, local: "2026-12-27T00:00:00" };
    expect(whenOf(one.start, three, "en-GB", "UTC", "all day").text).toBe("Thu, 24 Dec 2026 – Sat, 26 Dec 2026 · all day");
  });
  it("a floating or unknown-zone time is shown as written, with the zone name it gave", () => {
    const s = { allDay: false, at: null, local: "2026-12-16T10:00:00", timeZone: "Mars/Olympus", iana: null };
    expect(whenOf(s, { ...s, local: "2026-12-16T10:30:00" }, "en-GB", "Asia/Tokyo", "all day")).toEqual({ text: "Wed, 16 Dec 2026 · 10:00–10:30", original: null, floatingZone: "Mars/Olympus" });
  });
});

describe("recurrenceText", () => {
  const simple: InvitationRecurrence = { kind: "simple", freq: "weekly", interval: 1, byDay: [], count: null, until: null };
  it.each([
    [simple, "Every week"],
    [{ ...simple, freq: "daily", interval: 3 }, "Every 3 days"],
    [{ ...simple, interval: 2, byDay: ["MO", "WE"] }, "Every 2 weeks on Monday and Wednesday"],
    [{ ...simple, freq: "monthly", count: 4 }, "Every month, 4 times"],
    [{ ...simple, freq: "yearly", count: 1 }, "Every year, once"],
    [{ ...simple, freq: "daily", until: "2027-01-31" }, "Every day, until 31 Jan 2027"],
    [{ kind: "complex", freq: null, interval: 1, byDay: [], count: null, until: null }, "Repeats"],
  ] as [InvitationRecurrence, string][])("%j → %s", (r, want) => {
    expect(recurrenceText(r, "en-GB", t, tn)).toBe(want);
  });
  it("Slovenian forms", () => {
    expect(recurrenceText({ ...simple, interval: 2 }, "sl", tSl, tnSl)).toBe("Vsaka 2 tedna");
    expect(recurrenceText({ ...simple, interval: 3, byDay: ["FR"] }, "sl", tSl, tnSl)).toBe("Vsake 3 tedne: petek");
    expect(recurrenceText({ ...simple, freq: "daily", count: 5 }, "sl", tSl, tnSl)).toBe("Vsak dan, 5-krat");
  });
});

describe("googleCalendarUrl", () => {
  it("timed events in UTC, title and place, a simple recurrence; no description", () => {
    const url = new URL(googleCalendarUrl(fixtureInvitation({ recurrence: { kind: "simple", freq: "weekly", interval: 2, byDay: ["MO"], count: 3, until: null } })));
    expect(url.origin + url.pathname).toBe("https://calendar.google.com/calendar/render");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      action: "TEMPLATE",
      text: "Pregled ponudbe za sejno sobo",
      dates: "20261216T090000Z/20261216T100000Z",
      location: "Sejna soba, 2. nadstropje",
      recur: "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;COUNT=3",
    });
  });
  it("all-day as dates, floating as wall times, no recurrence when complex", () => {
    const day = fixtureInvitation({ location: null, recurrence: { kind: "complex", freq: null, interval: 1, byDay: [], count: null, until: null }, start: { allDay: true, at: null, local: "2026-12-24T00:00:00", timeZone: null, iana: null }, end: { allDay: true, at: null, local: "2026-12-25T00:00:00", timeZone: null, iana: null } });
    expect(Object.fromEntries(new URL(googleCalendarUrl(day)).searchParams)).toEqual({ action: "TEMPLATE", text: "Pregled ponudbe za sejno sobo", dates: "20261224/20261225" });
    const floating = fixtureInvitation({ start: { allDay: false, at: null, local: "2026-12-16T10:00:00", timeZone: null, iana: null }, end: { allDay: false, at: null, local: "2026-12-16T11:00:00", timeZone: null, iana: null } });
    expect(new URL(googleCalendarUrl(floating)).searchParams.get("dates")).toBe("20261216T100000/20261216T110000");
  });
});
