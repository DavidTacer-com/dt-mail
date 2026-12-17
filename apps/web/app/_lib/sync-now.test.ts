import { describe, expect, it } from "vitest";
import { ApiError, type Mailbox, type SyncNow } from "./api";
import { runSyncNow, syncNowDone } from "./sync-now";

// TASK-071: when the button stops spinning, and what it tells the user.

const AT = "2026-12-17T10:00:00.000Z";
const box = (id: string, lastSyncedAt: string | null, syncState: Mailbox["syncState"] = "ok") => ({ id, lastSyncedAt, syncState });

describe("syncNowDone", () => {
  it("every asked mailbox synced at or after the request", () => {
    const asked = { requestedAt: AT, mailboxIds: ["a", "b"] };
    expect(syncNowDone(asked, [box("a", AT), box("b", "2026-12-17T10:00:01.000Z")])).toBe(true);
    expect(syncNowDone(asked, [box("a", AT), box("b", "2026-12-17T09:59:59.999Z")])).toBe(false);
    expect(syncNowDone(asked, [box("a", AT), box("b", null)])).toBe(false);
  });

  it("a mailbox that is gone or now refuses its password does not hold it; one not asked does not count", () => {
    const asked = { requestedAt: AT, mailboxIds: ["a", "b"] };
    expect(syncNowDone(asked, [box("a", AT)])).toBe(true);
    expect(syncNowDone(asked, [box("a", AT), box("b", null, "error")])).toBe(true);
    expect(syncNowDone(asked, [box("a", AT), box("b", AT), box("c", null)])).toBe(true);
  });

  it("nothing asked (every mailbox paused): done at once", () => {
    expect(syncNowDone({ requestedAt: AT, mailboxIds: [] }, [])).toBe(true);
  });
});

describe("runSyncNow", () => {
  const answer: SyncNow = { requestedAt: AT, mailboxIds: ["a"], paused: [], coalesced: false };
  /** A fake clock: `sleep` moves it, so the timeout is reached without waiting. */
  function clock() {
    let now = 0;
    return { now: () => now, sleep: async (ms: number) => void (now += ms) };
  }

  it("polls the list until the mailbox reported back", async () => {
    const lists = [[box("a", "2026-12-17T09:58:00.000Z")], [box("a", "2026-12-17T09:58:00.000Z")], [box("a", "2026-12-17T10:00:02.000Z")]] as Mailbox[][];
    let reads = 0;
    const c = clock();
    const outcome = await runSyncNow({ syncNow: async () => answer }, async () => lists[reads++]!, { ...c, pollMs: 1_000, timeoutMs: 30_000 });
    expect([outcome, reads]).toEqual(["done", 3]);
  });

  it("the worker never reports back: slow, after the timeout and not before", async () => {
    let reads = 0;
    const c = clock();
    const outcome = await runSyncNow({ syncNow: async () => answer }, async () => (reads++, [box("a", null)] as Mailbox[]), { ...c, pollMs: 1_000, timeoutMs: 5_000 });
    expect(outcome).toBe("slow");
    expect(c.now()).toBe(5_000);
    expect(reads).toBe(6);
  });

  it("the request fails (server error, offline, 404): failed, no list read", async () => {
    let reads = 0;
    for (const error of [new ApiError(500, "internal"), new TypeError("Failed to fetch"), new ApiError(404, "not_found")]) {
      const outcome = await runSyncNow({ syncNow: async () => Promise.reject(error) }, async () => (reads++, []), clock());
      expect(outcome).toBe("failed");
    }
    expect(reads).toBe(0);
  });

  it("a failed list read is retried; every mailbox paused is done at once", async () => {
    let reads = 0;
    const c = clock();
    const flaky = async () => {
      if (reads++ === 0) throw new ApiError(503, "unavailable");
      return [box("a", AT)] as Mailbox[];
    };
    expect(await runSyncNow({ syncNow: async () => answer }, flaky, c)).toBe("done");
    expect(reads).toBe(2);
    expect(await runSyncNow({ syncNow: async () => ({ ...answer, mailboxIds: [], paused: ["a"] }) }, async () => [], clock())).toBe("done");
  });
});
