import { describe, expect, it } from "vitest";
import type { Nudge, ThreadSummary } from "./api";
import { nudgeDays, nudgesAfter, withNudges } from "./nudges";

const th = (id: string, over: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id,
  mailboxId: "m1",
  subject: `S ${id}`,
  snippet: null,
  lastMessageAt: "2026-12-10T10:00:00.000Z",
  messageCount: 1,
  unreadCount: 0,
  draftCount: 0,
  flagged: false,
  hasAttachments: false,
  participants: [],
  folderIds: [],
  snoozedUntil: null,
  wokeAt: null,
  ...over,
});
const nudge = (thread: ThreadSummary): Nudge => ({ id: `n-${thread.id}`, messageId: `m-${thread.id}`, sentAt: "2026-12-10T10:00:00.000Z", dueAt: "2026-12-13T10:00:00.000Z", thread });

describe("withNudges", () => {
  it("collapsed: the reminded conversations are not in the rows, new mail stays first", () => {
    const items = [th("new"), th("a"), th("b"), th("c")];
    const out = withNudges(items, [nudge(th("x")), nudge(th("b")), nudge(th("c"))], false);
    expect(out.map((r) => r.id)).toEqual(["new", "a"]);
  });
  it("expanded: the reminders come first, each once, as the list's own row when it has one", () => {
    const listed = th("b", { flagged: true });
    const items = [th("a"), listed, th("c")];
    const out = withNudges(items, [nudge(th("x")), nudge(th("b"))], true);
    expect(out.map((r) => r.id)).toEqual(["x", "b", "a", "c"]);
    // The list's row (it follows actions at once), not the reminder's copy.
    expect(out[1]).toBe(listed);
  });
  it("ten reminders never push the newest mail down when collapsed", () => {
    const reminded = Array.from({ length: 10 }, (_, i) => th(`r${i}`));
    const items = [th("new"), ...reminded, th("old")];
    expect(withNudges(items, reminded.map(nudge), false).map((r) => r.id)).toEqual(["new", "old"]);
  });
  it("keeps the list as it is without reminders", () => {
    const items = [th("a")];
    expect(withNudges(items, [], false)).toEqual(items);
    expect(withNudges(items, [], true)).toEqual(items);
  });
  it("a conversation the api no longer lists as reminded is a normal row in its date position", () => {
    const items = [th("new"), th("answered"), th("old")];
    expect(withNudges(items, [nudge(th("x"))], false).map((r) => r.id)).toEqual(["new", "answered", "old"]);
  });
});

describe("nudgesAfter", () => {
  const list = [nudge(th("a")), nudge(th("b", { unreadCount: 1, messageCount: 2 }))];
  it("drops reminders of conversations taken out of the Inbox", () => {
    for (const action of ["archive", "trash", "spam", "deleteForever"] as const) expect(nudgesAfter(list, new Set(["b"]), action).map((n) => n.thread.id)).toEqual(["a"]);
  });
  it("updates the row of other actions", () => {
    const out = nudgesAfter(list, new Set(["b"]), "markRead");
    expect(out.map((n) => n.thread.id)).toEqual(["a", "b"]);
    expect(out[1]!.thread.unreadCount).toBe(0);
    expect(nudgesAfter(list, new Set(["a"]), "star")[0]!.thread.flagged).toBe(true);
  });
});

describe("nudgeDays", () => {
  it("counts whole days, at least one", () => {
    const now = new Date("2026-12-13T12:00:00Z");
    expect(nudgeDays("2026-12-10T11:00:00Z", now)).toBe(3);
    expect(nudgeDays("2026-12-13T11:59:00Z", now)).toBe(1);
  });
});
