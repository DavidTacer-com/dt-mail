import { randomUUID } from "node:crypto";
import { CONTACTS_VERSION, DEFAULT_TENANT_ID, migrateToLatest, type FolderSpecialUse, type MailAddress } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { indexContacts } from "./index-contacts.js";
import { recordSendContacts } from "./send.js";

// TASK-039: the contacts counter (database only). Synthetic mail only (DEVELOPMENT-RULES §17): example.test addresses.

let t: TestDatabase;
let mailbox = "";
let userId = "";
let other = "";
const logs: Record<string, unknown>[] = [];
const deps = () => ({ db: t.db, log: (e: Record<string, unknown>) => logs.push(e) });
const folders = new Map<string, string>();
let uid = 1;

beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});
beforeEach(async () => {
  logs.length = 0;
  folders.clear();
  mailbox = await createTestMailbox(t.db);
  other = await createTestMailbox(t.db);
  userId = (await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailbox).executeTakeFirstOrThrow()).user_id;
});

async function folder(mb: string, role: FolderSpecialUse | null): Promise<string> {
  const key = `${mb}:${role}`;
  const known = folders.get(key);
  if (known) return known;
  const row = await t.db
    .insertInto("folders")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, path: role ?? "Misc", name: role ?? "Misc", special_use: role, special_use_source: role ? "server" : null, uidvalidity: 1 })
    .returning("id")
    .executeTakeFirstOrThrow();
  folders.set(key, row.id);
  return row.id;
}

interface Msg {
  /** Minutes after the base time (later = newer). */
  at: number;
  in?: (FolderSpecialUse | null)[];
  from?: MailAddress[];
  to?: MailAddress[];
  cc?: MailAddress[];
  bcc?: MailAddress[];
  draft?: boolean;
  messageId?: string;
  mb?: string;
}
const person = (address: string, name = ""): MailAddress => ({ name, address });
const base = Date.UTC(2026, 10, 1);

async function message(o: Msg): Promise<string> {
  const mb = o.mb ?? mailbox;
  const received = new Date(base + o.at * 60_000);
  const row = await t.db
    .insertInto("messages")
    .values({
      tenant_id: DEFAULT_TENANT_ID,
      mailbox_id: mb,
      identity_key: `m:${randomUUID()}`,
      message_id_hdr: o.messageId ?? null,
      from_addrs: JSON.stringify(o.from ?? [person("me@own.example.test")]),
      to_addrs: JSON.stringify(o.to ?? []),
      cc_addrs: JSON.stringify(o.cc ?? []),
      bcc_addrs: JSON.stringify(o.bcc ?? []),
      reply_to_addrs: "[]",
      received_at: received,
      sent_at: received,
      size: 1,
      draft: o.draft ?? false,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  for (const role of o.in ?? ["inbox"]) {
    await t.db.insertInto("message_locations").values({ folder_id: await folder(mb, role), uid: String(uid++), tenant_id: DEFAULT_TENANT_ID, message_id: row.id }).execute();
  }
  return row.id;
}

async function contacts(mb = mailbox) {
  const rows = await t.db.selectFrom("contacts").selectAll().where("mailbox_id", "=", mb).orderBy("address").execute();
  return Object.fromEntries(rows.map((r) => [r.address, { name: r.name, key: r.name_key, sent: r.sent_count, received: r.received_count, lastSent: r.last_sent_at?.toISOString() ?? null, lastSeen: r.last_seen_at?.toISOString() ?? null }]));
}
const version = async (id: string) => (await t.db.selectFrom("messages").select("contacts_version").where("id", "=", id).executeTakeFirstOrThrow()).contacts_version;
const iso = (minutes: number) => new Date(base + minutes * 60_000).toISOString();

describe("indexContacts", () => {
  it("counts To, Cc and Bcc of Sent mail as sent and the From of other mail as received", async () => {
    const sent = await message({ at: 10, in: ["sent"], to: [person("Ana@Example.test", "Ana Novak")], cc: [person("bor@example.test")], bcc: [person("cene@example.test", "Čene")] });
    const inbox = await message({ at: 20, from: [person("dora@example.test", "Dora Žagar")] });
    const result = await indexContacts(deps(), mailbox);
    expect(result).toEqual({ scanned: 2, events: 4 });
    expect(await contacts()).toEqual({
      "ana@example.test": { name: "Ana Novak", key: "ana novak", sent: 1, received: 0, lastSent: iso(10), lastSeen: iso(10) },
      "bor@example.test": { name: "", key: "", sent: 1, received: 0, lastSent: iso(10), lastSeen: iso(10) },
      "cene@example.test": { name: "Čene", key: "cene", sent: 1, received: 0, lastSent: iso(10), lastSeen: iso(10) },
      "dora@example.test": { name: "Dora Žagar", key: "dora zagar", sent: 0, received: 1, lastSent: null, lastSeen: iso(20) },
    });
    expect([await version(sent), await version(inbox)]).toEqual([CONTACTS_VERSION, CONTACTS_VERSION]);
  });

  it("counts a message once even when it lives in Inbox and Sent (sent wins), and never twice on a re-run", async () => {
    await message({ at: 1, in: ["inbox", "sent"], from: [person("me@own.example.test")], to: [person("ana@example.test")] });
    await indexContacts(deps(), mailbox);
    expect(await indexContacts(deps(), mailbox)).toEqual({ scanned: 0, events: 0 });
    expect(await contacts()).toEqual({ "ana@example.test": expect.objectContaining({ sent: 1, received: 0 }) });
  });

  it("counts several messages of one address and keeps the newest name", async () => {
    await message({ at: 1, from: [person("dora@example.test", "D. Zagar")] });
    await message({ at: 3, from: [person("dora@example.test", "Dora Žagar")] });
    await message({ at: 2, from: [person("dora@example.test", "Dora Z.")] });
    await indexContacts(deps(), mailbox);
    expect((await contacts())["dora@example.test"]).toEqual({ name: "Dora Žagar", key: "dora zagar", sent: 0, received: 3, lastSent: null, lastSeen: iso(3) });
  });

  it("a newer message later replaces the name; an older one does not", async () => {
    await message({ at: 5, from: [person("dora@example.test", "Dora Old")] });
    await indexContacts(deps(), mailbox);
    await message({ at: 9, from: [person("dora@example.test", "Dora New")] });
    await message({ at: 1, from: [person("dora@example.test", "Dora Ancient")] });
    await indexContacts(deps(), mailbox);
    expect((await contacts())["dora@example.test"]).toMatchObject({ name: "Dora New", received: 3 });
  });

  it("skips drafts, mail only in Drafts, Trash or Junk, and unusable addresses; marks them counted", async () => {
    const ids = [
      await message({ at: 1, draft: true, in: ["drafts"], to: [person("draft@example.test")] }),
      await message({ at: 2, in: ["trash"], from: [person("trashed@example.test")] }),
      await message({ at: 3, in: ["junk"], from: [person("spam@example.test")] }),
      await message({ at: 4, in: ["sent"], to: [person("not an address"), person("two@@example.test"), person("nodot@localhost"), person("")] }),
      await message({ at: 5, in: ["trash", "inbox"], from: [person("kept@example.test")] }),
    ];
    await indexContacts(deps(), mailbox);
    expect(Object.keys(await contacts())).toEqual(["kept@example.test"]);
    for (const id of ids) expect(await version(id)).toBe(CONTACTS_VERSION);
  });

  it("a name that only repeats the address is no name; control characters are cleaned", async () => {
    await message({ at: 1, from: [person("a.b@example.test", "A.B@Example.test")] });
    await message({ at: 2, from: [person("c@example.test", "Cene\r\nBcc: x\t Novak")] });
    await indexContacts(deps(), mailbox);
    const all = await contacts();
    expect(all["a.b@example.test"]?.name).toBe("");
    expect(all["c@example.test"]?.name).toBe("Cene Bcc: x Novak");
  });

  it("backfill is resumable: small batches newest first give the same result as one pass", async () => {
    for (let i = 1; i <= 7; i++) await message({ at: i, in: i % 2 ? ["sent"] : ["inbox"], to: [person("ana@example.test")], from: [person("dora@example.test")] });
    const first = await indexContacts(deps(), mailbox, { limit: 3 });
    expect(first.scanned).toBe(3);
    // The newest three (minutes 7, 6, 5) are counted, the oldest are waiting.
    const done = await t.db.selectFrom("messages").select("received_at").where("mailbox_id", "=", mailbox).where("contacts_version", ">=", CONTACTS_VERSION).orderBy("received_at").execute();
    expect(done.map((r) => r.received_at.toISOString())).toEqual([iso(5), iso(6), iso(7)]);
    expect(await indexContacts(deps(), mailbox, { limit: 3 })).toMatchObject({ scanned: 3 });
    expect(await indexContacts(deps(), mailbox, { limit: 3 })).toMatchObject({ scanned: 1 });
    expect(await indexContacts(deps(), mailbox, { limit: 3 })).toEqual({ scanned: 0, events: 0 });
    const all = await contacts();
    expect(all["ana@example.test"]).toMatchObject({ sent: 4, received: 0, lastSent: iso(7) });
    expect(all["dora@example.test"]).toMatchObject({ sent: 0, received: 3, lastSeen: iso(6) });
  });

  it("keeps one mailbox's mail out of another's contacts and stores the owner", async () => {
    await message({ at: 1, mb: other, from: [person("foreign@example.test")] });
    await message({ at: 2, from: [person("mine@example.test")] });
    await indexContacts(deps(), mailbox);
    expect(Object.keys(await contacts())).toEqual(["mine@example.test"]);
    expect(await contacts(other)).toEqual({});
    const row = await t.db.selectFrom("contacts").select(["tenant_id", "user_id"]).where("mailbox_id", "=", mailbox).executeTakeFirstOrThrow();
    expect(row).toEqual({ tenant_id: DEFAULT_TENANT_ID, user_id: userId });
  });

  it("deleting the mailbox deletes its contacts", async () => {
    await message({ at: 1, from: [person("mine@example.test")] });
    await indexContacts(deps(), mailbox);
    await t.db.deleteFrom("mailboxes").where("id", "=", mailbox).execute();
    expect(await t.db.selectFrom("contacts").select("address").where("mailbox_id", "=", mailbox).execute()).toEqual([]);
  });

  it("logs counts, never an address or a name", async () => {
    await message({ at: 1, from: [person("secretperson@example.test", "Secret Person")] });
    await indexContacts(deps(), mailbox);
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toMatch(/secret/i);
    expect(logs[0]).toMatchObject({ msg: "contacts counted", scanned: 1, events: 1 });
  });
});

describe("recordSendContacts (a send completed)", () => {
  async function send(messageId: string | null, to: MailAddress[]) {
    const draft = await t.db
      .insertInto("drafts")
      .values({ tenant_id: DEFAULT_TENANT_ID, user_id: userId, mailbox_id: mailbox, to_addrs: JSON.stringify(to), cc_addrs: "[]", bcc_addrs: "[]", subject: "S", html: "<p>x</p>", text: "x" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const outbox = await t.db
      .insertInto("outbox")
      .values({ tenant_id: DEFAULT_TENANT_ID, user_id: userId, mailbox_id: mailbox, draft_id: draft.id, send_at: new Date(), recipients: to.length, state: "sent", message_id: messageId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.db.transaction().execute((trx) => recordSendContacts(trx, { tenant_id: DEFAULT_TENANT_ID, user_id: userId, mailbox_id: mailbox, draft_id: draft.id, message_id: messageId }));
    return outbox.id;
  }

  it("the recipients are contacts at once, before any Sent copy exists", async () => {
    await send("m1@own.example.test", [person("New.Person@Example.test", "New Person")]);
    expect(await contacts()).toEqual({ "new.person@example.test": expect.objectContaining({ name: "New Person", sent: 1, received: 0 }) });
  });

  it("the Sent copy that arrives later is not counted again", async () => {
    await send("m2@own.example.test", [person("ana@example.test")]);
    await message({ at: 1, in: ["sent"], messageId: "<m2@own.example.test>", to: [person("ana@example.test")] });
    await indexContacts(deps(), mailbox);
    expect((await contacts())["ana@example.test"]).toMatchObject({ sent: 1 });
  });

  it("a Sent copy counted first is not counted again by the send", async () => {
    const copy = await message({ at: 1, in: ["sent"], messageId: "m3@own.example.test", to: [person("ana@example.test")] });
    await indexContacts(deps(), mailbox);
    await send("m3@own.example.test", [person("ana@example.test")]);
    expect((await contacts())["ana@example.test"]).toMatchObject({ sent: 1 });
    expect(await version(copy)).toBe(CONTACTS_VERSION);
  });

  it("a Sent copy stored but not counted yet is marked counted by the send", async () => {
    const copy = await message({ at: 1, in: ["sent"], messageId: "m4@own.example.test", to: [person("ana@example.test")] });
    await send("m4@own.example.test", [person("ana@example.test")]);
    expect(await version(copy)).toBe(CONTACTS_VERSION);
    await indexContacts(deps(), mailbox);
    expect((await contacts())["ana@example.test"]).toMatchObject({ sent: 1 });
  });

  it("another send of the same message in another mailbox is not mistaken for a copy", async () => {
    await message({ at: 1, mb: other, in: ["sent"], messageId: "m5@own.example.test", to: [person("ana@example.test")] });
    await send("m5@own.example.test", [person("ana@example.test")]);
    expect((await contacts())["ana@example.test"]).toMatchObject({ sent: 1 });
  });
});
