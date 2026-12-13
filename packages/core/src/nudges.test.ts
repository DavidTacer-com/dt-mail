import { describe, expect, it } from "vitest";
import { isNudgeDays, nudgeAgeDays, nudgeSkipReason, type NudgeCandidate } from "./nudges.js";

const own = new Set(["me@example.test", "alias@example.test"]);
const a = (address: string) => ({ address });
const base: NudgeCandidate = { to: [a("ana@example.org")], cc: [], bcc: [], subject: "Ponudba", answeredFrom: null };

describe("nudgeSkipReason", () => {
  it("nudges a message to a person", () => {
    expect(nudgeSkipReason(base, own)).toBeNull();
    expect(nudgeSkipReason({ ...base, answeredFrom: [a("ana@example.org")] }, own)).toBeNull();
  });
  it("skips mail only to the user's own addresses (any case)", () => {
    expect(nudgeSkipReason({ ...base, to: [a("ME@example.test")], cc: [a("alias@example.test")] }, own)).toBe("self");
    expect(nudgeSkipReason({ ...base, to: [] }, own)).toBe("self");
  });
  it("skips mail only to no-reply or mailer addresses", () => {
    expect(nudgeSkipReason({ ...base, to: [a("no-reply@shop.example")] }, own)).toBe("no_reply");
    expect(nudgeSkipReason({ ...base, to: [a("noreply+x1@shop.example")], cc: [a("mailer-daemon@example.org")] }, own)).toBe("no_reply");
    // One person among them: still a question to someone.
    expect(nudgeSkipReason({ ...base, to: [a("noreply@shop.example"), a("ana@example.org")] }, own)).toBeNull();
  });
  it("skips a mailing to more than 10 recipients", () => {
    const many = Array.from({ length: 11 }, (_, i) => a(`p${i}@example.org`));
    expect(nudgeSkipReason({ ...base, to: many.slice(0, 5), bcc: many.slice(5) }, own)).toBe("bulk");
    expect(nudgeSkipReason({ ...base, to: many.slice(0, 10) }, own)).toBeNull();
    // Repeats and own addresses do not count.
    expect(nudgeSkipReason({ ...base, to: [...many.slice(0, 10), a("P0@example.org"), a("me@example.test")] }, own)).toBeNull();
  });
  it("skips automatic answers and answers to automatic mail", () => {
    expect(nudgeSkipReason({ ...base, subject: "Automatic reply: Ponudba" }, own)).toBe("automatic");
    expect(nudgeSkipReason({ ...base, subject: "Out of Office" }, own)).toBe("automatic");
    expect(nudgeSkipReason({ ...base, subject: "Samodejni odgovor: Re: x" }, own)).toBe("automatic");
    expect(nudgeSkipReason({ ...base, answeredFrom: [a("notifications@service.example")] }, own)).toBe("automatic");
    expect(nudgeSkipReason({ ...base, subject: "Autumn plans" }, own)).toBeNull();
  });
});

describe("helpers", () => {
  it("accepts only the offered day counts", () => {
    expect([0, 2, 3, 5, 7].every(isNudgeDays)).toBe(true);
    expect([1, 4, 6, 8, -1].some(isNudgeDays)).toBe(false);
  });
  it("counts whole days, at least one", () => {
    const now = new Date("2026-12-13T12:00:00Z");
    expect(nudgeAgeDays(new Date("2026-12-10T11:00:00Z"), now)).toBe(3);
    expect(nudgeAgeDays(new Date("2026-12-13T11:00:00Z"), now)).toBe(1);
  });
});
