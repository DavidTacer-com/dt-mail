import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, purgeMailboxData } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
import { loadAiConfig } from "./ai.config.js";
import { AI_CONFIG } from "./ai.module.js";
import { FAKE_VALID_KEY_PREFIX, FakeProvider } from "./fake.provider.js";
import { MANAGED_KEY } from "./managed-key.js";
import { AI_PROVIDER } from "./provider.js";

// TASK-028b: stored summaries over HTTP with the real schema and the fake provider: stored on `done`, read back by
// `GET /ai/summary`, stale detection, scoped to the caller, gone with the mailbox purge and when AI is turned off.
// Synthetic mail only.

process.env.DT_VAULT_KEYS_FILE = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;

const fake = new FakeProvider();
const config = { ...loadAiConfig({}), callsPerMinute: 1000 };
let t: IntApp;
const KEY = `${FAKE_VALID_KEY_PREFIX}summaries-0001`;
const SUMMARY = "- Ana predlaga torek ob 9h.\n- Prosi za ponudbo.";

type Stored = { text: string; createdAt: string; language: string; basedOnMessageId: string; omittedBlocks: number; newMessages: number };

async function summarize(as: Principal, threadId: string, locale?: "sl" | "en") {
  const res = await fetch(`${t.url}/api/v1/ai/summarize`, { method: "POST", headers: { ...asPrincipal(as), "Content-Type": "application/json" }, body: JSON.stringify({ threadId, ...(locale ? { locale } : {}) }) });
  return { status: res.status, text: await res.text() };
}

async function stored(as: Principal, threadId: string): Promise<{ status: number; summary: Stored | null | undefined; cache: string | null }> {
  const res = await fetch(`${t.url}/api/v1/ai/summary?threadId=${threadId}`, { headers: asPrincipal(as) });
  const body = (await res.json()) as { summary?: Stored | null };
  return { status: res.status, summary: body.summary, cache: res.headers.get("cache-control") };
}

async function settings(as: Principal, body: unknown) {
  const r = await fetch(`${t.url}/api/v1/ai/settings`, { method: "PUT", headers: { ...asPrincipal(as), "Content-Type": "application/json" }, body: JSON.stringify(body) });
  expect(r.status).toBe(200);
}

async function owner(mailboxId: string): Promise<Principal> {
  const row = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  return { tenantId: DEFAULT_TENANT_ID, userId: row.user_id };
}

const base = Date.UTC(2026, 10, 2, 8);

/** One message of a thread `hours` after the base time; a thread is created when `threadId` is null. */
async function add(mailboxId: string, threadId: string | null, hours: number, o: { draft?: boolean } = {}): Promise<{ threadId: string; id: string }> {
  const tid =
    threadId ??
    (await t.t.db.insertInto("threads").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, last_message_at: new Date(base + hours * 3600_000) }).returning("id").executeTakeFirstOrThrow()).id;
  const at = new Date(base + hours * 3600_000);
  const row = await t.t.db
    .insertInto("messages")
    .values({
      tenant_id: DEFAULT_TENANT_ID,
      mailbox_id: mailboxId,
      identity_key: `m:${randomUUID()}`,
      subject: "Termin",
      from_addrs: JSON.stringify([{ name: "Ana", address: "ana@example.test" }]),
      to_addrs: JSON.stringify([]),
      reply_to_addrs: JSON.stringify([]),
      received_at: at,
      sent_at: at,
      size: 10,
      seen: true,
      draft: o.draft ?? false,
      body_state: "fetched",
      thread_id: tid,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await t.t.db.insertInto("message_bodies").values({ message_id: row.id, tenant_id: DEFAULT_TENANT_ID, text_body: `Sporočilo ob ${hours}h.`, html_body: null }).execute();
  return { threadId: tid, id: row.id };
}

let alice: Principal;
let bob: Principal;
let aliceMailbox = "";
const rows = (threadId: string) => t.t.db.selectFrom("ai_summaries").selectAll().where("thread_id", "=", threadId).execute();

beforeAll(async () => {
  t = await createIntApp([], { overrides: [[AI_PROVIDER, fake], [AI_CONFIG, config], [MANAGED_KEY, { get: () => null }]] });
  aliceMailbox = await createTestMailbox(t.t.db, { address: `alice-${randomUUID().slice(0, 6)}@example.test` });
  alice = await owner(aliceMailbox);
  bob = await owner(await createTestMailbox(t.t.db, { address: `bob-${randomUUID().slice(0, 6)}@example.test` }));
  for (const p of [alice, bob]) await settings(p, { apiKey: KEY, mode: "byok" });
});
beforeEach(() => {
  fake.options = { reply: () => SUMMARY };
});
afterAll(async () => {
  await t.close();
});

describe("stored summaries (TASK-028b)", () => {
  it("a finished summary is stored and read back; newer mail makes it stale, a draft does not; regenerating replaces it", async () => {
    const first = await add(aliceMailbox, null, 0);
    const second = await add(aliceMailbox, first.threadId, 1);
    expect(await stored(alice, first.threadId)).toEqual({ status: 200, summary: null, cache: "no-store" });

    expect((await summarize(alice, first.threadId, "en")).status).toBe(200);
    const s = (await stored(alice, first.threadId)).summary!;
    expect(s).toMatchObject({ text: SUMMARY, language: "en", basedOnMessageId: second.id, omittedBlocks: 0, newMessages: 0 });
    expect(Date.now() - Date.parse(s.createdAt)).toBeLessThan(60_000);
    // The stored row: what the summary covered and its model; never the prompt.
    const [row] = await rows(first.threadId);
    expect(Object.keys(row!).sort()).toEqual(["based_on_message_id", "created_at", "id", "language", "mailbox_id", "model", "omitted_blocks", "tenant_id", "text", "thread_id", "user_id"]);
    expect(row!.model).not.toBe("");

    await add(aliceMailbox, first.threadId, 5, { draft: true }); // the user's own draft: nothing new to summarise
    expect((await stored(alice, first.threadId)).summary!.newMessages).toBe(0);
    const third = await add(aliceMailbox, first.threadId, 6);
    expect((await stored(alice, first.threadId)).summary!.newMessages).toBe(1);

    fake.options = { reply: () => "- Nov povzetek." };
    await summarize(alice, first.threadId);
    expect((await stored(alice, first.threadId)).summary).toMatchObject({ text: "- Nov povzetek.", language: "sl", basedOnMessageId: third.id, newMessages: 0 });
    expect(await rows(first.threadId)).toHaveLength(1); // one row per user and thread
  });

  it("a failed or empty answer keeps the earlier summary", async () => {
    const m = await add(aliceMailbox, null, 0);
    await summarize(alice, m.threadId);
    const before = (await stored(alice, m.threadId)).summary;
    fake.options = { reply: () => "- Ne bo shranjeno.", failWith: "overloaded", failAfterChunks: 1 };
    const failed = await summarize(alice, m.threadId);
    expect(failed.text).toContain("event: error");
    fake.options = { reply: () => "   " };
    await summarize(alice, m.threadId);
    expect((await stored(alice, m.threadId)).summary).toEqual(before);
  });

  it("user B never sees or reads A's summary; A's thread is 404 for B", async () => {
    const m = await add(aliceMailbox, null, 0);
    await summarize(alice, m.threadId);
    expect(await stored(bob, m.threadId)).toMatchObject({ status: 404 });
    expect((await summarize(bob, m.threadId)).status).toBe(404);
    // A row with B's user id on A's thread (impossible through the api) is still not shown to A, nor to B.
    const [a] = await rows(m.threadId);
    await t.t.db.updateTable("ai_summaries").set({ user_id: bob.userId }).where("id", "=", a!.id).execute();
    expect((await stored(alice, m.threadId)).summary).toBeNull();
    expect(await stored(bob, m.threadId)).toMatchObject({ status: 404 });
    // Validation: not a uuid.
    expect((await fetch(`${t.url}/api/v1/ai/summary?threadId=x`, { headers: asPrincipal(alice) })).status).toBe(400);
  });

  it("goes with the thread and with the mailbox purge (TASK-023)", async () => {
    const box = await createTestMailbox(t.t.db, { address: `purge-${randomUUID().slice(0, 6)}@example.test` });
    const p = await owner(box);
    await settings(p, { apiKey: KEY, mode: "byok" });
    const one = await add(box, null, 0);
    const two = await add(box, null, 1);
    await summarize(p, one.threadId);
    await summarize(p, two.threadId);
    // The thread goes (its last message expunged): its summary goes with it.
    await t.t.db.deleteFrom("threads").where("id", "=", one.threadId).execute();
    expect(await rows(one.threadId)).toEqual([]);
    expect(await rows(two.threadId)).toHaveLength(1);
    // Mailbox removal / paused purge.
    await t.t.db.updateTable("mailboxes").set({ status: "removing" }).where("id", "=", box).execute();
    await purgeMailboxData(t.t.db, box);
    expect(await t.t.db.selectFrom("ai_summaries").select("id").where("mailbox_id", "=", box).execute()).toEqual([]);
  });

  it("turning AI off deletes the user's summaries, and only theirs; removing the last key does too", async () => {
    const mine = await add(aliceMailbox, null, 0);
    await summarize(alice, mine.threadId);
    const bobBox = await createTestMailbox(t.t.db, { address: `bob2-${randomUUID().slice(0, 6)}@example.test` });
    const bob2 = await owner(bobBox);
    await settings(bob2, { apiKey: KEY, mode: "byok" });
    const theirs = await add(bobBox, null, 0);
    await summarize(bob2, theirs.threadId);

    await settings(alice, { mode: "off" });
    expect(await t.t.db.selectFrom("ai_summaries").select("id").where("user_id", "=", alice.userId).execute()).toEqual([]);
    expect(await rows(theirs.threadId)).toHaveLength(1);
    // GET still answers (no stored summary), with AI off.
    expect((await stored(alice, mine.threadId)).summary).toBeNull();

    await settings(bob2, { removeKey: true }); // own-key mode without a key turns AI off
    expect(await rows(theirs.threadId)).toEqual([]);
    await settings(alice, { mode: "byok" });
  });
});
