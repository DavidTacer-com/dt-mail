import { migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { buildFixtureMailbox, bulkImportInbox, connectImap, FIXTURE_USERS } from "@dt-mail/test-mail";
import type { ImapFlow } from "imapflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { syncFolders } from "../folders/sync.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { ENVELOPE_QUERY, envelopeRow } from "./parse.js";
import { beginFolderPass, FolderChangedError, lockMailboxShared, storeEnvelopeBatch } from "./store.js";
import { syncEnvelopes, type EnvelopeSyncOptions } from "./sync.js";

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

async function withServer<T>(user: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = await connectImap(user);
  try {
    return await fn(c);
  } finally {
    await c.logout();
  }
}

function deps(account: MailboxAccount, logs: Record<string, unknown>[] = []) {
  return { db: t.db, directory: new StaticMailboxDirectory([account]), log: (e: Record<string, unknown>) => logs.push(e) };
}

/** Folder discovery + envelope sync, as the worker will run them. */
async function syncAll(account: MailboxAccount, options: EnvelopeSyncOptions = {}, logs: Record<string, unknown>[] = []) {
  await syncFolders(deps(account, logs), account.mailboxId);
  return syncEnvelopes(deps(account, logs), account.mailboxId, options);
}

async function counts(mailboxId: string) {
  const r = await sql<{ messages: string; locations: string; distinct_keys: string }>`
    select (select count(*) from messages where mailbox_id = ${mailboxId}) as messages,
           (select count(*) from message_locations l join folders f on f.id = l.folder_id where f.mailbox_id = ${mailboxId}) as locations,
           (select count(distinct identity_key) from messages where mailbox_id = ${mailboxId}) as distinct_keys`.execute(t.db);
  const row = r.rows[0]!;
  return { messages: Number(row.messages), locations: Number(row.locations), distinctKeys: Number(row.distinct_keys) };
}

async function seedFixtures(user: string): Promise<void> {
  await withServer(user, async (c) => {
    await c.mailboxCreate("Projects/Alpha");
    for (const m of buildFixtureMailbox(FIXTURE_USERS[0])) await c.append(m.folder, m.raw, m.flags, m.date);
  });
}

describe("initial envelope sync against Dovecot", () => {
  it("stores the fixture mailbox: folders, flags, addresses, references, attachments, UTF-8 subject", async () => {
    const user = freshUser("e009a");
    await seedFixtures(user);
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    const logs: Record<string, unknown>[] = [];
    const result = await syncAll(account, {}, logs);
    expect(result).toMatchObject({ messages: 8, locations: 8, resets: 0 });

    const rows = await t.db
      .selectFrom("messages as m")
      .innerJoin("message_locations as l", "l.message_id", "m.id")
      .innerJoin("folders as f", "f.id", "l.folder_id")
      .select(["f.path", "m.message_id_hdr", "m.subject", "m.seen", "m.flagged", "m.has_attachments", "m.in_reply_to", "m.references", "m.from_addrs", "m.sent_at"])
      .where("m.mailbox_id", "=", account.mailboxId)
      .execute();
    const byId = (s: string) => rows.find((r) => r.message_id_hdr?.startsWith(`${s}.`))!;
    expect(rows.filter((r) => r.path === "INBOX")).toHaveLength(6);
    expect(rows.filter((r) => !r.seen)).toHaveLength(3);
    expect(rows.filter((r) => r.flagged).map((r) => r.subject)).toEqual(["Weekly notes"]);
    expect(byId("order-list").has_attachments).toBe(true);
    expect(byId("weekly-notes").has_attachments).toBe(false); // inline image with Content-ID only
    expect(byId("cestitke").subject).toBe("Čestitke ob šestici");
    expect(byId("thread-3").in_reply_to).toMatch(/^thread-2\./);
    expect(byId("thread-3").references.map((r) => r.split(".")[0])).toEqual(["thread-1", "thread-2"]);
    expect(byId("thread-2").path).toBe("Sent");
    expect(byId("alpha-kickoff").path).toBe("Projects/Alpha");
    expect(byId("welcome").from_addrs[0]!.address).toBe("bob@dt-mail.test");
    expect(byId("welcome").sent_at).toEqual(new Date(Date.UTC(2026, 10, 2, 8)));

    const folders = await t.db.selectFrom("folders").select(["path", "selectable", "initial_synced_at", "uidvalidity", "uidnext"]).where("mailbox_id", "=", account.mailboxId).execute();
    expect(folders.filter((f) => f.selectable).every((f) => f.initial_synced_at && f.uidvalidity && f.uidnext)).toBe(true);
    // "Projects" exists only as the parent of Projects/Alpha (\Noselect): never selected, no sync state.
    expect(folders.find((f) => f.path === "Projects")).toMatchObject({ selectable: false, uidvalidity: null, initial_synced_at: null });
    // A second run finds every folder done and stores nothing.
    expect(await syncEnvelopes(deps(account), account.mailboxId)).toMatchObject({ folders: 0, messages: 0, locations: 0 });
    expect(await counts(account.mailboxId)).toEqual({ messages: 8, locations: 8, distinctKeys: 8 });

    // Logs: counts only. No subject, address or user name.
    const logged = JSON.stringify(logs);
    for (const s of ["Weekly", "Čestitke", "bob@", user]) expect(logged).not.toContain(s);
  });

  it("one message in two folders is one row with two locations; flags combine", async () => {
    const user = freshUser("e009b");
    const raw = "From: a@dt-mail.test\r\nSubject: Twice\r\nMessage-ID: <twice@dt-mail.test>\r\n\r\nBody\r\n";
    await withServer(user, async (c) => {
      await c.append("INBOX", raw, []);
      await c.append("Archive", raw, ["\\Seen", "\\Flagged"]);
      await c.append("INBOX", "From: a@dt-mail.test\r\nSubject: No id\r\nDate: Mon, 2 Nov 2026 10:00:00 +0000\r\n\r\nx\r\n", ["\\Seen"]);
    });
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    expect(await syncAll(account)).toMatchObject({ messages: 2, locations: 3 });
    const msgs = await t.db.selectFrom("messages").select(["identity_key", "seen", "flagged"]).where("mailbox_id", "=", account.mailboxId).orderBy("identity_key").execute();
    expect(msgs).toEqual([
      { identity_key: expect.stringMatching(/^h:[0-9a-f]{64}$/), seen: true, flagged: false },
      // Unseen in INBOX → unread; flagged in Archive → starred.
      { identity_key: "m:twice@dt-mail.test", seen: false, flagged: true },
    ]);
  });

  it(
    "10k messages: newest first in batches of 500; a run stopped mid-way resumes without duplicates",
    async () => {
      const user = freshUser("e009c");
      const base = Date.UTC(2025, 0, 1);
      bulkImportInbox(
        user,
        Array.from({ length: 10_000 }, (_, i) => ({
          raw: `From: bulk@dt-mail.test\r\nSubject: Bulk ${i}\r\nMessage-ID: <bulk-${i}@dt-mail.test>\r\n\r\nBody ${i}\r\n`,
          date: new Date(base + i * 60_000),
        })),
      );
      const account = testAccount(user);
      await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
      await syncFolders(deps(account), account.mailboxId);

      // Run 1 "crashes" after its third committed batch.
      const firstBatches: number[] = [];
      const crash = new Error("simulated crash");
      const started = Date.now();
      await expect(
        syncEnvelopes(deps(account), account.mailboxId, {
          onBatch: (b) => {
            firstBatches.push(b.floor);
            if (b.batch === 3) throw crash;
          },
        }),
      ).rejects.toBe(crash);
      // Newest first: batch 1 holds UIDs 9501..10000 (floor 9501), then 9001.., 8501..
      expect(firstBatches).toEqual([9501, 9001, 8501]);
      expect(await counts(account.mailboxId)).toEqual({ messages: 1500, locations: 1500, distinctKeys: 1500 });
      const newest = await t.db.selectFrom("messages").select("subject").where("mailbox_id", "=", account.mailboxId).orderBy("received_at", "desc").limit(1).executeTakeFirstOrThrow();
      expect(newest.subject).toBe("Bulk 9999");

      // Run 2 resumes below UID 8501 and finishes.
      const second = await syncEnvelopes(deps(account), account.mailboxId);
      expect(second).toMatchObject({ batches: 17, messages: 8500, locations: 8500 });
      expect(await counts(account.mailboxId)).toEqual({ messages: 10_000, locations: 10_000, distinctKeys: 10_000 });
      const inbox = await t.db.selectFrom("folders").select(["initial_sync_floor", "initial_synced_at"]).where("mailbox_id", "=", account.mailboxId).where("path", "=", "INBOX").executeTakeFirstOrThrow();
      expect(inbox).toMatchObject({ initial_sync_floor: "1", initial_synced_at: expect.any(Date) });
      console.info(`10k envelope sync: ${Date.now() - started} ms (both runs)`);
    },
    120_000,
  );

  it("the same batch stored twice (crash after commit, before the next fetch) changes nothing", async () => {
    const user = freshUser("e009g");
    await seedFixtures(user);
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    await syncFolders(deps(account), account.mailboxId);
    const inbox = await t.db.selectFrom("folders").select("id").where("mailbox_id", "=", account.mailboxId).where("path", "=", "INBOX").executeTakeFirstOrThrow();
    const rows = await withServer(user, async (c) => {
      const lock = await c.getMailboxLock("INBOX", { readOnly: true });
      try {
        const out = [];
        for await (const m of c.fetch("1:*", ENVELOPE_QUERY, { uid: true })) out.push(envelopeRow(m));
        const snap = { uidvalidity: c.mailbox ? c.mailbox.uidValidity.toString() : "", uidnext: String(c.mailbox ? c.mailbox.uidNext : 1), highestmodseq: null };
        await beginFolderPass(t.db, account, inbox.id, snap);
        return { out, uidvalidity: snap.uidvalidity };
      } finally {
        lock.release();
      }
    });
    const first = await storeEnvelopeBatch(t.db, account, { id: inbox.id, uidvalidity: rows.uidvalidity }, rows.out, 1);
    const again = await storeEnvelopeBatch(t.db, account, { id: inbox.id, uidvalidity: rows.uidvalidity }, rows.out, 1);
    expect(first).toMatchObject({ messages: 6, locations: 6 });
    expect(again).toMatchObject({ messages: 0, locations: 6 });
    expect(await counts(account.mailboxId)).toEqual({ messages: 6, locations: 6, distinctKeys: 6 });
    // A batch for an older UIDVALIDITY is refused as a whole.
    await expect(storeEnvelopeBatch(t.db, account, { id: inbox.id, uidvalidity: "1" }, rows.out, 1)).rejects.toThrow(FolderChangedError);
  });

  it("two workers syncing the same mailbox at once store nothing twice", async () => {
    const user = freshUser("e009d");
    await seedFixtures(user);
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    await syncFolders(deps(account), account.mailboxId);
    // Two runs at once on the same mailbox, small batches to interleave them.
    const runs = await Promise.allSettled([
      syncEnvelopes(deps(account), account.mailboxId, { batchSize: 1 }),
      syncEnvelopes(deps(account), account.mailboxId, { batchSize: 1 }),
    ]);
    expect(runs.filter((r) => r.status === "rejected")).toEqual([]);
    expect(await counts(account.mailboxId)).toEqual({ messages: 8, locations: 8, distinctKeys: 8 });
  });

  it("UIDVALIDITY change: the folder's locations are dropped and rebuilt, no duplicate messages", async () => {
    const user = freshUser("e009e");
    await seedFixtures(user);
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    await syncAll(account);
    // Pretend the server renumbered INBOX: our stored UIDVALIDITY no longer matches.
    await t.db.updateTable("folders").set({ uidvalidity: 1 }).where("mailbox_id", "=", account.mailboxId).where("path", "=", "INBOX").execute();
    await t.db.updateTable("message_locations").set({ uid: sql`uid + 1000` }).where("folder_id", "=", sql<string>`(select id from folders where mailbox_id = ${account.mailboxId} and path = 'INBOX')`).execute();
    await t.db.updateTable("folders").set({ initial_synced_at: null }).where("mailbox_id", "=", account.mailboxId).where("path", "=", "INBOX").execute();

    const result = await syncEnvelopes(deps(account), account.mailboxId);
    expect(result).toMatchObject({ resets: 1, messages: 6, locations: 6 });
    expect(await counts(account.mailboxId)).toEqual({ messages: 8, locations: 8, distinctKeys: 8 });
    const uids = await t.db.selectFrom("message_locations as l").innerJoin("folders as f", "f.id", "l.folder_id").select("l.uid").where("f.mailbox_id", "=", account.mailboxId).where("f.path", "=", "INBOX").execute();
    expect(uids.every((u) => Number(u.uid) < 1000)).toBe(true);
  });

  it("hostile headers (NUL, lone surrogate, huge multibyte Message-ID) are stored cleaned and do not block the folder", async () => {
    const user = freshUser("e009h");
    const b64 = (s: Buffer) => s.toString("base64");
    const poison = [
      "From: a@dt-mail.test\r\nSubject: =?utf-8?Q?a=00b?=\r\nMessage-ID: <p1@dt-mail.test>\r\n\r\nx\r\n",
      "From: =?utf-8?Q?A=00?= <a@dt-mail.test>\r\nSubject: p2\r\nMessage-ID: <p2@dt-mail.test>\r\n\r\nx\r\n",
      `From: =?utf-16be?B?${b64(Buffer.from([0xd8, 0x00, 0x00, 0x41]))}?= <a@dt-mail.test>\r\nSubject: p3\r\nMessage-ID: <p3@dt-mail.test>\r\n\r\nx\r\n`,
      `From: a@dt-mail.test\r\nSubject: p4\r\nMessage-ID: <=?utf-8?B?${b64(Buffer.from("龍".repeat(330)))}?=@h>\r\n\r\nx\r\n`,
      "From: a@dt-mail.test\r\nSubject: fine\r\nMessage-ID: <ok@dt-mail.test>\r\n\r\nx\r\n",
    ];
    await withServer(user, async (c) => {
      for (const raw of poison) await c.append("INBOX", raw, []);
    });
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    const result = await syncAll(account);
    expect(result).toMatchObject({ messages: 5, locations: 5, skipped: 0, failedFolders: 0 });
    const subjects = await t.db.selectFrom("messages").select("subject").where("mailbox_id", "=", account.mailboxId).orderBy("subject").execute();
    expect(subjects.map((s) => s.subject)).toEqual(["ab", "fine", "p2", "p3", "p4"]);
  });

  it("a UIDVALIDITY reset of one folder never deletes a message a concurrent batch is giving a location elsewhere", async () => {
    const user = freshUser("e009i");
    await withServer(user, (c) => c.append("Archive", "From: a@dt-mail.test\r\nSubject: Shared\r\nMessage-ID: <shared@dt-mail.test>\r\n\r\nx\r\n", []));
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    await syncAll(account);
    const folderId = async (path: string) =>
      (await t.db.selectFrom("folders").select("id").where("mailbox_id", "=", account.mailboxId).where("path", "=", path).executeTakeFirstOrThrow()).id;
    const archive = await folderId("Archive");
    const inbox = await folderId("INBOX");
    const msg = (await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", account.mailboxId).executeTakeFirstOrThrow()).id;
    await t.db.updateTable("folders").set({ uidvalidity: 1 }).where("id", "=", archive).execute();

    // Transaction B does what a batch of INBOX does for this message: shared mailbox lock, new location, then commit.
    let inserted!: () => void;
    const locationWritten = new Promise<void>((r) => (inserted = r));
    const batch = t.db.transaction().execute(async (trx) => {
      await lockMailboxShared(trx, account.mailboxId);
      await trx.insertInto("message_locations").values({ folder_id: inbox, uid: 999, tenant_id: account.tenantId, message_id: msg }).execute();
      inserted();
      await sql`select pg_sleep(0.3)`.execute(trx);
    });
    await locationWritten;
    // Transaction A: reset of Archive (drops its locations, deletes orphans) while B is still open.
    const reset = beginFolderPass(t.db, account, archive, { uidvalidity: "2", uidnext: "5", highestmodseq: null });
    await Promise.all([batch, reset]);
    const left = await t.db.selectFrom("message_locations").select(["folder_id", "uid"]).where("message_id", "=", msg).execute();
    expect(left).toEqual([{ folder_id: inbox, uid: "999" }]);
  });

  it("flags are recomputed when a folder goes; a sent copy is no draft because an older copy sits in Drafts", async () => {
    const user = freshUser("e009j");
    const raw = (id: string) => `From: a@dt-mail.test\r\nSubject: ${id}\r\nMessage-ID: <${id}@dt-mail.test>\r\n\r\nx\r\n`;
    await withServer(user, async (c) => {
      await c.mailboxCreate("Old");
      await c.append("Old", raw("m"), []);
      await c.append("Archive", raw("m"), ["\\Seen"]);
      await c.append("Drafts", raw("d"), ["\\Draft", "\\Seen"]);
      await c.append("Sent", raw("d"), ["\\Seen"]);
    });
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    await syncAll(account);
    const flags = () => t.db.selectFrom("messages").select(["subject", "seen", "draft"]).where("mailbox_id", "=", account.mailboxId).orderBy("subject").execute();
    expect(await flags()).toEqual([
      { subject: "d", seen: true, draft: false },
      { subject: "m", seen: false, draft: false },
    ]);
    await withServer(user, (c) => c.mailboxDelete("Old"));
    await syncFolders(deps(account), account.mailboxId);
    await syncFolders(deps(account), account.mailboxId, { now: new Date(Date.now() + 11 * 60_000) });
    expect((await flags()).find((m) => m.subject === "m")).toEqual({ subject: "m", seen: true, draft: false });
  });

  it("a folder purged by folder discovery takes its locations and orphaned messages along", async () => {
    const user = freshUser("e009f");
    await seedFixtures(user);
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    await syncAll(account);
    await withServer(user, (c) => c.mailboxDelete("Projects/Alpha"));
    await syncFolders(deps(account), account.mailboxId);
    expect(await counts(account.mailboxId)).toEqual({ messages: 8, locations: 8, distinctKeys: 8 }); // grace period
    await syncFolders(deps(account), account.mailboxId, { now: new Date(Date.now() + 11 * 60_000) });
    expect(await counts(account.mailboxId)).toEqual({ messages: 7, locations: 7, distinctKeys: 7 });
  });
});
