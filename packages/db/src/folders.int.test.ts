import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, createTestMailbox, pgCode, type TestDatabase } from "./db.test-util.js";
import { migrateToLatest } from "./migrate.js";
import { DEFAULT_TENANT_ID, type NewFolder } from "./schema.js";

let t: TestDatabase;
let defaultMailbox: string;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
  defaultMailbox = await createTestMailbox(t.db);
});
afterAll(async () => {
  await t.drop();
});

const folder = (over: Partial<NewFolder> = {}): NewFolder => ({
  tenant_id: DEFAULT_TENANT_ID,
  mailbox_id: defaultMailbox,
  path: "Projects",
  name: "Projects",
  parent_path: null,
  delimiter: "/",
  special_use: null,
  special_use_source: null,
  ...over,
});
const ins = (f: NewFolder) => t.db.insertInto("folders").values(f).execute();

describe("folders", () => {
  it("stores a folder with defaults and bigint sync state as strings", async () => {
    const row = await t.db
      .insertInto("folders")
      .values(folder({ uidvalidity: "4294967295", highestmodseq: "9223372036854775807" }))
      .returningAll()
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ subscribed: false, selectable: true, uidvalidity: "4294967295", highestmodseq: "9223372036854775807", uidnext: null });
  });

  it("one row per path per mailbox; the same path in another mailbox is fine", async () => {
    const mailbox_id = await createTestMailbox(t.db);
    await ins(folder({ mailbox_id }));
    expect(await pgCode(ins(folder({ mailbox_id })))).toBe("23505");
    await ins(folder({ mailbox_id: await createTestMailbox(t.db) }));
  });

  it("one folder per role per mailbox", async () => {
    const mailbox_id = await createTestMailbox(t.db);
    await ins(folder({ mailbox_id, path: "Sent", special_use: "sent", special_use_source: "server" }));
    expect(await pgCode(ins(folder({ mailbox_id, path: "Sent Items", special_use: "sent", special_use_source: "name" })))).toBe("23505");
    await ins(folder({ mailbox_id: await createTestMailbox(t.db), path: "Sent", special_use: "sent", special_use_source: "server" }));
  });

  it("further Sent folders are secondary (ADR-075): one main holder per role, secondaries only for Sent", async () => {
    const mailbox_id = await createTestMailbox(t.db);
    await ins(folder({ mailbox_id, path: "Sent", special_use: "sent", special_use_source: "server" }));
    await ins(folder({ mailbox_id, path: "Sent Items", special_use: "sent", special_use_source: "name", special_use_secondary: true }));
    await ins(folder({ mailbox_id, path: "Sent Messages", special_use: "sent", special_use_source: "name", special_use_secondary: true }));
    expect(await pgCode(ins(folder({ mailbox_id, path: "Poslano", special_use: "sent", special_use_source: "name" })))).toBe("23505");
    expect(await pgCode(ins(folder({ mailbox_id, path: "Deleted Items", special_use: "trash", special_use_source: "name", special_use_secondary: true })))).toBe("23514");
    // Code before the migration clears a secondary's role without knowing the flag: allowed, means no role.
    await ins(folder({ mailbox_id, path: "Old", special_use_secondary: true }));
  });

  it.each([
    ["an unknown role", { special_use: "spam" as never, special_use_source: "server" as const }],
    ["a role without a source", { special_use: "trash" as const }],
    ["a source without a role", { special_use_source: "name" as const }],
    ["a role on a non-selectable folder", { special_use: "archive" as const, special_use_source: "server" as const, selectable: false }],
    ["an empty path", { path: "" }],
    ["a two-character delimiter", { delimiter: "//" }],
    ["uidvalidity 0", { uidvalidity: 0 }],
    ["a role on a missing folder", { special_use: "sent" as const, special_use_source: "server" as const, missing_since: new Date() }],
  ])("rejects %s", async (_label, over) => {
    expect(await pgCode(ins(folder(over)))).toBe("23514");
  });

  it("requires an existing tenant", async () => {
    expect(await pgCode(ins(folder({ tenant_id: randomUUID(), path: "No tenant" })))).toBe("23503");
  });

  it("requires an existing mailbox of the same tenant and goes with it (TASK-007)", async () => {
    expect(await pgCode(ins(folder({ mailbox_id: randomUUID() })))).toBe("23503");
    const mailbox_id = await createTestMailbox(t.db);
    await ins(folder({ mailbox_id, path: "Gone" }));
    await t.db.deleteFrom("mailboxes").where("id", "=", mailbox_id).execute();
    expect(await t.db.selectFrom("folders").where("mailbox_id", "=", mailbox_id).select("id").execute()).toEqual([]);
  });
});
