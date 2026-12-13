import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "./db.test-util.js";
import { recordChanges } from "./changes.js";
import { purgeMailboxData } from "./mailbox-purge.js";
import { migrateToLatest } from "./migrate.js";
import { DEFAULT_TENANT_ID, expectedColumns } from "./schema.js";

// TASK-023-2 (ADR-046): after the purge no row of the removed mailbox is left in any table (a sweep over every uuid
// column of every table in `expectedColumns`, so a table added later is covered without changing this test), and the
// other mailboxes — the same user's, another user's, and another account's row for the same address — keep every row.
// Attachment content is never stored (`storage_key` is always null), so attachment rows are the only "blobs".

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const T = DEFAULT_TENANT_ID;
const userOf = async (mb: string) => (await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mb).executeTakeFirstOrThrow()).user_id;

/** Fills every mailbox-scoped table for one mailbox (synthetic rows); returns every id that belongs to it. */
async function fill(mb: string, messages: number): Promise<Set<string>> {
  const user = await userOf(mb);
  const ids = new Set<string>([mb]);
  const folder = async (path: string, role: "inbox" | "trash" | null) => {
    const f = await t.db.insertInto("folders").values({ tenant_id: T, mailbox_id: mb, path, name: path, special_use: role, special_use_source: role ? "server" : null, uidvalidity: 3, uidnext: 100 }).returning("id").executeTakeFirstOrThrow();
    ids.add(f.id);
    return f.id;
  };
  const inbox = await folder("INBOX", "inbox");
  const trash = await folder("Trash", "trash");
  const changes: { tenantId: string; userId: string; entity: "thread" | "message" | "label" | "mailbox"; entityId: string; op: "upsert" }[] = [];
  for (const f of [inbox, trash]) changes.push({ tenantId: T, userId: user, entity: "label", entityId: f, op: "upsert" });
  changes.push({ tenantId: T, userId: user, entity: "mailbox", entityId: mb, op: "upsert" });
  let uid = 1;
  for (let i = 0; i < messages; i++) {
    const th = await t.db.insertInto("threads").values({ tenant_id: T, mailbox_id: mb, last_message_at: new Date(), message_count: 1 }).returning("id").executeTakeFirstOrThrow();
    ids.add(th.id);
    await t.db.insertInto("thread_refs").values({ mailbox_id: mb, ref_id: `r${i}@x`, tenant_id: T, thread_id: th.id }).execute();
    const m = await t.db
      .insertInto("messages")
      .values({ tenant_id: T, mailbox_id: mb, identity_key: `m:${randomUUID()}`, received_at: new Date(), size: 1, thread_id: th.id, has_attachments: true })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids.add(m.id);
    await t.db.insertInto("message_locations").values({ folder_id: inbox, uid: uid, tenant_id: T, message_id: m.id }).execute();
    await t.db.insertInto("message_bodies").values({ message_id: m.id, tenant_id: T, text_body: "synthetic" }).execute();
    const a = await t.db.insertInto("attachments").values({ tenant_id: T, message_id: m.id, part_id: "2", filename: "f.bin", mime: "application/octet-stream", size: 5 }).returning("id").executeTakeFirstOrThrow();
    ids.add(a.id);
    if (i % 3 === 0) await t.db.insertInto("pending_flag_ops").values({ folder_id: inbox, uid, flag: "\\Seen", tenant_id: T, mailbox_id: mb, message_id: m.id, value: true, previous: false }).execute();
    if (i % 4 === 0) {
      // A pending move of this message into Trash.
      const local = 4294967296 + Number.parseInt(randomBytes(3).toString("hex"), 16) + i;
      await t.db.updateTable("message_locations").set({ folder_id: trash, uid: local }).where("folder_id", "=", inbox).where("uid", "=", String(uid)).execute();
      const pm = await t.db
        .insertInto("pending_moves")
        .values({ tenant_id: T, mailbox_id: mb, message_id: m.id, from_folder_id: inbox, from_uidvalidity: 3, from_uid: uid, to_folder_id: trash, local_uid: local })
        .returning("id")
        .executeTakeFirstOrThrow();
      ids.add(pm.id);
    }
    if (i % 5 === 0) await t.db.insertInto("pending_expunges").values({ folder_id: trash, uid: 1000 + i, uidvalidity: 3, tenant_id: T, mailbox_id: mb }).execute();
    changes.push({ tenantId: T, userId: user, entity: "thread", entityId: th.id, op: "upsert" }, { tenantId: T, userId: user, entity: "message", entityId: m.id, op: "upsert" });
    uid++;
  }
  await recordChanges(t.db, changes);
  const draft = await t.db.insertInto("drafts").values({ tenant_id: T, user_id: user, mailbox_id: mb, subject: "synthetic" }).returning("id").executeTakeFirstOrThrow();
  ids.add(draft.id);
  const sendDraft = await t.db.insertInto("drafts").values({ tenant_id: T, user_id: user, mailbox_id: mb, subject: "synthetic" }).returning("id").executeTakeFirstOrThrow();
  ids.add(sendDraft.id);
  const out = await t.db.insertInto("outbox").values({ tenant_id: T, user_id: user, mailbox_id: mb, draft_id: sendDraft.id, send_at: new Date(), recipients: 1 }).returning("id").executeTakeFirstOrThrow();
  ids.add(out.id);
  // An invitation answer (TASK-063) goes with its send and its mailbox.
  const answer = await t.db.insertInto("invitation_responses").values({ tenant_id: T, user_id: user, mailbox_id: mb, event_uid: "synthetic@x", partstat: "ACCEPTED", sequence: 0, outbox_id: out.id }).returning("id").executeTakeFirstOrThrow();
  ids.add(answer.id);
  for (const kind of ["writeback.flags", "writeback.moves", "draft.append"]) {
    const j = await t.db.insertInto("mail_jobs").values({ tenant_id: T, mailbox_id: mb, kind, payload: "{}" }).returning("id").executeTakeFirstOrThrow();
    ids.add(j.id);
  }
  await t.db.insertInto("mailbox_leases").values({ mailbox_id: mb, tenant_id: T, owner: "w", expires_at: new Date(Date.now() + 60_000) }).execute();
  const cred = await t.db.selectFrom("mailboxes").select(["credential_id", "mail_server_id"]).where("id", "=", mb).executeTakeFirstOrThrow();
  ids.add(cred.credential_id!);
  return ids;
}

/** Every row of every table that has a uuid column holding one of `ids` (table → count). */
async function rowsReferencing(ids: Set<string>): Promise<Record<string, number>> {
  const list = [...ids];
  const out: Record<string, number> = {};
  const uuidCols = await t.db
    .selectFrom("information_schema.columns" as never)
    .select(["table_name" as never, "column_name" as never])
    .where("table_schema" as never, "=", "public" as never)
    .where("data_type" as never, "=", "uuid" as never)
    .execute();
  const tables = new Set(Object.keys(expectedColumns));
  for (const c of uuidCols as { table_name: string; column_name: string }[]) {
    if (!tables.has(c.table_name) || c.column_name === "tenant_id") continue;
    const n = await t.db
      .selectFrom(c.table_name as never)
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where(c.column_name as never, "in", list as never)
      .executeTakeFirstOrThrow();
    if (Number(n.n)) out[`${c.table_name}.${c.column_name}`] = (out[`${c.table_name}.${c.column_name}`] ?? 0) + Number(n.n);
  }
  // Change records name entities by id (entity_id is uuid, covered above); audit_log targets are text.
  return out;
}

describe("purgeMailboxData (TASK-023-2)", () => {
  it("removes every row of the mailbox, in batches, and nothing of other mailboxes, users or the same address elsewhere", async () => {
    const address = `shared-${randomBytes(4).toString("hex")}@test.example`;
    const removed = await createTestMailbox(t.db, { address });
    const sameUser = await createTestMailbox(t.db, { userId: await userOf(removed) });
    const otherUser = await createTestMailbox(t.db);
    // Another account's row for the same address (ADR-037: each row is its own mailbox).
    const sameAddress = await createTestMailbox(t.db, { address });
    const gone = await fill(removed, 23);
    const keep = [await fill(sameUser, 4), await fill(otherUser, 4), await fill(sameAddress, 4)];
    const before = await Promise.all(keep.map(rowsReferencing));
    expect(Object.keys(before[2]!).length).toBeGreaterThan(10);

    await t.db.updateTable("mailboxes").set({ status: "removing", credential_id: null }).where("id", "=", removed).execute();
    await t.db.deleteFrom("credentials").where("id", "in", [...gone]).execute();
    const counts = await purgeMailboxData(t.db, removed, { batch: 5 });
    expect(counts).toMatchObject({ messages: 23, threads: 23, folders: 2, drafts: 2, jobs: 3 });
    // 23 threads + 23 messages + 2 folders + 1 mailbox upsert.
    expect(counts!.changes).toBe(49);

    expect(await rowsReferencing(gone)).toEqual({
      // Only the one delete record for the clients is left.
      "changes.entity_id": 1,
    });
    expect(await t.db.selectFrom("changes").select(["entity", "op"]).where("entity_id", "=", removed).execute()).toEqual([{ entity: "mailbox", op: "delete" }]);
    expect(await Promise.all(keep.map(rowsReferencing))).toEqual(before);
    // The shared preconfigured server stays.
    expect(await t.db.selectFrom("mail_servers").select("id").execute()).not.toEqual([]);
  });

  it("deletes a manual server only when no other mailbox uses it; refuses a primary mailbox", async () => {
    const mb = await createTestMailbox(t.db);
    const server = await t.db
      .insertInto("mail_servers")
      .values({ tenant_id: T, name: `manual-${randomUUID()}`, kind: "manual", imap_host: "imap.manual.example", imap_port: 993, imap_tls: "implicit", smtp_host: "smtp.manual.example", smtp_port: 465, smtp_tls: "implicit" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.db.updateTable("mailboxes").set({ mail_server_id: server.id, manual: true, status: "removing" }).where("id", "=", mb).execute();
    await purgeMailboxData(t.db, mb);
    expect(await t.db.selectFrom("mail_servers").select("id").where("id", "=", server.id).execute()).toEqual([]);

    const primary = await createTestMailbox(t.db);
    await t.db.updateTable("mailboxes").set({ is_primary: true }).where("id", "=", primary).execute();
    await expect(purgeMailboxData(t.db, primary)).rejects.toThrow(/primary/);
    expect(await t.db.selectFrom("mailboxes").select("id").where("id", "=", primary).execute()).toHaveLength(1);

    // An earlier primary that still signs in (ADR-052): never deleted, its cache never purged as paused.
    const earlier = await createTestMailbox(t.db);
    await fill(earlier, 2);
    await t.db.updateTable("mailboxes").set({ sign_in: true, status: "auth_failed" }).where("id", "=", earlier).execute();
    expect(await purgeMailboxData(t.db, earlier, { keepMailbox: true })).toBeNull();
    expect(await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", earlier).execute()).toHaveLength(2);
    await expect(purgeMailboxData(t.db, earlier)).rejects.toThrow(/sign-in/);
    expect(await t.db.selectFrom("mailboxes").select("id").where("id", "=", earlier).execute()).toHaveLength(1);
  });

  it("keepMailbox empties the cache but keeps the row, its credential and its server; a second run finds nothing", async () => {
    const mb = await createTestMailbox(t.db);
    const ids = await fill(mb, 6);
    // keepMailbox purges only a paused mailbox (TASK-023-3).
    await t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", mb).execute();
    const counts = await purgeMailboxData(t.db, mb, { keepMailbox: true, batch: 4 });
    expect(counts).toMatchObject({ messages: 6, threads: 6, folders: 2 });
    const left = await rowsReferencing(ids);
    expect(left["mailboxes.id"]).toBe(1);
    expect(left["credentials.id"]).toBe(1);
    expect(left["messages.mailbox_id"]).toBeUndefined();
    expect(left["mailbox_leases.mailbox_id"]).toBeUndefined();
    expect(await purgeMailboxData(t.db, mb, { keepMailbox: true })).toEqual({ messages: 0, threads: 0, folders: 0, drafts: 0, jobs: 0, changes: 0 });
  });

  it("a batch locked by another purge is skipped (null), never waited for", async () => {
    const mb = await createTestMailbox(t.db);
    await fill(mb, 2);
    await t.db.transaction().execute(async (trx) => {
      await trx.selectFrom("mailboxes").select("id").where("id", "=", mb).forUpdate().execute();
      expect(await purgeMailboxData(t.db, mb)).toBeNull();
    });
    await t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", mb).execute();
    expect(await purgeMailboxData(t.db, mb, { keepMailbox: true })).toMatchObject({ messages: 2 });
  });
});
