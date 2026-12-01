import { randomBytes } from "node:crypto";
import { DEFAULT_TENANT_ID, enqueueMailJob, migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { buildMessage } from "@dt-mail/mime";
import { connectImap, FIXTURE_DOMAIN, mailEnv } from "@dt-mail/test-mail";
import { loadKeyRing, storeCredential, Vault } from "@dt-mail/vault";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncBodies } from "../bodies/sync.js";
import { syncMailboxIncremental } from "../envelopes/incremental.js";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { DbMailboxDirectory } from "../mailbox/db-directory.js";
import { runNextJob } from "../jobs/runner.js";
import { nodemailerSubmit } from "../jobs/send.js";

// TASK-018f: a reply draft must not bump its thread or take over its snippet (Owner on prod, 2026-12-01: a week-old
// thread jumped to the top of Prejeto with the draft's time and the snippet "Dne … je … napisal: …"). The whole path:
// the api's draft row → draft.append to Dovecot → the sync stores the \Draft copy in the thread → thread aggregates.
// Then a sent reply (Sent copy, as TASK-019 appends it) does bump the thread. Synthetic mail only.

const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));
let t: TestDatabase;
let server: string;
const deps = () => ({ db: t.db, directory: new DbMailboxDirectory(t.db, vault), log: () => {} });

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

const WEEK_AGO = new Date(Date.now() - 7 * 24 * 3600_000);
WEEK_AGO.setMilliseconds(0);

async function sync(mailboxId: string) {
  await syncFolders(deps(), mailboxId);
  await syncEnvelopes(deps(), mailboxId);
  await syncMailboxIncremental(deps(), mailboxId);
  await syncBodies(deps(), mailboxId);
}

async function drain() {
  await t.db.updateTable("mail_jobs").set({ run_after: sql`now()` }).where("state", "=", "queued").execute();
  while (await runNextJob({ ...deps(), submit: nodemailerSubmit })) {
    /* next */
  }
}

/** A mailbox on Dovecot with one week-old received message, synced; its message and thread ids. */
async function setup() {
  const mailboxId = await createTestMailbox(t.db);
  const { user_id: userId } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const imapUser = `order-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;
  const credentialId = await storeCredential(t.db, vault, { tenantId: DEFAULT_TENANT_ID, userId, purpose: "mailbox_password", secret: mailEnv.password });
  await t.db.updateTable("mailboxes").set({ mail_server_id: server, username: imapUser, address: imapUser, display_name: "Ana Novak", credential_id: credentialId }).where("id", "=", mailboxId).execute();
  const origId = `orig-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;
  const raw = await buildMessage({
    from: { name: "Bor Kos", address: `bor@${FIXTURE_DOMAIN}` },
    to: [{ name: null, address: imapUser }],
    cc: [],
    bcc: [],
    subject: "Termin sestanka",
    html: "<p>Pozdravljeni, predlagam torek ob devetih.</p>",
    text: "Pozdravljeni, predlagam torek ob devetih.",
    attachments: [],
    messageId: origId,
    date: WEEK_AGO,
    keepBcc: false,
  });
  const c = await connectImap(imapUser);
  try {
    await c.append("INBOX", raw, ["\\Seen"], WEEK_AGO);
  } finally {
    await c.logout();
  }
  await sync(mailboxId);
  const msg = await t.db.selectFrom("messages").select(["id", "thread_id"]).where("mailbox_id", "=", mailboxId).executeTakeFirstOrThrow();
  return { mailboxId, userId, imapUser, origId, messageId: msg.id, threadId: msg.thread_id! };
}

const thread = (id: string) => t.db.selectFrom("threads").select(["last_message_at", "snippet", "message_count"]).where("id", "=", id).executeTakeFirstOrThrow();

describe("reply drafts and thread order (TASK-018f)", () => {
  it("a quote-only reply draft synced back from Drafts leaves the thread's time and snippet; a sent reply bumps it", async () => {
    const s = await setup();
    const before = await thread(s.threadId);
    expect(before.last_message_at!.toISOString()).toBe(WEEK_AGO.toISOString());
    expect(before.snippet).toContain("predlagam torek");

    // The docked reply as the web autosaves it: an empty first line, then the attribution and the quote (TASK-018e).
    const quote = `<p></p><p>Dne ${WEEK_AGO.getDate()}. nov. 2026, 15:54 je Bor Kos napisal:</p><blockquote><p>Pozdravljeni, predlagam torek ob devetih.</p></blockquote>`;
    const draft = await t.db
      .insertInto("drafts")
      .values({
        tenant_id: DEFAULT_TENANT_ID,
        user_id: s.userId,
        mailbox_id: s.mailboxId,
        reply_to_message_id: s.messageId,
        to_addrs: JSON.stringify([{ name: "Bor Kos", address: `bor@${FIXTURE_DOMAIN}` }]),
        subject: "Re: Termin sestanka",
        html: quote,
        text: `Dne ${WEEK_AGO.getDate()}. nov. 2026, 15:54 je Bor Kos napisal:\n\n> Pozdravljeni, predlagam torek ob devetih.`,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await enqueueMailJob(t.db, { tenantId: DEFAULT_TENANT_ID, mailboxId: s.mailboxId, kind: "draft.append", payload: { draftId: draft.id, version: 1 }, dedupeKey: `draft:${draft.id}` });
    await drain();
    await sync(s.mailboxId);

    // The draft is in the conversation (thread view), but the list keeps the received message's time and snippet.
    const copy = await t.db.selectFrom("messages").select(["thread_id", "draft", "received_at"]).where("mailbox_id", "=", s.mailboxId).where("draft", "=", true).executeTakeFirstOrThrow();
    expect(copy.thread_id).toBe(s.threadId);
    expect(copy.received_at.getTime()).toBeGreaterThan(WEEK_AGO.getTime());
    const after = await thread(s.threadId);
    expect(after.message_count).toBe(2);
    expect(after.last_message_at!.toISOString()).toBe(WEEK_AGO.toISOString());
    expect(after.snippet).toBe(before.snippet);

    // Sent: the draft goes, the Sent copy (no \Draft, today) bumps the thread and its text is the snippet.
    const sent = await buildMessage({
      from: { name: "Ana Novak", address: s.imapUser },
      to: [{ name: "Bor Kos", address: `bor@${FIXTURE_DOMAIN}` }],
      cc: [],
      bcc: [],
      subject: "Re: Termin sestanka",
      html: "<p>Torek mi ustreza.</p>",
      text: "Torek mi ustreza.",
      attachments: [],
      messageId: `reply-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`,
      inReplyTo: s.origId,
      references: [s.origId],
      keepBcc: false,
    });
    const c = await connectImap(s.imapUser);
    try {
      const folders = await c.list();
      const sentPath = folders.find((f) => f.specialUse === "\\Sent")?.path ?? "Sent";
      await c.append(sentPath, sent, ["\\Seen"]);
    } finally {
      await c.logout();
    }
    await sync(s.mailboxId);
    const bumped = await thread(s.threadId);
    expect(bumped.last_message_at!.getTime()).toBeGreaterThan(Date.now() - 10 * 60_000);
    expect(bumped.snippet).toContain("Torek mi ustreza");
  });
});
