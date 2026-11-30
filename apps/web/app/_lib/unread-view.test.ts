import { beforeEach, describe, expect, it } from "vitest";
import type { ThreadSummary } from "./api";
import { asRead, reconcile, useKept, vanished, verdict, withKept } from "./unread-view";

const th = (id: string, day: number, unread = 0) => ({ id, lastMessageAt: new Date(Date.UTC(2026, 10, day)).toISOString(), unreadCount: unread, folderIds: ["inbox"] }) as ThreadSummary;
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

const detail = (folderIds: string[], seen: boolean[]) => ({ folderIds, messages: seen.map((x) => ({ seen: x, draft: false })) }) as never;

describe("pagination with kept rows", () => {
  const kept = new Map([["k1", th("k1", 8)], ["k2", th("k2", 3)]]);
  it("each page shows every row once, in order: kept rows inside the loaded range now, the others when their page loads", () => {
    const page1 = [th("a", 9, 1), th("b", 7, 1), th("c", 5, 1)];
    const page2 = [...page1, th("d", 4, 1), th("e", 2, 1)];
    expect(ids(withKept(page1, kept, false))).toEqual(["a", "k1", "b", "c"]); // k2 (day 3) is on a page not loaded
    expect(ids(withKept(page2, kept, false))).toEqual(["a", "k1", "b", "c", "d", "k2", "e"]);
    expect(ids(withKept(page2, kept, true))).toEqual(["a", "k1", "b", "c", "d", "k2", "e"]);
  });
  it("a kept row the server lists again (marked unread) is shown once, as the server has it", () => {
    const again = th("k1", 8, 1);
    const out = withKept([th("a", 9, 1), again], kept, true);
    expect(ids(out).filter((i) => i === "k1")).toHaveLength(1);
    expect(out.find((t) => t.id === "k1")).toBe(again);
  });
});

describe("vanished, verdict, asRead", () => {
  it("lists rows the server dropped within its range; a row below the last loaded row of an incomplete list is not gone", () => {
    const listed = new Map([["x", th("x", 8, 1)], ["old", th("old", 1, 1)], ["a", th("a", 9, 1)]]);
    const server = [th("a", 9, 1), th("b", 5, 1)];
    expect(ids(vanished(listed, server, false))).toEqual(["x"]);
    expect(ids(vanished(listed, server, true))).toEqual(["x", "old"]);
  });
  it("read stays; unread (beyond the pages), a lost folder or a missing thread go", () => {
    const row = th("a", 1);
    expect(verdict(row, detail(["inbox"], [true, true]))).toBe("read");
    expect(verdict(row, detail(["inbox", "sent"], [true]))).toBe("read"); // a reply in Sent keeps the row
    expect(verdict(row, detail(["archive"], [true]))).toBe("gone");
    expect(verdict(row, detail(["trash"], [true]))).toBe("gone");
    expect(verdict(row, null)).toBe("gone");
    expect(verdict(row, detail(["inbox"], [true, false]))).toBe("unread");
  });
  it("a draft that was never seen does not make a thread unread", () => {
    expect(verdict(th("a", 1), { folderIds: ["inbox"], messages: [{ seen: true, draft: false }, { seen: false, draft: true }] } as never)).toBe("read");
  });
  it("asRead returns a read copy and leaves a read row alone", () => {
    expect(asRead(th("a", 1, 2)).unreadCount).toBe(0);
    const r = th("a", 1);
    expect(asRead(r)).toBe(r);
  });
});

describe("reconcile", () => {
  beforeEach(() => useKept.getState().clear());
  const sticky = () => [...useKept.getState().rows.keys()];
  it("a listed row that becomes read elsewhere turns sticky and stays; one moved or deleted elsewhere goes", async () => {
    const check = async (id: string) => (id === "moved" ? detail(["archive"], [true]) : id === "deleted" ? null : detail(["inbox"], [true]));
    await reconcile([th("read", 9, 1), th("moved", 8, 1), th("deleted", 7, 1), th("still", 6, 1)], true, check);
    expect(sticky()).toEqual([]);
    await reconcile([th("still", 6, 1)], true, check);
    expect(sticky()).toEqual(["read"]);
    expect(useKept.getState().rows.get("read")?.unreadCount).toBe(0);
  });
  it("re-checks sticky rows, so one archived afterwards goes; one read again by the server list reappears as unread", async () => {
    let where = "inbox";
    const check = async () => detail([where], [true]);
    await reconcile([th("a", 9, 1), th("b", 8, 1)], true, check);
    await reconcile([th("b", 8, 1)], true, check);
    expect(sticky()).toEqual(["a"]);
    where = "archive";
    await reconcile([th("b", 8, 1)], true, check);
    expect(sticky()).toEqual([]);
    where = "inbox";
    await reconcile([th("a", 9, 1), th("b", 8, 1)], true, check);
    await reconcile([th("b", 8, 1)], true, check);
    expect(sticky()).toEqual(["a"]);
    await reconcile([th("a", 9, 1), th("b", 8, 1)], true, check); // marked unread: listed again, no longer kept
    expect(sticky()).toEqual([]);
  });
  it("a network failure keeps what is shown; rows beyond the loaded pages are not mistaken for read", async () => {
    await reconcile([th("a", 9, 1), th("z", 1, 1)], false, async () => detail(["inbox"], [true]));
    await reconcile([th("b", 8, 1)], false, async () => {
      throw new Error("offline");
    });
    expect(sticky()).toEqual(["a"]); // "z" is older than the last loaded row: its page is not loaded
  });
  it("settle drops the kept rows only", () => {
    useKept.getState().keep([th("a", 1)]);
    useKept.getState().settle();
    expect(sticky()).toEqual([]);
  });
});
