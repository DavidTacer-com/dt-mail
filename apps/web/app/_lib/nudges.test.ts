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
  it("puts the reminded conversations on top, each once, as the list's own row when it has one", () => {
    const listed = th("b", { flagged: true });
    const items = [th("a"), listed, th("c")];
    const out = withNudges(items, [nudge(th("x")), nudge(th("b"))]);
    expect(out.map((r) => r.id)).toEqual(["x", "b", "a", "c"]);
    // The list's row (it follows actions at once), not the reminder's copy.
    expect(out[1]).toBe(listed);
  });
  it("keeps the list as it is without reminders", () => {
    const items = [th("a")];
    expect(withNudges(items, [])).toEqual(items);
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
