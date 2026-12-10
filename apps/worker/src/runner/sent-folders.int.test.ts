import { randomBytes } from "node:crypto";
import { DEFAULT_TENANT_ID, enqueueMailJob, migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap, FIXTURE_DOMAIN, mailEnv } from "@dt-mail/test-mail";
import { loadKeyRing, storeCredential, Vault } from "@dt-mail/vault";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startMailJobRunner, type MailJobRunner } from "../jobs/runner.js";
import { DbMailboxDirectory } from "../mailbox/db-directory.js";
import { startSyncRunner, type SyncRunner } from "./sync-runner.js";

// TASK-056 (ADR-075): mail sent from another client (Outlook for Mac, iPhone Mail) is in Poslano. The other client files
// its copy in its own Sent folder, which the server need not mark `\Sent` ("Sent Items", "Sent Messages"). The worker as
// main.ts wires it, the real api app on the same database, the local Dovecot: users of `inboxonly.dt-mail.test` start
// with only INBOX, other users have `Sent` marked `\Sent` (infra/local/dovecot/dt-mail.conf). Synthetic mail only.

const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));
const INBOX_ONLY = `inboxonly.${FIXTURE_DOMAIN}`;
const PG_VARS = ["PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE"] as const;
/** The worker's normal poll, shortened for the test (production: 2 minutes, `SyncRunnerOptions.pollMs`). */
const POLL_MS = 1_000;

interface ApiApp {
  url: string;
  close(): Promise<void>;
}

let t: TestDatabase;
let server: string;
let api: ApiApp;
const running: { sync: SyncRunner; jobs: MailJobRunner }[] = [];

/** The api's own test harness, loaded at run time (as in role-folders.int.test.ts: the worker does not depend on the api). */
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

async function mailbox(domain: string): Promise<Box> {
  const mailboxId = await createTestMailbox(t.db);
  const { user_id: userId } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const imapUser = `sent-${randomBytes(4).toString("hex")}@${domain}`;
  const credentialId = await storeCredential(t.db, vault, { tenantId: DEFAULT_TENANT_ID, userId, purpose: "mailbox_password", secret: mailEnv.password });
  await t.db.updateTable("mailboxes").set({ mail_server_id: server, username: imapUser, address: imapUser, display_name: "Ana Novak", credential_id: credentialId }).where("id", "=", mailboxId).execute();
  return { mailboxId, userId, imapUser };
}

const logs: Record<string, unknown>[] = [];

function startWorker() {
  const directory = new DbMailboxDirectory(t.db, vault);
  const log = (e: Record<string, unknown>) => logs.push(e);
  const sync = startSyncRunner({ db: t.db, directory, log }, { leaseTickMs: 200, pollMs: POLL_MS, discoveryMs: 10 * 60_000, bodyRequestMs: 60_000, idle: false });
  const jobs = startMailJobRunner({ db: t.db, directory, log, scope: sync }, 100);
  running.push({ sync, jobs });
  return sync;
}

async function until<T>(what: string, fn: () => Promise<T | undefined | null | false>, timeoutMs = 20_000): Promise<T> {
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
  });
}

/** What another client does: create its folder if needed and file a synthetic message in it. Returns the Message-ID. */
async function fileAsOtherClient(box: Box, folder: string, create = false): Promise<string> {
  const id = `other-${randomBytes(6).toString("hex")}@${FIXTURE_DOMAIN}`;
  const c = await connectImap(box.imapUser);
  try {
    if (create) await c.mailboxCreate(folder);
    await c.append(folder, `From: Ana Novak <${box.imapUser}>\r\nTo: Bob <bob@${FIXTURE_DOMAIN}>\r\nSubject: synthetic ${id.slice(6, 12)}\r\nMessage-ID: <${id}>\r\nDate: ${new Date().toUTCString()}\r\n\r\nsynthetic body\r\n`, ["\\Seen"]);
  } finally {
    await c.logout();
  }
  return id;
}

/** The server's folders as LIST shows them: path → its flags (lower case). */
async function serverFolders(box: Box): Promise<Map<string, string[]>> {
  const c = await connectImap(box.imapUser);
  try {
    return new Map((await c.list()).map((f) => [f.path, [...f.flags].map((x) => x.toLowerCase())]));
  } finally {
    await c.logout();
  }
}

async function messageIdsIn(box: Box, folder: string): Promise<string[]> {
  const c = await connectImap(box.imapUser);
  try {
    await c.mailboxOpen(folder, { readOnly: true });
    const ids: string[] = [];
    for await (const m of c.fetch("1:*", { envelope: true })) if (m.envelope?.messageId) ids.push(m.envelope.messageId.replace(/^<|>$/g, ""));
    return ids;
  } finally {
    await c.logout();
  }
}

const principal = (box: Box) => ({ "X-Test-Principal": `${DEFAULT_TENANT_ID}/${box.userId}`, "Content-Type": "application/json" });

/** Message-IDs of the newest message of each thread in Poslano, as the web app lists it. */
async function sentView(box: Box): Promise<string[]> {
  const res = await fetch(`${api.url}/api/v1/threads?view=sent&mailboxId=${box.mailboxId}`, { headers: principal(box) });
  expect(res.status).toBe(200);
  const ids = ((await res.json()) as { items: { id: string }[] }).items.map((i) => i.id);
  if (!ids.length) return [];
  const rows = await t.db.selectFrom("messages").select("message_id_hdr").where("thread_id", "in", ids).execute();
  return rows.map((r) => r.message_id_hdr!).sort();
}

const sentRows = async (box: Box) =>
  (
    await t.db.selectFrom("folders").select(["path", "special_use_source", "special_use_secondary"]).where("mailbox_id", "=", box.mailboxId).where("special_use", "=", "sent").orderBy("path").execute()
  ).map((r) => `${r.path}/${r.special_use_source}/${r.special_use_secondary ? "secondary" : "main"}`);

/** A draft and its send request as the api leaves them (as in jobs/send.int.test.ts). */
async function send(box: Box): Promise<string> {
  const d = await t.db
    .insertInto("drafts")
    .values({ tenant_id: DEFAULT_TENANT_ID, user_id: box.userId, mailbox_id: box.mailboxId, to_addrs: JSON.stringify([{ name: "Bob", address: `bob@${FIXTURE_DOMAIN}` }]), subject: `Send ${randomBytes(3).toString("hex")}`, html: "<p>Hello</p>", text: "Hello" })
    .returning("id")
    .executeTakeFirstOrThrow();
  const o = await t.db
    .insertInto("outbox")
    .values({ tenant_id: DEFAULT_TENANT_ID, user_id: box.userId, mailbox_id: box.mailboxId, draft_id: d.id, send_at: sql<Date>`now() - interval '1 second'` as never, recipients: 1 })
    .returning("id")
    .executeTakeFirstOrThrow();
  await enqueueMailJob(t.db, { tenantId: DEFAULT_TENANT_ID, mailboxId: box.mailboxId, kind: "outbox.send", payload: { outboxId: o.id }, dedupeKey: `outbox:${o.id}` });
  const row = await until("the send", async () => {
    const r = await t.db.selectFrom("outbox").select(["state", "message_id"]).where("id", "=", o.id).executeTakeFirstOrThrow();
    return r.state === "sent" ? r : null;
  });
  return row.message_id!;
}

describe("mail sent from other clients is in Poslano (TASK-056)", () => {
  it("a Sent folder without \\Sent ('Sent Items' of Outlook): listed in Poslano, new copies within the normal poll, DT Mail files its own copy there", async () => {
    const box = await mailbox(INBOX_ONLY);
    const first = await fileAsOtherClient(box, "Sent Items", true);
    // Precondition: the server does not mark it (no SPECIAL-USE attribute for this folder).
    expect((await serverFolders(box)).get("Sent Items")).not.toContain("\\sent");

    startWorker();
    await firstCycleDone(box);
    expect(await sentRows(box)).toEqual(["Sent Items/name/main"]);
    expect(await sentView(box)).toEqual([first]);

    // The other client sends again: picked up by the next poll, no discovery or restart needed.
    const second = await fileAsOtherClient(box, "Sent Items");
    await until("the second copy in Poslano", async () => (await sentView(box)).includes(second));

    // DT Mail sends: its copy goes into the folder the other client uses, no folder of its own is created.
    const own = await send(box);
    expect(await messageIdsIn(box, "Sent Items")).toContain(own);
    expect([...(await serverFolders(box)).keys()].sort()).toEqual(["INBOX", "Sent Items"]);
    await until("DT Mail's own copy in Poslano", async () => (await sentView(box)).includes(own));
    expect(await sentView(box)).toEqual([first, second, own].sort());
  });

  it("a mailbox with 'Sent' (\\Sent) and further Sent folders of other clients: Poslano lists all; DT Mail files into the server's", async () => {
    const box = await mailbox(FIXTURE_DOMAIN);
    const outlook = await fileAsOtherClient(box, "Sent Items", true);
    const iphone = await fileAsOtherClient(box, "Sent Messages", true);
    const server = await fileAsOtherClient(box, "Sent");
    expect((await serverFolders(box)).get("Sent")).toContain("\\sent");

    startWorker();
    await firstCycleDone(box);
    expect(await sentRows(box)).toEqual(["Sent/server/main", "Sent Items/name/secondary", "Sent Messages/name/secondary"]);
    expect(await sentView(box)).toEqual([outlook, iphone, server].sort());

    const own = await send(box);
    expect(await messageIdsIn(box, "Sent")).toContain(own);
    expect(await messageIdsIn(box, "Sent Items")).not.toContain(own);
    await until("all four in Poslano", async () => (await sentView(box)).length === 4);
    expect(await sentView(box)).toEqual([outlook, iphone, server, own].sort());
  });

  it("every synced folder, not only INBOX, picks up new mail in the normal poll", async () => {
    const box = await mailbox(FIXTURE_DOMAIN);
    startWorker();
    await firstCycleDone(box);
    const folders = ["INBOX", "Sent", "Drafts", "Trash", "Junk", "Archive"];
    const ids = new Map<string, string>();
    for (const f of folders) ids.set(f, await fileAsOtherClient(box, f));
    for (const f of folders) {
      await until(`new mail in ${f}`, async () => {
        const row = await t.db
          .selectFrom("message_locations as l")
          .innerJoin("folders as fo", "fo.id", "l.folder_id")
          .innerJoin("messages as m", "m.id", "l.message_id")
          .select("m.id")
          .where("fo.mailbox_id", "=", box.mailboxId)
          .where("fo.path", "=", f)
          .where("m.message_id_hdr", "=", ids.get(f)!)
          .executeTakeFirst();
        return row !== undefined;
      });
    }
  });
});
