import { migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { buildFixtureMailbox, connectImap, FIXTURE_USERS } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { CORPUS } from "./corpus.test-util.js";
import { connectMailbox } from "../imap/connect.js";
import { MAX_BODY_ATTEMPTS, syncBodies } from "./sync.js";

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
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    const logs: Record<string, unknown>[] = [];
    await syncFolders(deps(account), account.mailboxId);
    await syncEnvelopes(deps(account), account.mailboxId);
    expect(await syncBodies(deps(account, logs), account.mailboxId)).toEqual({ fetched: CORPUS.length, failed: 0, retried: 0, skippedFolders: 0 });

    const rows = await bodies(account.mailboxId);
    for (const k of CORPUS) {
      const row = rows.find((r) => r.subject === k.id);
      expect(row, k.id).toBeDefined();
      expect(row!.body_state, k.id).toBe("fetched");
      if (k.text === null) expect(row!.text_body, k.id).toBeNull();
      else for (const s of k.text) expect(row!.text_body, `${k.id}: ${s}`).toContain(s);
      for (const s of k.textNot ?? []) expect(row!.text_body ?? "", `${k.id}: not ${s}`).not.toContain(s);
      for (const s of k.textNot ?? []) expect(row!.snippet ?? "", `${k.id}: snippet not ${s}`).not.toContain(s);
      if (k.textStarts) expect(row!.text_body!.startsWith(k.textStarts), `${k.id}: starts`).toBe(true);
      for (const s of k.html?.has ?? []) expect(row!.html_body, `${k.id}: ${s}`).toContain(s);
      for (const s of k.html?.not ?? []) expect(row!.html_body ?? "", `${k.id}: not ${s}`).not.toContain(s);
      if (k.remoteImages !== undefined) expect(row!.remote_images, k.id).toBe(k.remoteImages);
      expect(row!.truncated, k.id).toBe(k.truncated ?? false);
      expect(
        row!.attachments.map((a) => ({ partId: a.part_id, filename: a.filename, mime: a.mime, inline: a.inline })),
        k.id,
      ).toEqual((k.attachments ?? []).map((a) => ({ partId: a.partId, filename: a.filename, mime: a.mime, inline: a.inline ?? false })));
      expect(row!.attachments.every((a) => a.storage_key === null && Number(a.size) > 0), k.id).toBe(true);
    }
    const big = rows.find((r) => r.subject === "huge-text")!;
    // Cut at the 1 MB part limit, not earlier.
    expect(big.text_body!.length).toBeGreaterThan(950_000);
    expect(big.text_body!.length).toBeLessThan(1_000_001);
    expect(rows.find((r) => r.subject === "latin2-qp")!.snippet).toBe("Pozdrav, čšž ČŠŽ in dolga vrstica brez preloma.");
    // Logs: counts only.
    const logged = JSON.stringify(logs);
    for (const s of ["Pozdrav", "tracker", "poročilo", user]) expect(logged).not.toContain(s);
    // Nothing left to do.
    expect(await syncBodies(deps(account), account.mailboxId)).toEqual({ fetched: 0, failed: 0, retried: 0, skippedFolders: 0 });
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
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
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
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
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
    expect(await syncBodies(deps(account), account.mailboxId)).toEqual({ fetched: 1, failed: 1, retried: 0, skippedFolders: 0 });
    const state = async () =>
      Object.fromEntries((await bodies(account.mailboxId)).map((r) => [r.subject, `${r.body_state}${r.body_error ? `:${r.body_error}` : ""}`]));
    expect(await state()).toEqual({ recent: "fetched", old: "pending", vanishing: "failed:gone" });
    // A second run fetches nothing: no retry loop on the failed one, the old one waits for an explicit request.
    expect(await syncBodies(deps(account), account.mailboxId)).toEqual({ fetched: 0, failed: 0, retried: 0, skippedFolders: 0 });
    // Lazy fetch on open, requested by the API (body_requested_at, TASK-031): the eager run takes it, whatever its age.
    const old = (await bodies(account.mailboxId)).find((r) => r.subject === "old")!;
    await t.db.updateTable("messages").set({ body_requested_at: new Date() }).where("id", "=", old.id).execute();
    expect(await syncBodies(deps(account), account.mailboxId, { limit: 1 })).toMatchObject({ fetched: 1 });
    expect((await state()).old).toBe("fetched");
    // By id, regardless of age (the request path of TASK-012's queue).
    await t.db.updateTable("messages").set({ body_state: "pending" }).where("id", "=", old.id).execute();
    expect(await syncBodies(deps(account), account.mailboxId, { messageIds: [old.id] })).toMatchObject({ fetched: 1 });
  });

  it("failure handling: transient errors retry up to the limit, a connection-killing message is given up, a deleted or reset folder is skipped", async () => {
    const user = freshUser("b010d");
    const raw = (id: string) => `From: a@dt-mail.test\r\nSubject: ${id}\r\nMessage-ID: <${id}@dt-mail.test>\r\n\r\nBody of ${id}\r\n`;
    const c = await connectImap(user);
    try {
      await c.mailboxCreate("Doomed");
      await c.mailboxCreate("Renumbered");
      for (const id of ["ok", "flaky", "killer"]) await c.append("INBOX", raw(id), [], new Date(Date.now() - 86_400_000));
      await c.append("Doomed", raw("in-doomed"), [], new Date(Date.now() - 86_400_000));
      await c.append("Renumbered", raw("in-renumbered"), [], new Date(Date.now() - 86_400_000));
    } finally {
      await c.logout();
    }
    const account = testAccount(user);
    await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
    await syncFolders(deps(account), account.mailboxId);
    await syncEnvelopes(deps(account), account.mailboxId);
    const uidOf = async (subject: string) =>
      Number(
        (
          await t.db
            .selectFrom("message_locations as l")
            .innerJoin("messages as m", "m.id", "l.message_id")
            .select("l.uid")
            .where("m.mailbox_id", "=", account.mailboxId)
            .where("m.subject", "=", subject)
            .executeTakeFirstOrThrow()
        ).uid,
      );
    const flakyUid = await uidOf("flaky");
    const killerUid = await uidOf("killer");
    // The server answers NO for "flaky" and drops the connection on "killer" (another client's view stays normal).
    const hostile = async (a: MailboxAccount) => {
      const client = await connectMailbox(a);
      const real = client.fetchOne.bind(client);
      client.fetchOne = (async (range: string, query: never, opts: never) => {
        if (Number(range) === flakyUid) throw Object.assign(new Error("NO"), { responseStatus: "NO", serverResponseCode: "UNAVAILABLE" });
        if (Number(range) === killerUid) {
          client.close();
          throw Object.assign(new Error("closed"), { code: "NoConnection" });
        }
        return real(range, query, opts);
      }) as typeof client.fetchOne;
      return client;
    };
    // "Doomed" is deleted on the server and "Renumbered" gets a different UIDVALIDITY in our cache.
    const c2 = await connectImap(user);
    try {
      await c2.mailboxDelete("Doomed");
    } finally {
      await c2.logout();
    }
    await t.db.updateTable("folders").set({ uidvalidity: 1 }).where("mailbox_id", "=", account.mailboxId).where("path", "=", "Renumbered").execute();

    const run = () => syncBodies({ ...deps(account), connect: hostile }, account.mailboxId);
    const state = async () =>
      Object.fromEntries(
        (await t.db.selectFrom("messages").select(["subject", "body_state", "body_error", "body_attempts"]).where("mailbox_id", "=", account.mailboxId).execute()).map((r) => [
          r.subject,
          `${r.body_state}/${r.body_error ?? "-"}/${r.body_attempts}`,
        ]),
      );
    // The killer drops the connection: the run ends, but the attempt is counted.
    for (let i = 1; i <= MAX_BODY_ATTEMPTS; i++) await expect(run()).rejects.toMatchObject({ code: "NoConnection" });
    const after = await state();
    expect(after.killer).toBe(`failed/conn:closed/${MAX_BODY_ATTEMPTS}`);
    // Next run: killer excluded, flaky retried until given up, ok fetched, broken folders skipped.
    const r1 = await run();
    expect(r1).toMatchObject({ skippedFolders: 2 });
    for (let i = 0; i < MAX_BODY_ATTEMPTS; i++) await run();
    const final = await state();
    expect(final.ok).toMatch(/^fetched\/-\/0$/);
    expect(final.flaky).toBe(`failed/imap:UNAVAILABLE/${MAX_BODY_ATTEMPTS}`);
    expect(final["in-doomed"]).toBe("pending/-/0");
    expect(final["in-renumbered"]).toBe("pending/-/0");
    // Nothing loops: a further run has nothing to try except the two skipped folders.
    expect(await run()).toEqual({ fetched: 0, failed: 0, retried: 0, skippedFolders: 2 });
  });
});
