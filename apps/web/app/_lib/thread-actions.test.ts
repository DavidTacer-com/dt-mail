import { describe, expect, it } from "vitest";
import { actionErrorKey, actionsFor, deleteAction, emptiedTrash, quickActions, quickMove, spamAction, unreadDelta, type ThreadPages } from "./thread-actions";
import { ApiError, MOVES, staysInView, views, type ThreadSummary } from "./api";

describe("actionsFor", () => {
  it("offers what fits the view and the selection", () => {
    expect(actionsFor("inbox", true, false)).toEqual(["archive", "trash", "markRead", "star", "spam"]);
    expect(actionsFor("inbox", false, true)).toEqual(["archive", "trash", "markUnread", "unstar", "spam"]);
    expect(actionsFor("archive", false, false)[0]).toBe("moveToInbox");
    expect(actionsFor("trash", true, false)).toEqual(["untrash", "deleteForever", "markRead"]);
    expect(actionsFor("junk", false, false)).toEqual(["notSpam", "trash"]);
  });
});

describe("spamAction (TASK-070)", () => {
  const views = ["inbox", "unread", "folder", "archive", "trash", "junk", "drafts"] as const;
  it("is Report spam wherever the bulk bar offers it, Not spam in Junk, nothing in Archive, Trash and Drafts", () => {
    for (const v of ["inbox", "unread", "folder"] as const) expect(spamAction(v), v).toBe("spam");
    expect(spamAction("junk")).toBe("notSpam");
    for (const v of ["archive", "trash", "drafts"] as const) expect(spamAction(v), v).toBeNull();
  });
  it("never disagrees with the bulk bar", () => {
    for (const v of views) {
      const a = spamAction(v);
      const offered = actionsFor(v, false, false);
      expect(a === "spam" ? offered.includes("spam") : a === "notSpam" ? offered.includes("notSpam") : !offered.includes("spam") && !offered.includes("notSpam"), v).toBe(true);
    }
  });
});

describe("Drafts (TASK-018h)", () => {
  it("Delete discards the drafts; no move of the conversation is offered anywhere in Drafts", () => {
    expect(quickActions("drafts", true)).toEqual(["discardDrafts", "markRead", "star"]);
    expect(quickActions("drafts", false, true)).toEqual(["discardDrafts", "markUnread", "unstar"]);
    expect(actionsFor("drafts", true, false)).toEqual(["discardDrafts", "markRead", "star"]);
    for (const a of [...quickActions("drafts", true), ...actionsFor("drafts", false, true)]) expect(MOVES[a], a).toBeUndefined();
    expect(deleteAction("drafts")).toBe("discardDrafts");
    expect(deleteAction("trash")).toBe("deleteForever");
    for (const view of views.filter((v) => v !== "drafts" && v !== "trash")) expect(deleteAction(view), view).toBe("trash");
  });
  it("discard is offered only in Drafts; the conversation leaves Drafts and stays everywhere else", () => {
    for (const view of views.filter((v) => v !== "drafts")) {
      expect(quickActions(view, true), view).not.toContain("discardDrafts");
      expect(actionsFor(view, true, false), view).not.toContain("discardDrafts");
      expect(staysInView(view, "discardDrafts"), view).toBe(true);
    }
    expect(staysInView("drafts", "discardDrafts")).toBe(false);
  });
  it("a draft being sent has its own error text", () => {
    expect(actionErrorKey(new ApiError(409, "conflict", [{ field: "threadIds", issue: "sending" }]))).toBe("toast.error.draftSending");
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

describe("quickActions (hover row, TASK-034, TASK-034c)", () => {
  it("move, Delete, read state, star — in this order; in Trash Delete forever instead of Delete, no star in Trash and Junk", () => {
    expect(quickActions("inbox", true)).toEqual(["archive", "trash", "markRead", "star"]);
    expect(quickActions("inbox", false, true)).toEqual(["archive", "trash", "markUnread", "unstar"]);
    expect(quickActions("unread", true)).toEqual(["archive", "trash", "markRead", "star"]);
    expect(quickActions("archive", false)).toEqual(["moveToInbox", "trash", "markUnread", "star"]);
    expect(quickActions("starred", false, true)).toEqual(["archive", "trash", "markUnread", "unstar"]);
    expect(quickActions("junk", true)).toEqual(["notSpam", "trash", "markRead"]);
    expect(quickActions("trash", false)).toEqual(["untrash", "deleteForever", "markUnread"]);
    expect(quickActions("trash", true)).toEqual(["untrash", "deleteForever", "markRead"]);
  });
  it("the hover star is offered exactly where the bulk bar offers one", () => {
    for (const view of views) expect(quickActions(view, false).includes("star"), view).toBe(actionsFor(view, false, false).includes("star"));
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
    const out = emptiedTrash(data, ["m1"]);
    expect(out.pages.map((p) => p.items.map((x) => x.id))).toEqual([["b"], ["d"]]);
    expect(out.pages.map((p) => p.nextCursor)).toEqual(["c1", "c2"]);
    expect(data.pages[0]!.items).toHaveLength(2); // not changed in place
  });
  it("a domain group (TASK-035-2): the rows of its mailboxes go, the others stay", () => {
    const out = emptiedTrash(data, ["m1", "m3"]);
    expect(out.pages.map((p) => p.items.map((x) => x.id))).toEqual([["b"], []]);
    expect(out.pages.map((p) => p.nextCursor)).toEqual(["c1", "c2"]);
  });
});

describe("actionErrorKey (ADR-044)", () => {
  const conflict = (issue: string) => new ApiError(409, "conflict", [{ field: "action", issue }]);
  it("names the folder the server refused to create, or that cannot exist", () => {
    expect(actionErrorKey(conflict("trash_folder_not_created"))).toBe("toast.error.trashNotCreated");
    expect(actionErrorKey(conflict("archive_folder_not_created"))).toBe("toast.error.archiveNotCreated");
    expect(actionErrorKey(conflict("junk_folder_not_created"))).toBe("toast.error.junkNotCreated");
    expect(actionErrorKey(conflict("no_trash_folder"))).toBe("toast.error.noTrash");
    expect(actionErrorKey(conflict("no_archive_folder"))).toBe("toast.error.noArchive");
    expect(actionErrorKey(conflict("no_junk_folder"))).toBe("toast.error.noJunk");
    expect(actionErrorKey(conflict("no_inbox_folder"))).toBe("toast.error.noInbox");
  });
  it("a thread gone meanwhile", () => {
    expect(actionErrorKey(new ApiError(404, "not_found"))).toBe("toast.error.gone");
  });
  it("the generic text only for what the api does not explain", () => {
    expect(actionErrorKey(new ApiError(500, "internal"))).toBe("toast.failed");
    expect(actionErrorKey(new ApiError(409, "conflict", [{ field: "action", issue: "something_new" }]))).toBe("toast.failed");
    expect(actionErrorKey(new ApiError(409, "conflict", [{ field: "folderId", issue: "no_trash_folder" }]))).toBe("toast.failed");
    expect(actionErrorKey(new ApiError(400, "validation_failed", [{ field: "action", issue: "not_supported" }]))).toBe("toast.failed");
    expect(actionErrorKey(new TypeError("Failed to fetch"))).toBe("toast.failed");
  });
});
