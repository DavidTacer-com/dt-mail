import { describe, expect, it } from "vitest";
import type { AutoReply } from "./api/types";
import { dayEnd, dayStart, draftOf, inputOf, localDay, problemOf, problemOfIssue } from "./auto-reply";

const never: AutoReply = { enabled: false, startsAt: null, endsAt: null, subject: "", body: "", mailboxes: [], active: false };
const ids = ["a", "b"];

describe("auto reply form", () => {
  it("a setting never saved ticks every mailbox", () => {
    const d = draftOf(never, ids);
    expect(Object.values(d.mailboxes).map((m) => m.on)).toEqual([true, true]);
    expect(d.firstDay).toBe("");
  });

  it("round-trips a stored setting: ticks, own text, local days", () => {
    const stored: AutoReply = {
      enabled: true,
      startsAt: dayStart("2027-01-02").toISOString(),
      endsAt: dayEnd("2027-01-06").toISOString(),
      subject: "Odsoten",
      body: "Na dopustu",
      mailboxes: [{ mailboxId: "b", subject: "Away", body: "On holiday" }],
      active: false,
    };
    const d = draftOf(stored, ids);
    expect(d.firstDay).toBe("2027-01-02");
    expect(d.lastDay).toBe("2027-01-06");
    expect(d.mailboxes.a!.on).toBe(false);
    expect(d.mailboxes.b).toEqual({ on: true, own: true, subject: "Away", body: "On holiday" });
    expect({ ...inputOf(d, ids), active: false }).toEqual(stored);
  });

  it("the shared text for a mailbox without its own; subjects on one line", () => {
    const d = { ...draftOf(never, ids), enabled: true, subject: " Odsoten\n do petka ", body: "x" };
    expect(inputOf(d, ids)).toMatchObject({ subject: "Odsoten do petka", mailboxes: [{ mailboxId: "a", subject: null, body: null }, { mailboxId: "b", subject: null, body: null }] });
  });

  it("names what stops a save", () => {
    const now = new Date(2027, 0, 3, 12);
    const d = { ...draftOf(never, ids), enabled: true, body: "x" };
    expect(problemOf(d, ids, now)).toBeNull();
    expect(problemOf({ ...d, mailboxes: { a: { ...d.mailboxes.a!, on: false }, b: { ...d.mailboxes.b!, on: false } } }, ids, now)).toBe("noMailbox");
    expect(problemOf({ ...d, body: " " }, ids, now)).toBe("noBody");
    expect(problemOf({ ...d, mailboxes: { ...d.mailboxes, a: { on: true, own: true, subject: "", body: "" } } }, ids, now)).toBe("noOwnBody");
    expect(problemOf({ ...d, firstDay: "2027-01-05", lastDay: "2027-01-04" }, ids, now)).toBe("lastBeforeFirst");
    expect(problemOf({ ...d, lastDay: "2027-01-02" }, ids, now)).toBe("over");
    // The last day still running is fine.
    expect(problemOf({ ...d, lastDay: localDay(now) }, ids, now)).toBeNull();
    expect(problemOfIssue("endsAt", "past")).toBe("over");
    expect(problemOfIssue("mailboxes", "unknown_mailbox")).toBeNull();
  });
});
