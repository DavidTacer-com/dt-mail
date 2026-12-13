import { randomBytes } from "node:crypto";
import { DEFAULT_TENANT_ID, enqueueMailJob, migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap, FIXTURE_DOMAIN, mailEnv } from "@dt-mail/test-mail";
import { loadKeyRing, storeCredential, Vault } from "@dt-mail/vault";
import { simpleParser } from "mailparser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DbMailboxDirectory } from "../mailbox/db-directory.js";
import { claimNextJob, MAX_ATTEMPTS } from "./queue.js";
import { JOB_KINDS, runNextJob, type RunnerDeps } from "./runner.js";
import { classifySmtpError, nodemailerSubmit, SmtpRejectedError, type SmtpSubmit } from "./send.js";

// outbox.send end to end: the local Dovecot submission port relays to Mailpit (nothing reaches a real recipient),
// IMAP for the Sent copy and \Answered, rows as the api writes them.

const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));
let t: TestDatabase;
let server: string;
const logs: Record<string, unknown>[] = [];
const deps = (submit: SmtpSubmit = nodemailerSubmit): RunnerDeps => ({ db: t.db, directory: new DbMailboxDirectory(t.db, vault), log: (e) => logs.push(e), submit });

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

async function mailbox(): Promise<Box> {
  const mailboxId = await createTestMailbox(t.db);
  const { user_id: userId } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const imapUser = `send-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;
  const credentialId = await storeCredential(t.db, vault, { tenantId: DEFAULT_TENANT_ID, userId, purpose: "mailbox_password", secret: mailEnv.password });
  await t.db.updateTable("mailboxes").set({ mail_server_id: server, username: imapUser, address: imapUser, display_name: "Ana Novak", credential_id: credentialId }).where("id", "=", mailboxId).execute();
  return { mailboxId, userId, imapUser };
}

const rcpt = () => `r-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;

/** A draft and its send request as the api leaves them (send_at in the past unless given). */
async function scheduled(box: Box, over: Record<string, unknown> = {}, sendAt = sql<Date>`now() - interval '1 second'`) {
  const to = rcpt();
  const hidden = rcpt();
  const d = await t.db
    .insertInto("drafts")
    .values({ tenant_id: DEFAULT_TENANT_ID, user_id: box.userId, mailbox_id: box.mailboxId, to_addrs: JSON.stringify([{ name: "Bob", address: to }]), bcc_addrs: JSON.stringify([{ name: null, address: hidden }]), subject: `Send ${randomBytes(3).toString("hex")}`, html: "<p>Hello</p>", text: "Hello", ...over })
    .returning("id")
    .executeTakeFirstOrThrow();
  const o = await t.db
    .insertInto("outbox")
    .values({ tenant_id: DEFAULT_TENANT_ID, user_id: box.userId, mailbox_id: box.mailboxId, draft_id: d.id, send_at: sendAt as never, recipients: 2 })
    .returning("id")
    .executeTakeFirstOrThrow();
  await enqueueMailJob(t.db, { tenantId: DEFAULT_TENANT_ID, mailboxId: box.mailboxId, kind: "outbox.send", payload: { outboxId: o.id }, dedupeKey: `outbox:${o.id}` });
  return { draftId: d.id, outboxId: o.id, to, hidden };
}

async function drain(d: RunnerDeps = deps()): Promise<number> {
  await t.db.updateTable("mail_jobs").set({ run_after: sql`now()` }).where("state", "=", "queued").where("kind", "<>", "outbox.send").execute();
  let n = 0;
  while (await runNextJob(d)) n++;
  return n;
}

const outbox = (id: string) => t.db.selectFrom("outbox").selectAll().where("id", "=", id).executeTakeFirstOrThrow();

async function mailpit(messageId: string): Promise<{ raw: string; envelope: string[] } | null> {
  for (let i = 0; i < 40; i++) {
    const res = await fetch(`${mailEnv.mailpitUrl}/api/v1/search?query=${encodeURIComponent(`message-id:${messageId}`)}`);
    const body = (await res.json()) as { messages: { ID: string; MessageID: string }[] };
    const hit = body.messages.find((m) => m.MessageID === messageId);
    if (hit) {
      const raw = await (await fetch(`${mailEnv.mailpitUrl}/api/v1/message/${hit.ID}/raw`)).text();
      const detail = (await (await fetch(`${mailEnv.mailpitUrl}/api/v1/message/${hit.ID}`)).json()) as { To: { Address: string }[]; Bcc: { Address: string }[] | null; Cc: { Address: string }[] | null };
      return { raw, envelope: [...detail.To, ...(detail.Cc ?? []), ...(detail.Bcc ?? [])].map((a) => a.Address) };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

describe("outbox.send", () => {
  it("submits once, files the Sent copy, marks the replied message, deletes the draft and its Drafts copy", async () => {
    const box = await mailbox();
    // The replied message: a real IMAP message in INBOX with its rows.
    const client = await connectImap(box.imapUser);
    let uid: number;
    let uidvalidity: string;
    try {
      const appended = await client.append("INBOX", `From: x@${FIXTURE_DOMAIN}\r\nSubject: original\r\nMessage-ID: <orig-${box.mailboxId}@x.test>\r\n\r\nsynthetic\r\n`, []);
      uid = (appended as { uid: number }).uid;
      uidvalidity = String((await client.mailboxOpen("INBOX")).uidValidity);
    } finally {
      await client.logout();
    }
    const f = await t.db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: box.mailboxId, path: "INBOX", name: "INBOX", parent_path: null, delimiter: "/", special_use: "inbox", special_use_source: "name", uidvalidity }).returning("id").executeTakeFirstOrThrow();
    const orig = await t.db.insertInto("messages").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: box.mailboxId, identity_key: `m:orig-${box.mailboxId}@x.test`, received_at: new Date(), size: 1, message_id_hdr: `orig-${box.mailboxId}@x.test`, references: ["root@x.test"] }).returning("id").executeTakeFirstOrThrow();
    await t.db.insertInto("message_locations").values({ tenant_id: DEFAULT_TENANT_ID, folder_id: f.id, message_id: orig.id, uid }).execute();

    const s = await scheduled(box, { reply_to_message_id: orig.id });
    const wire: Buffer[] = [];
    const capture: SmtpSubmit = async (x) => {
      wire.push(x.raw);
      return nodemailerSubmit(x);
    };
    // The draft's own copy in Drafts (as the draft jobs left it).
    await enqueueMailJob(t.db, { tenantId: DEFAULT_TENANT_ID, mailboxId: box.mailboxId, kind: "draft.append", payload: { draftId: s.draftId, version: 1 }, dedupeKey: `draft:${s.draftId}` });
    await drain(deps(capture));

    const row = await outbox(s.outboxId);
    expect([row.state, row.smtp_accepted_at !== null, row.sent_at !== null, row.last_error_code]).toEqual(["sent", true, true, null]);
    expect(row.message_id).toMatch(new RegExp(`^[0-9a-f-]{36}@${FIXTURE_DOMAIN.replace(".", "\\.")}$`));
    expect(row.message_id).not.toContain(s.draftId); // draft ids never reach recipients
    // The sent draft leaves Osnutki on every device: one delete change, ids only (TASK-038).
    const gone = await t.db.selectFrom("changes").select(["entity", "entity_id", "op"]).where("entity", "=", "draft").where("entity_id", "=", s.draftId).execute();
    expect(gone).toEqual([{ entity: "draft", entity_id: s.draftId, op: "delete" }]);

    const got = await mailpit(row.message_id!);
    expect(got).not.toBeNull();
    expect(got!.envelope.sort()).toEqual([s.to, s.hidden].sort()); // Bcc delivered as an envelope recipient
    // What we submitted (Mailpit adds its own Bcc line for envelope recipients to what it stores).
    expect(wire).toHaveLength(1);
    expect(wire[0]!.toString("latin1")).not.toMatch(/^bcc:/im);
    expect(wire[0]!.toString("latin1")).not.toContain(s.hidden);
    expect(got!.raw).not.toMatch(/x-dt-draft-id/i);
    const parsed = await simpleParser(Buffer.from(got!.raw));
    expect([parsed.inReplyTo, parsed.references]).toEqual([`<orig-${box.mailboxId}@x.test>`, ["<root@x.test>", `<orig-${box.mailboxId}@x.test>`]]);

    const check = await connectImap(box.imapUser);
    try {
      const sent = (await check.list()).find((x) => x.specialUse === "\\Sent")!.path;
      await check.mailboxOpen(sent);
      const copies = await check.search({ header: { "Message-ID": `<${row.message_id}>` } }, { uid: true });
      expect(copies).toHaveLength(1);
      const copy = await check.fetchOne(String((copies as number[])[0]), { flags: true, source: true }, { uid: true });
      if (!copy) throw new Error("no Sent copy");
      expect([...copy.flags!]).toContain("\\Seen");
      const sentMail = await simpleParser(copy.source!);
      expect(sentMail.bcc && "text" in sentMail.bcc ? sentMail.bcc.text : null).toBe(s.hidden); // the user's copy keeps Bcc
      expect(copy.source!.toString("latin1")).not.toMatch(/x-dt-draft-id/i);
      await check.mailboxOpen("INBOX");
      const answered = await check.fetchOne(String(uid), { flags: true }, { uid: true });
      expect(answered && [...answered.flags!]).toContain("\\Answered");
      const drafts = (await check.list()).find((x) => x.specialUse === "\\Drafts")!.path;
      await check.mailboxOpen(drafts);
      expect(await check.search({ header: { "X-DT-Draft-Id": s.draftId } }, { uid: true })).toEqual([]); // removed after sending
    } finally {
      await check.logout();
    }
    const draft = await t.db.selectFrom("drafts").select("deleted_at").where("id", "=", s.draftId).executeTakeFirstOrThrow();
    expect(draft.deleted_at).not.toBeNull();
    expect(JSON.stringify(logs)).not.toContain(box.imapUser);
    expect(JSON.stringify(logs)).not.toContain(s.to);
  });

  it("the sender name goes out RFC 2047-encoded; without one the From is the bare address (TASK-037)", async () => {
    const box = await mailbox();
    await t.db.updateTable("mailboxes").set({ display_name: "Tacer Šimić" }).where("id", "=", box.mailboxId).execute();
    const wire: Buffer[] = [];
    const s = await scheduled(box);
    await drain(deps(async (x) => (wire.push(x.raw), nodemailerSubmit(x))));
    const named = await mailpit((await outbox(s.outboxId)).message_id!);
    const header = /^From: (.*)$/im.exec(wire[0]!.toString("latin1"))?.[1];
    expect(header).toMatch(/^=\?UTF-8\?[QB]\?.+\?= <[^>]+>$/i); // encoded word, never raw 8-bit in the header
    const parsed = await simpleParser(Buffer.from(named!.raw));
    expect(parsed.from?.value).toEqual([{ name: "Tacer Šimić", address: box.imapUser }]);

    await t.db.updateTable("mailboxes").set({ display_name: null }).where("id", "=", box.mailboxId).execute();
    const bare = await scheduled(box);
    await drain(deps(async (x) => (wire.push(x.raw), nodemailerSubmit(x))));
    expect(/^From: (.*)$/im.exec(wire[1]!.toString("latin1"))?.[1]).toBe(box.imapUser);
    expect((await simpleParser(Buffer.from((await mailpit((await outbox(bare.outboxId)).message_id!))!.raw))).from?.value).toEqual([{ name: "", address: box.imapUser }]);
  });

  it("an invitation answer (TASK-063) carries its iMIP REPLY as text/calendar; method=REPLY and leaves no Drafts job", async () => {
    const box = await mailbox();
    const ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REPLY\r\nBEGIN:VEVENT\r\nUID:synthetic@example.test\r\nATTENDEE;PARTSTAT=ACCEPTED:mailto:me@example.test\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    const s = await scheduled(box, { html: "", text: "Ana: povabilo sprejeto.", calendar_reply: ics, bcc_addrs: "[]" });
    await drain();
    const row = await outbox(s.outboxId);
    expect(row.state).toBe("sent");
    const got = await mailpit(row.message_id!);
    expect(got!.raw).toMatch(/Content-Type: text\/calendar; charset=utf-8; method=REPLY/i);
    const m = await simpleParser(Buffer.from(got!.raw));
    expect(m.text?.trim()).toBe("Ana: povabilo sprejeto.");
    expect(m.attachments.find((a) => a.contentType === "text/calendar")!.content.toString("utf8")).toBe(ics);
    expect((await t.db.selectFrom("drafts").select("deleted_at").where("id", "=", s.draftId).executeTakeFirstOrThrow()).deleted_at).not.toBeNull();
    // Never in the Drafts folder, so nothing to remove there.
    expect(await t.db.selectFrom("mail_jobs").select("kind").where("mailbox_id", "=", box.mailboxId).where("kind", "=", "draft.remove").execute()).toEqual([]);
  });

  it("cancelled before the worker took it: nothing is sent", async () => {
    const box = await mailbox();
    const calls: unknown[] = [];
    const s = await scheduled(box);
    await t.db.updateTable("outbox").set({ state: "cancelled" }).where("id", "=", s.outboxId).execute();
    await drain(deps(async (x) => (calls.push(x), { rejected: 0 })));
    expect(calls).toEqual([]);
    expect((await outbox(s.outboxId)).state).toBe("cancelled");
  });

  it("a connected app's send (ADR-076) goes only while its grant holds mail.send and the account switch is on", async () => {
    const box = await mailbox();
    const client = await t.db
      .insertInto("oauth_clients")
      .values({ tenant_id: DEFAULT_TENANT_ID, client_id: `c-${randomBytes(6).toString("hex")}`, kind: "dcr", client_name: "Test app", redirect_uris: ["http://127.0.0.1:1/cb"] })
      .returning("id")
      .executeTakeFirstOrThrow();
    const grant = async (scopes: string[]) =>
      (await t.db.insertInto("oauth_grants").values({ tenant_id: DEFAULT_TENANT_ID, user_id: box.userId, client_id: client.id, client_name: "Test app", redirect_host: "127.0.0.1:1", scopes }).returning("id").executeTakeFirstOrThrow()).id;
    const calls: unknown[] = [];
    const submit: SmtpSubmit = async (x) => (calls.push(x), { rejected: 0 });
    const appSend = async (grantId: string) => {
      const s = await scheduled(box);
      await t.db.updateTable("outbox").set({ mcp_grant_id: grantId }).where("id", "=", s.outboxId).execute();
      return s;
    };
    const ok = await grant(["mail.read", "drafts.write", "mail.send"]);
    // Switch off (the default): cancelled at the last moment, nothing submitted, the draft stays.
    const off = await appSend(ok);
    await drain(deps(submit));
    expect(calls).toEqual([]);
    expect(await outbox(off.outboxId)).toMatchObject({ state: "cancelled", last_error_code: "app_not_allowed" });
    expect((await t.db.selectFrom("drafts").select("deleted_at").where("id", "=", off.draftId).executeTakeFirstOrThrow()).deleted_at).toBeNull();
    await t.db.updateTable("users").set({ mcp_send_enabled: true }).where("id", "=", box.userId).execute();
    // Scope gone, or grant revoked: cancelled too.
    const noScope = await appSend(await grant(["mail.read", "drafts.write"]));
    const revoked = await grant(["mail.read", "mail.send"]);
    await t.db.updateTable("oauth_grants").set({ revoked_at: new Date(), revoked_reason: "user" }).where("id", "=", revoked).execute();
    const gone = await appSend(revoked);
    await drain(deps(submit));
    expect(calls).toEqual([]);
    for (const s of [noScope, gone]) expect((await outbox(s.outboxId)).state).toBe("cancelled");
    // Everything in place: it goes.
    const allowed = await appSend(ok);
    await drain(deps(submit));
    expect(calls).toHaveLength(1);
    expect((await outbox(allowed.outboxId)).state).toBe("sent");
  });

  it("not yet due: deferred to send_at without counting an attempt", async () => {
    const box = await mailbox();
    const s = await scheduled(box, {}, sql<Date>`now() + interval '1 hour'`);
    await t.db.updateTable("mail_jobs").set({ run_after: sql`now()` }).where("dedupe_key", "=", `outbox:${s.outboxId}`).execute();
    await drain();
    const job = await t.db.selectFrom("mail_jobs").select(["state", "attempts", "run_after", "last_error_code"]).where("dedupe_key", "=", `outbox:${s.outboxId}`).executeTakeFirstOrThrow();
    expect([job.state, job.attempts, job.last_error_code]).toEqual(["queued", 0, "not_due"]);
    expect(job.run_after.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
    expect((await outbox(s.outboxId)).state).toBe("scheduled");
  });

  it("a retry after an accepted submission never submits again and files one Sent copy", async () => {
    const box = await mailbox();
    const calls: unknown[] = [];
    const counting: SmtpSubmit = async (x) => {
      calls.push(x);
      return nodemailerSubmit(x);
    };
    const s = await scheduled(box);
    // First run: submitted and filed, then pretend the final step was lost.
    await drain(deps(counting));
    expect(calls).toHaveLength(1);
    const first = await outbox(s.outboxId);
    await t.db.updateTable("outbox").set({ state: "sending", sent_at: null }).where("id", "=", s.outboxId).execute();
    await t.db.updateTable("drafts").set({ deleted_at: null }).where("id", "=", s.draftId).execute();
    await enqueueMailJob(t.db, { tenantId: DEFAULT_TENANT_ID, mailboxId: box.mailboxId, kind: "outbox.send", payload: { outboxId: s.outboxId }, dedupeKey: `outbox:${s.outboxId}` });
    await drain(deps(counting));
    expect(calls).toHaveLength(1);
    const again = await outbox(s.outboxId);
    expect([again.state, again.message_id]).toEqual(["sent", first.message_id]);
    const check = await connectImap(box.imapUser);
    try {
      await check.mailboxOpen((await check.list()).find((x) => x.specialUse === "\\Sent")!.path);
      expect(await check.search({ header: { "Message-ID": `<${first.message_id}>` } }, { uid: true })).toHaveLength(1);
    } finally {
      await check.logout();
    }
  });

  it("5xx: failed at once, the draft editable again; 4xx: retried, then failed; refused login pauses the mailbox", async () => {
    const box = await mailbox();
    const rejected = await scheduled(box);
    await drain(deps(async () => Promise.reject(classifySmtpError({ responseCode: 550 }))));
    expect([(await outbox(rejected.outboxId)).state, (await outbox(rejected.outboxId)).last_error_code]).toEqual(["failed", "smtp_rejected"]);
    expect((await t.db.selectFrom("drafts").select("deleted_at").where("id", "=", rejected.draftId).executeTakeFirstOrThrow()).deleted_at).toBeNull();

    const box2 = await mailbox();
    const temp = await scheduled(box2);
    const tempFail: SmtpSubmit = async () => Promise.reject(classifySmtpError({ responseCode: 451 }));
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await t.db.updateTable("mail_jobs").set({ run_after: sql`now()` }).where("dedupe_key", "=", `outbox:${temp.outboxId}`).where("state", "=", "queued").execute();
      await drain(deps(tempFail));
      if (i < MAX_ATTEMPTS - 1) expect((await outbox(temp.outboxId)).state).toBe("sending");
    }
    expect([(await outbox(temp.outboxId)).state, (await outbox(temp.outboxId)).last_error_code]).toEqual(["failed", "send_step"]);

    const box3 = await mailbox();
    const auth = await scheduled(box3);
    await drain(deps(async () => Promise.reject(classifySmtpError({ code: "EAUTH", responseCode: 535 }))));
    expect((await t.db.selectFrom("mailboxes").select("status").where("id", "=", box3.mailboxId).executeTakeFirstOrThrow()).status).toBe("auth_failed");
    // Not held frozen until some later sign-in: the send fails, the draft can be sent again.
    expect([(await outbox(auth.outboxId)).state, (await outbox(auth.outboxId)).last_error_code]).toEqual(["failed", "smtp_auth"]);
  });

  it("an interrupted submission (outcome unknown) is never submitted again", async () => {
    const box = await mailbox();
    const s = await scheduled(box);
    let calls = 0;
    // A socket error in the middle of DATA: not a definite refusal.
    const cut: SmtpSubmit = async () => {
      calls++;
      throw Object.assign(classifySmtpError({ code: "ESOCKET" }), {});
    };
    await drain(deps(cut));
    expect([(await outbox(s.outboxId)).state, (await outbox(s.outboxId)).submit_started_at !== null]).toEqual(["sending", true]);
    await t.db.updateTable("mail_jobs").set({ run_after: sql`now()` }).where("dedupe_key", "=", `outbox:${s.outboxId}`).execute();
    await drain(deps(cut));
    expect(calls).toBe(1);
    expect([(await outbox(s.outboxId)).state, (await outbox(s.outboxId)).last_error_code]).toEqual(["failed", "smtp_unknown"]);
    // A definite refusal (an SMTP reply) clears the marker: the retry may submit again.
    const s2 = await scheduled(box);
    await drain(deps(async () => Promise.reject(classifySmtpError({ responseCode: 451 }))));
    expect((await outbox(s2.outboxId)).submit_started_at).toBeNull();
  });

  it("partial recipient refusal is recorded; a missing attachment is never left out; a lost claim changes nothing", async () => {
    const box = await mailbox();
    const p = await scheduled(box);
    await drain(deps(async () => ({ rejected: 1 })));
    expect([(await outbox(p.outboxId)).state, (await outbox(p.outboxId)).last_error_code]).toEqual(["sent", "partial_rejected"]);

    const calls: unknown[] = [];
    const a = await scheduled(box, { attachment_ids: ["00000000-0000-4000-8000-000000000000"] });
    await drain(deps(async (x) => (calls.push(x), { rejected: 0 })));
    expect(calls).toEqual([]);
    expect([(await outbox(a.outboxId)).state, (await outbox(a.outboxId)).last_error_code]).toEqual(["failed", "draft_missing"]);

    // The lease ran out mid-submission and the row was ended elsewhere: the late run must not delete the draft.
    const l = await scheduled(box);
    await drain(
      deps(async () => {
        await t.db.updateTable("outbox").set({ state: "failed" }).where("id", "=", l.outboxId).execute();
        return { rejected: 0 };
      }),
    );
    expect((await outbox(l.outboxId)).state).toBe("failed");
    expect((await t.db.selectFrom("drafts").select("deleted_at").where("id", "=", l.draftId).executeTakeFirstOrThrow()).deleted_at).toBeNull();
  });

  it("a send whose lease expired with no attempts left fails its outbox row (the draft is not frozen for good)", async () => {
    const box = await mailbox();
    const s = await scheduled(box);
    await t.db.updateTable("outbox").set({ state: "sending" }).where("id", "=", s.outboxId).execute();
    await t.db.updateTable("mail_jobs").set({ state: "running", attempts: MAX_ATTEMPTS, updated_at: sql`now() - interval '11 minutes'` }).where("dedupe_key", "=", `outbox:${s.outboxId}`).execute();
    await claimNextJob(t.db, JOB_KINDS);
    expect([(await outbox(s.outboxId)).state, (await outbox(s.outboxId)).last_error_code]).toEqual(["failed", "lease_expired"]);
    // Accepted by SMTP before the lease ran out: the mail went out, so the row says sent.
    const s2 = await scheduled(box);
    await t.db.updateTable("outbox").set({ state: "sending", smtp_accepted_at: sql`now()` }).where("id", "=", s2.outboxId).execute();
    await t.db.updateTable("mail_jobs").set({ state: "running", attempts: MAX_ATTEMPTS, updated_at: sql`now() - interval '11 minutes'` }).where("dedupe_key", "=", `outbox:${s2.outboxId}`).execute();
    await claimNextJob(t.db, JOB_KINDS);
    expect((await outbox(s2.outboxId)).state).toBe("sent");
    // … and like a normal send: the draft is deleted and its Drafts copy queued for removal.
    expect((await t.db.selectFrom("drafts").select("deleted_at").where("id", "=", s2.draftId).executeTakeFirstOrThrow()).deleted_at).not.toBeNull();
    // (claimNextJob may already have picked it up, so any state)
    expect(await t.db.selectFrom("mail_jobs").select("kind").where("dedupe_key", "=", `draft:${s2.draftId}`).execute()).toEqual([{ kind: "draft.remove" }]);
  });
});

describe("classifySmtpError", () => {
  it("auth, permanent and temporary, without the server text", () => {
    expect(classifySmtpError({ code: "EAUTH", responseCode: 535, response: "535 user ana@x.test" }).name).toBe("SmtpAuthError");
    expect(classifySmtpError({ responseCode: 550, response: "550 no such user bob@x.test" })).toBeInstanceOf(SmtpRejectedError);
    expect(classifySmtpError({ responseCode: 550, response: "550 bob@x.test" }).message).not.toContain("@");
    expect(classifySmtpError({ code: "ECONNECTION" }).name).toBe("SmtpTemporaryError");
    expect(classifySmtpError({ responseCode: 421 }).name).toBe("SmtpTemporaryError");
    // Definite = the server certainly did not take the message; a cut socket or timeout is not.
    expect([classifySmtpError({ responseCode: 550 }).definite, classifySmtpError({ code: "ECONNECTION" }).definite, classifySmtpError({ code: "ESOCKET" }).definite, classifySmtpError({ code: "ETIMEDOUT" }).definite]).toEqual([true, true, false, false]);
  });
});
