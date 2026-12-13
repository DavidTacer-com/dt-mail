import { describe, expect, it } from "vitest";
import { foldLine, ICS_LIMITS, IcsError, parseContentLine, parseIcs, serializeIcs, unescapeText } from "./ical.js";
import { parseDuration, readRecurrence } from "./ical-time.js";
import { buildReply, readInvitation } from "./invitation.js";

// Synthetic invitations only (TASK-063): every name, address and event here is made up; example.test is a reserved domain.

const crlf = (lines: string[]) => lines.join("\r\n") + "\r\n";

/** A Google-Calendar-like REQUEST: IANA TZID with its VTIMEZONE, folded lines, escaped text, RSVP on attendees. */
const GOOGLE = crlf([
  "BEGIN:VCALENDAR",
  "PRODID:-//Example//Synthetic Calendar 1.0//EN",
  "VERSION:2.0",
  "CALSCALE:GREGORIAN",
  "METHOD:REQUEST",
  "BEGIN:VTIMEZONE",
  "TZID:Europe/Ljubljana",
  "X-LIC-LOCATION:Europe/Ljubljana",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "TZNAME:CET",
  "DTSTART:19701025T030000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
  "END:STANDARD",
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "TZNAME:CEST",
  "DTSTART:19700329T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
  "END:DAYLIGHT",
  "END:VTIMEZONE",
  "BEGIN:VEVENT",
  "DTSTART;TZID=Europe/Ljubljana:20261215T100000",
  "DTEND;TZID=Europe/Ljubljana:20261215T113000",
  "DTSTAMP:20261201T080000Z",
  "ORGANIZER;CN=Ana Organizer:mailto:ana@example.test",
  "UID:synthetic-1234@example.test",
  "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=",
  " TRUE;CN=Bor Guest;X-NUM-GUESTS=0:mailto:bor@example.test",
  "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=TRUE",
  " ;CN=Ana Organizer:mailto:ana@example.test",
  "ATTENDEE;CUTYPE=ROOM;PARTSTAT=ACCEPTED;CN=Room 1:mailto:room1@example.test",
  "SUMMARY:Planning\\, Q1 \\; budget – kava ☕ in naš",
  "  dogovor",
  "LOCATION:Room 1\\nFloor 2",
  "SEQUENCE:2",
  "STATUS:CONFIRMED",
  "END:VEVENT",
  "END:VCALENDAR",
]);

/** An Outlook-like REQUEST: a Windows zone name only its VTIMEZONE explains, LF line ends, a weekly series. */
const OUTLOOK = [
  "BEGIN:VCALENDAR",
  "METHOD:REQUEST",
  "PRODID:Synthetic Exchange 1.0",
  "VERSION:2.0",
  "BEGIN:VTIMEZONE",
  "TZID:Central European Standard Time",
  "BEGIN:STANDARD",
  "DTSTART:16010101T030000",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10",
  "END:STANDARD",
  "BEGIN:DAYLIGHT",
  "DTSTART:16010101T020000",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3",
  "END:DAYLIGHT",
  "END:VTIMEZONE",
  "BEGIN:VEVENT",
  'ORGANIZER;CN="Novak, Cene":MAILTO:Cene.Novak@Example.TEST',
  'ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN="Bor Guest":MAILTO:bor@example.test',
  "ATTENDEE;ROLE=OPT-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Other:mailto:other%2Bx@example.test",
  "ATTENDEE;CN=Phone only:tel:+38610000000",
  "RRULE:FREQ=WEEKLY;UNTIL=20270630T080000Z;INTERVAL=2;BYDAY=WE,MO;WKST=MO",
  "UID:040000008200E00074C5B7101A82E00800000000SYNTHETIC",
  "SUMMARY;LANGUAGE=en-US:Weekly sync",
  "DTSTART;TZID=Central European Standard Time:20260706T100000",
  "DTEND;TZID=Central European Standard Time:20260706T103000",
  "SEQUENCE:0",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\n");

const wrap = (event: string[], extra: string[] = ["METHOD:REQUEST"]) =>
  crlf(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//t//t//EN", ...extra, "BEGIN:VEVENT", "UID:u1@example.test", ...event, "END:VEVENT", "END:VCALENDAR"]);

describe("content lines", () => {
  it("reads quoted parameters holding ; : and , and RFC 6868 carets", () => {
    const p = parseContentLine('ATTENDEE;CN="Doe; John: Jr, ^\'Q^\'";DELEGATED-FROM="mailto:a@x.test","mailto:b@x.test":mailto:c@x.test');
    expect(p.name).toBe("ATTENDEE");
    expect(p.params.CN).toEqual(['Doe; John: Jr, "Q"']);
    expect(p.params["DELEGATED-FROM"]).toEqual(["mailto:a@x.test", "mailto:b@x.test"]);
    expect(p.value).toBe("mailto:c@x.test");
  });
  it("keeps the value raw and unescapes TEXT on demand", () => {
    expect(parseContentLine("DESCRIPTION:a\\,b\\;c\\nd\\\\e:f").value).toBe("a\\,b\\;c\\nd\\\\e:f");
    expect(unescapeText("a\\,b\\;c\\nd\\Ne\\\\f\\x")).toBe("a,b;c\nd\ne\\f\\x");
  });
  it.each([
    ["no colon", "SUMMARY"],
    ["empty name", ":value"],
    ["bad name", "SUM MARY:x"],
    ["unterminated quote", 'ATTENDEE;CN="open:mailto:a@x.test'],
    ["quote inside a bare value", 'ATTENDEE;CN=a"b:mailto:a@x.test'],
    ["parameter without =", "DTSTART;TZID:20260101T000000"],
    ["repeated parameter", "ATTENDEE;CN=a;CN=b:mailto:a@x.test"],
    ["control character", "SUMMARY:a\u0000b"],
  ])("refuses %s", (_what, line) => {
    expect(() => parseContentLine(line)).toThrow(IcsError);
  });
  it("refuses too many parameters", () => {
    const line = `X-A;${Array.from({ length: ICS_LIMITS.params + 1 }, (_, i) => `P${i}=1`).join(";")}:v`;
    expect(() => parseContentLine(line)).toThrow(IcsError);
  });
});

describe("parseIcs structure and limits", () => {
  it("unfolds lines (also inside a multi-byte word) and accepts a BOM, LF and lower-case names", () => {
    const c = parseIcs(`\uFEFFbegin:vcalendar\nversion:2.0\nbegin:vevent\nsummary:ka\n\tva \u010d\n  in na\u0161\nend:vevent\nend:vcalendar\n`);
    expect(c.name).toBe("VCALENDAR");
    // One leading space or tab of a continuation line is removed, nothing else.
    expect(c.components[0]!.properties.find((p) => p.name === "SUMMARY")!.value).toBe("kava \u010d in na\u0161");
  });
  it.each([
    ["empty", ""],
    ["not a calendar", "BEGIN:VEVENT\r\nEND:VEVENT\r\n"],
    ["unbalanced", "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR\r\n"],
    ["unclosed", "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n"],
    ["property before BEGIN", "SUMMARY:x\r\nBEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"],
    ["content after END", "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\nBEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"],
    ["fold at the start", " x\r\nBEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"],
    ["component name with parameters", "BEGIN;X=1:VCALENDAR\r\nEND:VCALENDAR\r\n"],
    ["too deep", `BEGIN:VCALENDAR\r\n${"BEGIN:X\r\n".repeat(ICS_LIMITS.depth)}${"END:X\r\n".repeat(ICS_LIMITS.depth)}END:VCALENDAR\r\n`],
    ["too many components", `BEGIN:VCALENDAR\r\n${"BEGIN:VEVENT\r\nEND:VEVENT\r\n".repeat(ICS_LIMITS.components)}END:VCALENDAR\r\n`],
    ["too many lines", `BEGIN:VCALENDAR\r\n${"X-A:1\r\n".repeat(ICS_LIMITS.lines)}END:VCALENDAR\r\n`],
    ["a line too long once unfolded", `BEGIN:VCALENDAR\r\nX-A:${"a\r\n ".repeat(ICS_LIMITS.lineChars)}\r\nEND:VCALENDAR\r\n`],
    ["too large", `BEGIN:VCALENDAR\r\n${"x".repeat(ICS_LIMITS.chars)}`],
  ])("refuses %s", (_what, text) => {
    expect(() => parseIcs(text)).toThrow(IcsError);
  });
  it("names only a kind in its error, never input text", () => {
    try {
      parseIcs("BEGIN:VCALENDAR\r\nSECRET VALUE\r\nEND:VCALENDAR\r\n");
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain("SECRET");
    }
  });
});

describe("readInvitation", () => {
  it("reads a Google-like REQUEST", () => {
    const inv = readInvitation(GOOGLE);
    expect(inv.method).toBe("REQUEST");
    expect(inv.uid).toBe("synthetic-1234@example.test");
    expect(inv.sequence).toBe(2);
    expect(inv.summary).toBe("Planning, Q1 ; budget – kava ☕ in naš dogovor");
    expect(inv.location).toBe("Room 1 Floor 2");
    // 10:00 CET (+01:00) in December.
    expect(new Date(inv.start.utcMs!).toISOString()).toBe("2026-12-15T09:00:00.000Z");
    expect(new Date(inv.end.utcMs!).toISOString()).toBe("2026-12-15T10:30:00.000Z");
    expect(inv.start.tzid).toBe("Europe/Ljubljana");
    expect(inv.start.iana).toBe("Europe/Ljubljana");
    expect(inv.organizer).toEqual({ name: "Ana Organizer", address: "ana@example.test" });
    expect(inv.attendeeCount).toBe(2); // the room is not a guest
    expect(inv.attendees.find((a) => a.address === "bor@example.test")).toMatchObject({ name: "Bor Guest", partstat: "NEEDS-ACTION", rsvp: true });
    expect(inv.status).toBe("CONFIRMED");
    expect(inv.recurrence).toBeNull();
  });

  it("resolves a Windows zone through its VTIMEZONE rules, summer and winter", () => {
    const inv = readInvitation(OUTLOOK);
    expect(inv.start.tzid).toBe("Central European Standard Time");
    expect(inv.start.iana).toBeNull();
    // July: CEST, +02:00.
    expect(new Date(inv.start.utcMs!).toISOString()).toBe("2026-07-06T08:00:00.000Z");
    const winter = readInvitation(OUTLOOK.replace("20260706T100000", "20260112T100000").replace("20260706T103000", "20260112T103000"));
    expect(new Date(winter.start.utcMs!).toISOString()).toBe("2026-01-12T09:00:00.000Z");
    // The day of the change: 29 March 2026 02:00 → 03:00; 10:00 is already summer time.
    const change = readInvitation(OUTLOOK.replace("20260706T100000", "20260329T100000").replace("20260706T103000", "20260329T103000"));
    expect(new Date(change.start.utcMs!).toISOString()).toBe("2026-03-29T08:00:00.000Z");
    expect(inv.organizer).toEqual({ name: "Novak, Cene", address: "Cene.Novak@example.test" });
    // tel: attendee counted but not kept; a percent-encoded address decoded.
    expect(inv.attendeeCount).toBe(3);
    expect(inv.attendees.map((a) => a.address)).toEqual(["bor@example.test", "other+x@example.test"]);
    expect(inv.recurrence).toEqual({ kind: "simple", freq: "weekly", interval: 2, byDay: ["MO", "WE"], count: null, until: "2027-06-30" });
  });

  it("reads an all-day event without DTEND as one day", () => {
    const inv = readInvitation(wrap(["DTSTART;VALUE=DATE:20261224", "SUMMARY:Holiday"]));
    expect(inv.start).toMatchObject({ allDay: true, utcMs: null, local: { y: 2026, mo: 12, d: 24 } });
    expect(inv.end.local).toMatchObject({ y: 2026, mo: 12, d: 25 });
  });

  it("reads UTC times with a DURATION, and a floating time", () => {
    const utc = readInvitation(wrap(["DTSTART:20261231T230000Z", "DURATION:PT1H30M"]));
    expect(new Date(utc.end.utcMs!).toISOString()).toBe("2027-01-01T00:30:00.000Z");
    const floating = readInvitation(wrap(["DTSTART:20261231T090000"]));
    expect(floating.start).toMatchObject({ utcMs: null, tzid: null, local: { h: 9 } });
  });

  it("keeps an unknown zone floating with its name instead of guessing", () => {
    const inv = readInvitation(wrap(["DTSTART;TZID=Mars/Olympus:20261201T100000"]));
    expect(inv.start).toMatchObject({ utcMs: null, tzid: "Mars/Olympus", iana: null });
  });

  it("moves a time in a DST gap forward, and takes the first of a repeated time", () => {
    const gap = readInvitation(wrap(["DTSTART;TZID=Europe/Ljubljana:20260329T023000"]));
    expect(new Date(gap.start.utcMs!).toISOString()).toBe("2026-03-29T01:30:00.000Z");
    const twice = readInvitation(wrap(["DTSTART;TZID=Europe/Ljubljana:20261025T023000"]));
    expect(new Date(twice.start.utcMs!).toISOString()).toBe("2026-10-25T00:30:00.000Z");
  });

  it("ignores an end before the start, and an end of another kind", () => {
    const back = readInvitation(wrap(["DTSTART:20261201T100000Z", "DTEND:20261201T090000Z"]));
    expect(back.end.utcMs).toBe(back.start.utcMs);
    const mixed = readInvitation(wrap(["DTSTART;VALUE=DATE:20261201", "DTEND:20261201T090000Z"]));
    expect(mixed.end.local.d).toBe(2);
  });

  it("reads CANCEL as cancelled and a REPLY's answering attendee", () => {
    const cancel = readInvitation(wrap(["DTSTART:20261201T100000Z", "STATUS:CONFIRMED"], ["METHOD:CANCEL"]));
    expect(cancel).toMatchObject({ method: "CANCEL", status: "CANCELLED" });
    const reply = readInvitation(wrap(["DTSTART:20261201T100000Z", "ATTENDEE;PARTSTAT=TENTATIVE;CN=Bor:mailto:bor@example.test"], ["METHOD:REPLY"]));
    expect(reply.method).toBe("REPLY");
    expect(reply.attendees).toEqual([{ name: "Bor", address: "bor@example.test", partstat: "TENTATIVE", rsvp: false, kind: "individual" }]);
    expect(readInvitation(wrap(["DTSTART:20261201T100000Z"], ["METHOD:COUNTER"])).method).toBe("OTHER");
    expect(readInvitation(wrap(["DTSTART:20261201T100000Z"], [])).method).toBe("OTHER");
  });

  it("picks the series over an overridden occurrence, and reads RECURRENCE-ID of a single occurrence", () => {
    const text = crlf([
      "BEGIN:VCALENDAR",
      "METHOD:REQUEST",
      "BEGIN:VEVENT",
      "UID:s@example.test",
      "RECURRENCE-ID:20261208T090000Z",
      "DTSTART:20261208T100000Z",
      "SUMMARY:moved",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:s@example.test",
      "DTSTART:20261201T090000Z",
      "RRULE:FREQ=WEEKLY",
      "SUMMARY:series",
      "END:VEVENT",
      "END:VCALENDAR",
    ]);
    expect(readInvitation(text).summary).toBe("series");
    const one = readInvitation(wrap(["RECURRENCE-ID;TZID=Europe/Ljubljana:20261208T100000", "DTSTART:20261208T100000Z"]));
    expect(new Date(one.recurrenceId!.utcMs!).toISOString()).toBe("2026-12-08T09:00:00.000Z");
  });

  it.each([
    ["no event", crlf(["BEGIN:VCALENDAR", "METHOD:REQUEST", "END:VCALENDAR"])],
    ["no UID", crlf(["BEGIN:VCALENDAR", "BEGIN:VEVENT", "DTSTART:20261201T100000Z", "END:VEVENT", "END:VCALENDAR"])],
    ["no DTSTART", wrap(["SUMMARY:x"])],
    ["an impossible date", wrap(["DTSTART:20260230T100000Z"])],
    ["a year out of range", wrap(["DTSTART:99991231T100000Z"])],
    ["a DATE value that is a date-time", wrap(["DTSTART;VALUE=DATE:20261201T100000Z"])],
    ["a malformed RECURRENCE-ID", wrap(["DTSTART:20261201T100000Z", "RECURRENCE-ID:soon"])],
  ])("refuses %s", (_what, text) => {
    expect(() => readInvitation(text)).toThrow(IcsError);
  });

  it("caps and cleans text, drops unusable addresses", () => {
    const inv = readInvitation(
      wrap([
        "DTSTART:20261201T100000Z",
        `SUMMARY:${"x".repeat(2000)}`,
        "ORGANIZER;CN=Evil\u2028Name:mailto:not an address",
        "ATTENDEE:mailto:a@b@example.test",
        "ATTENDEE:http://example.test/me",
      ]),
    );
    expect(inv.summary).toHaveLength(500);
    expect(inv.organizer).toBeNull();
    expect(inv.attendees).toEqual([]);
    expect(inv.attendeeCount).toBe(2);
  });
});

describe("recurrence and durations", () => {
  const rec = (rule: string, more: string[] = []) => readRecurrence({ name: "VEVENT", properties: [{ name: "RRULE", params: {}, value: rule }, ...more.map((v) => ({ name: "RDATE", params: {}, value: v }))], components: [] });
  it.each([
    ["FREQ=DAILY", { freq: "daily", interval: 1, byDay: [], count: null, until: null }],
    ["FREQ=DAILY;COUNT=5", { freq: "daily", count: 5 }],
    ["FREQ=MONTHLY;INTERVAL=3", { freq: "monthly", interval: 3 }],
    ["FREQ=YEARLY;UNTIL=20301231", { freq: "yearly", until: "2030-12-31" }],
    ["freq=weekly;byday=fr", { freq: "weekly", byDay: ["FR"] }],
  ])("%s is simple", (rule, want) => {
    expect(rec(rule)).toMatchObject({ kind: "simple", ...want });
  });
  it.each(["FREQ=MONTHLY;BYDAY=2TU", "FREQ=MONTHLY;BYMONTHDAY=15", "FREQ=HOURLY", "FREQ=WEEKLY;BYDAY=1MO", "FREQ=DAILY;BYDAY=MO", "FREQ=DAILY;COUNT=2;UNTIL=20300101", "FREQ=DAILY;INTERVAL=0", "FREQ=DAILY;FREQ=WEEKLY", "garbage"])("%s is complex", (rule) => {
    expect(rec(rule)).toEqual({ kind: "complex" });
  });
  it("an extra RDATE makes it complex", () => {
    expect(rec("FREQ=DAILY", ["20261201T100000Z"])).toEqual({ kind: "complex" });
  });
  it.each([
    ["PT1H30M", 5_400_000],
    ["P1D", 86_400_000],
    ["P2W", 14 * 86_400_000],
    ["PT0S", 0],
    ["-PT1H", null],
    ["P", null],
    ["PT", null],
    ["P1Y", null],
    ["P9999W", null],
  ])("duration %s", (v, want) => {
    expect(parseDuration(v)).toBe(want);
  });
});

describe("writing", () => {
  it("folds at 75 octets without splitting a character", () => {
    const line = `SUMMARY:${"ž".repeat(60)}`;
    const folded = foldLine(line);
    for (const part of folded.split("\r\n")) expect(Buffer.byteLength(part)).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, "")).toBe(line);
  });

  it("builds a REPLY that reads back with the same UID, SEQUENCE and RECURRENCE-ID and only this attendee", () => {
    const inv = readInvitation(GOOGLE.replace("SEQUENCE:2", "SEQUENCE:2\r\nRECURRENCE-ID;TZID=Europe/Ljubljana:20261215T100000"));
    const text = buildReply(inv, { name: "Bor; Guest", address: "bor@example.test" }, "ACCEPTED", new Date("2026-12-13T10:00:00Z"));
    expect(text.endsWith("\r\n")).toBe(true);
    expect(text).not.toMatch(/[^\r]\n/);
    expect(text).toContain("METHOD:REPLY");
    expect(text).toContain("DTSTAMP:20261213T100000Z");
    expect(text).toContain("RECURRENCE-ID:20261215T090000Z");
    expect(text).toContain('ATTENDEE;PARTSTAT=ACCEPTED;CN="Bor; Guest":mailto:bor@example.test');
    const back = readInvitation(text);
    expect(back).toMatchObject({ method: "REPLY", uid: inv.uid, sequence: 2, summary: inv.summary });
    expect(back.recurrenceId!.utcMs).toBe(inv.recurrenceId!.utcMs);
    expect(back.start.utcMs).toBe(inv.start.utcMs);
    expect(back.attendees).toEqual([{ name: "Bor; Guest", address: "bor@example.test", partstat: "ACCEPTED", rsvp: false, kind: "individual" }]);
    expect(back.organizer).toEqual(inv.organizer);
  });

  it("escapes text so nothing in it can add a property", () => {
    const inv = readInvitation(wrap(["DTSTART;VALUE=DATE:20261224", "ORGANIZER:mailto:o@example.test", "SUMMARY:a\\nEND:VEVENT\\nATTENDEE:mailto:x@example.test"]));
    const text = buildReply(inv, { name: 'Q"uote', address: "b@example.test" }, "DECLINED", new Date(0));
    expect(text.split("\r\n").filter((l) => l.startsWith("ATTENDEE"))).toEqual(["ATTENDEE;PARTSTAT=DECLINED;CN=Quote:mailto:b@example.test"]);
    expect(text).toContain("DTSTART;VALUE=DATE:20261224");
    expect(readInvitation(text).summary).toBe(inv.summary);
  });

  it("refuses a reply without an organizer, and names that are not iCalendar names", () => {
    const inv = readInvitation(wrap(["DTSTART:20261201T100000Z"]));
    expect(() => buildReply(inv, { name: null, address: "b@example.test" }, "ACCEPTED", new Date())).toThrow(IcsError);
    expect(() => serializeIcs("V CAL", [])).toThrow(IcsError);
  });
});
