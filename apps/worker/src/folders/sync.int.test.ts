import { migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap } from "@dt-mail/test-mail";
import type { ImapFlow } from "imapflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectMailbox, ImapConnectError } from "../imap/connect.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { IncompleteFolderListError, mapFolderList } from "./discover.js";
import { DEFAULT_PURGE_AFTER_MS, saveFolders } from "./store.js";
import { syncFolders } from "./sync.js";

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

function deps(accounts: MailboxAccount[], logs: Record<string, unknown>[] = [], connect?: typeof connectMailbox) {
  return {
    db: t.db,
    directory: new StaticMailboxDirectory(accounts),
    log: (e: Record<string, unknown>) => logs.push(e),
    ...(connect ? { connect } : {}),
  };
}

/** The Sent folders of a mailbox: [path, main | secondary]. */
async function sentRows(mailboxId: string) {
  const r = await t.db.selectFrom("folders").select(["path", "special_use_secondary"]).where("mailbox_id", "=", mailboxId).where("special_use", "=", "sent").orderBy("path").execute();
  return r.map((x) => [x.path, x.special_use_secondary ? "secondary" : "main"]);
}

async function rows(mailboxId: string) {
  return t.db
    .selectFrom("folders")
    .select(["path", "name", "parent_path", "special_use", "special_use_source", "subscribed", "selectable", "uidvalidity", "missing_since"])
    .where("mailbox_id", "=", mailboxId)
    .orderBy("path")
    .execute();
}

describe("folder discovery against Dovecot", () => {
  it("stores every folder with its role, hierarchy and subscription; a second run changes nothing", async () => {
    const user = freshUser("f008a");
    await withServer(user, async (c) => {
      await c.mailboxCreate("Projects/Alpha");
      await c.mailboxCreate("Unsubscribed");
      await c.mailboxUnsubscribe("Unsubscribed");
    });
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    const logs: Record<string, unknown>[] = [];
    const first = await syncFolders(deps([account], logs), account.mailboxId);
    expect(first).toEqual({ added: 9, updated: 0, missing: 0, removed: 0, unchanged: 0 });
    const shape = (await rows(account.mailboxId)).map((r) => [r.path, r.special_use, r.special_use_source, r.parent_path, r.subscribed, r.selectable]);
    expect(shape).toEqual([
      ["Archive", "archive", "server", null, true, true],
      ["Drafts", "drafts", "server", null, true, true],
      ["INBOX", "inbox", "name", null, true, true],
      ["Junk", "junk", "server", null, true, true],
      // Created implicitly as the parent: Dovecot lists it \NonExistent \Noselect, not subscribed.
      ["Projects", null, null, null, false, false],
      ["Projects/Alpha", null, null, "Projects", true, true],
      ["Sent", "sent", "server", null, true, true],
      ["Trash", "trash", "server", null, true, true],
      ["Unsubscribed", null, null, null, false, true],
    ]);
    expect(await syncFolders(deps([account], logs), account.mailboxId)).toEqual({ added: 0, updated: 0, missing: 0, removed: 0, unchanged: 9 });
    // Logs carry counts and ids only: no folder name, user name or password.
    const logged = JSON.stringify(logs);
    for (const secret of ["Projects", "Unsubscribed", user, account.password]) expect(logged).not.toContain(secret);
    expect(logs[0]).toMatchObject({ msg: "folders synced", mailboxId: account.mailboxId, added: 9 });
  });

  it("follows a rename and a delete on the server and keeps the sync state of untouched folders", async () => {
    const user = freshUser("f008b");
    await withServer(user, async (c) => {
      await c.mailboxCreate("Old");
      await c.mailboxCreate("Doomed");
    });
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    await syncFolders(deps([account]), account.mailboxId);
    await t.db.updateTable("folders").set({ uidvalidity: 1234 }).where("mailbox_id", "=", account.mailboxId).where("path", "=", "INBOX").execute();

    await withServer(user, async (c) => {
      await c.mailboxRename("Old", "New");
      await c.mailboxDelete("Doomed");
    });
    // First run after the change: the old folders are only marked missing.
    expect(await syncFolders(deps([account]), account.mailboxId)).toEqual({ added: 1, updated: 0, missing: 2, removed: 0, unchanged: 6 });
    expect((await rows(account.mailboxId)).filter((r) => r.missing_since).map((r) => r.path)).toEqual(["Doomed", "Old"]);
    // Still missing after the grace period: purged.
    const later = { now: new Date(Date.now() + DEFAULT_PURGE_AFTER_MS + 1000) };
    expect(await syncFolders(deps([account]), account.mailboxId, later)).toEqual({ added: 0, updated: 0, missing: 0, removed: 2, unchanged: 7 });
    const after = await rows(account.mailboxId);
    expect(after.map((r) => r.path)).toEqual(["Archive", "Drafts", "INBOX", "Junk", "New", "Sent", "Trash"]);
    expect(after.find((r) => r.path === "INBOX")!.uidvalidity).toBe("1234");
  });

  it("server without SPECIAL-USE: roles come from folder names (source name)", async () => {
    const user = freshUser("f008c");
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    // Dovecot always advertises SPECIAL-USE; hide it from imapflow so the name fallback runs on a real LIST answer.
    const withoutSpecialUse = async (a: MailboxAccount) => {
      const c = await connectMailbox(a);
      for (const cap of ["SPECIAL-USE", "XLIST", "IMAP4rev2"]) c.capabilities.delete(cap);
      return c;
    };
    await syncFolders(deps([account], [], withoutSpecialUse), account.mailboxId);
    expect((await rows(account.mailboxId)).map((r) => [r.path, r.special_use, r.special_use_source])).toEqual([
      ["Archive", "archive", "name"],
      ["Drafts", "drafts", "name"],
      ["INBOX", "inbox", "name"],
      ["Junk", "junk", "name"],
      ["Sent", "sent", "name"],
      ["Trash", "trash", "name"],
    ]);
    // The same mailbox seen again with SPECIAL-USE: the source flips to server, roles stay.
    expect(await syncFolders(deps([account]), account.mailboxId)).toMatchObject({ updated: 5, unchanged: 1, missing: 0 });
  });

  it("two concurrent runs for one mailbox store each folder once", async () => {
    const account = testAccount(freshUser("f008d"));
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    const d = deps([account]);
    const results = await Promise.all([syncFolders(d, account.mailboxId), syncFolders(d, account.mailboxId)]);
    expect(results.map((r) => r.added).sort()).toEqual([0, 6]);
    expect(await rows(account.mailboxId)).toHaveLength(6);
  });

  it("wrong password: auth error, nothing stored, no credentials in the log", async () => {
    const user = freshUser("f008e");
    const account = testAccount(user, { password: "Wrong-Marker-91c2" });
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    const logs: Record<string, unknown>[] = [];
    const error = await syncFolders(deps([account], logs), account.mailboxId).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImapConnectError);
    expect(error).toMatchObject({ kind: "auth" });
    expect(await rows(account.mailboxId)).toEqual([]);
    expect(logs).toEqual([expect.objectContaining({ msg: "folder sync failed", error: expect.stringMatching(/^ImapConnectError:auth/) })]);
    expect(JSON.stringify(logs)).not.toMatch(/Wrong-Marker|f008e/);
  });

  it("refused connection is a network error", async () => {
    const account = testAccount(freshUser("f008f"), { imap: { host: "127.0.0.1", port: 1, tls: "none" } });
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    await expect(syncFolders(deps([account]), account.mailboxId)).rejects.toMatchObject({ kind: "network", code: "ECONNREFUSED" });
  });
});

describe("saveFolders", () => {
  const base = mapFolderList([
    { path: "INBOX", name: "INBOX", delimiter: "/", parentPath: "", flags: new Set(), subscribed: true, specialUse: "\\Inbox", specialUseSource: "name" },
    { path: "Sent", name: "Sent", delimiter: "/", parentPath: "", flags: new Set(), subscribed: true, specialUse: "\\Sent", specialUseSource: "extension" },
    { path: "Sent Items", name: "Sent Items", delimiter: "/", parentPath: "", flags: new Set(), subscribed: true },
  ] as never);

  it("moves a role from one folder to another without violating one-role-per-mailbox", async () => {
    const ref = testAccount("unused");
    await createTestMailbox(t.db, { id: ref.mailboxId, tenantId: ref.tenantId });
    await saveFolders(t.db, ref, base);
    const moved = base.map((f) =>
      f.path === "Sent"
        ? { ...f, specialUse: null, specialUseSource: null, specialUseSecondary: false }
        : f.path === "Sent Items"
          ? { ...f, specialUse: "sent" as const, specialUseSource: "server" as const, specialUseSecondary: false }
          : f,
    );
    expect(await saveFolders(t.db, ref, moved)).toEqual({ added: 0, updated: 2, missing: 0, removed: 0, unchanged: 1 });
    expect(await sentRows(ref.mailboxId)).toEqual([["Sent Items", "main"]]);
    // And back: now the folder that takes the role is written before the one that loses it.
    expect(await saveFolders(t.db, ref, base)).toEqual({ added: 0, updated: 2, missing: 0, removed: 0, unchanged: 1 });
    expect(await sentRows(ref.mailboxId)).toEqual([["Sent", "main"], ["Sent Items", "secondary"]]);
  });

  it("main and secondary Sent swap in either write order; a missing secondary loses the flag (ADR-075)", async () => {
    const ref = testAccount("unused");
    await createTestMailbox(t.db, { id: ref.mailboxId, tenantId: ref.tenantId });
    await saveFolders(t.db, ref, base);
    expect(await sentRows(ref.mailboxId)).toEqual([["Sent", "main"], ["Sent Items", "secondary"]]);
    const swapped = base.map((f) => (f.specialUse === "sent" ? { ...f, specialUseSecondary: !f.specialUseSecondary } : f));
    expect(await saveFolders(t.db, ref, swapped)).toEqual({ added: 0, updated: 2, missing: 0, removed: 0, unchanged: 1 });
    expect(await sentRows(ref.mailboxId)).toEqual([["Sent", "secondary"], ["Sent Items", "main"]]);
    expect(await saveFolders(t.db, ref, base)).toEqual({ added: 0, updated: 2, missing: 0, removed: 0, unchanged: 1 });
    expect(await sentRows(ref.mailboxId)).toEqual([["Sent", "main"], ["Sent Items", "secondary"]]);
    await saveFolders(t.db, ref, base.filter((f) => f.path !== "Sent Items"));
    const gone = await t.db.selectFrom("folders").select(["special_use", "special_use_secondary"]).where("mailbox_id", "=", ref.mailboxId).where("path", "=", "Sent Items").executeTakeFirstOrThrow();
    expect(gone).toEqual({ special_use: null, special_use_secondary: false });
  });

  it("parallel saves of one mailbox are serialised: no unique violation, each folder once", async () => {
    // Warm the pool first, so the saves really overlap instead of queueing behind new connections.
    await Promise.all(Array.from({ length: 4 }, () => sql`select pg_sleep(0.05)`.execute(t.db)));
    for (let round = 0; round < 5; round++) {
      const ref = testAccount("unused");
      await createTestMailbox(t.db, { id: ref.mailboxId, tenantId: ref.tenantId });
      const runs = await Promise.allSettled(Array.from({ length: 4 }, () => saveFolders(t.db, ref, base)));
      expect(runs.filter((r) => r.status === "rejected")).toEqual([]);
      expect(await rows(ref.mailboxId)).toHaveLength(3);
    }
  });

  it("role folders the app created (ADR-044): pending ones are not missing, listed ones become ordinary rows, a clash yields the role", async () => {
    const ref = testAccount("unused");
    await createTestMailbox(t.db, { id: ref.mailboxId, tenantId: ref.tenantId });
    await saveFolders(t.db, ref, base);
    const add = (path: string, role: "trash" | "junk", state: "pending" | "refused") =>
      t.db.insertInto("folders").values({ tenant_id: ref.tenantId, mailbox_id: ref.mailboxId, path, name: path, special_use: role, special_use_source: "name", server_create: state, server_create_at: new Date() }).execute();
    await add("Trash", "trash", "pending");
    await add("Junk", "junk", "refused");
    const state = async () =>
      (await t.db.selectFrom("folders").select(["path", "special_use", "server_create", "missing_since"]).where("mailbox_id", "=", ref.mailboxId).where("path", "in", ["Trash", "Junk", "Bin"]).orderBy("path").execute()).map(
        (r) => [r.path, r.special_use, r.server_create, r.missing_since === null ? "listed" : "missing"],
      );
    // Not on the server: the pending row stays as it is; the refused one is like any unlisted folder.
    await saveFolders(t.db, ref, base);
    expect(await state()).toEqual([
      ["Junk", null, "refused", "missing"],
      ["Trash", "trash", "pending", "listed"],
    ]);
    // The server now gives \Trash to another folder: the pending row yields the role, no unique violation.
    const bin = mapFolderList([
      { path: "INBOX", name: "INBOX", delimiter: "/", parentPath: "", flags: new Set(), subscribed: true, specialUse: "\\Inbox", specialUseSource: "name" },
      { path: "Bin", name: "Bin", delimiter: "/", parentPath: "", flags: new Set(), subscribed: true, specialUse: "\\Trash", specialUseSource: "extension" },
    ] as never);
    await saveFolders(t.db, ref, [...base, ...bin.filter((f) => f.path === "Bin")]);
    expect(await state()).toEqual([
      ["Bin", "trash", null, "listed"],
      ["Junk", null, "refused", "missing"],
      ["Trash", null, "pending", "listed"],
    ]);
    // Listed by the server (created meanwhile): an ordinary row now.
    const trash = { path: "Trash", name: "Trash", parentPath: null, delimiter: "/", specialUse: null, specialUseSource: null, specialUseSecondary: false, subscribed: true, selectable: true };
    await saveFolders(t.db, ref, [...base, ...bin.filter((f) => f.path === "Bin"), trash]);
    expect(await state()).toEqual([
      ["Bin", "trash", null, "listed"],
      ["Junk", null, "refused", "missing"],
      ["Trash", null, null, "listed"],
    ]);
  });

  it("refuses a list without INBOX and keeps every stored folder", async () => {
    const ref = testAccount("unused");
    await createTestMailbox(t.db, { id: ref.mailboxId, tenantId: ref.tenantId });
    await saveFolders(t.db, ref, base);
    await expect(saveFolders(t.db, ref, [])).rejects.toThrow(IncompleteFolderListError);
    await expect(saveFolders(t.db, ref, base.filter((f) => f.path !== "INBOX"))).rejects.toThrow(IncompleteFolderListError);
    expect(await rows(ref.mailboxId)).toHaveLength(3);
  });

  it("a short LIST answer (only INBOX) deletes nothing; the full answer brings every folder back with its sync state", async () => {
    const ref = testAccount("unused");
    await createTestMailbox(t.db, { id: ref.mailboxId, tenantId: ref.tenantId });
    await saveFolders(t.db, ref, base);
    await t.db.updateTable("folders").set({ uidvalidity: 77 }).where("mailbox_id", "=", ref.mailboxId).execute();
    const short = base.filter((f) => f.path === "INBOX");
    expect(await saveFolders(t.db, ref, short)).toEqual({ added: 0, updated: 0, missing: 2, removed: 0, unchanged: 1 });
    // The Sent role is released while its folder is missing, so another folder could take it.
    expect((await rows(ref.mailboxId)).find((r) => r.path === "Sent")).toMatchObject({ special_use: null, uidvalidity: "77" });
    // Within the grace period a second short answer still deletes nothing.
    expect(await saveFolders(t.db, ref, short, { now: new Date(Date.now() + 60_000) })).toMatchObject({ missing: 2, removed: 0 });
    expect(await saveFolders(t.db, ref, base)).toEqual({ added: 0, updated: 2, missing: 0, removed: 0, unchanged: 1 });
    const back = await rows(ref.mailboxId);
    expect(back.map((r) => [r.path, r.special_use, r.uidvalidity, r.missing_since])).toEqual([
      ["INBOX", "inbox", "77", null],
      ["Sent", "sent", "77", null],
      ["Sent Items", "sent", "77", null], // a secondary Sent folder (ADR-075)
    ]);
  });

  it("touches only the given mailbox", async () => {
    const a = testAccount("unused");
    await createTestMailbox(t.db, { id: a.mailboxId, tenantId: a.tenantId });
    const b = testAccount("unused");
    await createTestMailbox(t.db, { id: b.mailboxId, tenantId: b.tenantId });
    await saveFolders(t.db, a, base);
    await saveFolders(t.db, b, base);
    await saveFolders(t.db, a, base.filter((f) => f.path !== "Sent Items"), { purgeAfterMs: 0 });
    await saveFolders(t.db, a, base.filter((f) => f.path !== "Sent Items"), { purgeAfterMs: 0 });
    expect(await rows(a.mailboxId)).toHaveLength(2);
    expect(await rows(b.mailboxId)).toHaveLength(3);
  });

  it("drops a LIST read before the api changed the folders (TASK-067): nothing undone, a later LIST is saved", async () => {
    const a = testAccount("unused");
    await createTestMailbox(t.db, { id: a.mailboxId, tenantId: a.tenantId });
    await saveFolders(t.db, a, base);
    const before = await rows(a.mailboxId);
    const listedAt = (await sql<{ now: Date }>`select now() as now`.execute(t.db)).rows[0]!.now;
    // The api renames "Sent Items" meanwhile (its row now has the new path) and stamps the mailbox.
    await t.db.updateTable("folders").set({ path: "Poslano", name: "Poslano" }).where("mailbox_id", "=", a.mailboxId).where("path", "=", "Sent Items").execute();
    await t.db.updateTable("mailboxes").set({ folders_changed_at: sql<Date>`clock_timestamp()` }).where("id", "=", a.mailboxId).execute();
    expect(await saveFolders(t.db, a, base, { listedAt, purgeAfterMs: 0 })).toEqual({ added: 0, updated: 0, missing: 0, removed: 0, unchanged: 0, stale: true });
    expect((await rows(a.mailboxId)).map((r) => r.path)).toEqual(["INBOX", "Poslano", "Sent"]);
    expect(before).toHaveLength(3);
    const later = (await sql<{ now: Date }>`select clock_timestamp() as now`.execute(t.db)).rows[0]!.now;
    const renamed = base.map((f) => (f.path === "Sent Items" ? { ...f, path: "Poslano", name: "Poslano" } : f));
    expect(await saveFolders(t.db, a, renamed, { listedAt: later })).toMatchObject({ added: 0, missing: 0, removed: 0 });
  });

  it("a folder deleted in another client turns off the rules that moved mail into it (TASK-067)", async () => {
    const a = testAccount("unused");
    await createTestMailbox(t.db, { id: a.mailboxId, tenantId: a.tenantId });
    await saveFolders(t.db, a, base);
    const folder = await t.db.selectFrom("folders").select("id").where("mailbox_id", "=", a.mailboxId).where("path", "=", "Sent Items").executeTakeFirstOrThrow();
    const { user_id } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", a.mailboxId).executeTakeFirstOrThrow();
    const rule = await t.db
      .insertInto("mail_rules")
      .values({ tenant_id: a.tenantId, user_id, mailbox_id: a.mailboxId, position: 0, from_contains: "x", move_to: "folder", folder_id: folder.id })
      .returning("id")
      .executeTakeFirstOrThrow();
    const gone = base.filter((f) => f.path !== "Sent Items");
    await saveFolders(t.db, a, gone, { purgeAfterMs: 0 });
    // Missing for now: the rule still runs (the folder may come back).
    expect(await t.db.selectFrom("mail_rules").select(["enabled", "folder_id"]).where("id", "=", rule.id).executeTakeFirstOrThrow()).toEqual({ enabled: true, folder_id: folder.id });
    expect(await saveFolders(t.db, a, gone, { purgeAfterMs: 0 })).toMatchObject({ removed: 1 });
    expect(await t.db.selectFrom("mail_rules").select(["enabled", "folder_id"]).where("id", "=", rule.id).executeTakeFirstOrThrow()).toEqual({ enabled: false, folder_id: null });
  });
});
