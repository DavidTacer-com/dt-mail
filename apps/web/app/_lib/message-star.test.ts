import { describe, expect, it } from "vitest";
import { ThreadStore, LONG_THREAD } from "./api/fixtures";
import { threadStarred, withMessageStar } from "./message-star";

describe("withMessageStar (TASK-082)", () => {
  const store = new ThreadStore(Date.parse("2026-12-30T08:00:00Z"));
  const long = store.threads[LONG_THREAD]!;

  it("stars only the given message; the conversation is starred while any message is", () => {
    const detail = store.detail(long.id)!;
    const [first, second] = detail.messages;
    const one = withMessageStar({ ...detail, messages: detail.messages.map((m) => ({ ...m, flagged: false })) }, [second!.id], true);
    expect(one.messages.map((m) => m.flagged)).toEqual(detail.messages.map((m) => m.id === second!.id));
    expect(threadStarred(one)).toBe(true);
    expect(threadStarred(withMessageStar(one, [second!.id], false))).toBe(false);
    expect(first!.id).not.toBe(second!.id);
  });
});

describe("fixture store: star on single messages", () => {
  it("stars and unstars one message; the thread's star follows; a thread star or unstar resets it", () => {
    const store = new ThreadStore(Date.parse("2026-12-30T08:00:00Z"));
    const t = store.threads[LONG_THREAD]!;
    store.perform([t.id], "unstar");
    const ids = store.detail(t.id)!.messages.map((m) => m.id);
    const items = store.starMessages([ids[1]!], true);
    expect(items.map((m) => [m.id, m.flagged])).toEqual([[ids[1], true]]);
    expect(store.detail(t.id)!.messages.map((m) => m.flagged)).toEqual(ids.map((id) => id === ids[1]));
    expect(store.list({ view: "starred" }).items.some((x) => x.id === t.id)).toBe(true);
    store.starMessages([ids[1]!], false);
    expect(store.detail(t.id)!.messages.some((m) => m.flagged)).toBe(false);
    expect(store.threads.find((x) => x.id === t.id)!.flagged).toBe(false);
    store.starMessages([ids[0]!], true);
    store.perform([t.id], "unstar");
    expect(store.detail(t.id)!.messages.some((m) => m.flagged)).toBe(false);
    expect(() => store.starMessages(["00000000-0000-4000-8000-000000000000"], true)).toThrow();
  });
});
