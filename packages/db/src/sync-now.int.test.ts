import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "./db.test-util.js";
import { listenChannel, type ChangeListener } from "./listener.js";
import { migrateToLatest } from "./migrate.js";
import { parseSyncNowPayload, requestSyncNow, SYNC_NOW_CHANNEL } from "./sync-now.js";

// TASK-071 (ADR-086): "check these mailboxes now" over Postgres NOTIFY, heard by the worker's listener.

let t: TestDatabase;
let listener: ChangeListener;
const heard: string[][] = [];

beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
  let ready!: () => void;
  const up = new Promise<void>((r) => (ready = r));
  listener = listenChannel(SYNC_NOW_CHANNEL, {
    env: t.env,
    retryDelayMs: () => 100,
    onPayload: (p) => heard.push(parseSyncNowPayload(p)),
    onState: (s) => {
      if (s === "up") ready();
    },
  });
  await up;
});
afterAll(async () => {
  await listener.close();
  await t.drop();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("sync-now notices", () => {
  it("delivers the mailbox ids, without duplicates", async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    await requestSyncNow(t.db, [a, b, a]);
    for (let i = 0; i < 50 && !heard.length; i++) await sleep(20);
    expect(heard).toEqual([[a, b]]);
  });

  it("an empty list sends nothing; anything but uuids is refused", async () => {
    heard.length = 0;
    await requestSyncNow(t.db, []);
    await expect(requestSyncNow(t.db, ["x"])).rejects.toThrow("invalid mailbox ids");
    await requestSyncNow(t.db, [randomUUID()]); // a later notice, so a wrong one had its chance to arrive first
    for (let i = 0; i < 50 && !heard.length; i++) await sleep(20);
    expect(heard).toHaveLength(1);
  });
});

describe("parseSyncNowPayload", () => {
  it("reads only a list of uuids", () => {
    const id = randomUUID();
    expect(parseSyncNowPayload(`${id},${id}`)).toEqual([id]);
    expect(parseSyncNowPayload(undefined)).toEqual([]);
    expect(parseSyncNowPayload("")).toEqual([]);
    expect(parseSyncNowPayload(`${id},drop table`)).toEqual([]);
    expect(parseSyncNowPayload(Array.from({ length: 101 }, () => randomUUID()).join(","))).toEqual([]);
  });

  it("refuses a channel name that is not a plain identifier", () => {
    expect(() => listenChannel("x; drop", { onPayload: () => undefined })).toThrow("invalid channel name");
  });
});
