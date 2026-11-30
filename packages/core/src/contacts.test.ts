import { describe, expect, it } from "vitest";
import { compareContacts, contactKey, isAutomatedAddress, rankContact, AUTOMATED_LOCAL_PARTS } from "./contacts.js";

// TASK-039: synthetic addresses only (example.test).
describe("isAutomatedAddress", () => {
  it.each([
    "noreply@example.test",
    "no-reply@example.test",
    "NoReply@Example.test",
    "no_reply@example.test",
    "do-not-reply@example.test",
    "donotreply@example.test",
    "mailer-daemon@example.test",
    "MAILER-DAEMON@example.test",
    "postmaster@example.test",
    "notifications@example.test",
    "notification+abc123@example.test",
    "notify@example.test",
    "no-reply+3f2a9@example.test",
    "newsletter@example.test",
    "news@example.test",
    "bounces-12@example.test",
    "alerts@example.test",
    "autoreply@example.test",
    "bounce-0123456789abcdef0123456789@lists.example.test",
  ])("%s is automated", (a) => expect(isAutomatedAddress(a)).toBe(true));

  it.each(["ana.novak@example.test", "newsroom@example.test", "ana.alert@example.test", "info@example.test", "reply@example.test", "notebook@example.test", "anoreply@example.test", "jan@noreply.example.test"])(
    "%s is a person or a normal role address",
    (a) => expect(isAutomatedAddress(a)).toBe(false),
  );

  it("the list is the one place: every entry is automated, with or without a tag", () => {
    for (const part of AUTOMATED_LOCAL_PARTS) {
      expect(isAutomatedAddress(`${part}@example.test`), part).toBe(true);
      expect(isAutomatedAddress(`${part}+tag@example.test`), part).toBe(true);
      // A longer plain word is a person or a role (`newsroom`); parts with a separator may start with a shorter entry.
      if (/^[a-z]+$/.test(part)) expect(isAutomatedAddress(`${part}x@example.test`), `${part}x`).toBe(false);
    }
  });
});

describe("contactKey", () => {
  it("folds case, accents and punctuation", () => {
    expect(contactKey("Žan")).toBe("zan");
    expect(contactKey("Đuro Šimić")).toBe("duro simic");
    expect(contactKey("Novak, Ana-Marija")).toBe("novak ana marija");
    expect(contactKey("  Ünal   Çelik ")).toBe("unal celik");
    expect(contactKey("Łukasz Ørsted")).toBe("lukasz orsted");
  });
  it("keeps other scripts", () => expect(contactKey("Иван Петров")).toBe("иван петров"));
  it("is empty for punctuation only", () => expect(contactKey(" .,- ")).toBe(""));
});

describe("ranking", () => {
  const now = new Date("2026-11-30T12:00:00Z");
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const stats = (o: Partial<{ s: number; r: number; ls: number | null; lr: number | null }>) => ({
    sentCount: o.s ?? 0,
    receivedCount: o.r ?? 0,
    lastSentAt: o.ls == null ? null : ago(o.ls),
    lastSeenAt: o.lr == null ? null : ago(o.lr),
  });

  it("sent beats received-only whatever the counts", () => {
    const sent = { address: "b@example.test", rank: rankContact(stats({ s: 1, ls: 400 }), now) };
    const received = { address: "a@example.test", rank: rankContact(stats({ r: 500, lr: 0 }), now) };
    expect([received, sent].sort(compareContacts).map((c) => c.address)).toEqual(["b@example.test", "a@example.test"]);
  });
  it("more sends rank higher at the same age; a recent one beats an old one with the same count", () => {
    expect(rankContact(stats({ s: 10, ls: 5 }), now).score).toBeGreaterThan(rankContact(stats({ s: 3, ls: 5 }), now).score);
    expect(rankContact(stats({ s: 3, ls: 5 }), now).score).toBeGreaterThan(rankContact(stats({ s: 3, ls: 200 }), now).score);
  });
  it("halves every 90 days", () => {
    const a = rankContact(stats({ s: 8, ls: 0 }), now).score;
    const b = rankContact(stats({ s: 8, ls: 90 }), now).score;
    expect(b / a).toBeCloseTo(0.5, 5);
  });
  it("a frequent old contact keeps a floor and beats a one-off long ago", () => {
    const frequent = rankContact(stats({ s: 100, ls: 2000 }), now).score;
    const once = rankContact(stats({ s: 1, ls: 2000 }), now).score;
    expect(frequent).toBeGreaterThan(once * 50);
  });
  it("ties go by address", () => {
    const r = rankContact(stats({ s: 2, ls: 3 }), now);
    const sorted = [
      { address: "z@example.test", rank: r },
      { address: "a@example.test", rank: r },
    ].sort(compareContacts);
    expect(sorted.map((c) => c.address)).toEqual(["a@example.test", "z@example.test"]);
  });
  it("received-only uses the last mail; without a date the floor", () => {
    expect(rankContact(stats({ r: 4, lr: 0 }), now)).toEqual({ tier: 1, score: 4 });
    expect(rankContact(stats({ r: 4 }), now).score).toBeCloseTo(0.08, 6);
  });
});
