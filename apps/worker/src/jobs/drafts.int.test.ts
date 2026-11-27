import { randomBytes } from "node:crypto";
import { DEFAULT_TENANT_ID, enqueueMailJob, migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap, FIXTURE_DOMAIN, mailEnv } from "@dt-mail/test-mail";
import { loadKeyRing, storeCredential, Vault } from "@dt-mail/vault";
import { simpleParser } from "mailparser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DbMailboxDirectory } from "../mailbox/db-directory.js";
import { DRAFT_HEADER } from "./drafts.js";
import { claimNextJob, MAX_ATTEMPTS } from "./queue.js";
import { DRAFT_KINDS, runNextJob } from "./runner.js";

// Draft jobs end to end against the local Dovecot: rows as the api writes them (drafts + mail_jobs), the
// database-backed mailbox directory with the development vault key, a fresh IMAP user per mailbox.

const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));
let t: TestDatabase;
let server: string;
const logs: Record<string, unknown>[] = [];
const deps = () => ({ db: t.db, directory: new DbMailboxDirectory(t.db, vault), log: (e: Record<string, unknown>) => logs.push(e) });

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
});
afterAll(async () => {
  await t.drop();
});

interface Box {
  mailboxId: string;
  userId: string;
  imapUser: string;
}

/** A mailbox on the local Dovecot (fresh IMAP user), with its password sealed in the vault. */
async function mailbox(userId?: string): Promise<Box> {
  const mailboxId = await createTestMailbox(t.db);
  const row = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const owner = userId ?? row.user_id;
  const imapUser = `drafts-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;
  const credentialId = await storeCredential(t.db, vault, { tenantId: DEFAULT_TENANT_ID, userId: owner, purpose: "mailbox_password", secret: mailEnv.password });
  await t.db.updateTable("mailboxes").set({ user_id: owner, mail_server_id: server, username: imapUser, address: imapUser, display_name: "Ana Novak", credential_id: credentialId }).where("id", "=", mailboxId).execute();
  return { mailboxId, userId: owner, imapUser };
}

async function draft(box: Box, over: Record<string, unknown> = {}): Promise<string> {
  const r = await t.db
    .insertInto("drafts")
    .values({
      tenant_id: DEFAULT_TENANT_ID,
      user_id: box.userId,
      mailbox_id: box.mailboxId,
      to_addrs: JSON.stringify([{ name: "Bob", address: `bob@${FIXTURE_DOMAIN}` }]),
      bcc_addrs: JSON.stringify([{ name: null, address: `hidden@${FIXTURE_DOMAIN}` }]),
      subject: "Draft one",
      html: "<p>Hello <b>Bob</b></p>",
      text: "Hello Bob",
      ...over,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return r.id;
}

const queue = (box: Box, kind: "draft.append" | "draft.remove", draftId: string, extra: Record<string, unknown> = {}) =>
  enqueueMailJob(t.db, { tenantId: DEFAULT_TENANT_ID, mailboxId: box.mailboxId, kind, payload: { draftId, ...extra }, dedupeKey: `draft:${draftId}` });

async function drain(): Promise<number> {
  let n = 0;
  while (await runNextJob(deps())) n++;
  return n;
}

/** Every message in the user's Drafts folder carrying the draft header, parsed, with its flags. */
async function copies(box: Box, draftId: string) {
  const client = await connectImap(box.imapUser);
  try {
    const list = await client.list();
    const folder = list.find((f) => f.specialUse === "\\Drafts")?.path ?? list.find((f) => f.path.toLowerCase() === "drafts")?.path;
    if (!folder) return [];
    await client.mailboxOpen(folder);
    const uids = await client.search({ header: { [DRAFT_HEADER]: draftId } }, { uid: true });
    const out = [];
    for (const uid of uids || []) {
      const m = await client.fetchOne(String(uid), { source: true, flags: true }, { uid: true });
      if (m && m.source) out.push({ uid, flags: [...(m.flags ?? [])], mail: await simpleParser(m.source) });
    }
    return out;
  } finally {
    await client.logout();
  }
}

const jobState = (box: Box) => t.db.selectFrom("mail_jobs").select(["kind", "state", "attempts", "last_error_code", "run_after"]).where("mailbox_id", "=", box.mailboxId).orderBy("created_at").execute();

describe("draft jobs against Dovecot", () => {
  it("append writes one \\Draft copy; a new version replaces it; remove deletes it", async () => {
    const box = await mailbox();
    const up = await t.db.insertInto("uploads").values({ tenant_id: DEFAULT_TENANT_ID, user_id: box.userId, filename: "notes.txt", mime: "text/plain", size: 9, content: Buffer.from("synthetic") }).returning("id").executeTakeFirstOrThrow();
    const id = await draft(box, { attachment_ids: [up.id] });
    await queue(box, "draft.append", id, { version: 1 });
    expect(await drain()).toBe(1);
    let c = await copies(box, id);
    expect(c).toHaveLength(1);
    expect(c[0]!.flags).toEqual(expect.arrayContaining(["\\Draft", "\\Seen"]));
    const m = c[0]!.mail;
    expect([m.subject, m.from?.text, m.to && "text" in m.to ? m.to.text : null]).toEqual(["Draft one", `"Ana Novak" <${box.imapUser}>`, `"Bob" <bob@${FIXTURE_DOMAIN}>`]);
    expect(m.bcc && "text" in m.bcc ? m.bcc.text : null).toBe(`hidden@${FIXTURE_DOMAIN}`); // the user's own copy keeps Bcc
    expect(m.messageId).toMatch(new RegExp(`^<dt-draft\\.${id}\\.1@`));
    expect(m.attachments.map((a) => [a.filename, a.content.toString()])).toEqual([["notes.txt", "synthetic"]]);
    expect((await jobState(box)).map((j) => [j.kind, j.state, j.attempts])).toEqual([["draft.append", "done", 1]]);

    await t.db.updateTable("drafts").set({ subject: "Draft two", version: 2 }).where("id", "=", id).execute();
    await queue(box, "draft.append", id, { version: 2 });
    await drain();
    c = await copies(box, id);
    expect(c.map((x) => x.mail.subject)).toEqual(["Draft two"]);

    await t.db.updateTable("drafts").set({ deleted_at: sql`now()` }).where("id", "=", id).execute();
    await queue(box, "draft.remove", id, { mailboxId: box.mailboxId });
    await drain();
    expect(await copies(box, id)).toEqual([]);
    expect(JSON.stringify(logs)).not.toContain(box.imapUser); // no addresses in log lines
  });

  it("a reply carries In-Reply-To and References of the replied message", async () => {
    const box = await mailbox();
    const orig = await t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: box.mailboxId, identity_key: `m:orig-${box.mailboxId}@x.test`, received_at: new Date(), size: 1, message_id_hdr: "orig@x.test", references: ["root@x.test", "bad id"] })
      .returning("id")
      .executeTakeFirstOrThrow();
    const id = await draft(box, { reply_to_message_id: orig.id, subject: "Re: x" });
    await queue(box, "draft.append", id, { version: 1 });
    await drain();
    const m = (await copies(box, id))[0]!.mail;
    expect([m.inReplyTo, m.references]).toEqual(["<orig@x.test>", ["<root@x.test>", "<orig@x.test>"]]);
  });

  it("a draft moved to another mailbox: removed from the old one, appended to the new one", async () => {
    const a = await mailbox();
    const b = await mailbox(a.userId);
    const id = await draft(a);
    await queue(a, "draft.append", id, { version: 1 });
    await drain();
    expect(await copies(a, id)).toHaveLength(1);
    await t.db.updateTable("drafts").set({ mailbox_id: b.mailboxId, version: 2 }).where("id", "=", id).execute();
    await queue(a, "draft.remove", id, { mailboxId: a.mailboxId });
    await queue(b, "draft.append", id, { version: 2 });
    expect(await drain()).toBe(2);
    expect(await copies(a, id)).toEqual([]);
    expect(await copies(b, id)).toHaveLength(1);
    // An append job left on the old mailbox (merged before the move) removes there too, never appends.
    await queue(a, "draft.append", id, { version: 2 });
    await drain();
    expect(await copies(a, id)).toEqual([]);
  });

  it("one running job per mailbox; a stale running job is picked up again after the lease", async () => {
    const a = await mailbox();
    const b = await mailbox();
    await queue(a, "draft.append", await draft(a), { version: 1 });
    await queue(a, "draft.append", await draft(a), { version: 1 });
    await queue(b, "draft.append", await draft(b), { version: 1 });
    const first = await claimNextJob(t.db, DRAFT_KINDS);
    const second = await claimNextJob(t.db, DRAFT_KINDS);
    expect(new Set([first!.mailboxId, second!.mailboxId])).toEqual(new Set([a.mailboxId, b.mailboxId]));
    expect(await claimNextJob(t.db, DRAFT_KINDS)).toBeNull(); // a's second job waits for a's running one
    await t.db.updateTable("mail_jobs").set({ updated_at: sql`now() - interval '11 minutes'` }).where("id", "=", first!.id).execute();
    const again = await claimNextJob(t.db, DRAFT_KINDS);
    expect(again?.id).toBe(first!.id);
    expect(again?.attempts).toBe(2);
    await t.db.updateTable("mail_jobs").set({ state: "done" }).where("mailbox_id", "in", [a.mailboxId, b.mailboxId]).execute();
  });

  it("unreachable server: retried with backoff, then failed; a paused mailbox is not logged in to", async () => {
    const box = await mailbox();
    const { id: dead } = await t.db
      .insertInto("mail_servers")
      .values({ tenant_id: DEFAULT_TENANT_ID, name: `dead-${randomBytes(3).toString("hex")}`, imap_host: "127.0.0.1", imap_port: 1, imap_tls: "none", smtp_host: "127.0.0.1", smtp_port: 1, smtp_tls: "none" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.db.updateTable("mailboxes").set({ mail_server_id: dead }).where("id", "=", box.mailboxId).execute();
    await queue(box, "draft.append", await draft(box), { version: 1 });
    await drain();
    let [job] = await jobState(box);
    expect([job!.state, job!.attempts, job!.last_error_code]).toEqual(["queued", 1, "imap_network"]);
    expect(job!.run_after.getTime()).toBeGreaterThan(Date.now() + 20_000);
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      await t.db.updateTable("mail_jobs").set({ run_after: sql`now()` }).where("mailbox_id", "=", box.mailboxId).execute();
      await drain();
    }
    [job] = await jobState(box);
    expect([job!.state, job!.attempts]).toEqual(["failed", MAX_ATTEMPTS]);

    const paused = await mailbox();
    await t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", paused.mailboxId).execute();
    await queue(paused, "draft.append", await draft(paused), { version: 1 });
    await drain();
    const [p] = await jobState(paused);
    expect([p!.state, p!.last_error_code]).toEqual(["queued", "mailbox_unavailable"]);
  });
});
