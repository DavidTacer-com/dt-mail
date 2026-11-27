import { migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap } from "@dt-mail/test-mail";
import type { ImapFlow } from "imapflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncFolders } from "../folders/sync.js";
import { connectMailbox } from "../imap/connect.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { syncMailboxIncremental } from "./incremental.js";
import { syncEnvelopes } from "./sync.js";

// Incremental sync against Dovecot (TASK-012-1): a second IMAP client changes the mailbox, the next pass makes the
// cache equal to the server. Synthetic mail only.

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

type Mode = "qresync" | "condstore" | "full";
const HIDE: Record<Mode, string[]> = { qresync: [], condstore: ["QRESYNC"], full: ["QRESYNC", "CONDSTORE"] };

function deps(account: MailboxAccount, mode: Mode = "qresync", logs: Record<string, unknown>[] = []) {
  return {
    db: t.db,
    directory: new StaticMailboxDirectory([account]),
    log: (e: Record<string, unknown>) => logs.push(e),
    // A server without QRESYNC / CONDSTORE: hide the capability from our code (Dovecot always offers both).
    // Without QRESYNC nothing ENABLEs it either (the server then sends EXPUNGE, not VANISHED).
    connect: async (a: MailboxAccount) => {
      const c = await connectMailbox(a, { qresync: mode === "qresync" });
      for (const cap of HIDE[mode]) c.capabilities.delete(cap);
      return c;
    },
  };
}

const raw = (id: string, subject = id) => `From: ana@dt-mail.test\r\nTo: me@dt-mail.test\r\nSubject: ${subject}\r\nMessage-ID: <${id}@dt-mail.test>\r\n\r\nBody ${id}\r\n`;

async function withServer<T>(user: string, folder: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = await connectImap(user);
  try {
    const lock = await c.getMailboxLock(folder);
    try {
      return await fn(c);
    } finally {
      lock.release();
    }
  } finally {
    await c.logout();
  }
}

/** Message-ID → sorted flags, as the server has them now. */
async function serverState(user: string, folder: string): Promise<Record<string, string>> {
  return withServer(user, folder, async (c) => {
    const out: Record<string, string> = {};
    for await (const m of c.fetch("1:*", { uid: true, flags: true, envelope: true }, { uid: true })) {
      if (m.envelope?.messageId) out[m.envelope.messageId.replace(/[<>]/g, "")] = [...(m.flags ?? [])].filter((f) => f !== "\\Recent").sort().join(" ");
    }
    return out;
  });
}

/** The same from the cache: locations of the folder with their flags. */
async function cacheState(mailboxId: string, path: string): Promise<Record<string, string>> {
  const rows = await t.db
    .selectFrom("message_locations as l")
    .innerJoin("folders as f", "f.id", "l.folder_id")
    .innerJoin("messages as m", "m.id", "l.message_id")
    .select(["m.message_id_hdr", "l.seen", "l.flagged", "l.answered", "l.draft", "l.keywords"])
    .where("f.mailbox_id", "=", mailboxId)
    .where("f.path", "=", path)
    .execute();
  const flags = (r: (typeof rows)[number]) =>
    [...(r.seen ? ["\\Seen"] : []), ...(r.flagged ? ["\\Flagged"] : []), ...(r.answered ? ["\\Answered"] : []), ...(r.draft ? ["\\Draft"] : []), ...r.keywords].sort().join(" ");
  return Object.fromEntries(rows.map((r) => [r.message_id_hdr!, flags(r)]));
}

async function setup(prefix: string, ids: string[], mode: Mode = "qresync") {
  const user = freshUser(prefix);
  await withServer(user, "INBOX", async (c) => {
    await c.mailboxCreate("Archive").catch(() => undefined);
    for (const id of ids) await c.append("INBOX", raw(id));
  });
  const account = testAccount(user);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
  await syncFolders(deps(account, mode), account.mailboxId);
  await syncEnvelopes(deps(account, mode), account.mailboxId);
  return { user, account };
}

const messageCount = async (mailboxId: string) => Number((await sql<{ n: string }>`select count(*) as n from messages where mailbox_id = ${mailboxId}`.execute(t.db)).rows[0]!.n);

describe.each(["qresync", "condstore", "full"] as const)("incremental sync (%s)", (mode) => {
  it("new mail, flag changes, keywords and expunges made by another client reach the cache; a second pass changes nothing", async () => {
    const { user, account } = await setup(`i012${mode[0]}`, ["a", "b", "c", "d", "g"], mode);
    // A flag set before the initial pass, removed later.
    await withServer(user, "INBOX", (c) => c.messageFlagsAdd({ header: { "message-id": "<g@dt-mail.test>" } }, ["\\Flagged", "$Label1"]));
    await syncMailboxIncremental(deps(account, mode), account.mailboxId);
    await withServer(user, "INBOX", async (c) => {
      await c.messageFlagsAdd({ header: { "message-id": "<a@dt-mail.test>" } }, ["\\Seen", "\\Flagged"]);
      await c.messageFlagsAdd({ header: { "message-id": "<b@dt-mail.test>" } }, ["$Forwarded"]);
      // Two adjacent UIDs at once (a VANISHED range under QRESYNC).
      await c.messageDelete({ or: [{ header: { "message-id": "<c@dt-mail.test>" } }, { header: { "message-id": "<d@dt-mail.test>" } }] });
      await c.append("INBOX", raw("e"), ["\\Seen"]);
      await c.append("INBOX", raw("f"));
      await c.messageFlagsRemove({ header: { "message-id": "<g@dt-mail.test>" } }, ["\\Flagged", "$Label1"]);
    });
    const logs: Record<string, unknown>[] = [];
    const res = await syncMailboxIncremental(deps(account, mode, logs), account.mailboxId);
    expect(res).toMatchObject({ failedFolders: 0, resets: 0, newMessages: 2, expunged: 2 });
    // Every folder took this mode's path (INBOX and Archive).
    expect(res.modes[mode]).toBe(res.folders);
    expect(res.flagChanges).toBeGreaterThanOrEqual(3);
    expect(await cacheState(account.mailboxId, "INBOX")).toEqual(await serverState(user, "INBOX"));
    expect(await messageCount(account.mailboxId)).toBe(5);
    // Threads follow: the new messages have one, the expunged one's thread is gone.
    const unthreaded = await sql<{ n: string }>`select count(*) as n from messages where mailbox_id = ${account.mailboxId} and thread_id is null`.execute(t.db);
    expect(unthreaded.rows[0]!.n).toBe("0");
    expect(Number((await sql<{ n: string }>`select count(*) as n from threads where mailbox_id = ${account.mailboxId}`.execute(t.db)).rows[0]!.n)).toBe(5);
    expect((await t.db.selectFrom("messages").select("flagged").where("mailbox_id", "=", account.mailboxId).where("message_id_hdr", "=", "g@dt-mail.test").executeTakeFirstOrThrow()).flagged).toBe(false);
    // Logs carry ids and counts only.
    expect(JSON.stringify(logs)).not.toMatch(/dt-mail\.test|Body/);

    const seq = (await sql<{ s: string | null }>`select max(seq)::text as s from changes`.execute(t.db)).rows[0]!.s;
    expect(await syncMailboxIncremental(deps(account, mode), account.mailboxId)).toMatchObject({ newMessages: 0, flagChanges: 0, expunged: 0 });
    expect((await sql<{ s: string | null }>`select max(seq)::text as s from changes`.execute(t.db)).rows[0]!.s).toBe(seq);
  });

  it("a message moved to another folder keeps its row: the location moves, nothing is duplicated or lost", async () => {
    const { user, account } = await setup(`m012${mode[0]}`, ["x", "y"], mode);
    const before = await t.db.selectFrom("messages").select(["id", "message_id_hdr"]).where("mailbox_id", "=", account.mailboxId).execute();
    await withServer(user, "INBOX", async (c) => {
      await c.messageMove({ header: { "message-id": "<x@dt-mail.test>" } }, "Archive");
    });
    await syncMailboxIncremental(deps(account, mode), account.mailboxId);
    expect(Object.keys(await cacheState(account.mailboxId, "INBOX"))).toEqual(["y@dt-mail.test"]);
    expect(Object.keys(await cacheState(account.mailboxId, "Archive"))).toEqual(["x@dt-mail.test"]);
    const after = await t.db.selectFrom("messages").select(["id", "message_id_hdr"]).where("mailbox_id", "=", account.mailboxId).execute();
    // New mail of every folder is stored before any expunge: x gets its Archive location first and keeps its row.
    expect(after.map((r) => r.message_id_hdr).sort()).toEqual(["x@dt-mail.test", "y@dt-mail.test"]);
    for (const id of ["x@dt-mail.test", "y@dt-mail.test"]) expect(after.find((r) => r.message_id_hdr === id)!.id).toBe(before.find((r) => r.message_id_hdr === id)!.id);
  });
});

describe("incremental sync: safety", () => {
  it("QRESYNC: mail stored by a crashed pass and then expunged is removed (VANISHED above the stored UIDNEXT)", async () => {
    const { user, account } = await setup("v012", ["v1"]);
    await withServer(user, "INBOX", async (c) => {
      for (const id of ["v2", "v3"]) await c.append("INBOX", raw(id));
    });
    // Crash after phase A stored the new mail, before phase B advanced the folder.
    const crashing = {
      ...deps(account),
      connect: async (a: MailboxAccount) => {
        const c = await connectMailbox(a);
        let opens = 0;
        const lock = c.getMailboxLock.bind(c);
        c.getMailboxLock = ((path: string, opts: never) => {
          if (path === "INBOX" && ++opens > 1) throw Object.assign(new Error("connection lost"), { code: "NoConnection" });
          return lock(path, opts);
        }) as typeof c.getMailboxLock;
        return c;
      },
    };
    await syncMailboxIncremental(crashing, account.mailboxId).catch(() => undefined);
    expect(await messageCount(account.mailboxId)).toBe(3);
    await withServer(user, "INBOX", (c) => c.messageDelete({ header: { "message-id": "<v2@dt-mail.test>" } }));
    const res = await syncMailboxIncremental(deps(account), account.mailboxId);
    expect(res.modes.qresync).toBe(res.folders);
    await syncMailboxIncremental(deps(account), account.mailboxId);
    expect(await cacheState(account.mailboxId, "INBOX")).toEqual(await serverState(user, "INBOX"));
  });

  it("a HIGHESTMODSEQ below the stored one (index rebuild): the pass does a full diff and stores the server's value", async () => {
    const { user, account } = await setup("h012", ["h1", "h2"]);
    await syncMailboxIncremental(deps(account), account.mailboxId);
    const inbox = () => t.db.selectFrom("folders").select(["id", "highestmodseq"]).where("mailbox_id", "=", account.mailboxId).where("special_use", "=", "inbox").executeTakeFirstOrThrow();
    const real = (await inbox()).highestmodseq!;
    await t.db.updateTable("folders").set({ highestmodseq: String(BigInt(real) + 1000n) }).where("id", "=", (await inbox()).id).execute();
    await withServer(user, "INBOX", async (c) => {
      await c.messageFlagsAdd({ header: { "message-id": "<h1@dt-mail.test>" } }, ["\\Seen"]);
      await c.messageDelete({ header: { "message-id": "<h2@dt-mail.test>" } });
    });
    const res = await syncMailboxIncremental(deps(account), account.mailboxId);
    expect(res.modes.full).toBeGreaterThanOrEqual(1);
    expect(await cacheState(account.mailboxId, "INBOX")).toEqual(await serverState(user, "INBOX"));
    expect(BigInt((await inbox()).highestmodseq!)).toBeLessThan(BigInt(real) + 1000n);
  });

  it("a UIDVALIDITY change resets the folder and the initial pass rebuilds it without duplicates", async () => {
    const { user, account } = await setup("u012", ["p", "q", "r"]);
    // Recreate INBOX's contents under a new UIDVALIDITY is not possible for INBOX on Dovecot; simulate the server change
    // by storing a different UIDVALIDITY (the server's one is then "new").
    await t.db.updateTable("folders").set({ uidvalidity: "1" }).where("mailbox_id", "=", account.mailboxId).where("special_use", "=", "inbox").execute();
    const res = await syncMailboxIncremental(deps(account), account.mailboxId);
    expect(res.resets).toBe(1);
    expect(await cacheState(account.mailboxId, "INBOX")).toEqual({});
    await syncEnvelopes(deps(account), account.mailboxId);
    expect(await cacheState(account.mailboxId, "INBOX")).toEqual(await serverState(user, "INBOX"));
    expect(await messageCount(account.mailboxId)).toBe(3);
  });

  it("a failing UID SEARCH (truncated answer) deletes nothing and does not advance the folder", async () => {
    const { user, account } = await setup("s012", ["s1", "s2", "s3"], "full");
    await withServer(user, "INBOX", (c) => c.messageDelete({ header: { "message-id": "<s2@dt-mail.test>" } }));
    const folderBefore = await t.db.selectFrom("folders").select(["uidnext", "last_synced_at"]).where("mailbox_id", "=", account.mailboxId).where("special_use", "=", "inbox").executeTakeFirstOrThrow();
    const broken = {
      ...deps(account, "full"),
      connect: async (a: MailboxAccount) => {
        const c = await deps(account, "full").connect(a);
        // An answer the strict parser would reject: the search fails instead of looking like an empty folder.
        c.search = async () => {
          throw Object.assign(new Error("Invalid SEARCH response"), { code: "InvalidSearchResponse" });
        };
        return c;
      },
    };
    const res = await syncMailboxIncremental(broken, account.mailboxId);
    expect(res.failedFolders).toBeGreaterThanOrEqual(1);
    expect(Object.keys(await cacheState(account.mailboxId, "INBOX")).sort()).toEqual(["s1@dt-mail.test", "s2@dt-mail.test", "s3@dt-mail.test"]);
    const folderAfter = await t.db.selectFrom("folders").select(["uidnext", "last_synced_at"]).where("mailbox_id", "=", account.mailboxId).where("special_use", "=", "inbox").executeTakeFirstOrThrow();
    expect(folderAfter).toEqual(folderBefore);
    // The next healthy pass applies the expunge.
    await syncMailboxIncremental(deps(account, "full"), account.mailboxId);
    expect(await cacheState(account.mailboxId, "INBOX")).toEqual(await serverState(user, "INBOX"));
  });

  it("a crash after new mail was stored but before the folder advanced: the repeated pass stores nothing twice", async () => {
    const { user, account } = await setup("k012", ["k1"]);
    await withServer(user, "INBOX", async (c) => {
      for (const id of ["k2", "k3", "k4"]) await c.append("INBOX", raw(id));
    });
    // Batches of 1; the crash hits right after the second committed batch (the folder never advances).
    const crashing = {
      ...deps(account),
      connect: async (a: MailboxAccount) => {
        const c = await connectMailbox(a);
        const fetch = c.fetch.bind(c);
        let envelopeFetches = 0;
        c.fetch = ((range: unknown, query: { envelope?: boolean }, opts: unknown) => {
          if (query.envelope && ++envelopeFetches > 2) throw Object.assign(new Error("connection lost"), { code: "NoConnection" });
          return fetch(range as string, query as never, opts as never);
        }) as typeof c.fetch;
        return c;
      },
    };
    await syncMailboxIncremental(crashing, account.mailboxId, { batchSize: 1 }).catch(() => undefined);
    expect(await messageCount(account.mailboxId)).toBe(3);
    await syncMailboxIncremental(deps(account), account.mailboxId);
    expect(await messageCount(account.mailboxId)).toBe(4);
    expect(await cacheState(account.mailboxId, "INBOX")).toEqual(await serverState(user, "INBOX"));
  });
});
