import { migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { BODY_VERSION, SNIPPET_VERSION } from "@dt-mail/mail-html";
import { connectImap } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { MAX_RESANITIZE_ATTEMPTS, resanitizeBodies } from "./resanitize.js";
import { replaceSanitizedBody } from "./store.js";
import { syncBodies } from "./sync.js";

// TASK-016e (ADR-040): bodies stored with older sanitiser rules are fetched again and re-sanitised. Synthetic mail only
// (DEVELOPMENT-RULES §17).

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const CRLF = "\r\n";
const head = (id: string, contentType: string) =>
  [`From: "Sample Network" <notify@network.dt-mail.test>`, "To: reader@dt-mail.test", `Subject: ${id}`, `Message-ID: <${id}@resan.dt-mail.test>`, "MIME-Version: 1.0", `Content-Type: ${contentType}`, ""];
const msg = (id: string, contentType: string, body: string[]) => [...head(id, contentType), ...body].join(CRLF) + CRLF;

const PREHEADER = "Three people viewed your profile this week.";
const STACK = "-apple-system, system-ui, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', 'Fira Sans', Ubuntu, Oxygen, 'Oxygen Sans', Cantarell, 'Droid Sans', 'Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol', 'Lucida Grande', Helvetica, Arial, sans-serif";
const NOTIFICATION_HTML = `<html><body style="font-family: ${STACK}"><div style="overflow:hidden;visibility:hidden;mso-hide:all;width:0;max-height:0;opacity:0">${PREHEADER}</div><table style="border: 1px solid #e0dfdc; border-top-left-radius: 8px"><tr><td>Your profile had visitors.</td></tr></table></body></html>`;
/** What the rules before TASK-016d stored for it: no font, no corner radius, the preheader left as a zero-width box. */
const OLD_HTML = '<div style="width:0">Three people viewed your profile this week.</div><table style="border:1px solid #e0dfdc"><tr><td>Your profile had visitors.</td></tr></table>';

const MAIL = [
  msg("notification", "text/html; charset=utf-8", [NOTIFICATION_HTML]),
  // HTML next to an attachment: the attachment rows must stay as they are (ids are in clients' signed links).
  msg("attached", 'multipart/mixed; boundary="m1"', [
    "--m1",
    "Content-Type: text/html; charset=utf-8",
    "",
    `<html><body style="font-family: ${STACK}"><p>Your invoice is attached.</p></body></html>`,
    "--m1",
    'Content-Type: application/pdf; name="invoice.pdf"',
    'Content-Disposition: attachment; filename="invoice.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    "JVBERi0xLjQKJcfsj6IKMSAwIG9iago8PD4+CmVuZG9iagp0cmFpbGVyCjw8Pj4KJSVFT0YK",
    "--m1--",
  ]),
  msg("gone", "text/html; charset=utf-8", ["<html><body><p>This one is deleted on the server.</p></body></html>"]),
  msg("plain", "text/plain; charset=utf-8", ["Hi, the meeting moved to Friday."]),
];

function deps(account: MailboxAccount, logs: Record<string, unknown>[] = []) {
  return { db: t.db, directory: new StaticMailboxDirectory([account]), log: (e: Record<string, unknown>) => logs.push(e) };
}

async function setup(prefix: string) {
  const user = freshUser(prefix);
  const c = await connectImap(user);
  try {
    for (const raw of MAIL) await c.append("INBOX", raw, [], new Date(Date.now() - 3_600_000));
  } finally {
    await c.logout();
  }
  const account = testAccount(user);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
  await syncFolders(deps(account), account.mailboxId);
  await syncEnvelopes(deps(account), account.mailboxId);
  expect(await syncBodies(deps(account), account.mailboxId)).toMatchObject({ fetched: MAIL.length, failed: 0 });
  return { account, user };
}

const rows = (mailboxId: string) =>
  t.db
    .selectFrom("messages as m")
    .leftJoin("message_bodies as b", "b.message_id", "m.id")
    .leftJoin("threads as th", "th.id", "m.thread_id")
    .select(["m.id", "m.subject", "m.snippet", "m.snippet_version", "m.body_version", "m.body_attempts", "m.thread_id", "m.updated_at", "b.html_body", "b.text_body", "th.snippet as thread_snippet"])
    .where("m.mailbox_id", "=", mailboxId)
    .orderBy("m.subject")
    .execute()
    .then((list) => Object.fromEntries(list.map((r) => [r.subject ?? "", r] as const)));

/** Rows as the rules before TASK-016d left them. */
async function makeOld(mailboxId: string) {
  const by = await rows(mailboxId);
  await t.db.updateTable("messages").set({ body_version: 0 }).where("mailbox_id", "=", mailboxId).execute();
  await t.db.updateTable("message_bodies").set({ html_body: OLD_HTML }).where("message_id", "=", by.notification!.id).execute();
  await t.db.updateTable("messages").set({ snippet: "Three people viewed your profile this week. Your profile had visitors." }).where("id", "=", by.notification!.id).execute();
  return by;
}

describe("re-sanitising stored bodies (TASK-016e)", () => {
  it("fetch stores the current body version; nothing to do afterwards", async () => {
    const { account } = await setup("r016a");
    for (const r of Object.values(await rows(account.mailboxId))) expect(r.body_version).toBe(BODY_VERSION);
    let connects = 0;
    const d = { ...deps(account), connect: async () => (connects++, Promise.reject(new Error("must not connect"))) };
    expect(await resanitizeBodies(d, account.mailboxId)).toEqual({ settled: 0, refetched: 0, changed: 0, kept: 0, retried: 0, remaining: 0 });
    expect(connects).toBe(0);
  });

  it("old rows: HTML fetched again with current rules, text-only and gone rows keep theirs, attachments untouched, change records, no mail text in logs", async () => {
    const { account, user } = await setup("r016b");
    const before = await makeOld(account.mailboxId);
    const attachments = await t.db.selectFrom("attachments").select(["id", "part_id"]).where("message_id", "=", before.attached!.id).execute();
    expect(attachments).toHaveLength(1);
    // Delete "gone" on the server (the cache still has its location: the re-fetch finds no message under its UID).
    const loc = await t.db.selectFrom("message_locations").select("uid").where("message_id", "=", before.gone!.id).executeTakeFirstOrThrow();
    const c = await connectImap(user);
    try {
      await c.mailboxOpen("INBOX");
      await c.messageDelete(String(loc.uid), { uid: true });
    } finally {
      await c.logout();
    }
    const goneHtml = before.gone!.html_body;
    const seqBefore = (await t.db.selectFrom("changes").select((eb) => eb.fn.max("seq").as("s")).executeTakeFirst())?.s ?? 0;

    const logs: Record<string, unknown>[] = [];
    // Batches of one HTML body: resumable, newest first; the text-only row is settled in the first batch without IMAP.
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await resanitizeBodies(deps(account, logs), account.mailboxId, { limit: 1 }));
    expect(results[0]).toMatchObject({ settled: 1, remaining: 2 });
    expect(results.reduce((n, r) => n + r.refetched, 0)).toBe(2);
    expect(results.reduce((n, r) => n + r.kept, 0)).toBe(1);
    expect(results.at(-1)).toEqual({ settled: 0, refetched: 0, changed: 0, kept: 0, retried: 0, remaining: 0 });

    const after = await rows(account.mailboxId);
    for (const r of Object.values(after)) expect(r.body_version).toBe(BODY_VERSION);
    const n = after.notification!;
    expect(n.html_body).toContain("font-family:-apple-system, system-ui,");
    expect(n.html_body).toContain("border-top-left-radius:8px");
    expect(n.html_body).toContain(`<div style="display:none">${PREHEADER}</div>`);
    expect(n.snippet).toBe(PREHEADER);
    expect(n.snippet_version).toBe(SNIPPET_VERSION);
    expect(n.thread_snippet).toBe(PREHEADER);
    expect(after.gone!.html_body).toBe(goneHtml); // kept as stored
    expect(after.plain!.text_body).toBe(before.plain!.text_body);
    expect(after.plain!.updated_at).toEqual(before.plain!.updated_at);
    expect(await t.db.selectFrom("attachments").select(["id", "part_id"]).where("message_id", "=", before.attached!.id).execute()).toEqual(attachments);

    const changes = await t.db.selectFrom("changes").select(["entity", "entity_id"]).where("seq", ">", String(seqBefore)).execute();
    const ids = new Set(changes.map((x) => x.entity_id));
    expect(ids.has(n.id) && ids.has(n.thread_id!)).toBe(true);
    expect(ids.has(before.plain!.id) || ids.has(before.gone!.id)).toBe(false);

    const logged = JSON.stringify(logs);
    for (const s of ["Three people", "profile", "invoice", "meeting", "deleted on the server", "apple-system"]) expect(logged).not.toContain(s);
    expect(logs.filter((l) => l.msg === "body kept").map((l) => l.kind)).toEqual(["gone"]);
  });

  it("settles without IMAP: no server copy left, attempts used up; a row already current is never replaced", async () => {
    const { account } = await setup("r016c");
    const by = await makeOld(account.mailboxId);
    await t.db.deleteFrom("message_locations").where("message_id", "=", by.notification!.id).execute();
    await t.db.updateTable("messages").set({ body_attempts: MAX_RESANITIZE_ATTEMPTS }).where("id", "in", [by.attached!.id, by.gone!.id]).execute();
    let connects = 0;
    const d = { ...deps(account), connect: async () => (connects++, Promise.reject(new Error("must not connect"))) };
    expect(await resanitizeBodies(d, account.mailboxId)).toEqual({ settled: 4, refetched: 0, changed: 0, kept: 0, retried: 0, remaining: 0 });
    expect(connects).toBe(0);
    const after = await rows(account.mailboxId);
    expect(after.notification!.html_body).toBe(OLD_HTML); // nothing better to fetch it from
    expect(Object.values(after).every((r) => r.body_version === BODY_VERSION && r.body_attempts === 0)).toBe(true);
    // A newer store won meanwhile: the replacement is refused and changes nothing.
    const fake = { text: null, html: "<p>x</p>", remoteImages: 0, truncated: false, snippet: "x", attachments: [] };
    expect(await replaceSanitizedBody(t.db, account, by.notification!.id, fake)).toBe(false);
    expect((await rows(account.mailboxId)).notification!.html_body).toBe(OLD_HTML);
  });

  it("touches only its own mailbox", async () => {
    const a = await setup("r016d");
    const b = await setup("r016e");
    await makeOld(a.account.mailboxId);
    await makeOld(b.account.mailboxId);
    const r = await resanitizeBodies(deps(a.account), a.account.mailboxId);
    expect(r).toMatchObject({ settled: 1, refetched: 3, changed: 1, remaining: 0 });
    expect(Object.values(await rows(b.account.mailboxId)).every((x) => x.body_version === 0)).toBe(true);
    expect((await rows(b.account.mailboxId)).notification!.html_body).toBe(OLD_HTML);
  });
});
