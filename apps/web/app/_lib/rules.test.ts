import { describe, expect, it } from "vitest";
import type { BlockedSender, Rule } from "./api/types";
import { blockCandidate, blockingEntry, draftOf, emptyDraft, inputOf, moved, withEnabled } from "./rules";

// TASK-060: the rule form and the block-sender offer. Synthetic addresses only.

const p = (address: string, isSelf = false) => ({ address, isSelf, name: null });

describe("inputOf", () => {
  it("trims text, empty text is no condition; needs a condition and an action", () => {
    expect(inputOf({ ...emptyDraft(), from: "  " })).toEqual({ problem: "conditions" });
    expect(inputOf({ ...emptyDraft(), subject: "račun" })).toEqual({ problem: "actions" });
    expect(inputOf({ ...emptyDraft(), from: " @shop.test ", markRead: true })).toEqual({
      input: { mailboxId: null, enabled: true, conditions: { from: "@shop.test", to: null, subject: null, hasAttachment: false }, actions: { markRead: true, star: false, moveTo: null, folderId: null } },
    });
  });

  it("a folder move needs a mailbox and a folder; other moves drop a stale folder", () => {
    expect(inputOf({ ...emptyDraft(), hasAttachment: true, move: "folder", folderId: "f" })).toEqual({ problem: "mailbox" });
    expect(inputOf({ ...emptyDraft(), hasAttachment: true, move: "folder", mailboxId: "m" })).toEqual({ problem: "folder" });
    const r = inputOf({ ...emptyDraft(), hasAttachment: true, move: "spam", folderId: "f" });
    expect("input" in r && r.input.actions).toEqual({ markRead: false, star: false, moveTo: "spam", folderId: null });
  });

  it("prefill from a message: the sender, its mailbox and archive", () => {
    expect(emptyDraft({ from: "bor@shop.test", mailboxId: "m1" })).toMatchObject({ from: "bor@shop.test", mailboxId: "m1", move: "archive" });
  });

  it("round trip through a stored rule", () => {
    const rule: Rule = { id: "r", mailboxId: "m", enabled: false, position: 0, folderMissing: false, createdAt: "", updatedAt: "", conditions: { from: null, to: "team@", subject: null, hasAttachment: true }, actions: { markRead: false, star: true, moveTo: "folder", folderId: "f" } };
    const r = inputOf(draftOf(rule));
    expect("input" in r && r.input).toEqual(withEnabled(rule, false));
    expect(withEnabled(rule, true).enabled).toBe(true);
  });
});

describe("moved", () => {
  it("swaps with the neighbour; unchanged at the ends or for an unknown id", () => {
    expect(moved(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(moved(["a", "b", "c"], "b", 1)).toEqual(["a", "c", "b"]);
    expect(moved(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
    expect(moved(["a", "b", "c"], "c", 1)).toEqual(["a", "b", "c"]);
    expect(moved(["a"], "x", 1)).toEqual(["a"]);
  });
});

describe("blockCandidate", () => {
  it("one sender other than the user, any case; none or several → null", () => {
    expect(blockCandidate([{ participants: [p("Bor@Shop.test"), p("me@x.test", true)] }, { participants: [p("bor@shop.test")] }])).toBe("bor@shop.test");
    expect(blockCandidate([{ participants: [p("a@x.test")] }, { participants: [p("b@x.test")] }])).toBeNull();
    expect(blockCandidate([{ participants: [p("me@x.test", true)] }])).toBeNull();
    expect(blockCandidate([])).toBeNull();
  });
});

describe("blockingEntry", () => {
  const list: BlockedSender[] = [
    { id: "1", kind: "address", value: "spam@a.test", createdAt: "" },
    { id: "2", kind: "domain", value: "b.test", createdAt: "" },
  ];
  it("the address, its domain or a parent domain; never a lookalike", () => {
    expect(blockingEntry(list, "SPAM@a.test")?.id).toBe("1");
    expect(blockingEntry(list, "x@a.test")).toBeNull();
    expect(blockingEntry(list, "x@mail.b.test")?.id).toBe("2");
    expect(blockingEntry(list, "x@notb.test")).toBeNull();
  });
});
