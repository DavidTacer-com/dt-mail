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
import { freshUser, testAccount } from "../sync.test-util.js";
import { dispatchPush, purgePushEvents } from "./dispatch.js";

// Web Push from the worker (TASK-022-2) against Dovecot and a local fake push service that decrypts what it receives
// with the subscription's private key, as a browser does. Synthetic mail only (example.test senders).

let t: TestDatabase;
let key: VapidKey;
let fake: Server;
let base = "";
/** Status the fake push service answers per endpoint path (default 201). */
const answers = new Map<string, number>();
const received: { path: string; headers: Record<string, string | string[] | undefined>; body: Buffer }[] = [];

beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
  key = parseVapidKey(generateVapidPem(), "mailto:ops@example.test");
  fake = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      received.push({ path: req.url!, headers: req.headers, body: Buffer.concat(chunks) });
      res.statusCode = answers.get(req.url!) ?? 201;
      if (res.statusCode === 429) res.setHeader("Retry-After", "900");
      res.end();
    });
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  const { port } = fake.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
  process.env.DT_PUSH_ALLOW_HOSTS = `127.0.0.1:${port}`;
});
afterAll(async () => {
  delete process.env.DT_PUSH_ALLOW_HOSTS;
  await new Promise((r) => fake.close(r));
  await t.drop();
});
beforeEach(async () => {
  received.length = 0;
  answers.clear();
  // Each test sees only its own events.
  await t.db.updateTable("push_events").set({ sent_at: new Date() }).where("sent_at", "is", null).execute();
});

const logs: Record<string, unknown>[] = [];
const log = (e: Record<string, unknown>) => logs.push(e);
const deps = (account: MailboxAccount) => ({ db: t.db, directory: new StaticMailboxDirectory([account]), log });
/** No waiting for a burst in tests. */
const now = { settleMs: 0, maxWaitMs: 0 };

const raw = (id: string, o: { from?: string; subject?: string; date?: string } = {}) =>
  `From: ${o.from ?? '"Bor Kos" <bor@example.test>'}\r\nTo: me@example.test\r\nSubject: ${o.subject ?? `Zadeva ${id}`}\r\nMessage-ID: <${id}@example.test>\r\n${o.date ? `Date: ${o.date}\r\n` : ""}\r\nBody ${id}\r\n`;

async function onServer<T>(user: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = await connectImap(user);
  try {
    return await fn(c);
  } finally {
    await c.logout();
  }
}

/** A browser subscription: its key pair, and a row in push_targets pointing at the fake service. */
async function device(userId: string, tenantId: string, name = randomBytes(4).toString("hex")) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  const path = `/push/${name}`;
  const row = await t.db
    .insertInto("push_targets")
    .values({ tenant_id: tenantId, user_id: userId, endpoint: `${base}${path}`, p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth), vapid_key: key.publicKey, label: "Test" })
    .returning("id")
    .executeTakeFirstOrThrow();
  const open = (body: Buffer) => JSON.parse(decryptPayload(body, ecdh.getPrivateKey(), auth).toString()) as NotificationPayload;
  return { id: row.id, path, open };
}

/** A mailbox (address = the IMAP user) with INBOX mail before its first sync, Junk on the server, a device, synced once. */
async function setup(prefix: string, opts: { device?: boolean } = {}) {
  const user = freshUser(prefix);
  await onServer(user, async (c) => {
    await c.mailboxCreate("Junk").catch(() => undefined);
    for (const id of ["old1", "old2"]) await c.append("INBOX", raw(`${prefix}-${id}`));
  });
  const account = testAccount(user);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId, address: user });
  const owner = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", account.mailboxId).executeTakeFirstOrThrow();
  const d = opts.device === false ? null : await device(owner.user_id, account.tenantId);
  await syncFolders(deps(account), account.mailboxId);
  await syncEnvelopes(deps(account), account.mailboxId);
  await syncMailboxIncremental(deps(account), account.mailboxId);
  return { user, account, userId: owner.user_id, device: d };
}

const events = (mailboxId: string) =>
  t.db
    .selectFrom("push_events as e")
    .innerJoin("messages as m", "m.id", "e.message_id")
    .select(["m.message_id_hdr", "e.sent_at"])
    .where("e.mailbox_id", "=", mailboxId)
    .orderBy("m.message_id_hdr")
    .execute();

describe("queueing new mail (sync)", () => {
  it("the initial backfill queues nothing; new Inbox mail is queued once, however often the pass repeats", async () => {
    const { user, account } = await setup("p1");
    expect(await events(account.mailboxId)).toEqual([]);
    await onServer(user, async (c) => {
      await c.append("INBOX", raw("p1-new1"));
      await c.append("INBOX", raw("p1-new2"));
    });
    await syncMailboxIncremental(deps(account), account.mailboxId);
    // The same UIDs stored again (a pass that did not advance the folder): no second event.
    await t.db.updateTable("folders").set({ uidnext: "1" }).where("mailbox_id", "=", account.mailboxId).where("special_use", "=", "inbox").execute();
    await syncMailboxIncremental(deps(account), account.mailboxId);
    expect((await events(account.mailboxId)).map((e) => e.message_id_hdr)).toEqual(["p1-new1@example.test", "p1-new2@example.test"]);
  });

  it("never Junk, read mail, drafts, the user's own mail or old mail", async () => {
    const { user, account } = await setup("p2");
    await onServer(user, async (c) => {
      await c.append("Junk", raw("p2-spam"));
      await c.append("INBOX", raw("p2-read"), ["\\Seen"]);
      await c.append("INBOX", raw("p2-draft"), ["\\Draft"]);
      await c.append("INBOX", raw("p2-self", { from: `"Jaz" <${user.toUpperCase()}>` }));
      await c.append("INBOX", raw("p2-old"), [], new Date(Date.now() - 3 * 86_400_000));
      await c.append("INBOX", raw("p2-ok"));
    });
    await syncMailboxIncremental(deps(account), account.mailboxId);
    expect((await events(account.mailboxId)).map((e) => e.message_id_hdr)).toEqual(["p2-ok@example.test"]);
  });

  it("nothing when the mailbox is switched off or the user has no device", async () => {
    const off = await setup("p3");
    await t.db.updateTable("mailboxes").set({ push_new_mail: false }).where("id", "=", off.account.mailboxId).execute();
    await onServer(off.user, (c) => c.append("INBOX", raw("p3-a")));
    await syncMailboxIncremental(deps(off.account), off.account.mailboxId);
    expect(await events(off.account.mailboxId)).toEqual([]);

    const none = await setup("p4", { device: false });
    await onServer(none.user, (c) => c.append("INBOX", raw("p4-a")));
    await syncMailboxIncremental(deps(none.account), none.account.mailboxId);
    expect(await events(none.account.mailboxId)).toEqual([]);
  });

  it("a UIDVALIDITY reset (resync of old mail) queues nothing", async () => {
    const { account } = await setup("p5");
    await t.db.updateTable("folders").set({ uidvalidity: "1" }).where("mailbox_id", "=", account.mailboxId).where("special_use", "=", "inbox").execute();
    const r = await syncMailboxIncremental(deps(account), account.mailboxId);
    expect(r.resets).toBe(1);
    await syncEnvelopes(deps(account), account.mailboxId);
    await syncMailboxIncremental(deps(account), account.mailboxId);
    expect(await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", account.mailboxId).execute()).toHaveLength(2);
    expect(await events(account.mailboxId)).toEqual([]);
  });
});

describe("sending (dispatcher)", () => {
  it("one message: the encrypted payload decrypts to sender, subject, mailbox, thread and badge; VAPID header present", async () => {
    const { user, account, device: d } = await setup("s1");
    await onServer(user, (c) => c.append("INBOX", raw("s1-a", { subject: "Ponudba za oktober" })));
    await syncMailboxIncremental(deps(account), account.mailboxId);
    logs.length = 0;
    expect(await dispatchPush(t.db, key, log, now)).toBe(1);
    expect(received).toHaveLength(1);
    const msg = await t.db.selectFrom("messages").select(["id", "thread_id"]).where("message_id_hdr", "=", "s1-a@example.test").executeTakeFirstOrThrow();
    expect(d!.open(received[0]!.body)).toEqual({
      v: 1,
      kind: "mail",
      title: "Bor Kos",
      body: "Ponudba za oktober",
      tag: `message-${msg.id}`,
      url: `/mail/inbox?mailbox=${account.mailboxId}&thread=${msg.thread_id}`,
      badge: 3,
      count: 1,
      mailboxId: account.mailboxId,
      threadId: msg.thread_id,
    });
    expect(received[0]!.headers.authorization).toMatch(new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${key.publicKey}$`));
    expect(received[0]!.headers["content-encoding"]).toBe("aes128gcm");
    expect(received[0]!.body.includes(Buffer.from("Ponudba"))).toBe(false);
    expect((await events(account.mailboxId)).every((e) => e.sent_at !== null)).toBe(true);
    expect((await t.db.selectFrom("push_targets").select(["last_success_at", "failure_count"]).where("id", "=", d!.id).executeTakeFirstOrThrow()).last_success_at).not.toBeNull();
    // Nothing pending: the next pass sends nothing.
    expect(await dispatchPush(t.db, key, log, now)).toBe(0);
    expect(received).toHaveLength(1);
    // Logs: ids and counts only.
    expect(JSON.stringify(logs)).not.toMatch(/Ponudba|Bor|example\.test|127\.0\.0\.1/);
    expect(logs).toEqual([expect.objectContaining({ msg: "push sent", kind: "mail", messages: 1, ok: 1, gone: 0 })]);
  });

  it("several at once: one notification per message with subject and snippet; hidden content stays one count", async () => {
    const { user, account, userId, device: d } = await setup("s2");
    await onServer(user, async (c) => {
      for (const id of ["a", "b", "c"]) await c.append("INBOX", raw(`s2-${id}`, { subject: `Skrivnost ${id}` }));
    });
    await syncMailboxIncremental(deps(account), account.mailboxId);
    // The list's snippet (written when the body is fetched).
    for (const id of ["a", "b", "c"]) await t.db.updateTable("messages").set({ snippet: `Začetek sporočila ${id}` }).where("message_id_hdr", "=", `s2-${id}@example.test`).execute();
    logs.length = 0;
    await dispatchPush(t.db, key, log, now);
    expect(received).toHaveLength(3);
    const got = received.map((r) => d!.open(r.body));
    expect(got.map((p) => p.body).sort()).toEqual(["Skrivnost a\nZačetek sporočila a", "Skrivnost b\nZačetek sporočila b", "Skrivnost c\nZačetek sporočila c"]);
    expect(got.every((p) => p.title === "Bor Kos" && p.count === 1 && p.badge === 5)).toBe(true);
    expect(new Set(got.map((p) => p.tag)).size).toBe(3);
    expect(logs.filter((l) => l.msg === "push sent")).toHaveLength(3);
    expect(JSON.stringify(logs)).not.toMatch(/Skrivnost|Začetek|Bor|example\.test/);
    // Nothing pending afterwards (at most once).
    expect(await dispatchPush(t.db, key, log, now)).toBe(0);
    expect(received).toHaveLength(3);

    await t.db.updateTable("users").set({ push_hide_content: true }).where("id", "=", userId).execute();
    await onServer(user, async (c) => {
      for (const id of ["d", "e"]) await c.append("INBOX", raw(`s2-${id}`, { subject: `Skrivnost ${id}` }));
    });
    await syncMailboxIncremental(deps(account), account.mailboxId);
    await t.db.updateTable("messages").set({ snippet: "Geslo je 1234" }).where("message_id_hdr", "in", ["s2-d@example.test", "s2-e@example.test"]).execute();
    await dispatchPush(t.db, key, log, now);
    expect(received).toHaveLength(4);
    const hidden = d!.open(received[3]!.body);
    expect([hidden.title, hidden.body]).toEqual([user, "2 novi sporočili"]);
    expect(JSON.stringify(hidden)).not.toMatch(/Skrivnost|Geslo|Bor|bor@/);
  });

  it("more than three: the newest three each get a notification, the rest one summary; repeats never duplicate", async () => {
    const { user, account, device: d } = await setup("s2b");
    await onServer(user, async (c) => {
      for (const id of ["a", "b", "c", "d", "e"]) await c.append("INBOX", raw(`s2b-${id}`, { subject: `Tema ${id}` }));
    });
    await syncMailboxIncremental(deps(account), account.mailboxId);
    await syncMailboxIncremental(deps(account), account.mailboxId);
    // Arrival order is the message's own time ("newest" must not depend on insert order).
    for (const [i, id] of ["a", "b", "c", "d", "e"].entries()) await t.db.updateTable("messages").set({ received_at: new Date(Date.now() - (5 - i) * 60_000) }).where("message_id_hdr", "=", `s2b-${id}@example.test`).execute();
    await dispatchPush(t.db, key, log, now);
    expect(received).toHaveLength(4);
    const got = received.map((r) => d!.open(r.body));
    expect(got[0]).toMatchObject({ body: "še 2 novi sporočili", tag: "more-mail", count: 2, threadId: null });
    expect(got.slice(1).map((p) => p.body.split("\n")[0])).toEqual(["Tema c", "Tema d", "Tema e"]);
    expect(await dispatchPush(t.db, key, log, now)).toBe(0);
    expect(received).toHaveLength(4);
  });

  it("a burst waits until it settles; mail read meanwhile is not notified", async () => {
    const { user, account } = await setup("s3");
    await onServer(user, (c) => c.append("INBOX", raw("s3-a")));
    await syncMailboxIncremental(deps(account), account.mailboxId);
    expect(await dispatchPush(t.db, key, log, { settleMs: 60_000, maxWaitMs: 120_000 })).toBe(0);
    expect(received).toHaveLength(0);
    await t.db.updateTable("messages").set({ seen: true }).where("message_id_hdr", "=", "s3-a@example.test").execute();
    expect(await dispatchPush(t.db, key, log, now)).toBe(0);
    expect(received).toHaveLength(0);
    expect((await events(account.mailboxId)).every((e) => e.sent_at !== null)).toBe(true);
  });

  it("410 deletes the device, 500 backs off and skips it until then, 429 honours Retry-After", async () => {
    const { user, account, userId, device: gone } = await setup("s4");
    const flaky = await device(userId, account.tenantId);
    const busy = await device(userId, account.tenantId);
    answers.set(gone!.path, 410);
    answers.set(flaky.path, 500);
    answers.set(busy.path, 429);
    await onServer(user, (c) => c.append("INBOX", raw("s4-a")));
    await syncMailboxIncremental(deps(account), account.mailboxId);
    await dispatchPush(t.db, key, log, now);
    expect(received.map((r) => r.path).sort()).toEqual([gone!.path, flaky.path, busy.path].sort());
    const rows = await t.db.selectFrom("push_targets").select(["id", "failure_count", "retry_after", "last_status"]).where("user_id", "=", userId).execute();
    expect(rows.map((r) => r.id).sort()).toEqual([flaky.id, busy.id].sort());
    const f = rows.find((r) => r.id === flaky.id)!;
    expect([f.failure_count, f.last_status]).toEqual([1, 500]);
    expect(f.retry_after!.getTime() - Date.now()).toBeGreaterThan(50_000);
    expect(rows.find((r) => r.id === busy.id)!.retry_after!.getTime() - Date.now()).toBeGreaterThan(850_000);

    // A test notification now reaches no one (both wait); after the backoff it goes out again.
    await t.db.insertInto("push_events").values({ tenant_id: account.tenantId, user_id: userId, kind: "test" }).execute();
    received.length = 0;
    await dispatchPush(t.db, key, log, now);
    expect(received).toEqual([]);
    await t.db.updateTable("push_targets").set({ retry_after: sql`now() - interval '1 second'` }).where("id", "=", flaky.id).execute();
    answers.set(flaky.path, 201);
    await t.db.insertInto("push_events").values({ tenant_id: account.tenantId, user_id: userId, kind: "test" }).execute();
    await dispatchPush(t.db, key, log, now);
    expect(received.map((r) => r.path)).toEqual([flaky.path]);
    expect(flaky.open(received[0]!.body)).toMatchObject({ kind: "test", title: "DT Mail – testno obvestilo" });
    expect((await t.db.selectFrom("push_targets").select(["failure_count", "retry_after"]).where("id", "=", flaky.id).executeTakeFirstOrThrow())).toEqual({ failure_count: 0, retry_after: null });
  });

  it("a user's events never reach another user's devices; a device of another server key or a foreign host is skipped", async () => {
    const a = await setup("s5");
    const b = await setup("s6");
    const stale = await device(a.userId, a.account.tenantId);
    await t.db.updateTable("push_targets").set({ vapid_key: "B-older-key" }).where("id", "=", stale.id).execute();
    const foreign = await t.db
      .insertInto("push_targets")
      .values({ tenant_id: a.account.tenantId, user_id: a.userId, endpoint: "https://internal.example.test/x", p256dh: b64url(createECDH("prime256v1").generateKeys()), auth: b64url(randomBytes(16)), vapid_key: key.publicKey })
      .returning("id")
      .executeTakeFirstOrThrow();
    await onServer(a.user, (c) => c.append("INBOX", raw("s5-a")));
    await syncMailboxIncremental(deps(a.account), a.account.mailboxId);
    await dispatchPush(t.db, key, log, now);
    expect(received.map((r) => r.path)).toEqual([a.device!.path]);
    expect(received.some((r) => r.path === b.device!.path)).toBe(false);
    expect(await t.db.selectFrom("push_targets").select("id").where("id", "=", foreign.id).execute()).toEqual([]);
  });

  it("without a server key, claimed events are dropped, nothing is sent; old events are purged", async () => {
    const { user, account } = await setup("s7");
    await onServer(user, (c) => c.append("INBOX", raw("s7-a")));
    await syncMailboxIncremental(deps(account), account.mailboxId);
    await dispatchPush(t.db, null, log, now);
    expect(received).toEqual([]);
    expect((await events(account.mailboxId)).every((e) => e.sent_at !== null)).toBe(true);
    await t.db.updateTable("push_events").set({ created_at: sql`now() - interval '8 days'` } as never).where("mailbox_id", "=", account.mailboxId).execute();
    expect(await purgePushEvents(t.db)).toBeGreaterThanOrEqual(1);
    expect(await events(account.mailboxId)).toEqual([]);
  });
});
