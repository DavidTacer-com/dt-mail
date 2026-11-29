import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, migrateToLatest, SEARCH_VERSION, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { storeBody } from "../bodies/store.js";
import { indexSearch, searchBodyText } from "./index-messages.js";

// TASK-020: the search indexer (database only). Synthetic mail only (DEVELOPMENT-RULES §17).

let t: TestDatabase;
let mailbox = "";
let other = "";
const logs: Record<string, unknown>[] = [];
const deps = () => ({ db: t.db, log: (e: Record<string, unknown>) => logs.push(e) });

beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});
beforeEach(async () => {
  logs.length = 0;
  mailbox = await createTestMailbox(t.db);
  other = await createTestMailbox(t.db);
});

async function message(mb: string, o: { at: number; subject?: string; text?: string | null; html?: string | null; cc?: string }): Promise<string> {
  const row = await t.db
    .insertInto("messages")
    .values({
      tenant_id: DEFAULT_TENANT_ID,
      mailbox_id: mb,
      identity_key: `m:${randomUUID()}`,
      subject: o.subject ?? "Note",
      from_addrs: JSON.stringify([{ name: "Žiga Kovač", address: "ziga.kovac@primer.example.test" }]),
      to_addrs: JSON.stringify([{ name: "", address: "reader@example.test" }]),
      cc_addrs: JSON.stringify(o.cc ? [{ name: "", address: o.cc }] : []),
      reply_to_addrs: "[]",
      received_at: new Date(Date.UTC(2026, 10, 1) + o.at * 60_000),
      size: 1,
      body_state: o.text === undefined && o.html === undefined ? "pending" : "fetched",
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  if (o.text !== undefined || o.html !== undefined) {
    await t.db.insertInto("message_bodies").values({ message_id: row.id, tenant_id: DEFAULT_TENANT_ID, text_body: o.text ?? null, html_body: o.html ?? null }).execute();
  }
  return row.id;
}

/** Whether the message's search document matches a tsquery (as the api builds it). */
async function matches(id: string, tsquery: string): Promise<boolean> {
  const r = await sql<{ ok: boolean }>`select tsv @@ to_tsquery('dt_search', ${tsquery}) as ok from message_search where message_id = ${id}`.execute(t.db);
  return r.rows[0]?.ok ?? false;
}
const version = async (id: string) => (await t.db.selectFrom("messages").select("search_version").where("id", "=", id).executeTakeFirstOrThrow()).search_version;

describe("searchBodyText", () => {
  it("takes the text part, else the HTML's visible text, and reads a text part that carries HTML as HTML", () => {
    expect(searchBodyText("plain words", "<p>html words</p>")).toBe("plain words");
    expect(searchBodyText(null, '<p>html <b>words</b></p><div style="display:none">hidden</div>')).toMatch(/^\s*html words\s*$/);
    expect(searchBodyText("<div><p>tagged words</p></div>", null).trim()).toBe("tagged words");
    expect(searchBodyText(null, null)).toBe("");
  });
});

describe("indexSearch", () => {
  it("indexes new rows of one mailbox, newest first in batches, with weights per part", async () => {
    const old = await message(mailbox, { at: 1, subject: "Pošta za četrtek", text: "kvarkel body", cc: "oto@team.example.test" });
    const mid = await message(mailbox, { at: 2, html: "<p>glimmer <i>stone</i></p>" });
    const pending = await message(mailbox, { at: 3, subject: "Envelope only" });
    const foreign = await message(other, { at: 4, text: "kvarkel" });

    expect(await indexSearch(deps(), mailbox, { limit: 2 })).toEqual({ indexed: 2 });
    expect([await version(pending), await version(mid), await version(old)]).toEqual([SEARCH_VERSION, SEARCH_VERSION, 0]);
    expect(await indexSearch(deps(), mailbox, { limit: 2 })).toEqual({ indexed: 1 });
    expect(await indexSearch(deps(), mailbox)).toEqual({ indexed: 0 });
    expect(await version(foreign)).toBe(0);

    expect(await matches(old, "'posta':A & 'cetrtek':A")).toBe(true);
    expect(await matches(old, "'kvarkel':D")).toBe(true);
    expect(await matches(old, "'kvarkel':A")).toBe(false);
    expect(await matches(old, "'ziga':B & 'kovac':B & 'primer.example.test':B & 'ziga.kovac':B")).toBe(true);
    expect(await matches(old, "'oto':C & 'team.example.test':C")).toBe(true);
    expect(await matches(mid, "'glimmer' <-> 'stone'")).toBe(true);
    expect(await matches(pending, "'envelope':A")).toBe(true);
    const row = await t.db.selectFrom("message_search").select(["tenant_id", "mailbox_id"]).where("message_id", "=", old).executeTakeFirstOrThrow();
    expect(row).toEqual({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailbox });
    // Logs carry counts only.
    expect(JSON.stringify(logs)).not.toMatch(/kvarkel|posta|pošta|ziga|glimmer/i);
    expect(logs.at(0)).toMatchObject({ msg: "search indexed", mailboxId: mailbox, indexed: 2 });
  });

  it("indexes a body stored later again (storeBody resets the version)", async () => {
    const id = await message(mailbox, { at: 1, subject: "Later body" });
    await indexSearch(deps(), mailbox);
    expect(await matches(id, "'zebrafjord'")).toBe(false);
    const stored = await storeBody(t.db, { tenantId: DEFAULT_TENANT_ID, mailboxId: mailbox }, id, { text: "zebrafjord arrived", html: null, remoteImages: 0, truncated: false, snippet: "zebrafjord arrived", attachments: [] });
    expect(stored).toBe(true);
    expect(await version(id)).toBe(0);
    expect(await indexSearch(deps(), mailbox)).toEqual({ indexed: 1 });
    expect(await matches(id, "'zebrafjord' & 'later':A")).toBe(true);
    // One row per message, replaced in place.
    expect((await t.db.selectFrom("message_search").select("message_id").where("message_id", "=", id).execute()).length).toBe(1);
  });

  it("skips rows another transaction holds (a body being stored) and takes them in a later batch", async () => {
    const locked = await message(mailbox, { at: 2, text: "first" });
    const free = await message(mailbox, { at: 1, text: "second" });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let lockedNow!: () => void;
    const isLocked = new Promise<void>((r) => (lockedNow = r));
    const holder = t.db.transaction().execute(async (trx) => {
      await trx.selectFrom("messages").select("id").where("id", "=", locked).forUpdate().execute();
      lockedNow();
      await held;
    });
    await isLocked;
    expect(await indexSearch(deps(), mailbox)).toEqual({ indexed: 1 });
    expect([await version(locked), await version(free)]).toEqual([0, SEARCH_VERSION]);
    release();
    await holder;
    expect(await indexSearch(deps(), mailbox)).toEqual({ indexed: 1 });
    expect(await version(locked)).toBe(SEARCH_VERSION);
  });

  it("re-indexes everything below a newer rules version; deleting a message deletes its document", async () => {
    const id = await message(mailbox, { at: 1, text: "kvarkel" });
    await indexSearch(deps(), mailbox);
    await t.db.updateTable("messages").set({ search_version: SEARCH_VERSION - 1 }).where("id", "=", id).execute();
    expect(await indexSearch(deps(), mailbox)).toEqual({ indexed: 1 });
    await t.db.deleteFrom("messages").where("id", "=", id).execute();
    expect(await t.db.selectFrom("message_search").select("message_id").where("message_id", "=", id).execute()).toEqual([]);
  });

  it("caps very long bodies instead of failing", async () => {
    const id = await message(mailbox, { at: 1, text: `${"lorem ".repeat(20_000)}tailword` });
    expect(await indexSearch(deps(), mailbox)).toEqual({ indexed: 1 });
    expect(await matches(id, "'lorem'")).toBe(true);
    // Past SEARCH_BODY_MAX (64 000 characters): not indexed.
    expect(await matches(id, "'tailword'")).toBe(false);
  });
});
