import { randomBytes } from "node:crypto";
import { DEFAULT_TENANT_ID, enqueueMailJob, migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { FIXTURE_DOMAIN, mailEnv } from "@dt-mail/test-mail";
import { loadKeyRing, storeCredential, Vault } from "@dt-mail/vault";
import { simpleParser } from "mailparser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DbMailboxDirectory } from "../mailbox/db-directory.js";
import { runNextJob, type RunnerDeps } from "./runner.js";
import { failPausedScheduledSends, type SmtpSubmit } from "./send.js";

// Scheduled send on the worker side (TASK-065, ADR-083): the job waits for its time in `mail_jobs` (a restart loses
// nothing), the message carries the time it went as its Date, and a send due on a paused mailbox fails instead of
// waiting for a sign-in. Synthetic rows; the local Dovecot for IMAP, SMTP captured.

const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));
let t: TestDatabase;
let server: string;
const wire: Buffer[] = [];
const capture: SmtpSubmit = async (s) => {
  wire.push(s.raw);
  return { rejected: 0 };
};
const deps = (): RunnerDeps => ({ db: t.db, directory: new DbMailboxDirectory(t.db, vault), log: () => undefined, submit: capture });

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

async function mailbox() {
  const mailboxId = await createTestMailbox(t.db);
  const { user_id: userId } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const imapUser = `sched-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;
  const credentialId = await storeCredential(t.db, vault, { tenantId: DEFAULT_TENANT_ID, userId, purpose: "mailbox_password", secret: mailEnv.password });
  await t.db.updateTable("mailboxes").set({ mail_server_id: server, username: imapUser, address: imapUser, credential_id: credentialId }).where("id", "=", mailboxId).execute();
  return { mailboxId, userId };
}

/** A draft and its send as the api leaves them: `scheduled` (the user chose `sendAt`) or an undo window. */
async function send(box: { mailboxId: string; userId: string }, sendAt: Date, scheduled = true, createdAt = new Date()) {
  const d = await t.db
    .insertInto("drafts")
    .values({ tenant_id: DEFAULT_TENANT_ID, user_id: box.userId, mailbox_id: box.mailboxId, to_addrs: JSON.stringify([{ name: null, address: `r@${FIXTURE_DOMAIN}` }]), subject: "Scheduled", html: "<p>x</p>", text: "x" })
    .returning("id")
    .executeTakeFirstOrThrow();
  const o = await t.db
    .insertInto("outbox")
    .values({ tenant_id: DEFAULT_TENANT_ID, user_id: box.userId, mailbox_id: box.mailboxId, draft_id: d.id, send_at: sendAt, recipients: 1, scheduled, created_at: createdAt })
    .returning("id")
    .executeTakeFirstOrThrow();
  await enqueueMailJob(t.db, { tenantId: DEFAULT_TENANT_ID, mailboxId: box.mailboxId, kind: "outbox.send", payload: { outboxId: o.id }, dedupeKey: `outbox:${o.id}`, runAfter: sendAt });
  return { draftId: d.id, outboxId: o.id };
}

const state = async (outboxId: string) => (await t.db.selectFrom("outbox").select(["state", "last_error_code"]).where("id", "=", outboxId).executeTakeFirstOrThrow());
const jobState = async (outboxId: string) => (await t.db.selectFrom("mail_jobs").select("state").where("dedupe_key", "=", `outbox:${outboxId}`).executeTakeFirstOrThrow()).state;

describe("scheduled send in the worker (TASK-065)", () => {
  it("waits for its time, then goes once with the time it went as its Date", async () => {
    const box = await mailbox();
    const scheduledTwoDaysAgo = new Date(Date.now() - 2 * 86_400_000);
    const future = await send(box, new Date(Date.now() + 3_600_000), true, scheduledTwoDaysAgo);
    expect(await runNextJob(deps())).toBe(false); // not claimed before its time
    expect(await state(future.outboxId)).toMatchObject({ state: "scheduled" });

    // Its time came (as after a restart: the row and the job are all there is).
    const dueAt = new Date(Date.now() - 1000);
    await t.db.updateTable("outbox").set({ send_at: dueAt }).where("id", "=", future.outboxId).execute();
    await t.db.updateTable("mail_jobs").set({ run_after: dueAt }).where("dedupe_key", "=", `outbox:${future.outboxId}`).execute();
    wire.length = 0;
    expect(await runNextJob(deps())).toBe(true);
    expect(await state(future.outboxId)).toMatchObject({ state: "sent" });
    expect(wire).toHaveLength(1);
    const date = (await simpleParser(wire[0]!)).date!;
    // RFC 5322 dates have whole seconds: the due time, not the day it was scheduled.
    expect(Math.abs(date.getTime() - dueAt.getTime())).toBeLessThan(1000);
    // Never twice: the rest of the queue (the Drafts copy's removal) submits nothing more, even with the job queued again.
    await t.db.updateTable("mail_jobs").set({ state: "queued", run_after: sql`now()` }).where("dedupe_key", "=", `outbox:${future.outboxId}`).execute();
    await t.db.updateTable("mail_jobs").set({ run_after: sql`now()` }).where("state", "=", "queued").execute();
    while (await runNextJob(deps()));
    expect(wire).toHaveLength(1);
    expect(await state(future.outboxId)).toMatchObject({ state: "sent" });
  });

  it("a scheduled send due on a paused mailbox fails (mailbox_paused) and the draft comes back; others wait", async () => {
    const box = await mailbox();
    const due = await send(box, new Date(Date.now() - 1000));
    const later = await send(box, new Date(Date.now() + 3_600_000));
    const undo = await send(box, new Date(Date.now() - 1000), false);
    const active = await mailbox();
    const fine = await send(active, new Date(Date.now() - 1000));
    await t.db.updateTable("mailboxes").set({ status: "auth_failed", paused_at: sql`now()` }).where("id", "=", box.mailboxId).execute();
    const changes = async () => Number((await t.db.selectFrom("changes").select(sql<string>`count(*)`.as("n")).where("entity", "=", "draft").where("entity_id", "=", due.draftId).executeTakeFirstOrThrow()).n);
    const before = await changes();

    expect(await failPausedScheduledSends(t.db)).toEqual([due.outboxId]);
    expect(await state(due.outboxId)).toEqual({ state: "failed", last_error_code: "mailbox_paused" });
    expect(await jobState(due.outboxId)).toBe("done");
    expect(await changes()).toBe(before + 1);
    // Not yet due, an undo-window send, and a send of an active mailbox are left alone.
    expect((await state(later.outboxId)).state).toBe("scheduled");
    expect((await state(undo.outboxId)).state).toBe("scheduled");
    expect((await state(fine.outboxId)).state).toBe("scheduled");
    // Repeated: nothing more fails.
    expect(await failPausedScheduledSends(t.db)).toEqual([]);
  });
});
