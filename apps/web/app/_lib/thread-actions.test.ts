import { describe, expect, it } from "vitest";
import { actionErrorKey, actionsFor, quickActions, quickMove, unreadDelta } from "./thread-actions";
import { ApiError, type ThreadSummary } from "./api";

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

describe("quickActions (hover row, TASK-034)", () => {
  it("move, Delete, read state — in this order; no Delete in Trash (no delete forever yet)", () => {
    expect(quickActions("inbox", true)).toEqual(["archive", "trash", "markRead"]);
    expect(quickActions("inbox", false)).toEqual(["archive", "trash", "markUnread"]);
    expect(quickActions("unread", true)).toEqual(["archive", "trash", "markRead"]);
    expect(quickActions("archive", false)).toEqual(["moveToInbox", "trash", "markUnread"]);
    expect(quickActions("junk", true)).toEqual(["notSpam", "trash", "markRead"]);
    expect(quickActions("starred", false)).toEqual(["archive", "trash", "markUnread"]);
    expect(quickActions("trash", false)).toEqual(["untrash", "markUnread"]);
    expect(quickActions("trash", true)).not.toContain("trash");
  });
  it("Unread counts with the Inbox", () => {
    expect(unreadDelta("unread", "archive", [{ unreadCount: 2 } as ThreadSummary])).toBe(-1);
    expect(unreadDelta("unread", "markRead", [{ unreadCount: 2 } as ThreadSummary])).toBe(-1);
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
