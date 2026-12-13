import { createECDH, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { b64url, decryptPayload, generateVapidPem, parseVapidKey, type NotificationPayload, type VapidKey } from "@dt-mail/push";
import { connectImap } from "@dt-mail/test-mail";
import type { ImapFlow } from "imapflow";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { syncMailboxIncremental } from "../envelopes/incremental.js";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { dispatchPush } from "../push/dispatch.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { wakeDueSnoozes } from "./wake.js";

// Snooze wake-up (TASK-059, ADR-078) against Dovecot and a local fake push service: due conversations come back unread
// with a reminder, exactly once also when two passes race; new Inbox mail wakes a snoozed conversation at once.
// Synthetic mail only (example.test senders).

let t: TestDatabase;
let key: VapidKey;
let fake: Server;
let base = "";
const received: { path: string; body: Buffer }[] = [];
const logs: Record<string, unknown>[] = [];
const log = (e: Record<string, unknown>) => logs.push(e);

beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
  key = parseVapidKey(generateVapidPem(), "mailto:ops@example.test");
  fake = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      received.push({ path: req.url!, body: Buffer.concat(chunks) });
      res.statusCode = 201;
      res.end();
    });
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  process.env.DT_PUSH_ALLOW_HOSTS = base.slice("http://".length);
});
afterAll(async () => {
  delete process.env.DT_PUSH_ALLOW_HOSTS;
  await new Promise((r) => fake.close(r));
  await t.drop();
});
beforeEach(async () => {
  received.length = 0;
  // Each test sees only its own events and due threads.
  await t.db.updateTable("push_events").set({ sent_at: new Date() }).where("sent_at", "is", null).execute();
  await t.db.updateTable("threads").set({ snoozed_until: null, snoozed_at: null }).execute();
});

const deps = (account: MailboxAccount) => ({ db: t.db, directory: new StaticMailboxDirectory([account]), log });
const raw = (id: string, o: { subject?: string; inReplyTo?: string } = {}) =>
  `From: "Bor Kos" <bor@example.test>\r\nTo: me@example.test\r\nSubject: ${o.subject ?? `Zadeva ${id}`}\r\nMessage-ID: <${id}@example.test>\r\n${o.inReplyTo ? `In-Reply-To: <${o.inReplyTo}@example.test>\r\n` : ""}\r\nBody ${id}\r\n`;

async function onServer<T>(user: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = await connectImap(user);
  try {
    return await fn(c);
  } finally {
    await c.logout();
  }
}

/** A mailbox with two one-message Inbox threads (`a`, `b`), all read locally, a device on the fake service, synced. */
async function setup(prefix: string) {
  const user = freshUser(prefix);
  await onServer(user, async (c) => {
    await c.mailboxCreate("Junk").catch(() => undefined);
    for (const id of ["a", "b"]) await c.append("INBOX", raw(`${prefix}-${id}`), ["\\Seen"]);
  });
  const account = testAccount(user);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId, address: user });
  const userId = (await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", account.mailboxId).executeTakeFirstOrThrow()).user_id;
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  const path = `/push/${prefix}`;
  await t.db
    .insertInto("push_targets")
    .values({ tenant_id: account.tenantId, user_id: userId, endpoint: `${base}${path}`, p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth), vapid_key: key.publicKey, label: "Test" })
    .execute();
  await syncFolders(deps(account), account.mailboxId);
  await syncEnvelopes(deps(account), account.mailboxId);
  const thread = async (id: string) =>
    (await t.db.selectFrom("messages").select(["id", "thread_id"]).where("mailbox_id", "=", account.mailboxId).where("message_id_hdr", "=", `${prefix}-${id}@example.test`).executeTakeFirstOrThrow()) as { id: string; thread_id: string };
  const open = (body: Buffer) => JSON.parse(decryptPayload(body, ecdh.getPrivateKey(), auth).toString()) as NotificationPayload;
  return { user, account, userId, a: await thread("a"), b: await thread("b"), path, open };
}

const snooze = (threadId: string, until: string) =>
  sql`update threads set snoozed_until = now() + ${until}::interval, snoozed_at = now() - interval '1 hour' where id = ${threadId}`.execute(t.db);
const state = (threadId: string) => t.db.selectFrom("threads").select(["snoozed_until", "snoozed_at", "woke_at", "unread_count"]).where("id", "=", threadId).executeTakeFirstOrThrow();
const snoozeEvents = (threadId: string) => t.db.selectFrom("push_events").select(["id", "sent_at"]).where("kind", "=", "snooze").where("thread_id", "=", threadId).execute();

describe("waking due snoozes", () => {
  it("a due conversation comes back once: snooze cleared, on top, latest message unread with its write-back, a reminder, a change record", async () => {
    const s = await setup("w1");
    await snooze(s.a.thread_id, "-1 second");
    await snooze(s.b.thread_id, "1 hour");
    const seqBefore = (await t.db.selectFrom("changes").select(sql<string>`coalesce(max(seq), 0)`.as("seq")).executeTakeFirstOrThrow()).seq;

    const first = await wakeDueSnoozes(t.db, log);
    expect(first).toEqual({ woken: 1, notified: 1 });
    const a = await state(s.a.thread_id);
    expect(a.snoozed_until).toBeNull();
    expect(a.snoozed_at).toBeNull();
    expect(a.woke_at).not.toBeNull();
    expect(a.unread_count).toBe(1);
    expect((await t.db.selectFrom("message_locations").select("seen").where("message_id", "=", s.a.id).execute()).map((r) => r.seen)).toEqual([false]);
    expect(await t.db.selectFrom("pending_flag_ops").select(["flag", "value"]).where("message_id", "=", s.a.id).execute()).toEqual([{ flag: "\\Seen", value: false }]);
    expect(await t.db.selectFrom("mail_jobs").select("kind").where("mailbox_id", "=", s.account.mailboxId).where("kind", "=", "writeback.flags").where("state", "=", "queued").execute()).toHaveLength(1);
    expect(await snoozeEvents(s.a.thread_id)).toHaveLength(1);
    const changed = await t.db.selectFrom("changes").select(["entity", "entity_id"]).where("seq", ">", seqBefore).where("entity", "=", "thread").execute();
    expect(changed.map((c) => c.entity_id)).toContain(s.a.thread_id);
    // Not due yet: untouched.
    expect((await state(s.b.thread_id)).snoozed_until).not.toBeNull();
    expect((await state(s.b.thread_id)).unread_count).toBe(0);

    // A second pass (or a restart) finds nothing: no second reminder.
    expect(await wakeDueSnoozes(t.db, log)).toEqual({ woken: 0, notified: 0 });
    expect(await snoozeEvents(s.a.thread_id)).toHaveLength(1);
  });

  it("two passes racing wake each conversation exactly once", async () => {
    const s = await setup("w2");
    await snooze(s.a.thread_id, "-1 second");
    await snooze(s.b.thread_id, "-2 seconds");
    const results = await Promise.all([wakeDueSnoozes(t.db, log), wakeDueSnoozes(t.db, log), wakeDueSnoozes(t.db, log)]);
    expect(results.reduce((n, r) => n + r.woken, 0)).toBe(2);
    expect(await snoozeEvents(s.a.thread_id)).toHaveLength(1);
    expect(await snoozeEvents(s.b.thread_id)).toHaveLength(1);
  });

  it("a conversation no longer in the Inbox only loses its snooze: no unread, no reminder", async () => {
    const s = await setup("w3");
    const junk = (await t.db.selectFrom("folders").select("id").where("mailbox_id", "=", s.account.mailboxId).where("special_use", "=", "junk").executeTakeFirstOrThrow()).id;
    await t.db.updateTable("message_locations").set({ folder_id: junk }).where("message_id", "=", s.a.id).execute();
    await snooze(s.a.thread_id, "-1 second");
    expect(await wakeDueSnoozes(t.db, log)).toEqual({ woken: 1, notified: 0 });
    expect(await state(s.a.thread_id)).toMatchObject({ snoozed_until: null, unread_count: 0 });
    expect(await snoozeEvents(s.a.thread_id)).toHaveLength(0);
  });

  it("the reminder goes out at once as its own notification: sender, subject, the conversation's link", async () => {
    const s = await setup("w4");
    await snooze(s.a.thread_id, "-1 second");
    await wakeDueSnoozes(t.db, log);
    expect(await dispatchPush(t.db, key, log, { settleMs: 60_000, maxWaitMs: 60_000 })).toBe(1);
    const mine = received.filter((r) => r.path === s.path);
    expect(mine).toHaveLength(1);
    const payload = s.open(mine[0]!.body);
    expect(payload).toMatchObject({ kind: "snooze", title: "Opomnik · Bor Kos", threadId: s.a.thread_id, mailboxId: s.account.mailboxId, tag: `snooze-${s.a.thread_id}` });
    expect(payload.body.startsWith("Zadeva w4-a")).toBe(true);
    expect(payload.url).toBe(`/mail/inbox?mailbox=${s.account.mailboxId}&thread=${s.a.thread_id}`);
    // Content hidden: the mailbox only.
    await t.db.updateTable("users").set({ push_hide_content: true }).where("id", "=", s.userId).execute();
    await snooze(s.b.thread_id, "-1 second");
    await wakeDueSnoozes(t.db, log);
    await dispatchPush(t.db, key, log, { settleMs: 60_000, maxWaitMs: 60_000 });
    const hidden = s.open(received.filter((r) => r.path === s.path)[1]!.body);
    expect(hidden).toMatchObject({ kind: "snooze", title: "DT Mail", body: `Odloženi pogovor je spet v ${s.user}` });
  });
});

describe("new mail wakes a snoozed conversation", () => {
  it("a reply arriving in the Inbox clears the snooze at once; mail in another conversation does not", async () => {
    const s = await setup("w5");
    await snooze(s.a.thread_id, "1 day");
    await snooze(s.b.thread_id, "1 day");
    await onServer(s.user, async (c) => {
      await c.append("INBOX", raw("w5-a-reply", { subject: "Re: Zadeva w5-a", inReplyTo: "w5-a" }));
    });
    await syncMailboxIncremental(deps(s.account), s.account.mailboxId);
    const reply = await t.db.selectFrom("messages").select("thread_id").where("message_id_hdr", "=", "w5-a-reply@example.test").executeTakeFirstOrThrow();
    expect(reply.thread_id).toBe(s.a.thread_id);
    expect((await state(s.a.thread_id)).snoozed_until).toBeNull();
    expect((await state(s.b.thread_id)).snoozed_until).not.toBeNull();
  });

  it("an old message threaded later (received before the snooze) does not wake it", async () => {
    const s = await setup("w6");
    await onServer(s.user, async (c) => {
      await c.append("Junk", raw("w6-a-late", { subject: "Re: Zadeva w6-a", inReplyTo: "w6-a" }));
    });
    await snooze(s.a.thread_id, "1 day");
    await syncMailboxIncremental(deps(s.account), s.account.mailboxId);
    // Threaded into the conversation, but not in the Inbox: the snooze stays.
    expect((await t.db.selectFrom("messages").select("thread_id").where("message_id_hdr", "=", "w6-a-late@example.test").executeTakeFirstOrThrow()).thread_id).toBe(s.a.thread_id);
    expect((await state(s.a.thread_id)).snoozed_until).not.toBeNull();
  });
});
