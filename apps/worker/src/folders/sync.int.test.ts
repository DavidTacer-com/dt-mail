import { migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap } from "@dt-mail/test-mail";
import type { ImapFlow } from "imapflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectMailbox, ImapConnectError } from "../imap/connect.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { IncompleteFolderListError, mapFolderList } from "./discover.js";
import { saveFolders } from "./store.js";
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

async function rows(mailboxId: string) {
  return t.db
    .selectFrom("folders")
    .select(["path", "name", "parent_path", "special_use", "special_use_source", "subscribed", "selectable", "uidvalidity"])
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
    const logs: Record<string, unknown>[] = [];
    const first = await syncFolders(deps([account], logs), account.mailboxId);
    expect(first).toEqual({ added: 9, updated: 0, removed: 0, unchanged: 0 });
    expect((await rows(account.mailboxId)).map((r) => [r.path, r.special_use, r.special_use_source, r.parent_path, r.subscribed])).toEqual([
      ["Archive", "archive", "server", null, true],
      ["Drafts", "drafts", "server", null, true],
      ["INBOX", "inbox", "name", null, true],
      ["Junk", "junk", "server", null, true],
      ["Projects", null, null, null, false], // created implicitly as the parent, not subscribed
      ["Projects/Alpha", null, null, "Projects", true],
      ["Sent", "sent", "server", null, true],
      ["Trash", "trash", "server", null, true],
      ["Unsubscribed", null, null, null, false],
    ]);
    expect(await syncFolders(deps([account], logs), account.mailboxId)).toEqual({ added: 0, updated: 0, removed: 0, unchanged: 9 });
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
    await syncFolders(deps([account]), account.mailboxId);
    await t.db.updateTable("folders").set({ uidvalidity: 1234 }).where("mailbox_id", "=", account.mailboxId).where("path", "=", "INBOX").execute();

    await withServer(user, async (c) => {
      await c.mailboxRename("Old", "New");
      await c.mailboxDelete("Doomed");
    });
    expect(await syncFolders(deps([account]), account.mailboxId)).toEqual({ added: 1, updated: 0, removed: 2, unchanged: 6 });
    const after = await rows(account.mailboxId);
    expect(after.map((r) => r.path)).toEqual(["Archive", "Drafts", "INBOX", "Junk", "New", "Sent", "Trash"]);
    expect(after.find((r) => r.path === "INBOX")!.uidvalidity).toBe("1234");
  });

  it("server without SPECIAL-USE: roles come from folder names (source name)", async () => {
    const user = freshUser("f008c");
    const account = testAccount(user);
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
    expect(await syncFolders(deps([account]), account.mailboxId)).toMatchObject({ updated: 5, unchanged: 1 });
  });

  it("two concurrent runs for one mailbox store each folder once", async () => {
    const account = testAccount(freshUser("f008d"));
    const d = deps([account]);
    const results = await Promise.all([syncFolders(d, account.mailboxId), syncFolders(d, account.mailboxId)]);
    expect(results.map((r) => r.added).sort()).toEqual([0, 6]);
    expect(await rows(account.mailboxId)).toHaveLength(6);
  });

  it("wrong password: auth error, nothing stored, no credentials in the log", async () => {
    const user = freshUser("f008e");
    const account = testAccount(user, { password: "Wrong-Marker-91c2" });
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
    await saveFolders(t.db, ref, base);
    const moved = base.map((f) =>
      f.path === "Sent" ? { ...f, specialUse: null, specialUseSource: null } : f.path === "Sent Items" ? { ...f, specialUse: "sent" as const, specialUseSource: "server" as const } : f,
    );
    expect(await saveFolders(t.db, ref, moved)).toEqual({ added: 0, updated: 2, removed: 0, unchanged: 1 });
    expect((await rows(ref.mailboxId)).filter((r) => r.special_use === "sent").map((r) => r.path)).toEqual(["Sent Items"]);
    // And back: now the folder that takes the role is written before the one that loses it.
    expect(await saveFolders(t.db, ref, base)).toEqual({ added: 0, updated: 2, removed: 0, unchanged: 1 });
    expect((await rows(ref.mailboxId)).filter((r) => r.special_use === "sent").map((r) => r.path)).toEqual(["Sent"]);
  });

  it("parallel saves of one mailbox are serialised: no unique violation, each folder once", async () => {
    // Warm the pool first, so the saves really overlap instead of queueing behind new connections.
    await Promise.all(Array.from({ length: 4 }, () => sql`select pg_sleep(0.05)`.execute(t.db)));
    for (let round = 0; round < 5; round++) {
      const ref = testAccount("unused");
      const runs = await Promise.allSettled(Array.from({ length: 4 }, () => saveFolders(t.db, ref, base)));
      expect(runs.filter((r) => r.status === "rejected")).toEqual([]);
      expect(await rows(ref.mailboxId)).toHaveLength(3);
    }
  });

  it("refuses a list without INBOX and keeps every stored folder", async () => {
    const ref = testAccount("unused");
    await saveFolders(t.db, ref, base);
    await expect(saveFolders(t.db, ref, [])).rejects.toThrow(IncompleteFolderListError);
    await expect(saveFolders(t.db, ref, base.filter((f) => f.path !== "INBOX"))).rejects.toThrow(IncompleteFolderListError);
    expect(await rows(ref.mailboxId)).toHaveLength(3);
  });

  it("touches only the given mailbox", async () => {
    const a = testAccount("unused");
    const b = testAccount("unused");
    await saveFolders(t.db, a, base);
    await saveFolders(t.db, b, base);
    await saveFolders(t.db, a, base.filter((f) => f.path !== "Sent Items"));
    expect(await rows(a.mailboxId)).toHaveLength(2);
    expect(await rows(b.mailboxId)).toHaveLength(3);
  });
});
