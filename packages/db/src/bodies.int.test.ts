import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, createTestMailbox, pgCode, type TestDatabase } from "./db.test-util.js";
import { migrateToLatest } from "./migrate.js";
import { DEFAULT_TENANT_ID } from "./schema.js";

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const newMessage = async () =>
  (
    await t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: await createTestMailbox(t.db), identity_key: `m:${randomUUID()}`, received_at: new Date(), size: 1 })
      .returning(["id", "body_state"])
      .executeTakeFirstOrThrow()
  );
const attachment = (message_id: string, part_id: string, over: Record<string, unknown> = {}) =>
  t.db.insertInto("attachments").values({ tenant_id: DEFAULT_TENANT_ID, message_id, part_id, mime: "application/pdf", size: 1, ...over }).execute();

describe("bodies and attachments", () => {
  it("a new message is pending; body and attachments go with the message", async () => {
    const m = await newMessage();
    expect(m.body_state).toBe("pending");
    await t.db.insertInto("message_bodies").values({ message_id: m.id, tenant_id: DEFAULT_TENANT_ID, text_body: "x" }).execute();
    await attachment(m.id, "2");
    await t.db.deleteFrom("messages").where("id", "=", m.id).execute();
    expect(await t.db.selectFrom("message_bodies").select("message_id").where("message_id", "=", m.id).execute()).toEqual([]);
    expect(await t.db.selectFrom("attachments").select("id").where("message_id", "=", m.id).execute()).toEqual([]);
  });
  it.each([
    ["an unknown body state", async (id: string) => t.db.updateTable("messages").set({ body_state: "lost" as never }).where("id", "=", id).execute()],
    ["a snippet over 300 characters", async (id: string) => t.db.updateTable("messages").set({ snippet: "x".repeat(301) }).where("id", "=", id).execute()],
    ["a malformed part id", async (id: string) => attachment(id, "1..2")],
    ["a negative size", async (id: string) => attachment(id, "3", { size: -1 })],
  ])("rejects %s", async (_l, run) => {
    const m = await newMessage();
    expect(await pgCode(run(m.id))).toBe("23514");
  });
  it("one attachment row per part", async () => {
    const m = await newMessage();
    await attachment(m.id, "1.2");
    expect(await pgCode(attachment(m.id, "1.2"))).toBe("23505");
  });
});
