import { randomBytes } from "node:crypto";
import { DEFAULT_TENANT_ID, enqueueMailJob, migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap, FIXTURE_DOMAIN, mailEnv } from "@dt-mail/test-mail";
import { loadKeyRing, storeCredential, Vault } from "@dt-mail/vault";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startMailJobRunner, type MailJobRunner, type RunnerDeps } from "../jobs/runner.js";
import { DbMailboxDirectory } from "../mailbox/db-directory.js";
import { startSyncRunner, type SyncRunner } from "./sync-runner.js";

// TASK-012c end to end: the worker as main.ts wires it (sync runner + mail job runner on one database), the real api app
// on the same database, the local Dovecot. A job's own APPEND must be in `GET /api/v1/threads` within seconds, also when
// the APPEND had to create the folder. Users of `nodrafts.dt-mail.test` have no auto-created Drafts folder
// (infra/local/dovecot/dt-mail.conf). Synthetic mail only.

const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));
const NO_DRAFTS_DOMAIN = `nodrafts.${FIXTURE_DOMAIN}`;
/** Bounded wait for "within seconds"; the sync runner's own poll and discovery are set far beyond it. */
const VISIBLE_WITHIN_MS = 6_000;
const PG_VARS = ["PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE"] as const;

interface ApiApp {
  url: string;
  close(): Promise<void>;
}

let t: TestDatabase;
let server: string;
let api: ApiApp;
const running: { sync: SyncRunner; jobs: MailJobRunner }[] = [];

/**
 * The api's own test harness (apps/api/src/test-app.test-util.ts), loaded at run time: the worker does not depend on
 * the api package, and the path is computed so `tsc` of the worker does not compile the api (decorators).
 */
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
  // Mailboxes of finished tests are not picked up by the next test's runners.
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

/** A mailbox on the local Dovecot (fresh IMAP user), its password sealed in the vault, as sign-in leaves it. */
async function mailbox(domain: string): Promise<Box> {
  const mailboxId = await createTestMailbox(t.db);
  const { user_id: userId } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const imapUser = `own-${randomBytes(4).toString("hex")}@${domain}`;
  const credentialId = await storeCredential(t.db, vault, { tenantId: DEFAULT_TENANT_ID, userId, purpose: "mailbox_password", secret: mailEnv.password });
  await t.db.updateTable("mailboxes").set({ mail_server_id: server, username: imapUser, address: imapUser, display_name: "Ana Novak", credential_id: credentialId }).where("id", "=", mailboxId).execute();
  return { mailboxId, userId, imapUser };
}

const logs: Record<string, unknown>[] = [];

/** The worker as main.ts starts it; `followUp: false` is the code before TASK-012c (no sync after a job's write). */
function startWorker(followUp = true) {
  const directory = new DbMailboxDirectory(t.db, vault);
  const log = (e: Record<string, unknown>) => logs.push(e);
  // Poll and discovery far beyond the bounded wait: only the follow-up can bring the job's write in time.
  const sync = startSyncRunner({ db: t.db, directory, log }, { leaseTickMs: 200, pollMs: 10 * 60_000, discoveryMs: 10 * 60_000, bodyRequestMs: 60_000, idle: false });
  const scope: NonNullable<RunnerDeps["scope"]> = followUp
    ? sync
    : { owned: () => sync.owned(), busy: (id) => sync.busy(id), withMailbox: (id, fn) => sync.withMailbox(id, fn) };
  const jobs = startMailJobRunner({ db: t.db, directory, log, scope }, 100);
  running.push({ sync, jobs });
  return sync;
}

async function until<T>(what: string, fn: () => Promise<T | undefined | null | false>, timeoutMs: number): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The first cycle of the sync runner has finished: folders discovered, every selectable folder's initial pass done. */
async function firstCycleDone(box: Box): Promise<void> {
  await until(
    "the first sync cycle",
    async () => {
      const f = await t.db.selectFrom("folders").select(["initial_synced_at"]).where("mailbox_id", "=", box.mailboxId).where("selectable", "=", true).execute();
      return f.length > 0 && f.every((x) => x.initial_synced_at !== null) && logs.some((l) => l.msg === "incremental sync" && l.mailboxId === box.mailboxId);
    },
    20_000,
  );
}

interface ThreadItem {
  id: string;
  messageCount: number;
  draftCount: number;
}

async function view(box: Box, name: string): Promise<ThreadItem[]> {
  const res = await fetch(`${api.url}/api/v1/threads?view=${name}`, { headers: { "X-Test-Principal": `${DEFAULT_TENANT_ID}/${box.userId}` } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { items: ThreadItem[] }).items;
}

async function draft(box: Box): Promise<string> {
  const r = await t.db
    .insertInto("drafts")
    .values({ tenant_id: DEFAULT_TENANT_ID, user_id: box.userId, mailbox_id: box.mailboxId, to_addrs: JSON.stringify([{ name: "Bob", address: `bob@${FIXTURE_DOMAIN}` }]), subject: `Draft ${randomBytes(3).toString("hex")}`, html: "<p>Hello</p>", text: "Hello" })
    .returning("id")
    .executeTakeFirstOrThrow();
  return r.id;
}

/** As the api queues it after a save, but due at once (the api debounces 10 s). */
const queueAppend = (box: Box, draftId: string, version: number) =>
  enqueueMailJob(t.db, { tenantId: DEFAULT_TENANT_ID, mailboxId: box.mailboxId, kind: "draft.append", payload: { draftId, version }, dedupeKey: `draft:${draftId}` });

const jobDone = (box: Box, kind: string) =>
  until(`${kind} done`, async () => (await t.db.selectFrom("mail_jobs").select("id").where("mailbox_id", "=", box.mailboxId).where("kind", "=", kind).where("state", "=", "done").executeTakeFirst()) !== undefined, 15_000);

async function serverFolders(box: Box): Promise<string[]> {
  const c = await connectImap(box.imapUser);
  try {
    return (await c.list()).map((f) => f.path).sort();
  } finally {
    await c.logout();
  }
}

describe("own APPENDs reach the api within seconds (TASK-012c)", () => {
  it("draft.append into a mailbox without Drafts: the folder is created, discovered and the draft is in view=drafts", async () => {
    const box = await mailbox(NO_DRAFTS_DOMAIN);
    expect(await serverFolders(box)).not.toContain("Drafts");
    startWorker();
    await firstCycleDone(box);
    expect(await view(box, "drafts")).toEqual([]);

    const draftId = await draft(box);
    const queuedAt = Date.now();
    await queueAppend(box, draftId, 1);
    const items = await until("the draft in view=drafts", async () => {
      const v = await view(box, "drafts");
      return v.length ? v : null;
    }, VISIBLE_WITHIN_MS);
    const ms = Date.now() - queuedAt;
    expect(items).toHaveLength(1);
    expect(items[0]!.draftCount).toBe(1);
    expect(await serverFolders(box)).toContain("Drafts");
    // Created by name, discovered by the follow-up (not by the 10-minute discovery), role from the server's LIST.
    const folder = await t.db.selectFrom("folders").select(["special_use", "initial_synced_at"]).where("mailbox_id", "=", box.mailboxId).where("path", "=", "Drafts").executeTakeFirstOrThrow();
    expect(folder.special_use).toBe("drafts");
    expect(folder.initial_synced_at).not.toBeNull();
    // The draft is visible after the follow-up's initial pass; its incremental pass of the same folder follows.
    const own = await until("the follow-up's log line", async () => {
      const l = logs.filter((x) => x.msg === "own writes synced" && x.mailboxId === box.mailboxId);
      return l.length ? l : null;
    }, VISIBLE_WITHIN_MS);
    expect(own).toEqual([expect.objectContaining({ discovered: true, initial: 1, incremental: 1, deferred: 0, unknown: 0 })]);
    // The api's change feed carries it too (what the web applies), and nothing about the mail is logged.
    const changes = await t.db.selectFrom("changes").select("op").where("user_id", "=", box.userId).where("entity", "=", "thread").where("entity_id", "=", items[0]!.id).execute();
    expect(changes.map((c) => c.op)).toContain("upsert");
    for (const secret of [box.imapUser, `bob@${FIXTURE_DOMAIN}`, "Draft "]) expect(JSON.stringify(logs)).not.toContain(secret);
    console.log(`draft visible in view=drafts ${ms} ms after the job was queued (folder created by the APPEND)`);

    // The next save: the new copy replaces the old one in the same follow-up (incremental pass of the known folder).
    await t.db.updateTable("drafts").set({ version: 2, subject: "Draft v2" }).where("id", "=", draftId).execute();
    const again = Date.now();
    await queueAppend(box, draftId, 2);
    await until("the second copy synced", async () => logs.filter((l) => l.msg === "own writes synced" && l.mailboxId === box.mailboxId).length === 2, VISIBLE_WITHIN_MS);
    const after = await view(box, "drafts");
    expect(after).toHaveLength(1);
    expect(after[0]!.messageCount).toBe(1);
    const locations = await t.db
      .selectFrom("message_locations as l")
      .innerJoin("folders as f", "f.id", "l.folder_id")
      .select("l.uid")
      .where("f.mailbox_id", "=", box.mailboxId)
      .where("f.path", "=", "Drafts")
      .execute();
    expect(locations).toHaveLength(1);
    // The copy left is the new version, not the old one.
    const stored = await t.db
      .selectFrom("message_locations as l")
      .innerJoin("folders as f", "f.id", "l.folder_id")
      .innerJoin("messages as m", "m.id", "l.message_id")
      .select("m.subject")
      .where("f.mailbox_id", "=", box.mailboxId)
      .where("f.path", "=", "Drafts")
      .executeTakeFirstOrThrow();
    expect(stored.subject).toBe("Draft v2");
    expect(logs.filter((l) => l.msg === "own writes synced" && l.mailboxId === box.mailboxId)[1]).toMatchObject({ discovered: false, initial: 0, incremental: 1, deferred: 0 });
    console.log(`second version synced ${Date.now() - again} ms after it was queued`);
  });

  it("without the follow-up (the code before TASK-012c) the draft is not there within the same wait", async () => {
    const box = await mailbox(NO_DRAFTS_DOMAIN);
    startWorker(false);
    await firstCycleDone(box);
    const draftId = await draft(box);
    await queueAppend(box, draftId, 1);
    await jobDone(box, "draft.append");
    expect(await serverFolders(box)).toContain("Drafts");
    await new Promise((r) => setTimeout(r, VISIBLE_WITHIN_MS));
    expect(await view(box, "drafts")).toEqual([]);
    expect(logs.some((l) => l.msg === "own writes synced" && l.mailboxId === box.mailboxId)).toBe(false);
  });

  it("a message another client moved out of the target meanwhile keeps its row (new mail of every folder first)", async () => {
    const box = await mailbox(FIXTURE_DOMAIN);
    const c = await connectImap(box.imapUser);
    try {
      await c.append("Drafts", `From: ana@${FIXTURE_DOMAIN}\r\nSubject: kept\r\nMessage-ID: <kept-${box.mailboxId}@x.test>\r\n\r\nsynthetic\r\n`, ["\\Seen"]);
    } finally {
      await c.logout();
    }
    startWorker();
    await firstCycleDone(box);
    const before = await t.db.selectFrom("messages").select("id").where("mailbox_id", "=", box.mailboxId).where("message_id_hdr", "=", `kept-${box.mailboxId}@x.test`).executeTakeFirstOrThrow();
    // Another client (a phone) moves it from Drafts to INBOX; then our draft job writes into Drafts.
    const phone = await connectImap(box.imapUser);
    try {
      await phone.mailboxOpen("Drafts");
      expect(await phone.messageMove("1:*", "INBOX")).toBeTruthy();
    } finally {
      await phone.logout();
    }
    await queueAppend(box, await draft(box), 1);
    await until("the follow-up", async () => logs.some((l) => l.msg === "own writes synced" && l.mailboxId === box.mailboxId), VISIBLE_WITHIN_MS);
    const after = await t.db
      .selectFrom("messages as m")
      .innerJoin("message_locations as l", "l.message_id", "m.id")
      .innerJoin("folders as f", "f.id", "l.folder_id")
      .select(["m.id", "f.path"])
      .where("m.mailbox_id", "=", box.mailboxId)
      .where("m.message_id_hdr", "=", `kept-${box.mailboxId}@x.test`)
      .execute();
    // Same row (body, client state, no delete record), now only in INBOX.
    expect(after).toEqual([{ id: before.id, path: "INBOX" }]);
  });

  it("outbox.send: the Sent copy is in view=sent within seconds", async () => {
    const box = await mailbox(FIXTURE_DOMAIN);
    startWorker();
    await firstCycleDone(box);
    expect(await view(box, "sent")).toEqual([]);
    const d = await t.db
      .insertInto("drafts")
      .values({ tenant_id: DEFAULT_TENANT_ID, user_id: box.userId, mailbox_id: box.mailboxId, to_addrs: JSON.stringify([{ name: "Bob", address: `r-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}` }]), subject: "Sent copy", html: "<p>Hi</p>", text: "Hi" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const o = await t.db
      .insertInto("outbox")
      .values({ tenant_id: DEFAULT_TENANT_ID, user_id: box.userId, mailbox_id: box.mailboxId, draft_id: d.id, send_at: sql<Date>`now() - interval '1 second'` as never, recipients: 1 })
      .returning("id")
      .executeTakeFirstOrThrow();
    const queuedAt = Date.now();
    await enqueueMailJob(t.db, { tenantId: DEFAULT_TENANT_ID, mailboxId: box.mailboxId, kind: "outbox.send", payload: { outboxId: o.id }, dedupeKey: `outbox:${o.id}` });
    const items = await until("the Sent copy in view=sent", async () => {
      const v = await view(box, "sent");
      return v.length ? v : null;
    }, VISIBLE_WITHIN_MS);
    expect(items).toHaveLength(1);
    await until("the follow-up's log line", async () => logs.some((l) => l.msg === "own writes synced" && l.mailboxId === box.mailboxId), VISIBLE_WITHIN_MS);
    expect(logs.filter((l) => l.msg === "own writes synced" && l.mailboxId === box.mailboxId)).toEqual([expect.objectContaining({ discovered: false, incremental: 1 })]);
    console.log(`Sent copy visible in view=sent ${Date.now() - queuedAt} ms after the job was queued`);
  });
});
