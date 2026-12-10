import { randomBytes } from "node:crypto";
import { DEFAULT_TENANT_ID, enqueueMailJob, migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { buildMessage } from "@dt-mail/mime";
import { connectImap, FIXTURE_DOMAIN, mailEnv } from "@dt-mail/test-mail";
import { loadKeyRing, storeCredential, Vault } from "@dt-mail/vault";
import { simpleParser, type ParsedMail } from "mailparser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncBodies } from "../bodies/sync.js";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { DbMailboxDirectory } from "../mailbox/db-directory.js";
import { MAX_ATTEMPTS } from "./queue.js";
import { runNextJob, type RunnerDeps } from "./runner.js";
import { nodemailerSubmit, type SmtpSubmit } from "./send.js";

// forward.fetch against Dovecot (TASK-018d): the original's parts are fetched over IMAP into the draft's copies
// (attachment content is never cached, so this is the only path), the Drafts copy and the sent message carry them and
// the forwarded header block; failures mark copies, never drop them silently. Synthetic mail only.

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

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), randomBytes(3000)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(200)]);
const CSV = Buffer.from("ime;znesek\nčrt;12,50\n", "utf8");

interface Setup {
  mailboxId: string;
  userId: string;
  imapUser: string;
  messageId: string;
  uid: number;
}

/** A mailbox with one synthetic original (HTML with an inline image, a PDF and a CSV) synced into the cache. */
async function setup(): Promise<Setup> {
  const mailboxId = await createTestMailbox(t.db);
  const { user_id: userId } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const imapUser = `fwd-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;
  const credentialId = await storeCredential(t.db, vault, { tenantId: DEFAULT_TENANT_ID, userId, purpose: "mailbox_password", secret: mailEnv.password });
  await t.db.updateTable("mailboxes").set({ mail_server_id: server, username: imapUser, address: imapUser, display_name: "Ana Novak", credential_id: credentialId }).where("id", "=", mailboxId).execute();
  const raw = await buildMessage({
    from: { name: "Bor Kos", address: `bor@${FIXTURE_DOMAIN}` },
    to: [{ name: null, address: imapUser }],
    cc: [],
    bcc: [],
    subject: "Načrt",
    html: '<p>Načrt je v prilogi.</p><img src="cid:logo@fixture" alt="logo">',
    text: "Načrt je v prilogi.",
    attachments: [
      { filename: "nacrt.pdf", mime: "application/pdf", content: PDF },
      { filename: "logo.png", mime: "image/png", content: PNG, cid: "logo@fixture" },
      { filename: "znesek.csv", mime: "text/csv", content: CSV },
    ],
    messageId: `orig-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`,
    keepBcc: false,
  });
  const c = await connectImap(imapUser);
  let uid: number;
  try {
    uid = ((await c.append("INBOX", raw, [])) as { uid: number }).uid;
  } finally {
    await c.logout();
  }
  const d = { db: t.db, directory: new DbMailboxDirectory(t.db, vault), log: () => {} };
  await syncFolders(d, mailboxId);
  await syncEnvelopes(d, mailboxId);
  await syncBodies(d, mailboxId);
  await t.db.updateTable("mail_jobs").set({ state: "done" }).where("mailbox_id", "=", mailboxId).where("state", "=", "queued").execute();
  const msg = await t.db.selectFrom("messages").select(["id", "body_state"]).where("mailbox_id", "=", mailboxId).executeTakeFirstOrThrow();
  expect(msg.body_state).toBe("fetched");
  return { mailboxId, userId, imapUser, messageId: msg.id, uid };
}

/** The draft and pending copies as POST /messages/:id/forward leaves them (apps/api/src/drafts/drafts.service.ts). */
async function forwardDraft(s: Setup, over: { to?: string } = {}) {
  const parts = await t.db.selectFrom("attachments").select(["id", "filename", "mime", "size", "content_id", "inline", "part_id"]).where("message_id", "=", s.messageId).orderBy("part_id").execute();
  const copies = await t.db
    .insertInto("uploads")
    .values(parts.map((a) => ({ tenant_id: DEFAULT_TENANT_ID, user_id: s.userId, filename: a.filename ?? "attachment", mime: a.mime, size: Number(a.size), content: null, state: "pending" as const, source_attachment_id: a.id, content_id: a.inline ? a.content_id : null })))
    .returning(["id", "source_attachment_id"])
    .execute();
  const ids = copies.map((c) => c.id);
  const d = await t.db
    .insertInto("drafts")
    .values({
      tenant_id: DEFAULT_TENANT_ID,
      user_id: s.userId,
      mailbox_id: s.mailboxId,
      forward_of_message_id: s.messageId,
      subject: "Fwd: Načrt",
      html: "<p>Glej spodaj.</p>",
      text: "Glej spodaj.",
      to_addrs: JSON.stringify(over.to ? [{ name: null, address: over.to }] : []),
      forwarded_html: '<div class="dt-forward"><div class="dt-forward-header">---------- Posredovano sporočilo ----------<br>Od: Bor Kos &lt;bor@dt-mail.test&gt;</div><br><div class="dt-forwarded"><p>Načrt je v prilogi.</p><img src="cid:logo@fixture" alt="logo" /><img data-dt-src="https://img.example/t.png" /></div></div>',
      forwarded_text: "---------- Posredovano sporočilo ----------\nOd: Bor Kos <bor@dt-mail.test>\n\nNačrt je v prilogi.",
      attachment_ids: ids,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await enqueueMailJob(t.db, { tenantId: DEFAULT_TENANT_ID, mailboxId: s.mailboxId, kind: "forward.fetch", payload: { draftId: d.id }, dedupeKey: `forward:${d.id}` });
  return { draftId: d.id, ids, parts, copies };
}

async function drain(d: RunnerDeps = deps()): Promise<number> {
  await t.db.updateTable("mail_jobs").set({ run_after: sql`now()` }).where("state", "=", "queued").where("kind", "<>", "outbox.send").execute();
  let n = 0;
  while (await runNextJob(d)) n++;
  return n;
}

const uploads = (ids: string[]) => t.db.selectFrom("uploads").select(["id", "state", "error_code", "size", "content", "content_id"]).where("id", "in", ids).execute();

/** The draft's copy in the Drafts folder, parsed. */
async function draftsCopy(user: string): Promise<ParsedMail[]> {
  const c = await connectImap(user);
  const out: ParsedMail[] = [];
  try {
    const lock = await c.getMailboxLock("Drafts", { readOnly: true });
    try {
      for await (const m of c.fetch("1:*", { source: true }, { uid: true })) out.push(await simpleParser(m.source!, { skipImageLinks: true }));
    } finally {
      lock.release();
    }
  } finally {
    await c.logout();
  }
  return out;
}

const files = (m: ParsedMail) => m.attachments.map((a) => ({ filename: a.filename, type: a.contentType, cid: a.contentId ?? null, inline: a.contentDisposition === "inline", bytes: a.content.toString("base64") }));

/** The original's flags on the server, read with a read-only SELECT (EXAMINE: reading cannot change them). */
async function serverFlags(user: string, uid: number): Promise<string[]> {
  const c = await connectImap(user);
  try {
    const lock = await c.getMailboxLock("INBOX", { readOnly: true });
    try {
      const m = await c.fetchOne(String(uid), { flags: true }, { uid: true });
      return [...((m && m.flags) || [])].sort();
    } finally {
      lock.release();
    }
  } finally {
    await c.logout();
  }
}

describe("no background fetch marks mail read (TASK-058)", () => {
  it("envelope sync, body fetch and the forward's part download leave the unread original unread, on the server and locally", async () => {
    const s = await setup(); // folders, envelopes and the body (text parts) fetched from the unread original
    expect(await serverFlags(s.imapUser, s.uid)).not.toContain("\\Seen");
    const f = await forwardDraft(s);
    await drain(); // forward.fetch downloads every part of the original
    expect((await uploads(f.ids)).every((u) => u.state === "ready")).toBe(true);
    expect(await serverFlags(s.imapUser, s.uid)).not.toContain("\\Seen");
    // The next sync reads the server's flags: still unread in the cache.
    const d = { db: t.db, directory: new DbMailboxDirectory(t.db, vault), log: () => {} };
    await syncEnvelopes(d, s.mailboxId);
    const row = await t.db.selectFrom("messages").select("seen").where("id", "=", s.messageId).executeTakeFirstOrThrow();
    expect(row.seen).toBe(false);
  });
});

describe("forward.fetch", () => {
  it("fills every copy with the original's bytes over IMAP, then the Drafts copy carries them, inline image included", async () => {
    const s = await setup();
    const f = await forwardDraft(s);
    await drain();
    const rows = await uploads(f.ids);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const want: Record<string, Buffer> = { "nacrt.pdf": PDF, "logo.png": PNG, "znesek.csv": CSV };
    for (const c of f.copies) {
      const part = f.parts.find((p) => p.id === c.source_attachment_id)!;
      const row = byId.get(c.id)!;
      expect([row.state, row.error_code], part.filename!).toEqual(["ready", null]);
      expect(row.content!.equals(want[part.filename!]!), part.filename!).toBe(true);
      expect(row.size).toBe(want[part.filename!]!.length); // the real size replaces the encoded one
    }
    expect(logs.filter((l) => l.kind === "forward.fetch").map((l) => l.result)).toContain("fetched");

    // forward.fetch queued draft.append, which ran in the same drain.
    const copies = await draftsCopy(s.imapUser);
    expect(copies).toHaveLength(1);
    const m = copies[0]!;
    expect(files(m).sort((a, b) => a.filename!.localeCompare(b.filename!))).toEqual([
      { filename: "logo.png", type: "image/png", cid: "<logo@fixture>", inline: true, bytes: PNG.toString("base64") },
      { filename: "nacrt.pdf", type: "application/pdf", cid: null, inline: false, bytes: PDF.toString("base64") },
      { filename: "znesek.csv", type: "text/csv", cid: null, inline: false, bytes: CSV.toString("base64") },
    ]);
    expect(m.html).toContain("Glej spodaj.");
    expect(m.html).toContain("---------- Posredovano sporočilo ----------");
    expect(m.html).toContain('src="cid:logo@fixture"');
    // The forwarded original's remote image is the sender's as written (not our blocked form).
    expect(m.html).toContain('src="https://img.example/t.png"');
    expect(m.html).not.toContain("data-dt-src");
    expect(m.text).toBe("Glej spodaj.\n\n---------- Posredovano sporočilo ----------\nOd: Bor Kos <bor@dt-mail.test>\n\nNačrt je v prilogi.");
  });

  it("sends the forward: attachments and header block on the wire, no threading headers, no X-Forwarded-Message-Id", async () => {
    const s = await setup();
    const to = `rcpt-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;
    const f = await forwardDraft(s, { to });
    await drain();
    // The user removed the CSV in the composer (the autosave left it out of attachment_ids).
    const csv = f.copies.find((c) => f.parts.find((p) => p.id === c.source_attachment_id)!.filename === "znesek.csv")!.id;
    await t.db.updateTable("drafts").set({ attachment_ids: f.ids.filter((id) => id !== csv) }).where("id", "=", f.draftId).execute();
    const o = await t.db.insertInto("outbox").values({ tenant_id: DEFAULT_TENANT_ID, user_id: s.userId, mailbox_id: s.mailboxId, draft_id: f.draftId, send_at: sql<Date>`now() - interval '1 second'` as never, recipients: 1 }).returning("id").executeTakeFirstOrThrow();
    await enqueueMailJob(t.db, { tenantId: DEFAULT_TENANT_ID, mailboxId: s.mailboxId, kind: "outbox.send", payload: { outboxId: o.id }, dedupeKey: `outbox:${o.id}` });
    const wire: Buffer[] = [];
    await drain(deps(async (x) => {
      wire.push(x.raw);
      return nodemailerSubmit(x);
    }));
    expect((await t.db.selectFrom("outbox").select("state").where("id", "=", o.id).executeTakeFirstOrThrow()).state).toBe("sent");
    expect(wire).toHaveLength(1);
    const m = await simpleParser(wire[0]!, { skipImageLinks: true });
    expect(files(m).map((x) => [x.filename, x.inline, x.bytes === (x.filename === "logo.png" ? PNG : PDF).toString("base64")]).sort()).toEqual([
      ["logo.png", true, true],
      ["nacrt.pdf", false, true],
    ]);
    expect(m.html).toContain("Posredovano sporočilo");
    expect(m.text).toContain("---------- Posredovano sporočilo ----------\nOd: Bor Kos <bor@dt-mail.test>");
    expect([m.inReplyTo, m.references]).toEqual([undefined, undefined]);
    expect(wire[0]!.toString("latin1")).not.toMatch(/^x-forwarded-message-id:/im);
    expect(m.subject).toBe("Fwd: Načrt");
  });

  it("a part gone from the server or a source gone from the cache fails its copy (unavailable); too large fails without a download", async () => {
    const s = await setup();
    const f = await forwardDraft(s);
    const [pdf, png, csv] = ["nacrt.pdf", "logo.png", "znesek.csv"].map((n) => f.copies.find((c) => f.parts.find((p) => p.id === c.source_attachment_id)!.filename === n)!.id) as [string, string, string];
    // The PNG's original row went (purged message part): the copy has no source any more.
    await t.db.deleteFrom("attachments").where("id", "=", f.copies.find((c) => c.id === png)!.source_attachment_id!).execute();
    // The CSV looks far too large on the server.
    await t.db.updateTable("attachments").set({ size: 60 * 1024 * 1024 }).where("id", "=", f.copies.find((c) => c.id === csv)!.source_attachment_id!).execute();
    await drain();
    const rows = new Map((await uploads(f.ids)).map((r) => [r.id, r]));
    expect([rows.get(pdf)!.state, rows.get(png)!.state, rows.get(png)!.error_code, rows.get(csv)!.state, rows.get(csv)!.error_code]).toEqual(["ready", "failed", "unavailable", "failed", "too_large"]);

    // The original expunged on the server: a new forward of it fails every copy instead of waiting forever.
    const g = await forwardDraft(s);
    const c = await connectImap(s.imapUser);
    try {
      const lock = await c.getMailboxLock("INBOX");
      try {
        await c.messageDelete(String(s.uid), { uid: true });
      } finally {
        lock.release();
      }
    } finally {
      await c.logout();
    }
    await drain();
    const after = new Map((await uploads(g.ids)).map((r) => [r.id, r]));
    // PDF: no copy of the original on the server any more; the CSV still fails on its size first.
    expect(g.copies.map((c) => after.get(c.id)!.error_code).sort()).toEqual(["too_large", "unavailable"]);
    expect([...after.values()].every((r) => r.state === "failed")).toBe(true);
  });

  it("a job that keeps failing ends with its copies failed, never pending forever", async () => {
    const s = await setup();
    const f = await forwardDraft(s);
    await t.db.updateTable("mail_jobs").set({ attempts: MAX_ATTEMPTS - 1 }).where("kind", "=", "forward.fetch").where("state", "=", "queued").execute();
    // The server cannot be reached: the runner retries, and on the last attempt the job fails.
    await drain({ ...deps(), connect: () => Promise.reject(new Error("connection refused")) });
    expect((await uploads(f.ids)).map((r) => [r.state, r.error_code])).toEqual(f.ids.map(() => ["failed", "unavailable"]));
    expect(await t.db.selectFrom("mail_jobs").select("state").where("kind", "=", "forward.fetch").where(sql<boolean>`payload @> ${JSON.stringify({ draftId: f.draftId })}::jsonb`).executeTakeFirstOrThrow()).toEqual({ state: "failed" });
  });
});
