import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, sql } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

let t: IntApp;
beforeAll(async () => {
  t = await createIntApp();
});
afterAll(async () => {
  await t.close();
});

type Json = Record<string, unknown> & { items: Record<string, unknown>[] };
const get = async (p: Principal, path: string) => {
  const res = await fetch(`${t.url}/api/v1/${path}`, { headers: asPrincipal(p) });
  return { status: res.status, body: (await res.json()) as Json };
};

/** A user with a primary mailbox (display name set). */
async function account(name: string | null = null): Promise<{ p: Principal; mailbox: string }> {
  const mailbox = await createTestMailbox(t.t.db, { address: `${randomUUID().slice(0, 8)}@acct.example` });
  const row = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailbox).executeTakeFirstOrThrow();
  await t.t.db.updateTable("mailboxes").set({ display_name: name }).where("id", "=", mailbox).execute();
  await t.t.db.updateTable("users").set({ primary_mailbox_id: mailbox }).where("id", "=", row.user_id).execute();
  return { p: { tenantId: DEFAULT_TENANT_ID, userId: row.user_id }, mailbox };
}

/** A second mailbox for the same user. */
async function secondMailbox(p: Principal): Promise<string> {
  const other = await createTestMailbox(t.t.db, { address: `${randomUUID().slice(0, 8)}@acct2.example` });
  const owner = (await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", other).executeTakeFirstOrThrow()).user_id;
  await t.t.db.updateTable("mailboxes").set({ user_id: p.userId }).where("id", "=", other).execute();
  await t.t.db.updateTable("credentials").set({ user_id: p.userId }).where("user_id", "=", owner).execute();
  return other;
}

async function folder(mailbox: string, path: string, over: Record<string, unknown> = {}): Promise<string> {
  const r = await t.t.db
    .insertInto("folders")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailbox, path, name: path.split("/").at(-1)!, parent_path: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : null, delimiter: "/", special_use: null, special_use_source: null, ...over })
    .returning("id")
    .executeTakeFirstOrThrow();
  return r.id;
}

let uid = 1;
/** A message in a folder; `seen`/`flagged` on both the message and its location. */
async function message(mailbox: string, folderId: string, opts: { seen?: boolean; flagged?: boolean } = {}): Promise<string> {
  const m = await t.t.db
    .insertInto("messages")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailbox, identity_key: `m:${randomUUID()}`, received_at: new Date(), size: 1, seen: opts.seen ?? false, flagged: opts.flagged ?? false })
    .returning("id")
    .executeTakeFirstOrThrow();
  await t.t.db.insertInto("message_locations").values({ tenant_id: DEFAULT_TENANT_ID, folder_id: folderId, message_id: m.id, uid: uid++, seen: opts.seen ?? false, flagged: opts.flagged ?? false }).execute();
  return m.id;
}

describe("GET /api/v1/me (TASK-030 fields)", () => {
  it("has user (name, email from the primary mailbox) and the tenant with its public theme only", async () => {
    const a = await account("Ana Novak");
    await t.t.db
      .updateTable("tenants")
      .set({ theme: JSON.stringify({ logoUrl: "https://cdn.example/logo.svg", tokens: { "color-primary": "#0b5fff", "font-body": "Inter, sans-serif", "bad;name": "x", evil: "red; background: url(x)", "big": "x".repeat(101) }, secretNote: "internal" }) })
      .where("id", "=", DEFAULT_TENANT_ID)
      .execute();
    const r = await get(a.p, "me");
    expect(r.status).toBe(200);
    const email = (await t.t.db.selectFrom("mailboxes").select("address").where("id", "=", a.mailbox).executeTakeFirstOrThrow()).address;
    expect(r.body).toMatchObject({
      user: { id: a.p.userId, name: "Ana Novak", email, locale: "sl" },
      tenant: { id: DEFAULT_TENANT_ID, name: "DT Mail", theme: { logoUrl: "https://cdn.example/logo.svg", tokens: { "color-primary": "#0b5fff", "font-body": "Inter, sans-serif" } } },
      userId: a.p.userId,
      csrfToken: null,
    });
    expect(Object.keys((r.body.tenant as { theme: { tokens: object } }).theme.tokens).sort()).toEqual(["color-primary", "font-body"]);
    expect(JSON.stringify(r.body)).not.toContain("internal");
    await t.t.db.updateTable("tenants").set({ theme: "{}" }).where("id", "=", DEFAULT_TENANT_ID).execute();
  });

  it("a user without a primary mailbox has null name and email", async () => {
    const a = await account("X");
    await t.t.db.updateTable("users").set({ primary_mailbox_id: null }).where("id", "=", a.p.userId).execute();
    expect((await get(a.p, "me")).body).toMatchObject({ user: { id: a.p.userId, name: null, email: null } });
  });
});

describe("GET /api/v1/mailboxes", () => {
  it("only the caller's mailboxes, with sync state and last sync time", async () => {
    const a = await account("A");
    const b = await account();
    const second = await secondMailbox(a.p);
    // primary: one folder synced → ok; second: no folders → syncing.
    const f = await folder(a.mailbox, "INBOX", { special_use: "inbox", special_use_source: "name" });
    await t.t.db.updateTable("folders").set({ initial_synced_at: sql`now()`, last_synced_at: new Date("2026-11-27T10:00:00Z") }).where("id", "=", f).execute();
    const r = await get(a.p, "mailboxes");
    expect(r.body.items).toEqual([
      { id: a.mailbox, address: expect.any(String), displayName: "A", syncState: "ok", lastSyncedAt: "2026-11-27T10:00:00.000Z", isPrimary: true, signIn: false, manual: false, cachePurged: false },
      { id: second, address: expect.any(String), displayName: null, syncState: "syncing", lastSyncedAt: null, isPrimary: false, signIn: false, manual: false, cachePurged: false },
    ]);
    // A synced non-inbox folder does not make it ok; a never-finishing extra folder does not keep the first one syncing.
    const other = await folder(second, "Archive");
    await t.t.db.updateTable("folders").set({ initial_synced_at: sql`now()` }).where("id", "=", other).execute();
    await folder(a.mailbox, "Stuck");
    const again = (await get(a.p, "mailboxes")).body.items.map((m) => m.syncState);
    expect(again).toEqual(["ok", "syncing"]);
    await t.t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", second).execute();
    expect(((await get(a.p, "mailboxes")).body.items[1] as { syncState: string }).syncState).toBe("error");
    expect((await get(b.p, "mailboxes")).body.items.map((m) => m.id)).toEqual([b.mailbox]);
  });
});

describe("GET /api/v1/folders and /views", () => {
  it("folders with unread and total counts; missing and non-selectable ones left out; filter by mailbox", async () => {
    const a = await account();
    const second = await secondMailbox(a.p);
    const inbox = await folder(a.mailbox, "INBOX", { special_use: "inbox", special_use_source: "name" });
    const work = await folder(a.mailbox, "Projects/Work");
    await folder(a.mailbox, "Gone", { missing_since: new Date() });
    await folder(a.mailbox, "Projects", { selectable: false });
    const inbox2 = await folder(second, "INBOX", { special_use: "inbox", special_use_source: "name" });
    await message(a.mailbox, inbox);
    await message(a.mailbox, inbox, { seen: true });
    await message(a.mailbox, work, { seen: true });
    await message(second, inbox2);
    const all = await get(a.p, "folders");
    expect(all.status).toBe(200);
    const rows = all.body.items.map((f) => [f.mailboxId === a.mailbox ? "a" : "b", f.path, f.unreadCount, f.totalCount, f.specialUse, f.parentPath]);
    expect(rows).toEqual(
      expect.arrayContaining([
        ["a", "INBOX", 1, 2, "inbox", null],
        ["a", "Projects/Work", 0, 1, null, "Projects"],
        ["b", "INBOX", 1, 1, "inbox", null],
      ]),
    );
    expect(rows).toHaveLength(3);
    const only = await get(a.p, `folders?mailboxId=${second}`);
    expect(only.body.items.map((f) => f.id)).toEqual([inbox2]);
  });

  it("another user's mailbox id is 404 and their folders are never listed; a malformed id is 400", async () => {
    const a = await account();
    const b = await account();
    await folder(a.mailbox, "INBOX", { special_use: "inbox", special_use_source: "name" });
    expect((await get(b.p, `folders?mailboxId=${a.mailbox}`)).status).toBe(404);
    expect((await get(b.p, "folders")).body.items).toEqual([]);
    expect((await get(b.p, "folders?mailboxId=nope")).status).toBe(400);
    expect((await get(a.p, `folders?mailboxId=${a.mailbox.toUpperCase()}`)).status).toBe(200);
  });

  it("views sum roles across the user's mailboxes; starred counts flagged messages; others' mail is not counted", async () => {
    const a = await account();
    const second = await secondMailbox(a.p);
    const b = await account();
    const i1 = await folder(a.mailbox, "INBOX", { special_use: "inbox", special_use_source: "name" });
    const i2 = await folder(second, "INBOX", { special_use: "inbox", special_use_source: "name" });
    const sent = await folder(a.mailbox, "Sent", { special_use: "sent", special_use_source: "server" });
    await message(a.mailbox, i1);
    await message(a.mailbox, i1, { seen: true, flagged: true });
    await message(second, i2, { flagged: true });
    await message(a.mailbox, sent, { seen: true });
    // Starred in Trash, and starred whose only folder vanished: not counted.
    const trash = await folder(a.mailbox, "Trash", { special_use: "trash", special_use_source: "server" });
    await message(a.mailbox, trash, { flagged: true });
    const gone = await folder(a.mailbox, "Gone", { missing_since: new Date() });
    await message(a.mailbox, gone, { flagged: true });
    const bi = await folder(b.mailbox, "INBOX", { special_use: "inbox", special_use_source: "name" });
    await message(b.mailbox, bi, { flagged: true });
    const r = await get(a.p, "views");
    const counts = Object.fromEntries(r.body.items.map((v) => [v.view, [v.unreadCount, v.totalCount]]));
    expect(counts).toEqual({ inbox: [2, 3], starred: [1, 2], drafts: [0, 0], sent: [0, 1], archive: [0, 0], trash: [1, 1], junk: [0, 0] });
    const rb = Object.fromEntries((await get(b.p, "views")).body.items.map((v) => [v.view, [v.unreadCount, v.totalCount]]));
    expect(rb.inbox).toEqual([1, 1]);
    expect(rb.starred).toEqual([1, 1]);
  });
});

describe("GET /api/v1/identities", () => {
  it("one per mailbox of the caller, the primary one is default", async () => {
    const a = await account("Ana");
    const second = await secondMailbox(a.p);
    const r = await get(a.p, "identities");
    expect(r.body.items).toEqual([
      { mailboxId: a.mailbox, address: expect.any(String), displayName: "Ana", signatureHtml: null, signatureMode: "simple", signatureOnNew: true, signatureOnReply: true, isDefault: true },
      { mailboxId: second, address: expect.any(String), displayName: null, signatureHtml: null, signatureMode: "simple", signatureOnNew: true, signatureOnReply: true, isDefault: false },
    ]);
    const b = await account();
    expect((await get(b.p, "identities")).body.items.map((i) => i.mailboxId)).toEqual([b.mailbox]);
  });

  it("every endpoint is 401 without a principal", async () => {
    for (const path of ["mailboxes", "folders", "views", "identities"]) expect((await fetch(`${t.url}/api/v1/${path}`)).status, path).toBe(401);
  });
});
