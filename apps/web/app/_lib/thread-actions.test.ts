import { describe, expect, it } from "vitest";
import { actionsFor, emptiedTrash, quickActions, quickMove, unreadDelta, type ThreadPages } from "./thread-actions";
import { views, type ThreadSummary } from "./api";

describe("actionsFor", () => {
  it("offers what fits the view and the selection", () => {
    expect(actionsFor("inbox", true, false)).toEqual(["archive", "trash", "markRead", "star", "spam"]);
    expect(actionsFor("inbox", false, true)).toEqual(["archive", "trash", "markUnread", "unstar", "spam"]);
    expect(actionsFor("archive", false, false)[0]).toBe("moveToInbox");
    expect(actionsFor("trash", true, false)).toEqual(["untrash", "deleteForever", "markRead"]);
    expect(actionsFor("junk", false, false)).toEqual(["notSpam", "trash"]);
  });
});

describe("quickMove and unreadDelta", () => {
  const th = (unread: number) => ({ unreadCount: unread }) as ThreadSummary;
  it("never moves junk or trash into the inbox by mistake", () => {
    expect(quickMove("junk")).toBe("notSpam");
    expect(quickMove("trash")).toBe("untrash");
    expect(quickMove("inbox")).toBe("archive");
  });
  it("counts unread changes", () => {
    expect(unreadDelta("inbox", "archive", [th(1), th(0), th(2)])).toBe(-2);
    expect(unreadDelta("inbox", "markRead", [th(1), th(0)])).toBe(-1);
    expect(unreadDelta("inbox", "markUnread", [th(1), th(0)])).toBe(1);
    expect(unreadDelta("archive", "star", [th(1)])).toBe(0);
  });
});

describe("quickActions (hover row, TASK-034)", () => {
  it("move, Delete, read state — in this order; in Trash Delete forever instead of Delete", () => {
    expect(quickActions("inbox", true)).toEqual(["archive", "trash", "markRead"]);
    expect(quickActions("inbox", false)).toEqual(["archive", "trash", "markUnread"]);
    expect(quickActions("unread", true)).toEqual(["archive", "trash", "markRead"]);
    expect(quickActions("archive", false)).toEqual(["moveToInbox", "trash", "markUnread"]);
    expect(quickActions("junk", true)).toEqual(["notSpam", "trash", "markRead"]);
    expect(quickActions("starred", false)).toEqual(["archive", "trash", "markUnread"]);
    expect(quickActions("trash", false)).toEqual(["untrash", "deleteForever", "markUnread"]);
    expect(quickActions("trash", true)).toEqual(["untrash", "deleteForever", "markRead"]);
  });
  it("offers Delete forever in Trash only, on rows and for a selection (TASK-023-1)", () => {
    for (const view of views.filter((v) => v !== "trash"))
      for (const unread of [true, false]) {
        expect(quickActions(view, unread), view).not.toContain("deleteForever");
        expect(actionsFor(view, unread, false), view).not.toContain("deleteForever");
      }
    expect(unreadDelta("trash", "deleteForever", [{ unreadCount: 2 } as ThreadSummary, { unreadCount: 0 } as ThreadSummary])).toBe(-1);
  });
  it("Unread counts with the Inbox", () => {
    expect(unreadDelta("unread", "archive", [{ unreadCount: 2 } as ThreadSummary])).toBe(-1);
    expect(unreadDelta("unread", "markRead", [{ unreadCount: 2 } as ThreadSummary])).toBe(-1);
  });
});

describe("emptiedTrash (TASK-023-1)", () => {
  const th = (id: string, mailboxId: string) => ({ id, mailboxId }) as ThreadSummary;
  const data: ThreadPages = {
    pageParams: [null, "c1"],
    pages: [
      { items: [th("a", "m1"), th("b", "m2")], nextCursor: "c1" },
      { items: [th("c", "m1"), th("d", "m3")], nextCursor: "c2" },
    ],
  };
  it("All inboxes: every row goes and no older page is left to load", () => {
    const out = emptiedTrash(data, undefined);
    expect(out.pages).toEqual([{ items: [], nextCursor: null }, { items: [], nextCursor: null }]);
    expect(out.pageParams).toEqual(data.pageParams);
  });
  it("one mailbox: only its rows go; other mailboxes' rows and the cursors stay", () => {
    const out = emptiedTrash(data, "m1");
    expect(out.pages.map((p) => p.items.map((x) => x.id))).toEqual([["b"], ["d"]]);
    expect(out.pages.map((p) => p.nextCursor)).toEqual(["c1", "c2"]);
    expect(data.pages[0]!.items).toHaveLength(2); // not changed in place
  });
});
