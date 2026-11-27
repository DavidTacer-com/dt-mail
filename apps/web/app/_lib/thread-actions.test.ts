import { describe, expect, it } from "vitest";
import { actionsFor } from "./thread-actions";

describe("actionsFor", () => {
  it("offers what fits the view and the selection", () => {
    expect(actionsFor("inbox", true, false)).toEqual(["archive", "trash", "markRead", "star", "spam"]);
    expect(actionsFor("inbox", false, true)).toEqual(["archive", "trash", "markUnread", "unstar", "spam"]);
    expect(actionsFor("archive", false, false)[0]).toBe("moveToInbox");
    expect(actionsFor("trash", true, false)).toEqual(["untrash", "markRead"]);
    expect(actionsFor("junk", false, false)).toEqual(["notSpam", "trash"]);
  });
});
