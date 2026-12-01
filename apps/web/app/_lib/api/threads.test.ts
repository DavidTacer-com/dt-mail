import { describe, expect, it } from "vitest";
import { ThreadStore } from "./fixtures";
import { apiQuery, applyAction, changes, inView, inverseAction, isReversible, MOVES, staysInSearch, staysInView, threadActions, undoAction, type Location } from "./threads";
import { countView, views } from "./types";

describe("thread actions", () => {
  it("every action has an inverse that undoes it", () => {
    for (const a of threadActions.filter(isReversible)) expect(inverseAction[inverseAction[a]]).toBe(a);
    expect(isReversible("deleteForever")).toBe(false);
  });

  it("knows which actions remove a thread from a view", () => {
    expect(staysInView("inbox", "archive")).toBe(false);
    expect(staysInView("inbox", "markRead")).toBe(true);
    expect(staysInView("archive", "moveToInbox")).toBe(false);
    expect(staysInView("starred", "unstar")).toBe(false);
    expect(staysInView("trash", "untrash")).toBe(false);
    expect(staysInView("drafts", "archive")).toBe(true);
  });

  it("the optimistic rule agrees with the store's view membership for every view and action", () => {
    for (const location of ["inbox", "archive", "trash", "junk"] as Location[])
      for (const view of views)
        for (const action of threadActions) {
          const before = { location, flagged: true, sent: true, draftCount: 1, unreadCount: 1 };
          if (!inView(view, before)) continue;
          // Delete forever removes the Trash copy only: gone from Trash, still listed wherever else it is.
          if (action === "deleteForever") {
            expect(staysInView(view, action), `${view} ${location} ${action}`).toBe(view !== "trash");
            continue;
          }
          const after = { ...before, location: MOVES[action] ?? location, flagged: action === "unstar" ? false : before.flagged, unreadCount: action === "markRead" ? 0 : 1, draftCount: action === "discardDrafts" ? 0 : 1 };
          // The one deliberate difference: Unread keeps a thread read in it until the user leaves (ADR-041).
          const kept = view === "unread" && action === "markRead";
          expect(inView(view, after), `${view} ${location} ${action}`).toBe(kept ? false : staysInView(view, action));
          if (kept) expect(staysInView(view, action)).toBe(true);
        }
  });

  it("the Unread view asks the api for the Inbox's unread threads; other views pass through", () => {
    expect(apiQuery({ view: "unread", mailboxId: "m1", cursor: "c" })).toEqual({ view: "inbox", unread: true, mailboxId: "m1", cursor: "c" });
    expect(apiQuery({ view: "archive" })).toEqual({ view: "archive" });
    expect(staysInView("unread", "archive")).toBe(false);
    expect(staysInView("unread", "trash")).toBe(false);
    expect(staysInView("unread", "markRead")).toBe(true);
    expect(countView("unread")).toBe("inbox");
    expect(countView("trash")).toBe("trash");
  });

  it("undo returns a thread to the view it came from", () => {
    expect(undoAction("junk", "trash")).toBe("spam");
    expect(undoAction("junk", "archive")).toBe("spam");
    expect(undoAction("archive", "trash")).toBe("archive");
    expect(undoAction("inbox", "archive")).toBe("moveToInbox");
    expect(undoAction("trash", "untrash")).toBe("trash");
    expect(undoAction("inbox", "markRead")).toBe("markUnread");
    expect(undoAction("starred", "archive")).toBe("moveToInbox");
    expect(undoAction("unread", "trash")).toBe("moveToInbox");
  });

  it("knows which threads an action changes", () => {
    const t = { unreadCount: 0, flagged: true } as Parameters<typeof changes>[0];
    expect(changes(t, "markRead")).toBe(false);
    expect(changes(t, "markUnread")).toBe(true);
    expect(changes(t, "star")).toBe(false);
  });

  it("applies flag changes locally", () => {
    const store = new ThreadStore(Date.parse("2026-11-27T12:00:00Z"));
    const t = store.list({ view: "inbox" }).items[0]!;
    expect(applyAction(t, "markRead").unreadCount).toBe(0);
    expect(applyAction({ ...t, unreadCount: 0 }, "markUnread").unreadCount).toBe(1);
  });
});

describe("ThreadStore", () => {
  const now = Date.parse("2026-11-27T12:00:00Z");

  it("pages newest first with an opaque cursor", () => {
    const store = new ThreadStore(now);
    const first = store.list({ view: "inbox", limit: 20 });
    const second = store.list({ view: "inbox", limit: 20, cursor: first.nextCursor });
    expect(first.items).toHaveLength(20);
    expect(first.items[0]!.lastMessageAt > first.items[19]!.lastMessageAt).toBe(true);
    expect(second.items[0]!.lastMessageAt < first.items[19]!.lastMessageAt).toBe(true);
    const ids = new Set([...first.items, ...second.items].map((t) => t.id));
    expect(ids.size).toBe(first.items.length + second.items.length);
  });

  it("filters by mailbox and unread, and moves threads between views", () => {
    const store = new ThreadStore(now);
    const box = store.threads[0]!.mailboxId;
    expect(store.list({ view: "inbox", mailboxId: box, limit: 100 }).items.every((t) => t.mailboxId === box)).toBe(true);
    expect(store.list({ view: "inbox", unread: true }).items).toHaveLength(4);
    // keyset: an archive between pages neither skips nor repeats a row
    const p1 = store.list({ view: "inbox", limit: 10 });
    store.act([p1.items[0]!.id], "archive");
    const p2 = store.list({ view: "inbox", limit: 10, cursor: p1.nextCursor });
    const all = store.list({ view: "inbox", limit: 200 }).items.map((t) => t.id);
    expect(p2.items[0]!.id).toBe(all[all.indexOf(p1.items[9]!.id) + 1]);
    const id = store.list({ view: "inbox" }).items[0]!.id;
    store.act([id], "archive");
    expect(store.list({ view: "inbox", limit: 100 }).items.some((t) => t.id === id)).toBe(false);
    expect(store.list({ view: "archive", limit: 100 }).items.some((t) => t.id === id)).toBe(true);
    store.act([id], "moveToInbox");
    expect(store.list({ view: "inbox", limit: 100 }).items.some((t) => t.id === id)).toBe(true);
  });

  it("rejects unknown ids as a whole", () => {
    const store = new ThreadStore(now);
    expect(() => store.act([store.threads[0]!.id, "nope"], "archive")).toThrow("not_found");
    expect(store.threads[0]!.location).toBe("inbox");
  });

  it("undo tokens: only what changed, once; nothing changed → no token (ADR-031 contract)", () => {
    const store = new ThreadStore(now);
    const [a, b] = store.list({ view: "inbox", unread: true }).items;
    const read = store.list({ view: "inbox", limit: 100 }).items.find((t) => t.unreadCount === 0)!;
    const r = store.perform([a!.id, read.id], "markRead");
    expect(r.undo?.token).toBeTruthy();
    expect(store.perform([read.id], "markRead").undo).toBeNull();
    store.perform([b!.id], "markRead"); // a later, separate action stays
    expect(store.restore(r.undo!.token)).toHaveLength(1);
    expect(store.threads.find((t) => t.id === a!.id)!.unreadCount).toBeGreaterThan(0);
    expect(store.threads.find((t) => t.id === b!.id)!.unreadCount).toBe(0);
    expect(store.restore(r.undo!.token)).toBe("not_found");
    // Same thread, a later action on another field stays: undo of the archive keeps the star.
    const x = store.list({ view: "inbox" }).items.find((t) => !t.flagged)!;
    const archived = store.perform([x.id], "archive");
    store.perform([x.id], "star");
    store.restore(archived.undo!.token);
    expect(store.threads.find((t) => t.id === x.id)).toMatchObject({ location: "inbox", flagged: true });
  });
});

describe("search (TASK-020)", () => {
  it("results keep a thread unless it goes to Trash or Spam", () => {
    for (const a of ["markRead", "markUnread", "star", "unstar", "archive", "moveToInbox", "untrash", "notSpam"] as const) expect(staysInSearch(a)).toBe(true);
    expect(staysInSearch("trash")).toBe(false);
    expect(staysInSearch("spam")).toBe(false);
  });

  it("the fixture store finds words without diacritics or case, outside Trash and Spam, paged like the list", () => {
    const store = new ThreadStore(Date.UTC(2026, 10, 29, 12));
    const hits = store.search({ q: "OBRACUN", limit: 100 }).items;
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) expect(`${h.subject} ${h.snippet}`.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()).toContain("obracun");
    expect(store.search({ q: "   ", limit: 100 }).items).toEqual([]);
    expect(store.search({ q: "zzzz-no-such-word", limit: 100 }).items).toEqual([]);
    const all = store.search({ q: "a", limit: 100 }).items;
    const first = store.search({ q: "a", limit: 2 });
    const second = store.search({ q: "a", limit: 2, cursor: first.nextCursor });
    expect([...first.items, ...second.items].map((t) => t.id)).toEqual(all.slice(0, 4).map((t) => t.id));
    const trashed = store.threads.filter((t) => t.location === "trash" || t.location === "junk").map((t) => t.id);
    expect(all.some((t) => trashed.includes(t.id))).toBe(false);
  });
});
