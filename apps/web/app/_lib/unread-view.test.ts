import { beforeEach, describe, expect, it } from "vitest";
import type { ThreadSummary } from "./api";
import { useKept, withKept } from "./unread-view";

const th = (id: string, day: number, unread = 0) => ({ id, lastMessageAt: new Date(Date.UTC(2026, 10, day)).toISOString(), unreadCount: unread }) as ThreadSummary;
const ids = (list: ThreadSummary[]) => list.map((t) => t.id);

describe("withKept", () => {
  it("returns the server rows untouched when nothing is kept", () => {
    const items = [th("b", 3, 1), th("a", 2, 1)];
    expect(withKept(items, new Map(), true)).toBe(items);
  });
  it("puts a kept row back in its place by date, ties by id desc, without duplicates", () => {
    const kept = new Map([["k", th("k", 2)], ["b", th("b", 3)]]);
    expect(ids(withKept([th("b", 3, 1), th("a", 2, 1), th("z", 1, 1)], kept, true))).toEqual(["b", "k", "a", "z"]);
  });
  it("while more pages exist, keeps out rows older than the last loaded one (they belong to a later page)", () => {
    const kept = new Map([["old", th("old", 1)], ["new", th("new", 9)]]);
    expect(ids(withKept([th("b", 5, 1), th("a", 4, 1)], kept, false))).toEqual(["new", "b", "a"]);
    expect(ids(withKept([th("b", 5, 1), th("a", 4, 1)], kept, true))).toEqual(["new", "b", "a", "old"]);
  });
  it("shows kept rows when the server has none left (everything read)", () => {
    expect(ids(withKept([], new Map([["k", th("k", 2)]]), true))).toEqual(["k"]);
  });
});

describe("useKept", () => {
  beforeEach(() => useKept.getState().clear());
  it("keeps, updates only kept rows, drops and clears", () => {
    const s = () => useKept.getState();
    s().keep([th("a", 1)]);
    s().update([{ ...th("a", 1), flagged: true }, th("x", 1)]);
    expect([...s().rows.keys()]).toEqual(["a"]);
    expect(s().rows.get("a")?.flagged).toBe(true);
    const before = s().rows;
    s().drop(["nope"]);
    expect(s().rows).toBe(before); // no change, no new state
    s().drop(["a"]);
    expect(s().rows.size).toBe(0);
    s().keep([th("b", 1)]);
    s().clear();
    expect(s().rows.size).toBe(0);
  });
});
