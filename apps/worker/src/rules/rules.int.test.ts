import { applyLocalMoves, migrateToLatest, queueRuleBackfill, RULES_APPLY, type RuleMove } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap } from "@dt-mail/test-mail";
import type { ImapFlow } from "imapflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncMailboxIncremental } from "../envelopes/incremental.js";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { runNextJob, type RunnerDeps } from "../jobs/runner.js";
import { freshUser, testAccount } from "../sync.test-util.js";

// Rules and blocked senders against Dovecot (TASK-060, ADR-079): a decision is taken when new mail is stored in the
// Inbox, applied locally at once and written to the server by the move / flag jobs (checked with a second IMAP client),
// once per message; never for the initial pass, the user's own mail or mail moved back to the Inbox. Synthetic mail only.

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const raw = (id: string, o: { from?: string; to?: string; subject?: string } = {}) =>
  `From: ${o.from ?? '"Bor Kos" <bor@shop.example.test>'}\r\nTo: ${o.to ?? "me@example.test"}\r\nSubject: ${o.subject ?? `Zadeva ${id}`}\r\nMessage-ID: <${id}@example.test>\r\n\r\nBody ${id}\r\n`;

async function onServer<T>(user: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = await connectImap(user);
  try {
    return await fn(c);
  } finally {
    await c.logout();
  }
}

interface Setup {
  user: string;
  account: MailboxAccount;
  userId: string;
  deps: RunnerDeps & { db: TestDatabase["db"] };
  folder: (path: string) => Promise<string>;
}

/** A synced mailbox (address = the IMAP user) with the given folders on the server and one old Inbox message. */
async function setup(prefix: string, folders: string[] = []): Promise<Setup> {
  // Jobs of earlier tests (other mailboxes) must not be claimed here.
  await t.db.updateTable("mail_jobs").set({ state: "done" }).where("state", "in", ["queued", "running"]).execute();
  const user = freshUser(prefix);
  await onServer(user, async (c) => {
    for (const f of folders) await c.mailboxCreate(f).catch(() => undefined);
    await c.append("INBOX", raw(`${prefix}-old`));
  });
  const account = testAccount(user);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId, address: user });
  const { user_id: userId } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", account.mailboxId).executeTakeFirstOrThrow();
  const deps = { db: t.db, directory: new StaticMailboxDirectory([account]), log: () => {} };
  await syncFolders(deps, account.mailboxId);
  await syncEnvelopes(deps, account.mailboxId);
  await syncMailboxIncremental(deps, account.mailboxId);
  const folder = async (path: string) => (await t.db.selectFrom("folders").select("id").where("mailbox_id", "=", account.mailboxId).where("path", "=", path).executeTakeFirstOrThrow()).id;
  return { user, account, userId, deps, folder };
}

let position = 0;
async function rule(s: Setup, r: { from?: string; to?: string; subject?: string; hasAttachment?: boolean; markRead?: boolean; star?: boolean; moveTo?: RuleMove; folderId?: string; mailboxId?: string | null; enabled?: boolean }) {
  const row = await t.db
    .insertInto("mail_rules")
    .values({
      tenant_id: s.account.tenantId,
      user_id: s.userId,
      mailbox_id: r.mailboxId === undefined ? s.account.mailboxId : r.mailboxId,
      position: position++,
      enabled: r.enabled ?? true,
      from_contains: r.from ?? null,
      to_contains: r.to ?? null,
      subject_contains: r.subject ?? null,
      has_attachment: r.hasAttachment ?? false,
      mark_read: r.markRead ?? false,
      star: r.star ?? false,
      move_to: r.moveTo ?? null,
      folder_id: r.folderId ?? null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

/** Runs every due job of the mailbox (move and flag write-back, rules.apply). */
async function drain(s: Setup) {
  for (let i = 0; i < 20 && (await runNextJob(s.deps)); i++);
}

/** Message-ID (without the domain) → "path flags" on the server, every folder. */
async function server(user: string): Promise<Record<string, string>> {
  return onServer(user, async (c) => {
    const out: Record<string, string> = {};
    for (const box of await c.list()) {
      const lock = await c.getMailboxLock(box.path, { readOnly: true });
      try {
        if (!(c.mailbox && c.mailbox.exists)) continue;
        for await (const m of c.fetch("1:*", { envelope: true, flags: true }, { uid: true })) {
          const flags = [...(m.flags ?? [])].filter((f) => f === "\\Seen" || f === "\\Flagged").sort();
          out[m.envelope!.messageId!.replace(/^<|@.*$/g, "")] = [box.path, ...flags].join(" ");
        }
      } finally {
        lock.release();
      }
    }
    return out;
  });
}

/** The same from the cache; a placeholder location (move not yet on the server) shows as `Path*`. */
async function cache(mailboxId: string): Promise<Record<string, string>> {
  const rows = await t.db
    .selectFrom("message_locations as l")
    .innerJoin("folders as f", "f.id", "l.folder_id")
    .innerJoin("messages as m", "m.id", "l.message_id")
    .select(["m.message_id_hdr", "f.path", "l.uid", "l.seen", "l.flagged"])
    .where("f.mailbox_id", "=", mailboxId)
    .execute();
  return Object.fromEntries(
    rows.map((r) => [r.message_id_hdr!.replace(/@.*$/, ""), [`${r.path}${BigInt(r.uid) >= 4294967296n ? "*" : ""}`, ...(r.flagged ? ["\\Flagged"] : []), ...(r.seen ? ["\\Seen"] : [])].join(" ")]),
  );
}

const queued = (mailboxId: string) => t.db.selectFrom("mail_rule_queue").select("message_id").where("mailbox_id", "=", mailboxId).execute();

describe("rules on new Inbox mail", () => {
  it("moves to a folder and marks read at once, then on the server; once per message; the initial pass is never filtered", async () => {
    const s = await setup("r1", ["Shop"]);
    const shop = await s.folder("Shop");
    await rule(s, { from: "@SHOP.example.test", markRead: true, moveTo: "folder", folderId: shop });
    // Mail that was there before the rule (and the initial pass) stays.
    await onServer(s.user, async (c) => {
      await c.append("INBOX", raw("r1-a"));
      await c.append("INBOX", raw("r1-b", { from: "ana@other.example.test" }));
    });
    const inc = await syncMailboxIncremental(s.deps, s.account.mailboxId);
    expect([inc.newMessages, inc.ruleMoves, inc.ruleFlags]).toEqual([2, 1, 1]);
    // Local at once: a placeholder in Shop, read; nothing queued any more.
    expect(await cache(s.account.mailboxId)).toEqual({ "r1-old": "INBOX", "r1-a": "Shop* \\Seen", "r1-b": "INBOX" });
    expect(await queued(s.account.mailboxId)).toEqual([]);
    await drain(s);
    expect(await server(s.user)).toEqual({ "r1-old": "INBOX", "r1-a": "Shop \\Seen", "r1-b": "INBOX" });
    // More passes change nothing (the move is not seen as new mail, no second decision).
    await syncMailboxIncremental(s.deps, s.account.mailboxId);
    await syncMailboxIncremental(s.deps, s.account.mailboxId);
    expect(await cache(s.account.mailboxId)).toEqual({ "r1-old": "INBOX", "r1-a": "Shop \\Seen", "r1-b": "INBOX" });
    expect(await queued(s.account.mailboxId)).toEqual([]);
  });

  it("mail moved back to the Inbox (here or in another client) is not filtered again: no loop", async () => {
    const s = await setup("r2", ["Archive"]);
    await rule(s, { subject: "račun", moveTo: "archive" });
    await onServer(s.user, (c) => c.append("INBOX", raw("r2-a", { subject: "Vaš RAČUN 12" })));
    await syncMailboxIncremental(s.deps, s.account.mailboxId);
    await drain(s);
    expect(await server(s.user)).toEqual({ "r2-old": "INBOX", "r2-a": "Archive" });
    // Another client moves it back to INBOX (a new UID there).
    await onServer(s.user, async (c) => {
      const lock = await c.getMailboxLock("Archive");
      try {
        await c.messageMove("1:*", "INBOX");
      } finally {
        lock.release();
      }
    });
    await syncMailboxIncremental(s.deps, s.account.mailboxId);
    await drain(s);
    expect(await server(s.user)).toEqual({ "r2-old": "INBOX", "r2-a": "INBOX" });
    expect(await cache(s.account.mailboxId)).toEqual({ "r2-old": "INBOX", "r2-a": "INBOX" });
    // And here: the user moves it to Archive and back; the rule does not take it again.
    const inbox = await s.folder("INBOX");
    const archive = await s.folder("Archive");
    const loc = await t.db.selectFrom("message_locations as l").innerJoin("messages as m", "m.id", "l.message_id").select(["l.uid"]).where("l.folder_id", "=", inbox).where("m.message_id_hdr", "=", "r2-a@example.test").executeTakeFirstOrThrow();
    await t.db.transaction().execute((trx) => applyLocalMoves(trx, s.account, [{ folderId: inbox, uid: String(loc.uid), toFolderId: archive }]));
    await drain(s);
    await syncMailboxIncremental(s.deps, s.account.mailboxId);
    expect(await queued(s.account.mailboxId)).toEqual([]);
  });

  it("flags add up over matching rules in order; the first move wins; disabled and other-mailbox rules do nothing", async () => {
    const s = await setup("r3", ["Archive", "Trash"]);
    const other = await createTestMailbox(t.db, { tenantId: s.account.tenantId, userId: s.userId });
    await rule(s, { to: "me@", star: true });
    await rule(s, { from: "bor", subject: "zadeva", moveTo: "archive" });
    await rule(s, { from: "bor", markRead: true, moveTo: "trash" });
    await rule(s, { from: "bor", moveTo: "trash", enabled: false, markRead: true });
    await rule(s, { from: "ana", moveTo: "trash", mailboxId: other });
    // Every mailbox of the user (mailbox_id null).
    await rule(s, { from: "ana", star: true, mailboxId: null });
    await onServer(s.user, async (c) => {
      await c.append("INBOX", raw("r3-a"));
      await c.append("INBOX", raw("r3-b", { from: "ana@x.example.test", to: "nobody@example.test" }));
      await c.append("INBOX", raw("r3-c", { from: "cene@x.example.test", to: "team@example.test" }));
    });
    await syncMailboxIncremental(s.deps, s.account.mailboxId);
    await drain(s);
    expect(await server(s.user)).toEqual({ "r3-old": "INBOX", "r3-a": "Archive \\Flagged \\Seen", "r3-b": "INBOX \\Flagged", "r3-c": "INBOX" });
  });

  it("never acts on the user's own mail or drafts; conditions are all-of and an attachment condition needs one", async () => {
    const s = await setup("r4", ["Archive"]);
    await rule(s, { from: s.user.split("@")[1]!, moveTo: "archive" });
    await rule(s, { subject: "poročilo", hasAttachment: true, moveTo: "archive" });
    await onServer(s.user, async (c) => {
      await c.append("INBOX", raw("r4-self", { from: `"Jaz" <${s.user.toUpperCase()}>` }));
      await c.append("INBOX", raw("r4-draft", { from: `x@${s.user.split("@")[1]}` }), ["\\Draft"]);
      await c.append("INBOX", raw("r4-noatt", { subject: "Poročilo" }));
    });
    await syncMailboxIncremental(s.deps, s.account.mailboxId);
    await drain(s);
    expect(await server(s.user)).toEqual({ "r4-old": "INBOX", "r4-self": "INBOX", "r4-draft": "INBOX", "r4-noatt": "INBOX" });
  });

  it("a rule whose folder was deleted keeps its flags and moves nothing", async () => {
    const s = await setup("r5", ["Gone"]);
    const gone = await s.folder("Gone");
    const id = await rule(s, { from: "bor", star: true, moveTo: "folder", folderId: gone });
    await t.db.deleteFrom("folders").where("id", "=", gone).execute();
    expect((await t.db.selectFrom("mail_rules").select(["move_to", "folder_id"]).where("id", "=", id).executeTakeFirstOrThrow())).toEqual({ move_to: "folder", folder_id: null });
    await onServer(s.user, (c) => c.append("INBOX", raw("r5-a")));
    await syncMailboxIncremental(s.deps, s.account.mailboxId);
    await drain(s);
    expect((await server(s.user))["r5-a"]).toBe("INBOX \\Flagged");
  });
  it("a decision for mail the user moved out of the Inbox before it was applied does nothing", async () => {
    const s = await setup("r6", ["Archive", "Trash"]);
    await rule(s, { from: "bor", markRead: true, moveTo: "trash" });
    // Decided at arrival, but the apply step has not run yet: the sync's own apply step is skipped by a failure.
    await onServer(s.user, (c) => c.append("INBOX", raw("r6-a")));
    const inbox = await s.folder("INBOX");
    const archive = await s.folder("Archive");
    await t.db.transaction().execute(async (trx) => {
      await trx.insertInto("mail_rule_queue").values({ message_id: (await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", s.account.mailboxId).where("message_id_hdr", "=", "r6-old@example.test").executeTakeFirstOrThrow()).id, tenant_id: s.account.tenantId, mailbox_id: s.account.mailboxId, reason: "rule", mark_read: true, move_to: "trash" }).execute();
    });
    const old = await t.db.selectFrom("message_locations as l").innerJoin("messages as m", "m.id", "l.message_id").select("l.uid").where("l.folder_id", "=", inbox).where("m.message_id_hdr", "=", "r6-old@example.test").executeTakeFirstOrThrow();
    await t.db.transaction().execute((trx) => applyLocalMoves(trx, s.account, [{ folderId: inbox, uid: String(old.uid), toFolderId: archive }]));
    await syncMailboxIncremental(s.deps, s.account.mailboxId);
    await drain(s);
    // r6-a (new) went to Trash, read; r6-old, queued but moved to Archive by the user first, is untouched.
    expect(await server(s.user)).toEqual({ "r6-old": "Archive", "r6-a": "Trash \\Seen" });
    expect(await queued(s.account.mailboxId)).toEqual([]);
  });
});

describe("blocked senders", () => {
  it("mail from a blocked address or domain goes to Spam (created when missing), no rule runs, no notification", async () => {
    const s = await setup("b1");
    await t.db.insertInto("push_targets").values({ tenant_id: s.account.tenantId, user_id: s.userId, endpoint: "https://push.example.test/x", p256dh: "k", auth: "a", vapid_key: "v", label: "T" }).execute();
    await t.db.insertInto("blocked_senders").values([
      { tenant_id: s.account.tenantId, user_id: s.userId, kind: "address", value: "spam@a.example.test" },
      { tenant_id: s.account.tenantId, user_id: s.userId, kind: "domain", value: "b.example.test" },
      // Never the user's own address, whatever the list says.
      { tenant_id: s.account.tenantId, user_id: s.userId, kind: "address", value: s.user.toLowerCase() },
    ]).execute();
    await rule(s, { from: "example.test", star: true });
    await onServer(s.user, async (c) => {
      await c.append("INBOX", raw("b1-addr", { from: "Spammer <SPAM@a.example.test>" }));
      await c.append("INBOX", raw("b1-sub", { from: "x@mail.b.example.test" }));
      await c.append("INBOX", raw("b1-ok", { from: "ok@a.example.test" }));
      await c.append("INBOX", raw("b1-self", { from: s.user }));
    });
    await syncMailboxIncremental(s.deps, s.account.mailboxId);
    await drain(s);
    expect(await server(s.user)).toEqual({ "b1-old": "INBOX", "b1-addr": "Junk", "b1-sub": "Junk", "b1-ok": "INBOX \\Flagged", "b1-self": "INBOX" });
    const junk = await t.db.selectFrom("folders").select(["special_use", "server_create"]).where("mailbox_id", "=", s.account.mailboxId).where("path", "=", "Junk").executeTakeFirstOrThrow();
    expect(junk).toEqual({ special_use: "junk", server_create: null });
    const pushed = await t.db.selectFrom("push_events as e").innerJoin("messages as m", "m.id", "e.message_id").select("m.message_id_hdr").where("e.mailbox_id", "=", s.account.mailboxId).orderBy("m.message_id_hdr").execute();
    expect(pushed.map((p) => p.message_id_hdr)).toEqual(["b1-ok@example.test"]);
  });
});

describe("apply to existing Inbox mail", () => {
  it("queues the newest Inbox mail for one rule (bounded) and the rules.apply job applies it", async () => {
    const s = await setup("e1", ["Archive"]);
    await onServer(s.user, async (c) => {
      // INTERNALDATEs a set number of hours ago: e1-a is the oldest, the setup's e1-old (now) the newest.
      for (const [id, h] of [["e1-a", 4], ["e1-b", 3], ["e1-c", 2]] as const) await c.append("INBOX", raw(id), [], new Date(Date.now() - h * 3600_000));
      await c.append("INBOX", raw("e1-x", { from: "ana@x.example.test" }), [], new Date(Date.now() - 3600_000));
    });
    await syncMailboxIncremental(s.deps, s.account.mailboxId);
    const id = await rule(s, { from: "bor@", moveTo: "archive", enabled: false });
    // Bounded: only the 4 newest Inbox messages are looked at (e1-old, e1-x, e1-c, e1-b); e1-a is older. A disabled rule
    // is applied all the same when the user asks for it.
    const n = await t.db.transaction().execute((trx) => queueRuleBackfill(trx, s.account, id, 4));
    expect(n).toBe(3);
    const jobs = await t.db.selectFrom("mail_jobs").select("kind").where("mailbox_id", "=", s.account.mailboxId).where("state", "=", "queued").execute();
    expect(jobs.map((j) => j.kind)).toEqual([RULES_APPLY]);
    await drain(s);
    expect(await server(s.user)).toEqual({ "e1-old": "Archive", "e1-a": "INBOX", "e1-b": "Archive", "e1-c": "Archive", "e1-x": "INBOX" });
    expect(await queued(s.account.mailboxId)).toEqual([]);
  });
});
