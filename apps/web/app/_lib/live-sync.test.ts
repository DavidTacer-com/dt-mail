import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Change, type EventSourceLike, type SyncPage } from "./api/types";
import { invalidationKeys, LiveSync, type LiveSyncDeps } from "./live-sync";

class FakeSource implements EventSourceLike {
  readyState = 0;
  closed = false;
  private listeners = new Map<string, ((e: { data?: string }) => void)[]>();
  addEventListener(type: string, fn: (e: { data?: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  emit(type: string, data?: unknown) {
    if (type === "ready") this.readyState = 1;
    for (const fn of this.listeners.get(type) ?? []) fn(data === undefined ? {} : { data: JSON.stringify(data) });
  }
  fail(readyState: 0 | 2) {
    this.readyState = readyState;
    this.emit("error");
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
}

const ch = (entity: Change["entity"], seq: number): Change => ({ seq: String(seq), entity, entityId: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`, op: "upsert", at: "2026-11-29T10:00:00.000Z" });

function setup(log: Change[] = [], extra: Partial<LiveSyncDeps> = {}) {
  const sources: FakeSource[] = [];
  const applied: (Change[] | "all")[] = [];
  const calls: string[] = [];
  /** Cursor = "c<seq>"; pages of 2. */
  const sync = vi.fn(async (cursor: string): Promise<SyncPage> => {
    calls.push(cursor);
    const after = Number(cursor.slice(1));
    const rest = log.filter((c) => Number(c.seq) > after);
    const page = rest.slice(0, 2);
    return { changes: page, cursor: `c${page.at(-1)?.seq ?? after}`, hasMore: rest.length > 2 };
  });
  const live = new LiveSync({
    open: () => {
      const s = new FakeSource();
      sources.push(s);
      return s;
    },
    sync,
    apply: (c) => applied.push(c),
    ...extra,
  });
  live.start();
  return { live, sources, applied, calls, sync, last: () => sources.at(-1)! };
}
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("invalidationKeys", () => {
  it("maps entities to the query prefixes they touch, without duplicates", () => {
    expect(invalidationKeys([])).toEqual([]);
    expect(invalidationKeys([ch("message", 1), ch("thread", 2), ch("message", 3)])).toEqual([["threads"], ["views"], ["folders"], ["thread"]]);
    expect(invalidationKeys([ch("mailbox", 1)])).toEqual([["mailboxes"], ["identities"], ["views"], ["folders"], ["scheduled"]]);
    // A draft saved elsewhere refreshes Osnutki and its count (TASK-038), and Načrtovano (TASK-065).
    expect(invalidationKeys([ch("draft", 1)])).toEqual([["threads"], ["views"], ["folders"], ["app-sends"], ["scheduled"]]);
    expect(invalidationKeys("all")).toEqual([["threads"], ["views"], ["folders"], ["thread"], ["mailboxes"], ["identities"], ["scheduled"], ["app-sends"]]);
  });
});

describe("LiveSync", () => {
  it("first ready: takes the cursor and refetches once; a change event replays from it", async () => {
    const log: Change[] = [];
    const { applied, calls, last } = setup(log);
    last().emit("ready", { cursor: "c5" });
    expect(applied).toEqual(["all"]);
    log.push(ch("message", 6), ch("thread", 7));
    last().emit("changes", { seq: "7" });
    await flush();
    expect(calls).toEqual(["c5"]);
    expect(applied.at(-1)).toEqual([ch("message", 6), ch("thread", 7)]);
    // Nothing new: no invalidation.
    last().emit("changes", { seq: "7" });
    await flush();
    expect(calls).toEqual(["c5", "c7"]);
    expect(applied).toHaveLength(2);
  });

  it("pages through hasMore and coalesces events that arrive during a replay into one more replay", async () => {
    const log = [1, 2, 3, 4, 5].map((s) => ch("message", s));
    const { applied, calls, last, sync } = setup(log);
    last().emit("ready", { cursor: "c0" });
    last().emit("changes");
    last().emit("changes");
    last().emit("resync");
    await flush();
    expect(calls).toEqual(["c0", "c2", "c4", "c5"]); // one paged replay, then one more for the coalesced events
    expect(applied).toEqual(["all", log]);
    expect(sync).toHaveBeenCalledTimes(4);
  });

  it("more than 20 pages: refetch everything instead", async () => {
    const log = Array.from({ length: 45 }, (_, i) => ch("message", i + 1));
    const { applied, calls, last } = setup(log);
    last().emit("ready", { cursor: "c0" });
    last().emit("changes");
    await flush();
    expect(calls).toHaveLength(23);
    expect(applied).toEqual(["all", "all"]);
  });

  it("stream down (HTTP error): polls the replay every 30 s, reconnects with backoff, replays from the old cursor on ready", async () => {
    const log: Change[] = [];
    const { applied, calls, sources, last, live } = setup(log);
    last().emit("ready", { cursor: "c1" });
    expect(live.live).toBe(true);
    last().fail(2);
    expect(live.live).toBe(false);
    expect(sources[0]!.closed).toBe(true);
    log.push(ch("thread", 2));
    await vi.advanceTimersByTimeAsync(2_000); // reconnect #1
    expect(sources).toHaveLength(2);
    sources[1]!.fail(2); // still down
    await vi.advanceTimersByTimeAsync(3_999);
    expect(sources).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1); // reconnect #2 after 4 s
    expect(sources).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(24_000); // 30 s after the first failure: one poll
    expect(calls).toEqual(["c1"]);
    expect(applied.at(-1)).toEqual([ch("thread", 2)]);
    log.push(ch("message", 3));
    last().emit("ready", { cursor: "c3" }); // reconnected: replay from c2, not the new cursor
    await flush();
    expect(calls).toEqual(["c1", "c2"]);
    expect(applied.at(-1)).toEqual([ch("message", 3)]);
    expect(applied.filter((a) => a === "all")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000); // polling stopped
    expect(calls).toEqual(["c1", "c2"]);
  });

  it("before any cursor, a down stream falls back to refetching every 30 s; the browser's own reconnect is left alone", async () => {
    const { applied, sources, last } = setup();
    last().fail(0); // CONNECTING: EventSource retries itself
    await vi.advanceTimersByTimeAsync(30_000);
    expect(applied).toEqual(["all"]);
    expect(sources).toHaveLength(1);
    expect(sources[0]!.closed).toBe(false);
  });

  it("a 401 from the replay stops live sync and reports it; other errors keep the cursor for the next try", async () => {
    let mode: "ok" | "500" | "401" = "500";
    const onSignedOut = vi.fn();
    const { calls, last, live } = setup([], {
      onSignedOut,
      sync: async (cursor) => {
        calls.push(cursor);
        if (mode !== "ok") throw new ApiError(Number(mode), mode === "401" ? "unauthenticated" : "internal");
        return { changes: [], cursor, hasMore: false };
      },
    });
    last().emit("ready", { cursor: "c9" });
    last().emit("changes");
    await flush();
    mode = "401";
    last().emit("changes");
    await flush();
    expect(calls).toEqual(["c9", "c9"]);
    expect(onSignedOut).toHaveBeenCalledOnce();
    expect(live.live).toBe(false);
    expect(last().closed).toBe(true);
  });

  it("stop closes the stream and ends polling and reconnects", async () => {
    const { sources, last, live, calls } = setup();
    last().emit("ready", { cursor: "c1" });
    last().fail(2);
    live.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sources).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  it("no stream (fake api): does nothing", async () => {
    const applied: unknown[] = [];
    new LiveSync({ open: () => null, sync: vi.fn(), apply: (c) => applied.push(c) }).start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(applied).toEqual([]);
  });
});
