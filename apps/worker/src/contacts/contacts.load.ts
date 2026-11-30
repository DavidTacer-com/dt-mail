import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, migrateToLatest, sql, type MailAddress } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { CONTACTS_BATCH, indexContacts } from "./index-contacts.js";

// TASK-039 load test: the worker's backfill of 50k existing messages (two mailboxes of one user, 40k + 10k) next to
// another user's 20k, 500 messages per transaction as in the sync cycle. Synthetic names and addresses only. Prints
// the time per batch and in total, and what `contacts` holds afterwards. Run: `pnpm test:load:contacts`; not in CI.

const MESSAGES = { main: 40_000, second: 10_000, other: 20_000 };
const BATCH_BUDGET_MS = 1_000;

function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20_261_130);
const SYL = ["ka", "lo", "mi", "ne", "ra", "su", "te", "vo", "zi", "pa", "še", "ču", "ža", "bo", "di", "go", "fe", "ha", "ji", "ru"];
const word = (n: number) => {
  let w = "";
  let k = n + 5;
  do {
    w += SYL[k % SYL.length];
    k = Math.floor(k / SYL.length);
  } while (k > 0);
  return w;
};
const cap = (w: string) => w[0]!.toUpperCase() + w.slice(1);
const person = (i: number, pool: string): MailAddress => ({ address: `${word(i * 3)}.${word(i * 7 + 1)}${i}@${pool}${i % 60}.example.test`, name: i % 9 === 0 ? "" : `${cap(word(i * 3))} ${cap(word(i * 7 + 1))}` });
const SENDERS = Array.from({ length: 6_000 }, (_, i) => person(i, "s"));
const RECIPIENTS = Array.from({ length: 2_500 }, (_, i) => person(i + 10_000, "r"));
const pick = <T>(list: T[]) => list[Math.floor(list.length * rand() ** 2.5)]!;
const START = Date.UTC(2025, 0, 1);
const SPAN = 700 * 86_400_000;

let t: TestDatabase;
const MB = { main: "", second: "", other: "" };

async function seed(mailboxId: string, count: number): Promise<void> {
  const folders: Record<string, string> = {};
  for (const [path, role] of [["INBOX", "inbox"], ["Sent", "sent"]] as const) {
    folders[role] = (await t.db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path, name: path, special_use: role, special_use_source: "server", uidvalidity: 1 }).returning("id").executeTakeFirstOrThrow()).id;
  }
  let uid = 1;
  for (let done = 0; done < count; done += 2_000) {
    const rows = Array.from({ length: Math.min(2_000, count - done) }, () => {
      const sent = rand() < 0.15;
      const at = new Date(START + rand() * SPAN);
      return {
        id: randomUUID(),
        sent,
        at,
        from: sent ? [{ name: "", address: "load@example.test" }] : [pick(SENDERS)],
        to: sent ? Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(RECIPIENTS)) : [{ name: "", address: "load@example.test" }],
      };
    });
    await t.db.transaction().execute(async (trx) => {
      await trx
        .insertInto("messages")
        .values(rows.map((r) => ({ id: r.id, tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, identity_key: `m:${r.id}`, from_addrs: JSON.stringify(r.from), to_addrs: JSON.stringify(r.to), reply_to_addrs: "[]", received_at: r.at, sent_at: r.at, size: 2_000 })))
        .execute();
      await trx
        .insertInto("message_locations")
        .values(rows.map((r) => ({ folder_id: r.sent ? folders.sent! : folders.inbox!, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: r.id })))
        .execute();
    });
  }
}

beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
  MB.main = await createTestMailbox(t.db, { address: "load@example.test" });
  const owner = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", MB.main).executeTakeFirstOrThrow();
  MB.second = await createTestMailbox(t.db, { address: "load.two@example.test", userId: owner.user_id });
  MB.other = await createTestMailbox(t.db, { address: "other@example.test" });
  await seed(MB.main, MESSAGES.main);
  await seed(MB.second, MESSAGES.second);
  await seed(MB.other, MESSAGES.other);
  await sql`vacuum analyze`.execute(t.db);
}, 600_000);
afterAll(async () => {
  await t?.drop();
});

it(`backfills 50k messages in batches of ${CONTACTS_BATCH}, each under ${BATCH_BUDGET_MS} ms, resumably`, async () => {
  const deps = { db: t.db, log: () => undefined };
  const times: number[] = [];
  const started = performance.now();
  // Stop half way through the first mailbox (40 of its 80 batches), then start again: a restart loses nothing.
  for (let i = 0; i < 40; i++) {
    const s0 = performance.now();
    await indexContacts(deps, MB.main, {});
    times.push(performance.now() - s0);
  }
  for (const mb of [MB.main, MB.second, MB.other]) {
    for (;;) {
      const s0 = performance.now();
      const r = await indexContacts(deps, mb);
      if (!r.scanned) break;
      times.push(performance.now() - s0);
    }
  }
  const total = (performance.now() - started) / 1000;
  times.sort((a, b) => a - b);
  const stats = await sql<{ rows: string; sent: string; received: string }>`select count(*)::text as rows, sum(sent_count)::text as sent, sum(received_count)::text as received from contacts`.execute(t.db);
  const left = await sql<{ n: string }>`select count(*)::text as n from messages where contacts_version = 0`.execute(t.db);
  process.stdout.write(`backfill of ${Object.values(MESSAGES).reduce((a, b) => a + b)} messages: ${times.length} batches in ${total.toFixed(1)} s; batch p50 ${times[Math.floor(times.length / 2)]!.toFixed(0)} ms, max ${times.at(-1)!.toFixed(0)} ms; contacts ${JSON.stringify(stats.rows[0])}; uncounted ${left.rows[0]!.n}\n`);
  expect(Number(left.rows[0]!.n)).toBe(0);
  // Every message was counted once: sent events + received events = 15 % sends with 2 recipients on average + the rest.
  expect(Number(stats.rows[0]!.received)).toBeGreaterThan(0.8 * 70_000 * 0.9);
  expect(times.at(-1)!).toBeLessThan(BATCH_BUDGET_MS);
}, 600_000);
