import { randomBytes } from "node:crypto";
import { DEFAULT_TENANT_ID, migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap, FIXTURE_DOMAIN, mailEnv } from "@dt-mail/test-mail";
import { loadKeyRing, storeCredential, Vault } from "@dt-mail/vault";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startMailJobRunner, type MailJobRunner } from "../jobs/runner.js";
import { DbMailboxDirectory } from "../mailbox/db-directory.js";
import { startSyncRunner, type SyncRunner } from "./sync-runner.js";

// Missing role folders (fix, Owner on prod 2026-11-29): a mailbox that has only INBOX on the server. Delete, Archive and
// Spam must work at once, the worker creates the folder on the server before the MOVE. The worker as main.ts wires it,
// the real api app on the same database, the local Dovecot: users of `inboxonly.dt-mail.test` have no auto-created
// role folders (infra/local/dovecot/dt-mail.conf). Synthetic mail only.

const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));
const INBOX_ONLY = `inboxonly.${FIXTURE_DOMAIN}`;
const PG_VARS = ["PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE"] as const;

interface ApiApp {
  url: string;
  close(): Promise<void>;
}

let t: TestDatabase;
let server: string;
let api: ApiApp;
const running: { sync: SyncRunner; jobs: MailJobRunner }[] = [];

/** The api's own test harness, loaded at run time (as in own-writes.int.test.ts: the worker does not depend on the api). */
async function startApi(): Promise<ApiApp> {
  const path = ["..", "..", "..", "api", "src", "test-app.test-util.ts"].join("/");
  const mod = (await import(/* @vite-ignore */ new URL(path, import.meta.url).href)) as {
    createTestApp(o: { realDb: boolean; principal: unknown }): Promise<{ app: { close(): Promise<void> }; url: string }>;
    headerPrincipal: unknown;
  };
  const saved = Object.fromEntries(PG_VARS.map((k) => [k, process.env[k]]));
  Object.assign(process.env, Object.fromEntries(PG_VARS.map((k) => [k, t.env[k]])));
  try {
    const started = await mod.createTestApp({ realDb: true, principal: mod.headerPrincipal });
    return { url: started.url, close: () => started.app.close() };
  } finally {
    for (const k of PG_VARS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
  server = (
    await t.db
      .insertInto("mail_servers")
      .values({ tenant_id: DEFAULT_TENANT_ID, name: "local", imap_host: mailEnv.host, imap_port: mailEnv.imapPort, imap_tls: "none", smtp_host: mailEnv.host, smtp_port: mailEnv.submissionPort, smtp_tls: "none" })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  api = await startApi();
});
afterEach(async () => {
  for (const r of running.splice(0)) {
    await r.jobs.stop();
    await r.sync.stop();
  }
  await t.db.updateTable("mailboxes").set({ status: "auth_failed" }).execute();
  await t.db.deleteFrom("mailbox_leases").execute();
});
afterAll(async () => {
  await api?.close();
  await t.drop();
});

interface Box {
  mailboxId: string;
  userId: string;
  imapUser: string;
}

async function mailbox(domain: string, serverId = server): Promise<Box> {
  const mailboxId = await createTestMailbox(t.db);
  const { user_id: userId } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const imapUser = `role-${randomBytes(4).toString("hex")}@${domain}`;
  const credentialId = await storeCredential(t.db, vault, { tenantId: DEFAULT_TENANT_ID, userId, purpose: "mailbox_password", secret: mailEnv.password });
  await t.db.updateTable("mailboxes").set({ mail_server_id: serverId, username: imapUser, address: imapUser, display_name: "Ana Novak", credential_id: credentialId }).where("id", "=", mailboxId).execute();
  return { mailboxId, userId, imapUser };
}

const logs: Record<string, unknown>[] = [];

function startWorker() {
  const directory = new DbMailboxDirectory(t.db, vault);
  const log = (e: Record<string, unknown>) => logs.push(e);
  const sync = startSyncRunner({ db: t.db, directory, log }, { leaseTickMs: 200, pollMs: 10 * 60_000, discoveryMs: 10 * 60_000, bodyRequestMs: 60_000, idle: false });
  const jobs = startMailJobRunner({ db: t.db, directory, log, scope: sync }, 100);
  running.push({ sync, jobs });
  return sync;
}

async function until<T>(what: string, fn: () => Promise<T | undefined | null | false>, timeoutMs = 15_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function firstCycleDone(box: Box): Promise<void> {
  await until("the first sync cycle", async () => {
    const f = await t.db.selectFrom("folders").select(["initial_synced_at"]).where("mailbox_id", "=", box.mailboxId).where("selectable", "=", true).execute();
    return f.length > 0 && f.every((x) => x.initial_synced_at !== null) && logs.some((l) => l.msg === "incremental sync" && l.mailboxId === box.mailboxId);
  }, 20_000);
}

/** Synthetic messages straight into the server's INBOX (as another client or delivery would). */
async function deliver(box: Box, count: number): Promise<string[]> {
  const ids: string[] = [];
  const c = await connectImap(box.imapUser);
  try {
    for (let i = 0; i < count; i++) {
      const id = `role-${randomBytes(6).toString("hex")}@${FIXTURE_DOMAIN}`;
      await c.append("INBOX", `From: Bob <bob@${FIXTURE_DOMAIN}>\r\nTo: ${box.imapUser}\r\nSubject: synthetic ${i}\r\nMessage-ID: <${id}>\r\nDate: ${new Date().toUTCString()}\r\n\r\nsynthetic body\r\n`);
      ids.push(id);
    }
  } finally {
    await c.logout();
  }
  return ids;
}

const principal = (box: Box) => ({ "X-Test-Principal": `${DEFAULT_TENANT_ID}/${box.userId}`, "Content-Type": "application/json" });

async function threads(box: Box, view: string): Promise<{ id: string }[]> {
  const res = await fetch(`${api.url}/api/v1/threads?view=${view}&mailboxId=${box.mailboxId}`, { headers: principal(box) });
  expect(res.status).toBe(200);
  return ((await res.json()) as { items: { id: string }[] }).items;
}

async function act(box: Box, action: string, threadIds: string[]) {
  const res = await fetch(`${api.url}/api/v1/threads/actions`, { method: "POST", headers: principal(box), body: JSON.stringify({ action, threadIds }) });
  return { status: res.status, body: (await res.json()) as { error?: { code: string; details?: { field: string; issue: string }[] } } };
}

/** The server's folder list (path → special-use attribute) and the Message-IDs in one folder. */
async function onServer(box: Box, folder?: string): Promise<{ folders: Map<string, string | undefined>; ids: string[] }> {
  const c = await connectImap(box.imapUser);
  try {
    const folders = new Map((await c.list()).map((f) => [f.path, f.specialUse]));
    const ids: string[] = [];
    if (folder && folders.has(folder)) {
      const lock = await c.getMailboxLock(folder, { readOnly: true });
      try {
        for await (const m of c.fetch("1:*", { envelope: true })) ids.push(m.envelope?.messageId?.replace(/^<|>$/g, "") ?? "");
      } catch {
        // empty folder: "1:*" matches nothing
      } finally {
        lock.release();
      }
    }
    return { folders, ids };
  } finally {
    await c.logout();
  }
}

/** Every move of the mailbox written back (or put back) and no job of it left queued or running. */
async function settled(box: Box): Promise<void> {
  await until("the move write-back", async () => {
    const pending = await t.db.selectFrom("pending_moves").select("id").where("mailbox_id", "=", box.mailboxId).executeTakeFirst();
    const open = await t.db.selectFrom("mail_jobs").select("id").where("mailbox_id", "=", box.mailboxId).where("state", "in", ["queued", "running"]).executeTakeFirst();
    return !pending && !open;
  });
}

const roleRows = (box: Box) =>
  t.db.selectFrom("folders").select(["id", "path", "special_use", "server_create", "uidvalidity"]).where("mailbox_id", "=", box.mailboxId).where("special_use", "in", ["trash", "archive", "junk"]).orderBy("path").execute();

/** The thread of a Message-ID in a view of the api. */
async function threadOf(box: Box, view: string, messageIdHdr: string): Promise<string | undefined> {
  const row = await t.db.selectFrom("messages").select("thread_id").where("mailbox_id", "=", box.mailboxId).where("message_id_hdr", "=", messageIdHdr).executeTakeFirst();
  const ids = (await threads(box, view)).map((x) => x.id);
  return row?.thread_id && ids.includes(row.thread_id) ? row.thread_id : undefined;
}

async function ready(count: number, serverId = server): Promise<{ box: Box; ids: string[]; thread: (id: string) => Promise<string> }> {
  const box = await mailbox(INBOX_ONLY, serverId);
  const ids = await deliver(box, count);
  startWorker();
  await firstCycleDone(box);
  expect([...(await onServer(box)).folders.keys()]).toEqual(["INBOX"]);
  const thread = async (id: string): Promise<string> => {
    const found = await threadOf(box, "inbox", id);
    if (!found) throw new Error("thread not in the inbox");
    return found;
  };
  return { box, ids, thread };
}

describe("a mailbox with only INBOX: Delete, Archive and Spam create their folder on first use (ADR-044)", () => {
  it("before the fix the trash action answered 409 no_trash_folder; now trash, archive and spam each create the folder on the server and move the message", async () => {
    const { box, ids, thread } = await ready(3);
    const [a, b, c] = ids as [string, string, string];
    const trash = await act(box, "trash", [await thread(a)]);
    expect(trash.status).toBe(200);
    // Instant: the response already shows it, the local Trash holds it before the worker has done anything on the server.
    expect(await threadOf(box, "trash", a)).toBeDefined();
    expect((await act(box, "archive", [await thread(b)])).status).toBe(200);
    expect((await act(box, "spam", [await thread(c)])).status).toBe(200);
    await settled(box);

    const server = await onServer(box);
    expect([...server.folders.keys()].sort()).toEqual(["Archive", "INBOX", "Junk", "Trash"]);
    expect((await onServer(box, "Trash")).ids).toEqual([a]);
    expect((await onServer(box, "Archive")).ids).toEqual([b]);
    expect((await onServer(box, "Junk")).ids).toEqual([c]);
    expect((await onServer(box, "INBOX")).ids).toEqual([]);
    const rows = await roleRows(box);
    expect(rows.map((r) => [r.path, r.special_use, r.server_create])).toEqual([
      ["Archive", "archive", null],
      ["Junk", "junk", null],
      ["Trash", "trash", null],
    ]);
    expect(rows.every((r) => r.uidvalidity !== null)).toBe(true);
    // The messages kept their place in the views, with their real UIDs now (no placeholder left).
    expect(await threadOf(box, "trash", a)).toBeDefined();
    expect(await threadOf(box, "archive", b)).toBeDefined();
    expect(await threadOf(box, "junk", c)).toBeDefined();
    const placeholders = await t.db.selectFrom("message_locations as l").innerJoin("folders as f", "f.id", "l.folder_id").select("l.uid").where("f.mailbox_id", "=", box.mailboxId).where("l.uid", ">=", String(2 ** 32)).execute();
    expect(placeholders).toEqual([]);
    expect(logs.filter((l) => l.msg === "role folder created" && l.mailboxId === box.mailboxId).map((l) => l.role).sort()).toEqual(["archive", "junk", "trash"]);
    for (const secret of [box.imapUser, `bob@${FIXTURE_DOMAIN}`, "synthetic", ...ids]) expect(JSON.stringify(logs)).not.toContain(secret);
  });

  it("a second action reuses the folder", async () => {
    const { box, ids, thread } = await ready(2);
    expect((await act(box, "trash", [await thread(ids[0]!)])).status).toBe(200);
    await settled(box);
    expect((await act(box, "trash", [await thread(ids[1]!)])).status).toBe(200);
    await settled(box);
    expect((await roleRows(box)).map((r) => r.path)).toEqual(["Trash"]);
    expect([...(await onServer(box)).folders.keys()].sort()).toEqual(["INBOX", "Trash"]);
    expect((await onServer(box, "Trash")).ids.sort()).toEqual([...ids].sort());
    expect(logs.filter((l) => l.msg === "role folder created" && l.mailboxId === box.mailboxId)).toHaveLength(1);
  });

  it("two concurrent actions create one folder", async () => {
    const { box, ids, thread } = await ready(4);
    const threadIds = await Promise.all(ids.map(thread));
    const answers = await Promise.all(threadIds.map((id) => act(box, "trash", [id])));
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    await settled(box);
    expect((await roleRows(box)).map((r) => r.path)).toEqual(["Trash"]);
    expect([...(await onServer(box)).folders.keys()].sort()).toEqual(["INBOX", "Trash"]);
    expect((await onServer(box, "Trash")).ids.sort()).toEqual([...ids].sort());
  });

  it("ALREADYEXISTS: a folder of that name on the server that the cache has not seen yet becomes the role's", async () => {
    const { box, ids, thread } = await ready(1);
    const c = await connectImap(box.imapUser);
    try {
      await c.mailboxCreate("Trash");
    } finally {
      await c.logout();
    }
    expect((await act(box, "trash", [await thread(ids[0]!)])).status).toBe(200);
    await settled(box);
    expect([...(await onServer(box)).folders.keys()].sort()).toEqual(["INBOX", "Trash"]);
    expect((await onServer(box, "Trash")).ids).toEqual(ids);
    expect((await roleRows(box)).map((r) => [r.path, r.server_create])).toEqual([["Trash", null]]);
    expect(logs.some((l) => l.msg === "role folder existed" && l.mailboxId === box.mailboxId && l.role === "trash")).toBe(true);
    expect(logs.some((l) => l.msg === "role folder created" && l.mailboxId === box.mailboxId)).toBe(false);
  });

  it("flat INBOX.Trash / INBOX.Junk / INBOX.Drafts (an INBOX. tree copied onto a / server) are the role folders: no second Trash or Junk at the root (TASK-069)", async () => {
    const box = await mailbox(INBOX_ONLY);
    const ids = await deliver(box, 2);
    const c = await connectImap(box.imapUser);
    try {
      for (const path of ["INBOX.Trash", "INBOX.Junk", "INBOX.Drafts", "Izbrisano"]) await c.mailboxCreate(path);
      expect((await c.list()).find((f) => f.path === "INBOX.Trash")).toMatchObject({ delimiter: "/", name: "INBOX.Trash", parentPath: "" });
    } finally {
      await c.logout();
    }
    startWorker();
    await firstCycleDone(box);
    const rows = await t.db.selectFrom("folders").select(["path", "special_use"]).where("mailbox_id", "=", box.mailboxId).orderBy("path").execute();
    expect(rows.map((r) => [r.path, r.special_use])).toEqual([
      ["INBOX", "inbox"],
      ["INBOX.Drafts", "drafts"],
      ["INBOX.Junk", "junk"],
      ["INBOX.Trash", "trash"],
      ["Izbrisano", null],
    ]);
    const thread = async (id: string) => (await threadOf(box, "inbox", id)) ?? "";
    expect((await act(box, "trash", [await thread(ids[0]!)])).status).toBe(200);
    expect((await act(box, "spam", [await thread(ids[1]!)])).status).toBe(200);
    await settled(box);
    expect([...(await onServer(box)).folders.keys()].sort()).toEqual(["INBOX", "INBOX.Drafts", "INBOX.Junk", "INBOX.Trash", "Izbrisano"]);
    expect((await onServer(box, "INBOX.Trash")).ids).toEqual([ids[0]]);
    expect((await onServer(box, "INBOX.Junk")).ids).toEqual([ids[1]]);
    expect(logs.some((l) => l.msg === "role folder created" && l.mailboxId === box.mailboxId)).toBe(false);

    // GET /folders: the flat copies are role folders (views), the legitimate user folder keeps its name.
    const res = await fetch(`${api.url}/api/v1/folders?mailboxId=${box.mailboxId}`, { headers: principal(box) });
    const listed = ((await res.json()) as { items: { path: string; name: string; manageable: boolean }[] }).items;
    expect(listed.filter((f) => f.manageable).map((f) => f.name)).toEqual(["Izbrisano"]);
  });

  it("the server's convention: other mailboxes on the same server mostly use \"Deleted Items\", so the new one does too", async () => {
    // A server profile of its own (the earlier tests' mailboxes on `server` all have "Trash").
    const hosted = (
      await t.db
        .insertInto("mail_servers")
        .values({ tenant_id: DEFAULT_TENANT_ID, name: "hosted", imap_host: mailEnv.host, imap_port: mailEnv.imapPort, imap_tls: "none", smtp_host: mailEnv.host, smtp_port: mailEnv.submissionPort, smtp_tls: "none" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    for (const name of ["Deleted Items", "Deleted Items", "Trash"]) {
      const other = await createTestMailbox(t.db);
      await t.db.updateTable("mailboxes").set({ mail_server_id: hosted, status: "auth_failed" }).where("id", "=", other).execute();
      await t.db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: other, path: name, name, parent_path: null, delimiter: "/", special_use: "trash", special_use_source: "name" }).execute();
    }
    const { box, ids, thread } = await ready(1, hosted);
    expect((await act(box, "trash", [await thread(ids[0]!)])).status).toBe(200);
    await settled(box);
    expect([...(await onServer(box)).folders.keys()].sort()).toEqual(["Deleted Items", "INBOX"]);
    expect((await onServer(box, "Deleted Items")).ids).toEqual(ids);
    expect((await roleRows(box)).map((r) => [r.path, r.special_use])).toEqual([["Deleted Items", "trash"]]);
    // The next folder discovery keeps the role (imapflow maps the name to \Trash; the server sets no attribute on it).
    await until("folder discovery", async () => {
      await running[0]!.sync.withMailbox(box.mailboxId, async () => {
        const { syncFolders } = await import("../folders/sync.js");
        await syncFolders({ db: t.db, directory: new DbMailboxDirectory(t.db, vault), log: () => undefined }, box.mailboxId);
      });
      return true;
    });
    expect((await roleRows(box)).map((r) => [r.path, r.special_use, r.server_create])).toEqual([["Deleted Items", "trash", null]]);
  });

  it("a CREATE the server refuses: the message stays in INBOX on the server, comes back locally, and the next action gets the specific error", async () => {
    const { box, ids, thread } = await ready(1);
    // The server answers `NO [CANNOT] Mailbox name too long` to this name: a real refusal of a real CREATE.
    const tooLong = "x".repeat(300);
    await t.db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: box.mailboxId, path: tooLong, name: tooLong, parent_path: null, delimiter: "/", special_use: "trash", special_use_source: "name", server_create: "pending", server_create_at: new Date() }).execute();
    const threadId = await thread(ids[0]!);
    expect((await act(box, "trash", [threadId])).status).toBe(200);
    await settled(box);
    // Nothing was lost or moved on the server.
    expect([...(await onServer(box)).folders.keys()]).toEqual(["INBOX"]);
    expect((await onServer(box, "INBOX")).ids).toEqual(ids);
    // Locally back in the Inbox (the move went back), the row marked refused and not listed.
    expect(await threadOf(box, "inbox", ids[0]!)).toBe(threadId);
    expect(await threadOf(box, "trash", ids[0]!)).toBeUndefined();
    expect((await roleRows(box)).map((r) => r.server_create)).toEqual(["refused"]);
    const folders = await fetch(`${api.url}/api/v1/folders?mailboxId=${box.mailboxId}`, { headers: principal(box) });
    expect(((await folders.json()) as { items: { specialUse: string | null }[] }).items.map((f) => f.specialUse)).toEqual(["inbox"]);
    expect(logs.filter((l) => l.msg === "role folder refused" && l.mailboxId === box.mailboxId)).toEqual([expect.objectContaining({ role: "trash", code: "CANNOT" })]);
    // The next Delete does not try again at once: a specific error, nothing changes.
    const again = await act(box, "trash", [threadId]);
    expect(again.status).toBe(409);
    expect(again.body.error?.details).toEqual([{ field: "action", issue: "trash_folder_not_created" }]);
    expect(await threadOf(box, "inbox", ids[0]!)).toBe(threadId);
  });
});
