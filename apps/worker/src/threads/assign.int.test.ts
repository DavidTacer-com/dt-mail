import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, type TestDatabase } from "@dt-mail/db/test-util";
import { buildFixtureMailbox, connectImap, FIXTURE_USERS } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncBodies } from "../bodies/sync.js";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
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

const newMailbox = () => ({ tenantId: DEFAULT_TENANT_ID, mailboxId: randomUUID() });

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
      const mb = newMailbox();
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
    const mb = newMailbox();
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
    const mb = newMailbox();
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

  it("threads never span mailboxes", async () => {
    const one = newMailbox();
    const two = newMailbox();
    await insert(one, [chain[0]!]);
    await insert(two, [chain[1]!]);
    await threadMessages(t.db, one);
    await threadMessages(t.db, two);
    const a = await t.db.selectFrom("messages").select("thread_id").where("mailbox_id", "=", one.mailboxId).executeTakeFirstOrThrow();
    const b = await t.db.selectFrom("messages").select("thread_id").where("mailbox_id", "=", two.mailboxId).executeTakeFirstOrThrow();
    expect(a.thread_id).not.toBe(b.thread_id);
  });

  it("aggregates: counts, unread, dates, latest participants first; refreshed after flag changes", async () => {
    const mb = newMailbox();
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
    const mb = newMailbox();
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
    } finally {
      await c.logout();
    }
    const account = testAccount(user);
    await syncFolders(deps(account), account.mailboxId);
    await syncEnvelopes(deps(account), account.mailboxId);
    const threads = () =>
      t.db.selectFrom("threads").select(["subject_norm", "message_count", "unread_count", "snippet"]).where("mailbox_id", "=", account.mailboxId).orderBy("subject_norm").execute();
    const before = await threads();
    expect(before).toHaveLength(6); // 8 messages, the 3-message conversation is one thread
    expect(before.find((x) => x.subject_norm === "room booking for thursday")).toMatchObject({ message_count: 3, unread_count: 1, snippet: null });
    // Bodies give the thread its snippet (latest message with one).
    await syncBodies(deps(account), account.mailboxId);
    expect((await threads()).find((x) => x.subject_norm === "room booking for thursday")!.snippet).toBeTruthy();
    // The Sent folder is deleted on the server and purged: the thread loses that message.
    const c2 = await connectImap(user);
    try {
      await c2.mailboxDelete("Projects/Alpha");
    } finally {
      await c2.logout();
    }
    await syncFolders(deps(account), account.mailboxId);
    await syncFolders(deps(account), account.mailboxId, { now: new Date(Date.now() + 11 * 60_000) });
    const after = await threads();
    expect(after).toHaveLength(5); // the Alpha thread had only that message: gone
    expect(await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", account.mailboxId).where("thread_id", "is", null).execute()).toEqual([]);
  });
});
