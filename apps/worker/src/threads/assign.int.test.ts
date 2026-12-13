import { DEFAULT_TENANT_ID, migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { buildFixtureMailbox, connectImap, FIXTURE_USERS } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncBodies } from "../bodies/sync.js";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { detachFolders, storeEnvelopeBatch } from "../envelopes/store.js";
import type { EnvelopeRow } from "../envelopes/parse.js";
import { NO_UNSUBSCRIBE } from "../envelopes/unsubscribe.js";
import { threadMessages } from "./assign.js";

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const day = 86_400_000;
const base = Date.UTC(2026, 9, 1);

interface Msg {
  id: string;
  subject?: string;
  inReplyTo?: string | undefined;
  references?: string[] | undefined;
  from?: string;
  to?: string;
  at?: number;
  seen?: boolean;
}

/** Inserts envelope rows directly (as the envelope sync would), without a thread. */
async function insert(mailbox: { tenantId: string; mailboxId: string }, msgs: Msg[]): Promise<void> {
  for (const m of msgs) {
    await t.db
      .insertInto("messages")
      .values({
        tenant_id: mailbox.tenantId,
        mailbox_id: mailbox.mailboxId,
        identity_key: `m:${m.id}`,
        message_id_hdr: m.id,
        in_reply_to: m.inReplyTo ?? null,
        references: m.references ?? [],
        subject: m.subject ?? "Plan",
        from_addrs: JSON.stringify([{ name: "", address: m.from ?? "ana@dt-mail.test" }]),
        to_addrs: JSON.stringify([{ name: "", address: m.to ?? "bob@dt-mail.test" }]),
        received_at: new Date(base + (m.at ?? 0) * day),
        size: 10,
        seen: m.seen ?? true,
      })
      .execute();
  }
}

async function newMailbox() {
  const mailboxId = await createTestMailbox(t.db);
  return { tenantId: DEFAULT_TENANT_ID, mailboxId };
}

/** Message-ID → thread number (1, 2, … in order of first appearance by Message-ID). */
async function grouping(mailboxId: string): Promise<Record<string, number>> {
  const rows = await t.db.selectFrom("messages").select(["message_id_hdr", "thread_id"]).where("mailbox_id", "=", mailboxId).orderBy("message_id_hdr").execute();
  const numbers = new Map<string, number>();
  return Object.fromEntries(rows.map((r) => [r.message_id_hdr, numbers.get(r.thread_id!) ?? (numbers.set(r.thread_id!, numbers.size + 1), numbers.size)]));
}

function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

describe("threading", () => {
  // a ← b ← c, plus d that only references c: every arrival order must give one thread.
  const chain: Msg[] = [
    { id: "a@t", at: 0 },
    { id: "b@t", inReplyTo: "a@t", references: ["a@t"], subject: "Re: Plan", from: "bob@dt-mail.test", to: "ana@dt-mail.test", at: 1 },
    { id: "c@t", inReplyTo: "b@t", references: ["a@t", "b@t"], subject: "Re: Plan", at: 2 },
    { id: "d@t", inReplyTo: "c@t", references: ["c@t"], subject: "RE: Plan", at: 3 },
  ];

  it("a conversation is one thread whatever order its messages arrive in (24 orders, one threading run per arrival)", async () => {
    for (const order of permutations(chain)) {
      const mb = await newMailbox();
      for (const m of order) {
        await insert(mb, [m]);
        await threadMessages(t.db, mb);
      }
      const g = await grouping(mb.mailboxId);
      expect(new Set(Object.values(g)).size, order.map((m) => m.id).join(" ")).toBe(1);
      const threads = await t.db.selectFrom("threads").select(["message_count"]).where("mailbox_id", "=", mb.mailboxId).execute();
      expect(threads).toEqual([{ message_count: 4 }]);
    }
  });

  it("two conversations found unrelated are merged when a message links them; refs follow", async () => {
    const mb = await newMailbox();
    // c and a first: c references only b and has another subject, so they look unrelated.
    await insert(mb, [chain[0]!, { ...chain[2]!, references: ["b@t"], subject: "Re: Plan, room changed" }]);
    expect(await threadMessages(t.db, mb)).toEqual({ threaded: 2, merged: 0 });
    expect(new Set(Object.values(await grouping(mb.mailboxId))).size).toBe(2);
    // b references a and is the parent of c: one thread.
    await insert(mb, [chain[1]!]);
    expect(await threadMessages(t.db, mb)).toEqual({ threaded: 1, merged: 1 });
    expect(new Set(Object.values(await grouping(mb.mailboxId))).size).toBe(1);
    const refs = await t.db.selectFrom("thread_refs").select(["ref_id", "thread_id"]).where("mailbox_id", "=", mb.mailboxId).execute();
    expect(new Set(refs.map((r) => r.thread_id)).size).toBe(1);
    expect(await t.db.selectFrom("threads").select("id").where("mailbox_id", "=", mb.mailboxId).execute()).toHaveLength(1);
  });

  it("subject fallback: same subject + shared address + within 30 days; otherwise separate", async () => {
    const mb = await newMailbox();
    await insert(mb, [
      { id: "s1@t", subject: "Quarterly report", at: 0 },
      { id: "s2@t", subject: "Re: Quarterly report", from: "bob@dt-mail.test", to: "ana@dt-mail.test", at: 5 },
      // Same subject, unrelated people.
      { id: "s3@t", subject: "Quarterly report", from: "eve@dt-mail.test", to: "zed@dt-mail.test", at: 6 },
      // Same people, 40 days after the last message.
      { id: "s4@t", subject: "Re: Quarterly report", at: 45 },
      // No subject: never matched by subject.
      { id: "s5@t", subject: "", at: 1 },
      { id: "s6@t", subject: "", at: 2 },
    ]);
    await threadMessages(t.db, mb);
    const g = await grouping(mb.mailboxId);
    expect(g["s1@t"]).toBe(g["s2@t"]);
    expect(new Set([g["s1@t"], g["s3@t"], g["s4@t"], g["s5@t"], g["s6@t"]]).size).toBe(5);
  });

  it("subject fallback ignores the owner's own address and plain repeated subjects (review round 1)", async () => {
    const mb = await newMailbox();
    const me = "me@dt-mail.test";
    await insert(mb, [
      // alice → me "Invoice", my reply without headers, then bob → me "Invoice": bob's is a new conversation.
      { id: "i1@t", subject: "Invoice", from: "alice@dt-mail.test", to: me, at: 0 },
      { id: "i2@t", subject: "Re: Invoice", from: me, to: "alice@dt-mail.test", at: 1 },
      { id: "i3@t", subject: "Invoice", from: "bob@dt-mail.test", to: me, at: 9 },
      // carol's "Re: Invoice" shares only my address with the thread: separate.
      { id: "i4@t", subject: "Re: Invoice", from: "carol@dt-mail.test", to: me, at: 10 },
      // A weekly digest from one sender: never one endless thread.
      ...Array.from({ length: 6 }, (_, k) => ({ id: `w${k}@t`, subject: "Your weekly digest", from: "news@dt-mail.test", to: me, at: 20 + 7 * k })),
    ]);
    await threadMessages(t.db, mb, { selfAddresses: [me] });
    const g = await grouping(mb.mailboxId);
    expect(g["i1@t"]).toBe(g["i2@t"]);
    expect(new Set([g["i1@t"], g["i3@t"], g["i4@t"]]).size).toBe(3);
    expect(new Set(Array.from({ length: 6 }, (_, k) => g[`w${k}@t`])).size).toBe(6);
  });

  it("in one chunk: a chain of merges (new into new into existing) leaves one thread and no orphan refs", async () => {
    const mb = await newMailbox();
    await insert(mb, [{ id: "x1@t", subject: "One", at: 0 }]);
    await threadMessages(t.db, mb);
    // Two new unrelated-looking messages, then one linking both of them to x1.
    await insert(mb, [
      { id: "x2@t", subject: "Two", references: ["y@t"], at: 1 },
      { id: "x3@t", subject: "Three", references: ["z@t"], at: 2 },
      { id: "x4@t", subject: "Four", references: ["x1@t", "y@t", "z@t"], at: 3 },
    ]);
    expect(await threadMessages(t.db, mb)).toEqual({ threaded: 3, merged: 2 });
    expect(new Set(Object.values(await grouping(mb.mailboxId))).size).toBe(1);
    const orphanRefs = await sql<{ n: string }>`select count(*) as n from thread_refs r where r.mailbox_id = ${mb.mailboxId}
      and not exists (select 1 from threads t where t.id = r.thread_id)`.execute(t.db);
    expect(orphanRefs.rows[0]!.n).toBe("0");
    expect(await t.db.selectFrom("threads").select("message_count").where("mailbox_id", "=", mb.mailboxId).execute()).toEqual([{ message_count: 4 }]);
  });

  it("a hostile 1000-character CJK subject is capped and threads (review round 1: btree limit)", async () => {
    const mb = await newMailbox();
    const long = `Re: ${"漢".repeat(1000)}`;
    await insert(mb, [{ id: "h1@t", subject: long, at: 0 }, { id: "h2@t", subject: long, at: 1 }]);
    expect(await threadMessages(t.db, mb)).toMatchObject({ threaded: 2 });
    const th = await t.db.selectFrom("threads").select(sql<number>`octet_length(subject_norm)`.as("bytes")).where("mailbox_id", "=", mb.mailboxId).execute();
    expect(th.every((r) => Number(r.bytes) <= 500)).toBe(true);
  });

  it("threads never span mailboxes", async () => {
    const one = await newMailbox();
    const two = await newMailbox();
    await insert(one, [chain[0]!]);
    await insert(two, [chain[1]!]);
    await threadMessages(t.db, one);
    await threadMessages(t.db, two);
    const a = await t.db.selectFrom("messages").select("thread_id").where("mailbox_id", "=", one.mailboxId).executeTakeFirstOrThrow();
    const b = await t.db.selectFrom("messages").select("thread_id").where("mailbox_id", "=", two.mailboxId).executeTakeFirstOrThrow();
    expect(a.thread_id).not.toBe(b.thread_id);
  });

  it("aggregates: counts, unread, dates, latest participants first; refreshed after flag changes", async () => {
    const mb = await newMailbox();
    await insert(mb, [
      { ...chain[0]!, seen: true },
      { ...chain[1]!, seen: false },
      { ...chain[2]!, seen: false, from: "cid@dt-mail.test" },
    ]);
    await threadMessages(t.db, mb);
    const thread = () => t.db.selectFrom("threads").selectAll().where("mailbox_id", "=", mb.mailboxId).executeTakeFirstOrThrow();
    expect(await thread()).toMatchObject({
      message_count: 3,
      unread_count: 2,
      first_message_at: new Date(base),
      last_message_at: new Date(base + 2 * day),
      subject_norm: "plan",
      participants: [
        { name: "", address: "cid@dt-mail.test" },
        { name: "", address: "bob@dt-mail.test" },
        { name: "", address: "ana@dt-mail.test" },
      ],
    });
    // Another client marks everything read; the envelope sync passes the touched messages.
    const ids = (await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", mb.mailboxId).execute()).map((r) => r.id);
    await t.db.updateTable("messages").set({ seen: true }).where("mailbox_id", "=", mb.mailboxId).execute();
    await threadMessages(t.db, mb, { touched: ids });
    expect((await thread()).unread_count).toBe(0);
  });

  it("two threading runs at once on one mailbox give each conversation one thread", async () => {
    const mb = await newMailbox();
    // 150 conversations of 4 messages each, with distinct subjects, so the runs really overlap.
    const many = Array.from({ length: 150 }, (_, k) =>
      chain.map((m) => ({
        ...m,
        id: `${k}-${m.id}`,
        inReplyTo: m.inReplyTo ? `${k}-${m.inReplyTo}` : undefined,
        references: m.references?.map((r) => `${k}-${r}`),
        subject: `${m.subject ?? "Plan"} ${k}`,
      })),
    ).flat();
    await insert(mb, many);
    await Promise.all([threadMessages(t.db, mb), threadMessages(t.db, mb), threadMessages(t.db, mb)]);
    const counts = await t.db.selectFrom("threads").select("message_count").where("mailbox_id", "=", mb.mailboxId).execute();
    expect(counts).toHaveLength(150);
    expect(counts.every((c) => c.message_count === 4)).toBe(true);
  });
});

describe("threading in the sync pipeline (Dovecot)", () => {
  function deps(account: MailboxAccount) {
    return { db: t.db, directory: new StaticMailboxDirectory([account]), log: () => undefined };
  }

  it("fixture mailbox: the room-booking conversation across INBOX and Sent is one thread with snippet and counts; a purge updates it", async () => {
    const user = freshUser("t011a");
    const c = await connectImap(user);
    try {
      await c.mailboxCreate("Projects/Alpha");
      for (const m of buildFixtureMailbox(FIXTURE_USERS[0])) await c.append(m.folder, m.raw, m.flags, new Date(Date.now() - 3_600_000));
      // A fourth message of the room-booking conversation, filed in Projects/Alpha.
      const t3 = buildFixtureMailbox(FIXTURE_USERS[0]).find((m) => m.messageId.startsWith("thread-3."))!;
      await c.append(
        "Projects/Alpha",
        `From: bob@dt-mail.test\r\nSubject: Re: Room booking for Thursday\r\nMessage-ID: <thread-4@dt-mail.test>\r\nIn-Reply-To: <${t3.messageId}>\r\nReferences: <${t3.messageId}>\r\n\r\nok\r\n`,
        [],
        new Date(Date.now() - 1_800_000),
      );
    } finally {
      await c.logout();
    }
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId, address: user });
    await syncFolders(deps(account), account.mailboxId);
    await syncEnvelopes(deps(account), account.mailboxId);
    const threads = () =>
      t.db.selectFrom("threads").select(["subject_norm", "message_count", "unread_count", "snippet"]).where("mailbox_id", "=", account.mailboxId).orderBy("subject_norm").execute();
    const before = await threads();
    expect(before).toHaveLength(6); // 9 messages, the 4-message conversation is one thread
    expect(before.find((x) => x.subject_norm === "room booking for thursday")).toMatchObject({ message_count: 4, unread_count: 2, snippet: null });
    // Bodies give the thread its snippet (latest message with one).
    await syncBodies(deps(account), account.mailboxId);
    expect((await threads()).find((x) => x.subject_norm === "room booking for thursday")!.snippet).toBeTruthy();
    // Projects/Alpha is deleted on the server and purged: the conversation loses one message, the Alpha-only thread goes.
    const c2 = await connectImap(user);
    try {
      await c2.mailboxDelete("Projects/Alpha");
    } finally {
      await c2.logout();
    }
    await syncFolders(deps(account), account.mailboxId);
    await syncFolders(deps(account), account.mailboxId, { now: new Date(Date.now() + 11 * 60_000) });
    const after = await threads();
    expect(after).toHaveLength(5);
    expect(after.find((x) => x.subject_norm === "room booking for thursday")).toMatchObject({ message_count: 3, unread_count: 1 });
    expect(await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", account.mailboxId).where("thread_id", "is", null).execute()).toEqual([]);
  });

  it("no deadlock between threading and a concurrent envelope batch re-storing the same messages (review round 1)", async () => {
    const mailboxId = await createTestMailbox(t.db);
    const mb = { tenantId: DEFAULT_TENANT_ID, mailboxId };
    const folder = await t.db
      .insertInto("folders")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path: "INBOX", name: "INBOX", parent_path: null, delimiter: "/", special_use: "inbox", special_use_source: "name", uidvalidity: 1 })
      .returning("id")
      .executeTakeFirstOrThrow();
    const rows = (seen: boolean): EnvelopeRow[] =>
      Array.from({ length: 400 }, (_, i) => ({
        // Identity keys sort in the reverse order of the arrival times: the batch upsert and threading then lock the
        // same rows in opposite orders, which deadlocks without a common lock.
        uid: i + 1, modseq: null, identityKey: `m:${String(400 - i).padStart(5, "0")}@t`, messageIdHdr: `${String(400 - i).padStart(5, "0")}@t`, inReplyTo: null,
        references: [], draftId: null, unsubscribe: NO_UNSUBSCRIBE, subject: `Re: Load ${i % 7}`, from: [{ name: "", address: `p${i % 5}@dt-mail.test` }], to: [], cc: [], bcc: [], replyTo: [],
        sentAt: null, receivedAt: new Date(base + i * 60_000), size: 1, hasAttachments: false,
        seen, flagged: false, answered: false, draft: false, keywords: [],
      }));
    const target = { id: folder.id, uidvalidity: "1" };
    await storeEnvelopeBatch(t.db, mb, target, rows(false), 1);
    const failures: string[] = [];
    for (let k = 0; k < 20; k++) {
      await t.db.updateTable("messages").set({ thread_id: null }).where("mailbox_id", "=", mailboxId).execute();
      const runs = await Promise.allSettled([
        storeEnvelopeBatch(t.db, mb, target, rows(k % 2 === 0), 1),
        threadMessages(t.db, mb, { touched: [] }),
        storeEnvelopeBatch(t.db, mb, target, rows(k % 2 === 1), 1),
      ]);
      for (const r of runs) if (r.status === "rejected") failures.push(String((r.reason as { code?: string }).code ?? r.reason));
    }
    expect(failures).toEqual([]);
  });

  it("purging a folder of 70 000 messages works (review round 1: no bind-parameter list per message)", async () => {
    const mailboxId = await createTestMailbox(t.db);
    const mb = { tenantId: DEFAULT_TENANT_ID, mailboxId };
    const folder = await t.db
      .insertInto("folders")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path: "Big", name: "Big", parent_path: null, delimiter: "/", special_use: null, special_use_source: null })
      .returning("id")
      .executeTakeFirstOrThrow();
    await sql`insert into messages (tenant_id, mailbox_id, identity_key, received_at, size, seen)
      select ${DEFAULT_TENANT_ID}, ${mailboxId}, 'm:big' || g || '@t', now(), 1, true from generate_series(1, 70000) g`.execute(t.db);
    await sql`insert into message_locations (folder_id, uid, tenant_id, message_id)
      select ${folder.id}, row_number() over (), tenant_id, id from messages where mailbox_id = ${mailboxId}`.execute(t.db);
    // 70 threads of 1000 messages, built in SQL (threading itself is covered above; this is about list sizes).
    await sql`insert into threads (tenant_id, mailbox_id, message_count) select ${DEFAULT_TENANT_ID}, ${mailboxId}, 1000 from generate_series(1, 70)`.execute(t.db);
    await sql`update messages m set thread_id = t.id from (
        select id, row_number() over (order by id) as n from threads where mailbox_id = ${mailboxId}) t,
        (select id, row_number() over (order by id) as k from messages where mailbox_id = ${mailboxId}) x
      where m.id = x.id and t.n = (x.k - 1) / 1000 + 1`.execute(t.db);
    // Every statement must stay short (prod api/worker pools use 10 s; under load one 70 000-row delete passed it):
    // a 3 s budget per statement, where the unchunked orphan delete alone took 4.3 s idle (TASK-012-1).
    await t.db.transaction().execute(async (trx) => {
      await sql`set local statement_timeout = '3s'`.execute(trx);
      await detachFolders(trx, mb, [folder.id], "folders");
    });
    const left = await sql<{ m: string; th: string }>`select (select count(*) from messages where mailbox_id = ${mailboxId}) as m,
      (select count(*) from threads where mailbox_id = ${mailboxId}) as th`.execute(t.db);
    expect(left.rows[0]).toEqual({ m: "0", th: "0" });
  }, 60_000);

  it("purging a folder some messages also live elsewhere: emptied threads go, the rest are refreshed in chunks, jit restored", async () => {
    const mailboxId = await createTestMailbox(t.db);
    const mb = { tenantId: DEFAULT_TENANT_ID, mailboxId };
    const [big, other] = await Promise.all(
      ["Big", "Other"].map((path) =>
        t.db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path, name: path, parent_path: null, delimiter: "/", special_use: null, special_use_source: null }).returning("id").executeTakeFirstOrThrow(),
      ),
    );
    // 1200 threads (more than one update chunk) of two messages each; every message is in Big; in the even threads the
    // first message is also in Other, so 600 threads keep one message and 600 are emptied.
    await sql`insert into threads (tenant_id, mailbox_id, message_count) select ${DEFAULT_TENANT_ID}, ${mailboxId}, 2 from generate_series(1, 1200)`.execute(t.db);
    await sql`insert into messages (tenant_id, mailbox_id, identity_key, received_at, size, seen, thread_id, from_addrs)
      select ${DEFAULT_TENANT_ID}, ${mailboxId}, 'm:p' || th.n || '.' || k || '@t', now() - (k || ' minutes')::interval, 1, k = 1, th.id,
        jsonb_build_array(jsonb_build_object('name', '', 'address', 'p' || k || '@dt-mail.test'))
      from (select id, row_number() over (order by id) as n from threads where mailbox_id = ${mailboxId}) th, generate_series(1, 2) k`.execute(t.db);
    await sql`insert into message_locations (folder_id, uid, tenant_id, message_id)
      select ${big!.id}, row_number() over (order by id), tenant_id, id from messages where mailbox_id = ${mailboxId}`.execute(t.db);
    await sql`insert into message_locations (folder_id, uid, tenant_id, message_id)
      select ${other!.id}, row_number() over (order by m.id), m.tenant_id, m.id from messages m
      join (select id, row_number() over (order by id) as n from threads where mailbox_id = ${mailboxId}) th on th.id = m.thread_id
      where m.mailbox_id = ${mailboxId} and th.n % 2 = 0 and m.identity_key like '%.1@t'`.execute(t.db);
    const out = await t.db.transaction().execute(async (trx) => {
      await sql`set local statement_timeout = '3s'`.execute(trx);
      const before = (await sql<{ jit: string }>`select current_setting('jit') as jit`.execute(trx)).rows[0]!.jit;
      const changes = await detachFolders(trx, mb, [big!.id], "folders");
      const after = (await sql<{ jit: string }>`select current_setting('jit') as jit`.execute(trx)).rows[0]!.jit;
      return { before, after, changes };
    });
    // The caller's transaction keeps its own setting.
    expect(out.after).toBe(out.before);
    expect(out.changes.threadDeletes).toHaveLength(600);
    expect(out.changes.threadUpserts).toHaveLength(600);
    // Every thread left has its one message (k = 1), unread as its remaining location (derived flags follow the
    // locations), and that sender as its only participant: all 600, so no chunk was skipped.
    const rows = await sql<{ c: string; ok: string }>`
      select count(*) as c, count(*) filter (where message_count = 1 and unread_count = 1
        and participants = '[{"name": "", "address": "p1@dt-mail.test"}]'::jsonb) as ok
      from threads where mailbox_id = ${mailboxId}`.execute(t.db);
    expect(rows.rows[0]).toEqual({ c: "600", ok: "600" });
    const msgs = await sql<{ n: string }>`select count(*) as n from messages where mailbox_id = ${mailboxId}`.execute(t.db);
    expect(msgs.rows[0]!.n).toBe("600");
  }, 60_000);
});
