import { migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, type TestDatabase } from "@dt-mail/db/test-util";
import { buildFixtureMailbox, connectImap, FIXTURE_USERS } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { CORPUS } from "./corpus.test-util.js";
import { syncBodies } from "./sync.js";

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

function deps(account: MailboxAccount, logs: Record<string, unknown>[] = []) {
  return { db: t.db, directory: new StaticMailboxDirectory([account]), log: (e: Record<string, unknown>) => logs.push(e) };
}

async function bodies(mailboxId: string) {
  const rows = await t.db
    .selectFrom("messages as m")
    .leftJoin("message_bodies as b", "b.message_id", "m.id")
    .select(["m.id", "m.subject", "m.message_id_hdr", "m.snippet", "m.body_state", "m.body_error", "b.text_body", "b.html_body", "b.remote_images", "b.truncated"])
    .where("m.mailbox_id", "=", mailboxId)
    .execute();
  const atts = await t.db
    .selectFrom("attachments as a")
    .innerJoin("messages as m", "m.id", "a.message_id")
    .select(["a.message_id", "a.part_id", "a.filename", "a.mime", "a.inline", "a.size", "a.storage_key"])
    .where("m.mailbox_id", "=", mailboxId)
    .orderBy("a.part_id")
    .execute();
  return rows.map((r) => ({ ...r, attachments: atts.filter((a) => a.message_id === r.id) }));
}

describe("body sync against Dovecot", () => {
  it("regression corpus: every awkward mail parses without loss, HTML is sanitised, attachments are metadata only", async () => {
    const user = freshUser("b010a");
    const c = await connectImap(user);
    try {
      for (const k of CORPUS) await c.append("INBOX", k.raw, [], new Date(Date.now() - 86_400_000));
    } finally {
      await c.logout();
    }
    const account = testAccount(user);
    const logs: Record<string, unknown>[] = [];
    await syncFolders(deps(account), account.mailboxId);
    await syncEnvelopes(deps(account), account.mailboxId);
    expect(await syncBodies(deps(account, logs), account.mailboxId)).toEqual({ fetched: CORPUS.length, failed: 0, skippedFolders: 0 });

    const rows = await bodies(account.mailboxId);
    for (const k of CORPUS) {
      const row = rows.find((r) => r.subject === k.id);
      expect(row, k.id).toBeDefined();
      expect(row!.body_state, k.id).toBe("fetched");
      if (k.text === null) expect(row!.text_body, k.id).toBeNull();
      else for (const s of k.text) expect(row!.text_body, `${k.id}: ${s}`).toContain(s);
      for (const s of k.html?.has ?? []) expect(row!.html_body, `${k.id}: ${s}`).toContain(s);
      for (const s of k.html?.not ?? []) expect(row!.html_body ?? "", `${k.id}: not ${s}`).not.toContain(s);
      if (k.remoteImages !== undefined) expect(row!.remote_images, k.id).toBe(k.remoteImages);
      expect(row!.truncated, k.id).toBe(k.truncated ?? false);
      expect(
        row!.attachments.map((a) => ({ filename: a.filename, mime: a.mime, inline: a.inline })),
        k.id,
      ).toEqual((k.attachments ?? []).map((a) => ({ filename: a.filename, mime: a.mime, inline: a.inline ?? false })));
      expect(row!.attachments.every((a) => a.storage_key === null && Number(a.size) > 0), k.id).toBe(true);
    }
    const big = rows.find((r) => r.subject === "huge-text")!;
    expect(big.text_body!.length).toBeLessThan(1_100_000);
    expect(rows.find((r) => r.subject === "latin2-qp")!.snippet).toBe("Pozdrav, čšž ČŠŽ in dolga vrstica brez preloma.");
    // Logs: counts only.
    const logged = JSON.stringify(logs);
    for (const s of ["Pozdrav", "tracker", "poročilo", user]) expect(logged).not.toContain(s);
    // Nothing left to do.
    expect(await syncBodies(deps(account), account.mailboxId)).toEqual({ fetched: 0, failed: 0, skippedFolders: 0 });
  }, 60_000);

  it("fixture mailbox: bodies, snippets, the CSV attachment and the inline image", async () => {
    const user = freshUser("b010b");
    const c = await connectImap(user);
    try {
      await c.mailboxCreate("Projects/Alpha");
      // Fixture dates are in November 2026; shift them into the last 90 days of "now".
      for (const m of buildFixtureMailbox(FIXTURE_USERS[0])) await c.append(m.folder, m.raw, m.flags, new Date(Date.now() - 3_600_000));
    } finally {
      await c.logout();
    }
    const account = testAccount(user);
    await syncFolders(deps(account), account.mailboxId);
    await syncEnvelopes(deps(account), account.mailboxId);
    expect(await syncBodies(deps(account), account.mailboxId)).toMatchObject({ fetched: 8, failed: 0 });
    const rows = await bodies(account.mailboxId);
    const by = (s: string) => rows.find((r) => r.message_id_hdr?.startsWith(`${s}.`))!;
    expect(by("order-list").attachments.map((a) => [a.filename, a.mime, a.inline])).toEqual([["order.csv", "text/csv", false]]);
    expect(by("order-list").snippet).toBe("The order list is attached.");
    expect(by("weekly-notes").html_body).toContain('src="cid:pixel@dt-mail.test"');
    expect(by("weekly-notes").attachments.map((a) => [a.mime, a.inline])).toEqual([["image/png", true]]);
    expect(by("weekly-notes").snippet).toContain("Plan for the week is ready.");
    expect(rows.every((r) => r.body_state === "fetched")).toBe(true);
  });

  it("90-day rule: older mail stays pending until asked for; a vanished message is marked failed, not retried in a loop", async () => {
    const user = freshUser("b010c");
    const raw = (id: string) => `From: a@dt-mail.test\r\nSubject: ${id}\r\nMessage-ID: <${id}@dt-mail.test>\r\n\r\nBody of ${id}\r\n`;
    const c = await connectImap(user);
    try {
      await c.append("INBOX", raw("recent"), [], new Date(Date.now() - 10 * 86_400_000));
      await c.append("INBOX", raw("old"), [], new Date(Date.now() - 200 * 86_400_000));
      await c.append("INBOX", raw("vanishing"), [], new Date(Date.now() - 86_400_000));
    } finally {
      await c.logout();
    }
    const account = testAccount(user);
    await syncFolders(deps(account), account.mailboxId);
    await syncEnvelopes(deps(account), account.mailboxId);
    // Delete one message on the server after the envelope sync (another client).
    const c2 = await connectImap(user);
    try {
      const lock = await c2.getMailboxLock("INBOX");
      try {
        await c2.messageDelete({ header: { "message-id": "vanishing@dt-mail.test" } });
      } finally {
        lock.release();
      }
    } finally {
      await c2.logout();
    }
    expect(await syncBodies(deps(account), account.mailboxId)).toEqual({ fetched: 1, failed: 1, skippedFolders: 0 });
    const state = async () =>
      Object.fromEntries((await bodies(account.mailboxId)).map((r) => [r.subject, `${r.body_state}${r.body_error ? `:${r.body_error}` : ""}`]));
    expect(await state()).toEqual({ recent: "fetched", old: "pending", vanishing: "failed:gone" });
    // A second run fetches nothing: no retry loop on the failed one, the old one waits for an explicit request.
    expect(await syncBodies(deps(account), account.mailboxId)).toEqual({ fetched: 0, failed: 0, skippedFolders: 0 });
    // Lazy fetch on open: by id, regardless of age.
    const old = (await bodies(account.mailboxId)).find((r) => r.subject === "old")!;
    expect(await syncBodies(deps(account), account.mailboxId, { messageIds: [old.id] })).toMatchObject({ fetched: 1 });
    expect((await state()).old).toBe("fetched");
  });
});
