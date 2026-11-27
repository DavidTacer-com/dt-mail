import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, createTestMailbox, pgCode, type TestDatabase } from "./db.test-util.js";
import { migrateToLatest } from "./migrate.js";
import { DEFAULT_TENANT_ID } from "./schema.js";

let t: TestDatabase;
let mailbox_id: string;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
  mailbox_id = await createTestMailbox(t.db);
});
afterAll(async () => {
  await t.drop();
});

const newThread = (over: Record<string, unknown> = {}) =>
  t.db.insertInto("threads").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id, ...over }).returning("id").executeTakeFirstOrThrow();

describe("threads", () => {
  it("unread never exceeds the message count", async () => {
    expect(await pgCode(newThread({ message_count: 1, unread_count: 2 }))).toBe("23514");
  });
  it("deleting a thread unlinks its messages and drops its refs", async () => {
    const { id } = await newThread();
    const msg = await t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id, identity_key: "m:x@h", received_at: new Date(), size: 1, thread_id: id })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.db.insertInto("thread_refs").values({ mailbox_id, ref_id: "x@h", tenant_id: DEFAULT_TENANT_ID, thread_id: id }).execute();
    await t.db.deleteFrom("threads").where("id", "=", id).execute();
    expect(await t.db.selectFrom("messages").select("thread_id").where("id", "=", msg.id).executeTakeFirstOrThrow()).toEqual({ thread_id: null });
    expect(await t.db.selectFrom("thread_refs").select("ref_id").where("thread_id", "=", id).execute()).toEqual([]);
  });
  it("a message cannot point at a thread of another tenant; one ref per mailbox", async () => {
    const other = (await t.db.insertInto("tenants").values({ name: "O", slug: "o-thr" }).returning("id").executeTakeFirstOrThrow()).id;
    const otherMailbox = await createTestMailbox(t.db, { tenantId: other });
    const { id } = await newThread({ tenant_id: other, mailbox_id: otherMailbox });
    expect(
      await pgCode(t.db.insertInto("messages").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id, identity_key: "m:y@h", received_at: new Date(), size: 1, thread_id: id }).execute()),
    ).toBe("23503");
    const mine = await newThread();
    await t.db.insertInto("thread_refs").values({ mailbox_id, ref_id: "r@h", tenant_id: DEFAULT_TENANT_ID, thread_id: mine.id }).execute();
    expect(await pgCode(t.db.insertInto("thread_refs").values({ mailbox_id, ref_id: "r@h", tenant_id: DEFAULT_TENANT_ID, thread_id: mine.id }).execute())).toBe("23505");
  });
});
