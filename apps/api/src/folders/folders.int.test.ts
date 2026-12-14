import { randomBytes } from "node:crypto";
import { decodeMutf7 } from "@dt-mail/core";
import { DEFAULT_TENANT_ID, type FolderSpecialUse } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { FIXTURE_DOMAIN, connectImap, mailEnv } from "@dt-mail/test-mail";
import { loadKeyRing, storeCredential, Vault } from "@dt-mail/vault";
import type { ImapFlow } from "imapflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

// TASK-067 (ADR-084) against the local Dovecot: a fresh IMAP user per account, its folders stored as discovery would.
// Create (top level, subfolder, non-ASCII), rename (subfolders, mail and rules follow), delete (only empty, no
// subfolders; rules turned off), the refusals, and the role folders that never change. Synthetic mail only.

const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
process.env.DT_VAULT_KEYS_FILE = KEYS;
const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));

let t: IntApp;
let localServer: string;
beforeAll(async () => {
  t = await createIntApp();
  const s = await t.t.db
    .insertInto("mail_servers")
    .values({ tenant_id: DEFAULT_TENANT_ID, name: `local-${randomBytes(3).toString("hex")}`, imap_host: mailEnv.host, imap_port: mailEnv.imapPort, imap_tls: "none", smtp_host: mailEnv.host, smtp_port: mailEnv.submissionPort, smtp_tls: "none" })
    .returning("id")
    .executeTakeFirstOrThrow();
  localServer = s.id;
});
afterAll(async () => {
  await t.close();
});

type Body = {
  id?: string;
  path?: string;
  name?: string;
  parentPath?: string | null;
  manageable?: boolean;
  delimiter?: string | null;
  disabledRules?: number;
  items?: { id: string; path: string; manageable: boolean; specialUse: string | null; enabled?: boolean; folderMissing?: boolean }[];
  error?: { code: string; details?: { field: string; issue: string }[] };
};
async function call(p: Principal, method: string, path: string, body?: unknown) {
  const res = await fetch(`${t.url}/api/v1/${path}`, {
    method,
    headers: { ...asPrincipal(p), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Body | null };
}
const issue = (r: { body: Body | null }) => r.body?.error?.details?.[0]?.issue;

interface Account {
  p: Principal;
  mailboxId: string;
  imapUser: string;
  /** Folder id by path. */
  ids: Map<string, string>;
}

/** A user whose mailbox is a fresh Dovecot user; its folders stored as folder discovery would store them. */
async function account(): Promise<Account> {
  const p = await t.newUser();
  const mailboxId = await createTestMailbox(t.t.db, { userId: p.userId });
  const imapUser = `fold-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;
  const credentialId = await storeCredential(t.t.db, vault, { tenantId: DEFAULT_TENANT_ID, userId: p.userId, purpose: "mailbox_password", secret: mailEnv.password });
  await t.t.db.updateTable("mailboxes").set({ mail_server_id: localServer, username: imapUser, credential_id: credentialId }).where("id", "=", mailboxId).execute();
  const ids = new Map<string, string>();
  await imap(imapUser, async (c) => {
    for (const f of await c.list()) {
      const role = (f.path === "INBOX" ? "inbox" : (f.specialUse?.replace("\\", "").toLowerCase() ?? null)) as FolderSpecialUse | null;
      const row = await t.t.db
        .insertInto("folders")
        .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path: f.path, name: f.name, parent_path: f.parentPath || null, delimiter: f.delimiter, special_use: role, special_use_source: role ? "server" : null })
        .returning("id")
        .executeTakeFirstOrThrow();
      ids.set(f.path, row.id);
    }
  });
  return { p, mailboxId, imapUser, ids };
}

async function imap<T>(user: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = await connectImap(user);
  try {
    return await fn(c);
  } finally {
    await c.logout();
  }
}
// Decoded: the local Dovecot lists names in modified UTF-7 even with UTF8=ACCEPT enabled (so does the worker's LIST).
const serverPaths = (user: string) => imap(user, async (c) => (await c.list()).map((f) => decodeMutf7(f.path)).sort());
const subscribed = (user: string) => imap(user, async (c) => (await c.list()).filter((f) => f.subscribed).map((f) => decodeMutf7(f.path)).sort());
const plain = (b: Body | null | undefined) => [b?.name, b?.path === undefined ? undefined : decodeMutf7(b.path), b?.parentPath ? decodeMutf7(b.parentPath) : b?.parentPath];
const create = (a: Account, name: string, parentId?: string) => call(a.p, "POST", "folders", { mailboxId: a.mailboxId, name, ...(parentId ? { parentId } : {}) });

describe("POST /folders", () => {
  it("creates a top-level folder and a subfolder on the server (subscribed, non-ASCII name), then the rows", async () => {
    const a = await account();
    const top = await create(a, "  Računi  ");
    expect(top.status).toBe(201);
    expect([...plain(top.body), top.body?.manageable]).toEqual(["Računi", "Računi", null, true]);
    const sub = await create(a, "2026", top.body!.id);
    expect(sub.status).toBe(201);
    const d = sub.body!.delimiter!;
    expect(plain(sub.body)).toEqual(["2026", `Računi${d}2026`, "Računi"]);
    expect(await serverPaths(a.imapUser)).toEqual(expect.arrayContaining(["Računi", `Računi${d}2026`]));
    expect(await subscribed(a.imapUser)).toEqual(expect.arrayContaining(["Računi", `Računi${d}2026`]));
    // The local Dovecot refuses the UTF-8 name and gets modified UTF-7; the stored path is the one its LIST gives.
    const listed = await imap(a.imapUser, async (c) => (await c.list()).find((f) => decodeMutf7(f.path) === "Računi"));
    expect(listed?.pathAsListed).toBe("Ra&AQ0-uni");
    expect(top.body?.path).toBe(listed?.path);
    const row = await t.t.db.selectFrom("folders").selectAll().where("id", "=", top.body!.id!).executeTakeFirstOrThrow();
    expect([row.selectable, row.subscribed, row.uidvalidity !== null]).toEqual([true, true, true]);
    // A label change for the live sync; the audit log holds the id, never the name.
    expect(await t.t.db.selectFrom("changes").select("entity_id").where("user_id", "=", a.p.userId).where("entity", "=", "label").execute()).toEqual(
      expect.arrayContaining([{ entity_id: top.body!.id }, { entity_id: sub.body!.id }]),
    );
    const audits = await t.t.db.selectFrom("audit_log").select(["action", "target"]).where("user_id", "=", a.p.userId).execute();
    expect(audits).toEqual(expect.arrayContaining([{ action: "folder.created", target: `folder:${top.body!.id}` }]));
    const mb = await t.t.db.selectFrom("mailboxes").select("folders_changed_at").where("id", "=", a.mailboxId).executeTakeFirstOrThrow();
    expect(mb.folders_changed_at).not.toBeNull();
  });

  it("refuses duplicates in any case, bad names, role parents and another user's mailbox; nothing reaches the server", async () => {
    const a = await account();
    expect((await create(a, "Projekti")).status).toBe(201);
    const before = await serverPaths(a.imapUser);
    const dup = await create(a, "PROJEKTI");
    expect([dup.status, issue(dup)]).toEqual([409, "folder_exists"]);
    const role = await create(a, "archive");
    expect([role.status, issue(role)]).toEqual([409, "folder_exists"]);
    for (const [name, why] of [["   ", "blank"], ["a/b", "delimiter"], ["x".repeat(101), "too_long"], ["50%", "invalid_character"], ["inbox", "reserved"]] as const) {
      const r = await create(a, name);
      expect([name, r.status, issue(r)]).toEqual([name, 400, why]);
    }
    const underSent = await create(a, "Old", a.ids.get("Sent"));
    expect([underSent.status, issue(underSent)]).toEqual([409, "parent_protected"]);
    const b = await account();
    expect((await call(b.p, "POST", "folders", { mailboxId: a.mailboxId, name: "Mine" })).status).toBe(404);
    expect((await create(b, "Sub", a.ids.get("INBOX"))).status).toBe(400);
    expect(await serverPaths(a.imapUser)).toEqual(before);
  });

  it("a folder another client made meanwhile is refused as taken (the server's ALREADYEXISTS)", async () => {
    const a = await account();
    await imap(a.imapUser, (c) => c.mailboxCreate("Elsewhere"));
    const r = await create(a, "Elsewhere");
    expect([r.status, issue(r)]).toEqual([409, "folder_exists"]);
  });

  it("a paused mailbox answers 503 and the server is not asked", async () => {
    const a = await account();
    await t.t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", a.mailboxId).execute();
    expect((await create(a, "Later")).status).toBe(503);
    expect(await serverPaths(a.imapUser)).not.toContain("Later");
  });
});

describe("PATCH /folders/:id", () => {
  it("renames on the server; the id, its mail, its rules and its subfolders follow", async () => {
    const a = await account();
    const top = (await create(a, "Stranke")).body!;
    const sub = (await create(a, "Arhiv 2025", top.id)).body!;
    const d = sub.delimiter!;
    // One synthetic message in the subfolder, located as the sync would store it.
    const uid = await imap(a.imapUser, async (c) => ((await c.append(sub.path!, `From: a@${FIXTURE_DOMAIN}\r\nSubject: t\r\n\r\nsynthetic\r\n`)) as { uid: number }).uid);
    const msg = await t.t.db.insertInto("messages").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: a.mailboxId, identity_key: `m:${randomBytes(6).toString("hex")}`, received_at: new Date(), size: 1 }).returning("id").executeTakeFirstOrThrow();
    await t.t.db.insertInto("message_locations").values({ tenant_id: DEFAULT_TENANT_ID, folder_id: sub.id!, message_id: msg.id, uid }).execute();
    const rule = await t.t.db
      .insertInto("mail_rules")
      .values({ tenant_id: DEFAULT_TENANT_ID, user_id: a.p.userId, mailbox_id: a.mailboxId, position: 0, from_contains: "x", move_to: "folder", folder_id: sub.id! })
      .returning("id")
      .executeTakeFirstOrThrow();

    const r = await call(a.p, "PATCH", `folders/${top.id}`, { name: "Naročniki" });
    expect([r.status, r.body?.id, ...plain(r.body)]).toEqual([200, top.id, "Naročniki", "Naročniki", null]);
    const paths = await serverPaths(a.imapUser);
    expect(paths).toEqual(expect.arrayContaining(["Naročniki", `Naročniki${d}Arhiv 2025`]));
    expect(paths).not.toContain("Stranke");
    expect(await subscribed(a.imapUser)).toEqual(expect.arrayContaining(["Naročniki", `Naročniki${d}Arhiv 2025`]));
    expect(await subscribed(a.imapUser)).not.toContain("Stranke");
    const child = await t.t.db.selectFrom("folders").select(["path", "parent_path", "name"]).where("id", "=", sub.id!).executeTakeFirstOrThrow();
    expect([decodeMutf7(child.path), decodeMutf7(child.parent_path!), child.name]).toEqual([`Naročniki${d}Arhiv 2025`, "Naročniki", "Arhiv 2025"]);
    // The message keeps its row and location; the server still has it under the same UID.
    expect(await t.t.db.selectFrom("message_locations").select("uid").where("message_id", "=", msg.id).execute()).toEqual([{ uid: String(uid) }]);
    expect(await imap(a.imapUser, async (c) => ((await c.status(child.path, { messages: true })) as { messages: number }).messages)).toBe(1);
    const kept = await t.t.db.selectFrom("mail_rules").select(["enabled", "folder_id"]).where("id", "=", rule.id).executeTakeFirstOrThrow();
    expect(kept).toEqual({ enabled: true, folder_id: sub.id });
    // Renaming a subfolder keeps it in its parent; a case-only change of the same folder is allowed.
    const s2 = await call(a.p, "PATCH", `folders/${sub.id}`, { name: "arhiv 2025" });
    expect([s2.status, decodeMutf7(s2.body!.path!)]).toEqual([200, `Naročniki${d}arhiv 2025`]);
  });

  it("refuses a taken name, a bad name, role folders and INBOX; another user's folder is 404", async () => {
    const a = await account();
    const x = (await create(a, "X")).body!;
    await create(a, "Y");
    const taken = await call(a.p, "PATCH", `folders/${x.id}`, { name: "y" });
    expect([taken.status, issue(taken)]).toEqual([409, "folder_exists"]);
    const bad = await call(a.p, "PATCH", `folders/${x.id}`, { name: "a/b" });
    expect([bad.status, issue(bad)]).toEqual([400, "delimiter"]);
    for (const path of ["INBOX", "Sent", "Drafts", "Trash", "Junk", "Archive"]) {
      const r = await call(a.p, "PATCH", `folders/${a.ids.get(path)}`, { name: "Renamed" });
      expect([path, r.status, issue(r)]).toEqual([path, 409, "folder_protected"]);
    }
    const b = await account();
    expect((await call(b.p, "PATCH", `folders/${x.id}`, { name: "Z" })).status).toBe(404);
    expect(await serverPaths(a.imapUser)).toEqual(expect.arrayContaining(["X", "Y", "Sent", "Archive"]));
  });

  it("a folder deleted in another client meanwhile: 409 folder_gone", async () => {
    const a = await account();
    const x = (await create(a, "Gone")).body!;
    await imap(a.imapUser, (c) => c.mailboxDelete("Gone"));
    const r = await call(a.p, "PATCH", `folders/${x.id}`, { name: "Back" });
    expect([r.status, issue(r)]).toEqual([409, "folder_gone"]);
  });
});

describe("DELETE /folders/:id", () => {
  it("deletes an empty folder on the server and here; its rules are turned off and shown as missing", async () => {
    const a = await account();
    const x = (await create(a, "Prazna")).body!;
    const rule = await call(a.p, "POST", "rules", {
      mailboxId: a.mailboxId,
      enabled: true,
      conditions: { from: "@shop.example.test", to: null, subject: null, hasAttachment: false },
      actions: { markRead: false, star: false, moveTo: "folder", folderId: x.id },
    });
    expect(rule.status).toBe(201);
    const r = await call(a.p, "DELETE", `folders/${x.id}`);
    expect([r.status, r.body]).toEqual([200, { disabledRules: 1 }]);
    expect(await serverPaths(a.imapUser)).not.toContain("Prazna");
    expect(await t.t.db.selectFrom("folders").select("id").where("id", "=", x.id!).executeTakeFirst()).toBeUndefined();
    const rules = await call(a.p, "GET", "rules");
    expect(rules.body?.items?.map((i) => [i.enabled, i.folderMissing])).toEqual([[false, true]]);
    expect(await t.t.db.selectFrom("changes").select("op").where("entity_id", "=", x.id!).where("op", "=", "delete").execute()).toHaveLength(1);
  });

  it("refuses a folder with subfolders, with mail here or only on the server, and role folders; nothing changes", async () => {
    const a = await account();
    const parent = (await create(a, "Starš")).body!;
    await create(a, "Otrok", parent.id);
    const subs = await call(a.p, "DELETE", `folders/${parent.id}`);
    expect([subs.status, issue(subs)]).toEqual([409, "folder_has_subfolders"]);

    const onServer = (await create(a, "Na strežniku")).body!;
    await imap(a.imapUser, (c) => c.append(onServer.path!, `From: a@${FIXTURE_DOMAIN}\r\nSubject: t\r\n\r\nsynthetic\r\n`));
    const s = await call(a.p, "DELETE", `folders/${onServer.id}`);
    expect([s.status, issue(s)]).toEqual([409, "folder_not_empty"]);

    const local = (await create(a, "Lokalno")).body!;
    const msg = await t.t.db.insertInto("messages").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: a.mailboxId, identity_key: `m:${randomBytes(6).toString("hex")}`, received_at: new Date(), size: 1 }).returning("id").executeTakeFirstOrThrow();
    await t.t.db.insertInto("message_locations").values({ tenant_id: DEFAULT_TENANT_ID, folder_id: local.id!, message_id: msg.id, uid: 1 }).execute();
    const l = await call(a.p, "DELETE", `folders/${local.id}`);
    expect([l.status, issue(l)]).toEqual([409, "folder_not_empty"]);

    for (const path of ["INBOX", "Sent", "Trash", "Archive"]) {
      const r = await call(a.p, "DELETE", `folders/${a.ids.get(path)}`);
      expect([path, r.status, issue(r)]).toEqual([path, 409, "folder_protected"]);
    }
    expect(await serverPaths(a.imapUser)).toEqual(expect.arrayContaining(["Starš", "Na strežniku", "Lokalno", "INBOX", "Sent", "Trash", "Archive"]));
    const b = await account();
    expect((await call(b.p, "DELETE", `folders/${local.id}`)).status).toBe(404);
  });

  it("a folder already deleted in another client: only the row goes", async () => {
    const a = await account();
    const x = (await create(a, "Drugje")).body!;
    await imap(a.imapUser, (c) => c.mailboxDelete("Drugje"));
    const r = await call(a.p, "DELETE", `folders/${x.id}`);
    expect([r.status, r.body]).toEqual([200, { disabledRules: 0 }]);
    expect(await t.t.db.selectFrom("folders").select("id").where("id", "=", x.id!).executeTakeFirst()).toBeUndefined();
  });
});

describe("GET /folders", () => {
  it("marks user folders manageable, role folders and INBOX not; gives the delimiter", async () => {
    const a = await account();
    await create(a, "Moja");
    const list = await call(a.p, "GET", `folders?mailboxId=${a.mailboxId}`);
    const by = new Map(list.body!.items!.map((f) => [f.path, f]));
    expect(by.get("Moja")?.manageable).toBe(true);
    for (const path of ["INBOX", "Sent", "Drafts", "Trash", "Junk", "Archive"]) expect([path, by.get(path)?.manageable]).toEqual([path, false]);
  });
});
