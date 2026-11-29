import { migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { SNIPPET_VERSION } from "@dt-mail/mail-html";
import { connectImap } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { rebuildSnippets } from "./snippets.js";
import { syncBodies } from "./sync.js";

// TASK-011b: snippets at fetch time and the rebuild of stored rows. Synthetic mail only (DEVELOPMENT-RULES §17).

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const CRLF = "\r\n";
const msg = (id: string, from: string, contentType: string, body: string[]) =>
  [`From: ${from}`, "To: reader@dt-mail.test", `Subject: ${id}`, `Message-ID: <${id}@snip.dt-mail.test>`, "MIME-Version: 1.0", `Content-Type: ${contentType}`, "", ...body].join(CRLF) + CRLF;

const PREHEADER = "Five new tools this week and one long read.";
const MAIL = [
  // text/plain that carries HTML, next to an HTML part with a hidden preheader (max-height:0, which sanitising drops).
  msg("preheader", '"Sample Studio" <news@studio.dt-mail.test>', 'multipart/alternative; boundary="b1"', [
    "--b1",
    "Content-Type: text/plain; charset=utf-8",
    "",
    '<section> <h2 class="heading-large" style="margin: 0; font-family: Arial">Weekly digest</h2></section>',
    "--b1",
    "Content-Type: text/html; charset=utf-8",
    "",
    `<html><body><div style="max-height:0;overflow:hidden">${PREHEADER}&zwnj;&nbsp;&zwnj;&nbsp;</div><h2 class="heading-large">Weekly digest</h2><p>Hello reader.</p></body></html>`,
    "--b1--",
  ]),
  // Plain text full of tracking URLs and separators, starting with the sender's name.
  msg("noisy", '"Sample Studio" <news@studio.dt-mail.test>', "text/plain; charset=utf-8", [
    "Sample Studio ( https://link.dt-mail.test/click?upn=AbC123-xyz&u=9 )",
    "-----",
    "Next steps based on the new position.",
    "https://link.dt-mail.test/click?upn=Zz9",
    "==========",
  ]),
  msg("plain", "Ana <ana@dt-mail.test>", "text/plain; charset=utf-8", ["Hi, the meeting moved to Friday."]),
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
  return account;
}

const rows = (mailboxId: string) =>
  t.db
    .selectFrom("messages as m")
    .leftJoin("threads as th", "th.id", "m.thread_id")
    .select(["m.id", "m.subject", "m.snippet", "m.snippet_version", "m.thread_id", "m.updated_at", "th.snippet as thread_snippet"])
    .where("m.mailbox_id", "=", mailboxId)
    .orderBy("m.subject")
    .execute();

describe("snippets (TASK-011b)", () => {
  it("fetch: preheader first, no markup, no URLs or separators, no repeated sender; current version stored", async () => {
    const account = await setup("s011a");
    const by = Object.fromEntries((await rows(account.mailboxId)).map((r) => [r.subject ?? "", r] as const));
    expect(by.preheader!.snippet).toBe(PREHEADER);
    expect(by.noisy!.snippet).toBe("Next steps based on the new position.");
    expect(by.plain!.snippet).toBe("Hi, the meeting moved to Friday.");
    for (const r of Object.values(by)) {
      expect(r.snippet_version).toBe(SNIPPET_VERSION);
      expect(r.thread_snippet).toBe(r.snippet);
    }
    // Nothing to rebuild.
    expect(await rebuildSnippets(deps(account), account.mailboxId)).toEqual({ scanned: 0, changed: 0 });
  });

  it("rebuild: old rows get new snippets in resumable batches, threads follow, change records only for changed rows, logs carry no text", async () => {
    const account = await setup("s011b");
    const before = await rows(account.mailboxId);
    const id = (s: string) => before.find((r) => r.subject === s)!.id;
    // Rows as stored before TASK-011b: markup / URL snippets, version 0. "plain" is old but its snippet is already right.
    await t.db.updateTable("messages").set({ snippet: '<section> <h2 class="heading-large" style="margin: 0; font-f…', snippet_version: 0 }).where("id", "=", id("preheader")).execute();
    await t.db.updateTable("messages").set({ snippet: "Sample Studio ( https://link.dt-mail.test/click?upn=AbC123-xyz&u=9 ) -----", snippet_version: 0 }).where("id", "=", id("noisy")).execute();
    await t.db.updateTable("messages").set({ snippet_version: 0 }).where("id", "=", id("plain")).execute();
    // A fetched row whose body row is missing keeps its snippet.
    await t.db.deleteFrom("message_bodies").where("message_id", "=", id("plain")).execute();
    const plainUpdated = before.find((r) => r.subject === "plain")!.updated_at;
    const seqBefore = (await t.db.selectFrom("changes").select((eb) => eb.fn.max("seq").as("s")).executeTakeFirst())?.s ?? 0;

    const logs: Record<string, unknown>[] = [];
    // Batches of one: resumable, each call continues where the last stopped.
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await rebuildSnippets(deps(account, logs), account.mailboxId, { limit: 1 }));
    expect(results.map((r) => r.scanned)).toEqual([1, 1, 1, 0, 0]);
    expect(results.reduce((n, r) => n + r.changed, 0)).toBe(2);

    const after = Object.fromEntries((await rows(account.mailboxId)).map((r) => [r.subject ?? "", r] as const));
    // Stored HTML is sanitised; since TASK-016d (ADR-039) a preheader hidden by any technique keeps exactly
    // `display:none` there, so the rebuild finds it as the fetch did (before, `max-height:0` was lost and the first
    // visible text followed the preheader).
    expect(after.preheader!.snippet).toBe(PREHEADER);
    expect(after.noisy!.snippet).toBe("Next steps based on the new position.");
    expect(after.plain!.snippet).toBe("Hi, the meeting moved to Friday.");
    expect(after.plain!.updated_at).toEqual(plainUpdated);
    for (const r of Object.values(after)) {
      expect(r.snippet_version).toBe(SNIPPET_VERSION);
      expect(r.thread_snippet).toBe(r.snippet);
    }
    const changes = await t.db.selectFrom("changes").select(["entity", "entity_id", "op"]).where("seq", ">", String(seqBefore)).execute();
    const changedIds = new Set(changes.map((c) => c.entity_id));
    expect(changedIds.has(id("preheader")) && changedIds.has(id("noisy"))).toBe(true);
    expect(changedIds.has(after.preheader!.thread_id!) && changedIds.has(after.noisy!.thread_id!)).toBe(true);
    expect(changedIds.has(id("plain")) || changedIds.has(after.plain!.thread_id!)).toBe(false);

    const logged = JSON.stringify(logs);
    for (const s of ["Five new", "Next steps", "Sample Studio", "meeting", "heading"]) expect(logged).not.toContain(s);
    expect(logs.filter((l) => l.msg === "snippets rebuilt")).toHaveLength(3);
  });

  it("rebuild touches only its own mailbox", async () => {
    const a = await setup("s011c");
    const b = await setup("s011d");
    await t.db.updateTable("messages").set({ snippet: "old", snippet_version: 0 }).where("mailbox_id", "in", [a.mailboxId, b.mailboxId]).execute();
    expect(await rebuildSnippets(deps(a), a.mailboxId)).toEqual({ scanned: MAIL.length, changed: MAIL.length });
    expect((await rows(b.mailboxId)).every((r) => r.snippet === "old" && r.snippet_version === 0)).toBe(true);
  });
});
