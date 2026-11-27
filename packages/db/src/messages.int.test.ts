import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, createTestMailbox, pgCode, type TestDatabase } from "./db.test-util.js";
import { migrateToLatest } from "./migrate.js";
import { DEFAULT_TENANT_ID, type NewMessage } from "./schema.js";

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
  await createTestMailbox(t.db, { id: mailbox });
});
afterAll(async () => {
  await t.drop();
});

const mailbox = randomUUID();
const message = (over: Partial<NewMessage> = {}): NewMessage => ({
  tenant_id: DEFAULT_TENANT_ID,
  mailbox_id: mailbox,
  identity_key: `m:${randomUUID()}@h`,
  received_at: new Date(),
  size: 10,
  ...over,
});
const newFolder = async () =>
  (
    await t.db
      .insertInto("folders")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailbox, path: `F${randomUUID()}`, name: "F", parent_path: null, delimiter: "/", special_use: null, special_use_source: null })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
const newMessage = async (over: Partial<NewMessage> = {}) =>
  (await t.db.insertInto("messages").values(message(over)).returning("id").executeTakeFirstOrThrow()).id;
const location = (folder_id: string, message_id: string, uid: number | string) =>
  t.db.insertInto("message_locations").values({ folder_id, message_id, uid, tenant_id: DEFAULT_TENANT_ID }).execute();

describe("messages", () => {
  it("one row per identity key per mailbox", async () => {
    await newMessage({ identity_key: "m:same@h" });
    expect(await pgCode(newMessage({ identity_key: "m:same@h" }))).toBe("23505");
    await newMessage({ identity_key: "m:same@h", mailbox_id: await createTestMailbox(t.db) });
  });
  it.each([
    ["a negative size", { size: -1 }],
    ["an address list that is not an array", { from_addrs: JSON.stringify({ address: "a@h" }) }],
    ["a too short identity key", { identity_key: "m:" }],
  ])("rejects %s", async (_l, over) => {
    expect(await pgCode(newMessage(over))).toBe("23514");
  });
  it("stores address lists and references", async () => {
    const id = await newMessage({ from_addrs: JSON.stringify([{ name: "A", address: "a@h" }]), references: ["r1@h", "r2@h"] });
    const row = await t.db.selectFrom("messages").select(["from_addrs", "references"]).where("id", "=", id).executeTakeFirstOrThrow();
    expect(row).toEqual({ from_addrs: [{ name: "A", address: "a@h" }], references: ["r1@h", "r2@h"] });
  });
});

describe("message_locations", () => {
  it("(folder, uid) is unique; UIDs are positive; 2^32 and above are move placeholders (TASK-013-2)", async () => {
    const folder = await newFolder();
    const msg = await newMessage();
    await location(folder, msg, 4294967295);
    expect(await pgCode(location(folder, msg, 4294967295))).toBe("23505");
    expect(await pgCode(location(folder, msg, 0))).toBe("23514");
    expect(await pgCode(location(folder, msg, -1))).toBe("23514");
    // A placeholder of a move not yet on the server (ADR-032); the pending move's source UID stays 32-bit.
    await location(folder, msg, "4294967296");
    expect(await pgCode(location(folder, msg, "4294967296"))).toBe("23505");
  });
  it("goes with its folder and with its message", async () => {
    const folder = await newFolder();
    const msg = await newMessage();
    await location(folder, msg, 1);
    await t.db.deleteFrom("folders").where("id", "=", folder).execute();
    expect(await t.db.selectFrom("message_locations").select("uid").where("message_id", "=", msg).execute()).toEqual([]);
    const folder2 = await newFolder();
    await location(folder2, msg, 2);
    await t.db.deleteFrom("messages").where("id", "=", msg).execute();
    expect(await t.db.selectFrom("message_locations").select("uid").where("folder_id", "=", folder2).execute()).toEqual([]);
  });
  it("cannot point at a folder or message of another tenant", async () => {
    const other = (await t.db.insertInto("tenants").values({ name: "O", slug: "o-msg" }).returning("id").executeTakeFirstOrThrow()).id;
    const folder = await newFolder();
    const foreign = await newMessage({ tenant_id: other, mailbox_id: await createTestMailbox(t.db, { tenantId: other }) });
    expect(await pgCode(location(folder, foreign, 1))).toBe("23503");
  });
});
