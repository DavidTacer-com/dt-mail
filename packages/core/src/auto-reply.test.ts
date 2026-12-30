import { describe, expect, it } from "vitest";
import { autoReplySkipReason, autoReplySubject, autoReplySuppressedByHeaders, autoReplyWindowOpen } from "./auto-reply.js";

const h = (entries: Record<string, string[]>) => new Map(Object.entries(entries));
const own = new Set(["me@example.test"]);

describe("autoReplySuppressedByHeaders", () => {
  it("answers ordinary mail", () => {
    expect(autoReplySuppressedByHeaders(h({}))).toBe(false);
    expect(autoReplySuppressedByHeaders(h({ "auto-submitted": ["no"] }))).toBe(false);
    expect(autoReplySuppressedByHeaders(h({ precedence: ["first-class"] }))).toBe(false);
    expect(autoReplySuppressedByHeaders(h({ "list-id": [""] }))).toBe(false);
  });
  it("never answers automatic, bulk or list mail", () => {
    expect(autoReplySuppressedByHeaders(h({ "auto-submitted": ["auto-replied"] }))).toBe(true);
    expect(autoReplySuppressedByHeaders(h({ "auto-submitted": ["Auto-Generated"] }))).toBe(true);
    expect(autoReplySuppressedByHeaders(h({ precedence: ["Bulk"] }))).toBe(true);
    expect(autoReplySuppressedByHeaders(h({ precedence: ["list"] }))).toBe(true);
    expect(autoReplySuppressedByHeaders(h({ precedence: ["junk"] }))).toBe(true);
    expect(autoReplySuppressedByHeaders(h({ "list-id": ["<news.example.org>"] }))).toBe(true);
    expect(autoReplySuppressedByHeaders(h({ "x-auto-response-suppress": ["DR, OOF"] }))).toBe(true);
    expect(autoReplySuppressedByHeaders(h({ "x-auto-response-suppress": ["All"] }))).toBe(true);
    expect(autoReplySuppressedByHeaders(h({ "x-autoreply": ["yes"] }))).toBe(true);
    expect(autoReplySuppressedByHeaders(h({ "feedback-id": ["1:2:3:shop"] }))).toBe(true);
  });
  it("keeps answering when Exchange suppresses only delivery reports", () => {
    expect(autoReplySuppressedByHeaders(h({ "x-auto-response-suppress": ["DR, RN, NRN"] }))).toBe(false);
  });
});

describe("autoReplySkipReason", () => {
  it("answers a person", () => {
    expect(autoReplySkipReason("Ana@Example.org", "Sestanek", own)).toBeNull();
  });
  it("skips own, automated and missing senders and other automatic answers", () => {
    expect(autoReplySkipReason(null, "x", own)).toBe("no_sender");
    expect(autoReplySkipReason("garbage", "x", own)).toBe("no_sender");
    expect(autoReplySkipReason("ME@example.test", "x", own)).toBe("self");
    expect(autoReplySkipReason("no-reply@shop.example", "x", own)).toBe("automated_sender");
    expect(autoReplySkipReason("mailer-daemon@example.org", "x", own)).toBe("automated_sender");
    expect(autoReplySkipReason("ana@example.org", "Samodejni odgovor: Sestanek", own)).toBe("automatic_subject");
    expect(autoReplySkipReason("ana@example.org", "Out of Office: meeting", own)).toBe("automatic_subject");
    expect(autoReplySkipReason("ana@example.org", "Automatic reply: x", own)).toBe("automatic_subject");
  });
});

describe("autoReplySubject", () => {
  it("uses the user's subject, single line", () => {
    expect(autoReplySubject("Odsoten do 6. 1.", "Ponudba")).toBe("Odsoten do 6. 1.");
    expect(autoReplySubject(" Odsoten\r\ndo petka ", "Ponudba")).toBe("Odsoten do petka");
  });
  it("falls back to Re: of the original", () => {
    expect(autoReplySubject("", "Ponudba")).toBe("Re: Ponudba");
    expect(autoReplySubject(null, "RE: Ponudba")).toBe("RE: Ponudba");
    expect(autoReplySubject("  ", null)).toBe("Re:");
  });
});

describe("autoReplyWindowOpen", () => {
  const now = new Date("2027-01-02T10:00:00Z");
  it("is open without ends, and only between them", () => {
    expect(autoReplyWindowOpen(null, null, now)).toBe(true);
    expect(autoReplyWindowOpen(new Date("2027-01-01T00:00:00Z"), new Date("2027-01-03T00:00:00Z"), now)).toBe(true);
    expect(autoReplyWindowOpen(new Date("2027-01-03T00:00:00Z"), null, now)).toBe(false);
    expect(autoReplyWindowOpen(null, new Date("2027-01-02T10:00:00Z"), now)).toBe(false);
  });
});
