import { describe, expect, it } from "vitest";
import type { ThreadAction } from "./api";
import { bannerState, headerCheck, needsConfirm, worksOnView } from "./select-all";

describe("select all (TASK-045)", () => {
  it("header checkbox: empty, mixed, full, the whole view", () => {
    const ids = ["a", "b", "c"];
    expect(headerCheck(ids, new Set(), false)).toEqual({ checked: false, indeterminate: false });
    expect(headerCheck(ids, new Set(["b"]), false)).toEqual({ checked: false, indeterminate: true });
    expect(headerCheck(ids, new Set(ids), false)).toEqual({ checked: true, indeterminate: false });
    // A selected id that is no longer loaded does not count.
    expect(headerCheck(ids, new Set(["x"]), false)).toEqual({ checked: false, indeterminate: false });
    expect(headerCheck([], new Set(), false)).toEqual({ checked: false, indeterminate: false });
    expect(headerCheck(ids, new Set(), true)).toEqual({ checked: true, indeterminate: false });
  });

  it("banner: offered only when every loaded row is selected and the view has more", () => {
    const base = { loaded: 50, selected: 50, hasMore: true, allInView: false, searching: false };
    expect(bannerState(base)).toBe("page");
    expect(bannerState({ ...base, selected: 49 })).toBe("none");
    expect(bannerState({ ...base, hasMore: false })).toBe("none");
    expect(bannerState({ ...base, loaded: 0, selected: 0 })).toBe("none");
    expect(bannerState({ ...base, allInView: true, selected: 0 })).toBe("view");
    expect(bannerState({ ...base, searching: true })).toBe("none");
  });

  it("only read and unread work on a whole view; the confirm starts above one page", () => {
    expect((["markRead", "markUnread", "archive", "trash", "star", "spam", "deleteForever"] as ThreadAction[]).filter(worksOnView)).toEqual(["markRead", "markUnread"]);
    expect([0, 50, 51, 3777].map(needsConfirm)).toEqual([false, false, true, true]);
  });
});
