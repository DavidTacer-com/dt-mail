import { describe, expect, it } from "vitest";
import { actionsFor, quickMove, unreadDelta } from "./thread-actions";
import type { ThreadSummary } from "./api";

describe("actionsFor", () => {
  it("offers what fits the view and the selection", () => {
    expect(actionsFor("inbox", true, false)).toEqual(["archive", "trash", "markRead", "star", "spam"]);
    expect(actionsFor("inbox", false, true)).toEqual(["archive", "trash", "markUnread", "unstar", "spam"]);
    expect(actionsFor("archive", false, false)[0]).toBe("moveToInbox");
    expect(actionsFor("trash", true, false)).toEqual(["untrash", "markRead"]);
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
