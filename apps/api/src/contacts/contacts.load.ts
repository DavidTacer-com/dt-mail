import { contactKey } from "@dt-mail/core";
import { DEFAULT_TENANT_ID, recordContactEvents, sql, type ContactEvent } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

// TASK-039 load test: p95 of GET /contacts/suggest < 50 ms for a user with 50k messages (two mailboxes, 40k + 10k) next to
// another user's 20k, through the real app and database. The contacts are what the worker derives from such mail
// (15 % of the messages in Sent with 1–3 recipients, the rest received; a long tail of senders; the worker's own
// backfill speed is `apps/worker/src/contacts/contacts.load.ts`). Synthetic names and addresses only, never real mail
// (DEVELOPMENT-RULES §17). Run: `pnpm test:load:contacts` (needs `pnpm env:up`); not part of CI.

process.env.DT_VAULT_KEYS_FILE = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;

const MESSAGES = { main: 40_000, second: 10_000, other: 20_000 };
const RUNS = Number(process.env.CONTACTS_LOAD_RUNS ?? 60);
const P95_BUDGET_MS = 50;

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
interface Person {
  address: string;
  name: string;
}
const person = (i: number, pool: string): Person => ({ address: `${word(i * 3)}.${word(i * 7 + 1)}${i}@${pool}${i % 60}.example.test`, name: i % 9 === 0 ? "" : `${cap(word(i * 3))} ${cap(word(i * 7 + 1))}` });
const SENDERS = Array.from({ length: 6_000 }, (_, i) => person(i, "s"));
const RECIPIENTS = Array.from({ length: 2_500 }, (_, i) => person(i + 10_000, "r"));
// No-reply senders are a fifth of the heavy senders: they are in the table (and filtered when asked).
for (let i = 0; i < 1_200; i += 1) SENDERS[i] = { address: `${i % 2 ? "noreply" : "notifications"}+${i}@bulk${i % 40}.example.test`, name: `Service ${i}` };
const pick = <T>(list: T[]) => list[Math.floor(list.length * rand() ** 2.5)]!;
const START = Date.UTC(2025, 0, 1);
const SPAN = 700 * 86_400_000;

function eventsFor(count: number): ContactEvent[] {
  const events: ContactEvent[] = [];
  for (let m = 0; m < count; m++) {
    const at = new Date(START + rand() * SPAN);
    if (rand() < 0.15) {
      for (let r = 0, n = 1 + Math.floor(rand() * 3); r < n; r++) {
        const p = pick(RECIPIENTS);
        events.push({ address: p.address, name: p.name, nameKey: p.name ? contactKey(p.name) : "", kind: "sent", at });
      }
    } else {
      const p = pick(SENDERS);
      events.push({ address: p.address, name: p.name, nameKey: p.name ? contactKey(p.name) : "", kind: "received", at });
    }
  }
  return events;
}

let t: IntApp;
let user: Principal;
const MB = { main: "", second: "", other: "" };

beforeAll(async () => {
  t = await createIntApp();
  MB.main = await createTestMailbox(t.t.db, { address: "load@example.test" });
  const owner = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", MB.main).executeTakeFirstOrThrow();
  user = { tenantId: DEFAULT_TENANT_ID, userId: owner.user_id };
  MB.second = await createTestMailbox(t.t.db, { address: "load.two@example.test", userId: user.userId });
  MB.other = await createTestMailbox(t.t.db, { address: "other@example.test" });
  const otherOwner = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", MB.other).executeTakeFirstOrThrow();
  for (const [mb, count, userId] of [[MB.main, MESSAGES.main, user.userId], [MB.second, MESSAGES.second, user.userId], [MB.other, MESSAGES.other, otherOwner.user_id]] as const) {
    const events = eventsFor(count);
    for (let i = 0; i < events.length; i += 5_000) await recordContactEvents(t.t.db, { tenantId: DEFAULT_TENANT_ID, userId, mailboxId: mb }, events.slice(i, i + 5_000));
  }
  await sql`vacuum analyze contacts`.execute(t.t.db);
  const stats = await sql<{ rows: string; mine: string; distinct: string }>`
    select count(*)::text as rows, count(*) filter (where user_id = ${user.userId})::text as mine, count(distinct address) filter (where user_id = ${user.userId})::text as distinct from contacts`.execute(t.t.db);
  process.stdout.write(`fixture: contacts of ${MESSAGES.main + MESSAGES.second} messages of the user + ${MESSAGES.other} of another: ${JSON.stringify(stats.rows[0])}\n`);
}, 600_000);
afterAll(async () => {
  // CONTACTS_LOAD_KEEP=1 keeps the fixture database for EXPLAIN (its name is printed); drop it by hand afterwards.
  if (process.env.CONTACTS_LOAD_KEEP === "1") {
    process.stdout.write(`kept database ${t.t.name}\n`);
    await t.app.close();
    await t.t.db.destroy();
  } else await t?.close();
});

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;

it(`GET /contacts/suggest p95 < ${P95_BUDGET_MS} ms per query shape`, async () => {
  const known = SENDERS[2_000]!;
  const recipient = RECIPIENTS[10]!;
  const cases: [label: string, q: string, limit?: number][] = [
    ["1 letter", "k"],
    ["1 letter, limit 20", "m", 20],
    ["1 letter, rare", "q"],
    ["2 letters", "ka"],
    ["3 letters", "kam"],
    ["name word start", known.name.split(" ")[1]!.slice(0, 3).toLowerCase()],
    ["name with accent typed plain", "se"],
    ["accented query", "še"],
    ["address prefix", known.address.slice(0, 8)],
    ["full address", recipient.address],
    ["two words", `${recipient.name.split(" ")[0]!.slice(0, 3)} ${recipient.name.split(" ")[1]!.slice(0, 2)}`],
    ["no match", "xqz"],
    ["automated prefix", "noreply"],
  ];
  const report: string[] = [];
  const all: number[] = [];
  let worst = 0;
  for (const [label, q, limit = 8] of cases) {
    const url = `${t.url}/api/v1/contacts/suggest?${new URLSearchParams({ q, limit: String(limit) })}`;
    const first = await fetch(url, { headers: asPrincipal(user) });
    expect(first.status).toBe(200);
    const body = (await first.json()) as { items: { address: string }[] };
    const samples: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const s = performance.now();
      const res = await fetch(url, { headers: asPrincipal(user) });
      await res.arrayBuffer();
      samples.push(performance.now() - s);
    }
    samples.sort((a, b) => a - b);
    all.push(...samples);
    const p95 = pct(samples, 95);
    worst = Math.max(worst, p95);
    report.push(label.padEnd(30) + `p50 ${pct(samples, 50).toFixed(1).padStart(6)}  p95 ${p95.toFixed(1).padStart(6)}  max ${samples.at(-1)!.toFixed(1).padStart(6)} ms  rows ${String(body.items.length).padStart(3)}`);
  }
  all.sort((a, b) => a - b);
  process.stdout.write(`${report.join("\n")}\nall ${all.length} requests: p50 ${pct(all, 50).toFixed(1)} p95 ${pct(all, 95).toFixed(1)} max ${all.at(-1)!.toFixed(1)} ms\n`);
  expect(worst).toBeLessThan(P95_BUDGET_MS);
}, 600_000);
