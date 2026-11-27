import { describe, expect, it } from "vitest";
import { ThreadStore } from "./fixtures";
import { applyAction, inverseAction, staysInView, threadActions } from "./threads";

describe("thread actions", () => {
  it("every action has an inverse that undoes it", () => {
    for (const a of threadActions) expect(inverseAction[inverseAction[a]]).toBe(a);
  });

  it("knows which actions remove a thread from a view", () => {
    expect(staysInView("inbox", "archive")).toBe(false);
    expect(staysInView("inbox", "markRead")).toBe(true);
    expect(staysInView("archive", "moveToInbox")).toBe(false);
    expect(staysInView("starred", "unstar")).toBe(false);
    expect(staysInView("trash", "untrash")).toBe(false);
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
});
