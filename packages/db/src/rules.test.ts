import { describe, expect, it } from "vitest";
import { decide, isBlocked, ruleMatches, type EngineRule, type MessageFacts } from "./rules.js";

// TASK-060 (ADR-079): the pure decision. Synthetic addresses only.

const msg = (o: Partial<MessageFacts> = {}): MessageFacts => ({
  from: [{ name: "Bor Kos", address: "Bor@Shop.Example.test" }],
  to: [{ name: "Me", address: "me@example.test" }],
  cc: [],
  subject: "Vaš RAČUN št. 12",
  hasAttachments: false,
  ...o,
});
const none = { from: null, to: null, subject: null, hasAttachment: false };
const act = { markRead: false, star: false, moveTo: null, folderId: null };
const r = (o: Partial<EngineRule>): EngineRule => ({ id: "r", ...none, ...act, ...o });

describe("ruleMatches", () => {
  it("contains, case-insensitive, over the name and the address; to covers Cc", () => {
    expect(ruleMatches(r({ from: "@shop.example.TEST" }), msg())).toBe(true);
    expect(ruleMatches(r({ from: "bor kos" }), msg())).toBe(true);
    expect(ruleMatches(r({ from: "ana" }), msg())).toBe(false);
    expect(ruleMatches(r({ to: "team@" }), msg({ cc: [{ address: "team@example.test" }] }))).toBe(true);
    expect(ruleMatches(r({ subject: "račun" }), msg())).toBe(true);
    expect(ruleMatches(r({ subject: "račun" }), msg({ subject: null }))).toBe(false);
  });

  it("all-of; an attachment condition needs one; no condition or a blank one matches nothing", () => {
    expect(ruleMatches(r({ from: "bor", subject: "račun" }), msg())).toBe(true);
    expect(ruleMatches(r({ from: "bor", subject: "ponudba" }), msg())).toBe(false);
    expect(ruleMatches(r({ hasAttachment: true }), msg())).toBe(false);
    expect(ruleMatches(r({ hasAttachment: true }), msg({ hasAttachments: true }))).toBe(true);
    expect(ruleMatches(r({}), msg())).toBe(false);
    expect(ruleMatches(r({ from: "  " }), msg())).toBe(false);
  });
});

describe("isBlocked", () => {
  const blocks = [
    { kind: "address" as const, value: "spam@a.example.test" },
    { kind: "domain" as const, value: "b.example.test" },
  ];
  it("an exact address, a domain and its subdomains; never a lookalike domain", () => {
    expect(isBlocked(blocks, "spam@a.example.test")).toBe(true);
    expect(isBlocked(blocks, "other@a.example.test")).toBe(false);
    expect(isBlocked(blocks, "x@b.example.test")).toBe(true);
    expect(isBlocked(blocks, "x@mail.b.example.test")).toBe(true);
    expect(isBlocked(blocks, "x@notb.example.test")).toBe(false);
    expect(isBlocked(blocks, null)).toBe(false);
  });
});

describe("decide", () => {
  const self = new Set(["me@example.test"]);
  it("own mail never; blocked goes to Spam before any rule", () => {
    expect(decide([r({ from: "me", moveTo: "trash" })], [], msg({ from: [{ address: "ME@example.test" }] }), self)).toBeNull();
    expect(decide([], [{ kind: "address", value: "me@example.test" }], msg({ from: [{ address: "me@example.test" }] }), self)).toBeNull();
    expect(decide([r({ from: "bor", star: true })], [{ kind: "domain", value: "shop.example.test" }], msg(), self)).toEqual({ reason: "blocked", markRead: false, star: false, moveTo: "junk", folderId: null });
  });

  it("flags add up in order, the first usable move wins, a folder rule without its folder moves nothing", () => {
    const rules = [r({ from: "bor", moveTo: "folder", folderId: null, star: true }), r({ subject: "račun", markRead: true, moveTo: "archive" }), r({ from: "bor", moveTo: "trash" })];
    expect(decide(rules, [], msg(), self)).toEqual({ reason: "rule", markRead: true, star: true, moveTo: "archive", folderId: null });
    expect(decide([r({ from: "bor", moveTo: "folder", folderId: "f1" }), r({ from: "bor", moveTo: "trash" })], [], msg(), self)).toMatchObject({ moveTo: "folder", folderId: "f1" });
    expect(decide([r({ from: "nobody", star: true })], [], msg(), self)).toBeNull();
    // A matching rule that does nothing usable is no decision.
    expect(decide([r({ from: "bor", moveTo: "folder", folderId: null })], [], msg(), self)).toBeNull();
  });
});
