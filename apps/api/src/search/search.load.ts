import { randomUUID } from "node:crypto";
import { addressText, DEFAULT_TENANT_ID, sql, writeSearchDocuments, type Database, type Kysely, type MailAddress } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

// TASK-020 load test: p95 of GET /search < 300 ms on a 50k-message fixture (the user's two mailboxes, 40k + 10k) next to
// another user's 20k messages, through the real app and database. Synthetic text only: words made of syllables, never
// real mail (DEVELOPMENT-RULES §17). Run: `pnpm test:load:search` (needs `pnpm env:up`); not part of CI.
// Prints per-query p50/p95/max (page 1 and, where there is one, page 2) and the rows of page 1.

process.env.DT_VAULT_KEYS_FILE = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;

const MESSAGES = { main: 40_000, second: 10_000, other: 20_000 };
const RUNS = Number(process.env.SEARCH_LOAD_RUNS ?? 30);
const P95_BUDGET_MS = 300;

/** Deterministic PRNG (mulberry32), so every run builds the same fixture. */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20_261_129);
const SYL = ["ka", "lo", "mi", "ne", "ra", "su", "te", "vo", "zi", "pa", "še", "ču", "ža", "bo", "di", "go", "fe", "ha", "ji", "ru"];
const VOCAB = Array.from({ length: 6_000 }, (_, i) => {
  let w = "";
  let n = i + 7;
  do {
    w += SYL[n % SYL.length];
    n = Math.floor(n / SYL.length);
  } while (n > 0);
  return w + (i % 3 === 0 ? "n" : "");
});
/** Zipf-like: a few words are very common, most are rare. */
const pickWord = () => VOCAB[Math.floor(VOCAB.length * rand() ** 3)]!;
const words = (n: number) => Array.from({ length: n }, pickWord).join(" ");
const cap = (w: string) => w[0]!.toUpperCase() + w.slice(1);
const SENDERS: MailAddress[] = Array.from({ length: 400 }, (_, i) => ({ name: `${cap(VOCAB[i * 7]!)} ${cap(VOCAB[i * 11 + 3]!)}`, address: `${VOCAB[i * 7]}.${VOCAB[i * 13 + 1]}@d${i % 40}.example.test` }));
const pickSender = () => SENDERS[Math.floor(SENDERS.length * rand() ** 2)]!;
const START = Date.UTC(2025, 0, 1);
const SPAN = 700 * 86_400_000;

let t: IntApp;
let user: Principal;
const MB = { main: "", second: "", other: "" };

async function folders(db: Kysely<Database>, mailboxId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [path, role] of [["INBOX", "inbox"], ["Sent", "sent"], ["Archive", "archive"], ["Trash", "trash"]] as const) {
    const r = await db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path, name: path, special_use: role, special_use_source: "server", uidvalidity: 1 }).returning("id").executeTakeFirstOrThrow();
    out[role] = r.id;
  }
  return out;
}

/** Threads of 1–5 messages with locations and search documents, inserted in batches as sync and the indexer store them. */
async function seed(db: Kysely<Database>, mailboxId: string, count: number): Promise<void> {
  const f = await folders(db, mailboxId);
  let uid = 1;
  let made = 0;
  while (made < count) {
    const batch: { thread: string; msgs: { id: string; at: Date; subject: string; from: MailAddress; to: MailAddress[]; body: string; seen: boolean; flagged: boolean; att: boolean; folder: string }[] }[] = [];
    for (let n = 0; n < 2_000 && made < count; ) {
      const size = Math.min(1 + Math.floor(rand() ** 2 * 5), count - made);
      const subject = cap(words(2 + Math.floor(rand() * 5)));
      const first = START + rand() * SPAN;
      const r = rand();
      const folder = r < 0.7 ? f.inbox! : r < 0.85 ? f.archive! : r < 0.95 ? f.sent! : f.trash!;
      const msgs = Array.from({ length: size }, (_, i) => ({
        id: randomUUID(),
        at: new Date(first + i * 3_600_000 * (1 + rand() * 48)),
        subject: i ? `Re: ${subject}` : subject,
        from: pickSender(),
        to: [pickSender(), ...(rand() < 0.3 ? [pickSender()] : [])],
        body: words(60 + Math.floor(rand() * 200)),
        seen: rand() < 0.85,
        flagged: rand() < 0.04,
        att: rand() < 0.12,
        folder,
      }));
      batch.push({ thread: randomUUID(), msgs });
      n += size;
      made += size;
    }
    const all = batch.flatMap((b) => b.msgs.map((m) => ({ ...m, thread: b.thread })));
    await db.transaction().execute(async (trx) => {
      await trx
        .insertInto("threads")
        .values(
          batch.map((b) => ({
            id: b.thread,
            tenant_id: DEFAULT_TENANT_ID,
            mailbox_id: mailboxId,
            first_message_at: b.msgs[0]!.at,
            last_message_at: b.msgs.at(-1)!.at,
            message_count: b.msgs.length,
            unread_count: b.msgs.filter((m) => !m.seen).length,
            flagged: b.msgs.some((m) => m.flagged),
            has_attachments: b.msgs.some((m) => m.att),
            snippet: b.msgs.at(-1)!.body.slice(0, 120),
            participants: JSON.stringify(b.msgs.map((m) => m.from).slice(0, 10)),
          })),
        )
        .execute();
      await trx
        .insertInto("messages")
        .values(
          all.map((m) => ({
            id: m.id,
            tenant_id: DEFAULT_TENANT_ID,
            mailbox_id: mailboxId,
            identity_key: `m:${m.id}`,
            subject: m.subject,
            from_addrs: JSON.stringify([m.from]),
            to_addrs: JSON.stringify(m.to),
            reply_to_addrs: "[]",
            received_at: m.at,
            size: 2_000,
            seen: m.seen,
            flagged: m.flagged,
            has_attachments: m.att,
            snippet: m.body.slice(0, 120),
            body_state: "fetched" as const,
            thread_id: m.thread,
          })),
        )
        .execute();
      await trx
        .insertInto("message_locations")
        .values(all.map((m) => ({ folder_id: m.folder, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: m.id, seen: m.seen, flagged: m.flagged })))
        .execute();
      for (let i = 0; i < all.length; i += 500) {
        await writeSearchDocuments(
          trx,
          all.slice(i, i + 500).map((m) => ({ messageId: m.id, tenantId: DEFAULT_TENANT_ID, mailboxId, subject: m.subject, from: addressText([m.from]), to: addressText(m.to), body: m.body })),
        );
      }
    });
  }
}

beforeAll(async () => {
  t = await createIntApp();
  MB.main = await createTestMailbox(t.t.db, { address: "load@example.test" });
  const owner = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", MB.main).executeTakeFirstOrThrow();
  user = { tenantId: DEFAULT_TENANT_ID, userId: owner.user_id };
  MB.second = await createTestMailbox(t.t.db, { address: "load.two@example.test", userId: user.userId });
  MB.other = await createTestMailbox(t.t.db, { address: "other@example.test" });
  const started = Date.now();
  await seed(t.t.db, MB.main, MESSAGES.main);
  await seed(t.t.db, MB.second, MESSAGES.second);
  await seed(t.t.db, MB.other, MESSAGES.other);
  await sql`vacuum analyze`.execute(t.t.db);
  const size = await sql<{ table: string; index: string; rows: string }>`
    select pg_size_pretty(pg_relation_size('message_search')) as table, pg_size_pretty(pg_relation_size('message_search_tsv')) as index,
      (select count(*) from message_search)::text as rows`.execute(t.t.db);
  process.stdout.write(`fixture: ${MESSAGES.main + MESSAGES.second} messages of the user + ${MESSAGES.other} of another user in ${((Date.now() - started) / 1000).toFixed(1)} s; message_search ${JSON.stringify(size.rows[0])}\n`);
}, 600_000);
afterAll(async () => {
  // SEARCH_LOAD_KEEP=1 keeps the fixture database for EXPLAIN (its name is printed); drop it by hand afterwards.
  if (process.env.SEARCH_LOAD_KEEP === "1") {
    process.stdout.write(`kept database ${t.t.name}\n`);
    await t.app.close();
    await t.t.db.destroy();
  } else await t?.close();
});

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;

it(`GET /search p95 < ${P95_BUDGET_MS} ms per query shape`, async () => {
  const common = VOCAB[0]!;
  const common2 = VOCAB[1]!;
  const rare = VOCAB[5_000]!;
  const sender = SENDERS[3]!;
  const accented = VOCAB.find((w, i) => i < 200 && /[šču]/.test(w))!;
  const plain = accented.normalize("NFD").replace(/\p{M}/gu, "");
  const cases: [label: string, q: string, extra?: Record<string, string>][] = [
    ["rare word", rare],
    ["common word", common],
    ["two common words", `${common} ${common2}`],
    ["prefix, 3 letters", common.slice(0, 3)],
    ["prefix, 2 letters", common.slice(0, 2)],
    ['"phrase"', `"${common} ${common2}"`],
    ["word -word", `${common} -${common2}`],
    ["without diacritics", plain],
    ["from:local-part", `from:${sender.address.split("@")[0]}`],
    ["from:address", `from:${sender.address}`],
    ["to:name", `to:${SENDERS[5]!.name!.split(" ")[0]!.toLowerCase()}`],
    ["subject:word", `subject:${VOCAB[2]}`],
    ["is:unread", "is:unread"],
    ["is:starred", "is:starred"],
    ["has:attachment in:inbox", "has:attachment in:inbox"],
    ["word after: before: (one month)", `${common} after:2025-06-01 before:2025-07-01`],
    ["word in:trash", `${VOCAB[4]} in:trash`],
    ["word is:unread has:attachment", `${common} is:unread has:attachment`],
    ["common word, one mailbox", common, { mailboxId: MB.second }],
  ];
  const report: string[] = [];
  const all: number[] = [];
  let worst = 0;
  for (const [label, q, extra = {}] of cases) {
    const url = `${t.url}/api/v1/search?${new URLSearchParams({ q, ...extra })}`;
    const first = await fetch(url, { headers: asPrincipal(user) });
    expect(first.status).toBe(200);
    const body = (await first.json()) as { items: unknown[]; nextCursor: string | null };
    const samples: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const s = performance.now();
      const res = await fetch(url, { headers: asPrincipal(user) });
      await res.arrayBuffer();
      samples.push(performance.now() - s);
    }
    // Page 2 of every query that has one.
    if (body.nextCursor) {
      const url2 = `${url}&${new URLSearchParams({ cursor: body.nextCursor })}`;
      for (let i = 0; i < RUNS; i++) {
        const s = performance.now();
        await (await fetch(url2, { headers: asPrincipal(user) })).arrayBuffer();
        samples.push(performance.now() - s);
      }
    }
    samples.sort((a, b) => a - b);
    all.push(...samples);
    const p95 = pct(samples, 95);
    worst = Math.max(worst, p95);
    report.push(label.padEnd(34) + `p50 ${pct(samples, 50).toFixed(1).padStart(6)}  p95 ${p95.toFixed(1).padStart(6)}  max ${samples.at(-1)!.toFixed(1).padStart(6)} ms  rows ${String(body.items.length).padStart(3)}${body.nextCursor ? "+" : " "}`);
  }
  all.sort((a, b) => a - b);
  process.stdout.write(`${report.join("\n")}\nall ${all.length} requests: p50 ${pct(all, 50).toFixed(1)} p95 ${pct(all, 95).toFixed(1)} max ${all.at(-1)!.toFixed(1)} ms\n`);
  // The other user's mail is never in the user's results (spot check on the fixture).
  const otherIds = new Set((await t.t.db.selectFrom("threads").select("id").where("mailbox_id", "=", MB.other).execute()).map((r) => r.id));
  const mine = (await (await fetch(`${t.url}/api/v1/search?${new URLSearchParams({ q: common, limit: "100" })}`, { headers: asPrincipal(user) })).json()) as { items: { id: string }[] };
  expect(mine.items.some((i) => otherIds.has(i.id))).toBe(false);
  expect(worst).toBeLessThan(P95_BUDGET_MS);
}, 600_000);

