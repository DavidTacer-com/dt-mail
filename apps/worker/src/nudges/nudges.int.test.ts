import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runNudges, startNudges } from "./nudges.js";

// TASK-064 (ADR-082): the worker's pass judges due own messages with the envelope rules and logs counts only. The
// candidate rules are tested in @dt-mail/db (reply-nudges.int.test.ts), the envelope rules in @dt-mail/core.

let t: TestDatabase;
let uid = 1;
const ADDRESS = "secret-recipient@example.org";
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

async function sentConversation(mailboxId: string, sent: string, to: string[], subject = "Synthetic") {
  const th = await t.db
    .insertInto("threads")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, last_message_at: new Date(Date.now() - 3.5 * 86_400_000), message_count: 1 })
    .returning("id")
    .executeTakeFirstOrThrow();
  const m = await t.db
    .insertInto("messages")
    .values({
      tenant_id: DEFAULT_TENANT_ID,
      mailbox_id: mailboxId,
      identity_key: `m:${randomUUID()}`,
      received_at: new Date(Date.now() - 3.5 * 86_400_000),
      size: 1,
      thread_id: th.id,
      subject,
      to_addrs: JSON.stringify(to.map((address) => ({ name: "", address }))),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await t.db.insertInto("message_locations").values({ folder_id: sent, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: m.id }).execute();
  return m.id;
}

describe("reply nudges in the worker", () => {
  it("makes a due message to a person active, skips self, no-reply and automatic ones; logs counts only", async () => {
    const own = `me-${randomUUID().slice(0, 8)}@example.test`;
    const mb = await createTestMailbox(t.db, { address: own });
    const sent = (
      await t.db
        .insertInto("folders")
        .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mb, path: "Sent", name: "Sent", special_use: "sent", special_use_source: "server", uidvalidity: 1 })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const person = await sentConversation(mb, sent, [ADDRESS]);
    const self = await sentConversation(mb, sent, [own.toUpperCase()]);
    const noReply = await sentConversation(mb, sent, ["no-reply@shop.example"]);
    const auto = await sentConversation(mb, sent, [ADDRESS], "Out of office");
    const lines: Record<string, unknown>[] = [];
    expect(await runNudges(t.db, (l) => lines.push(l), { batch: 2 })).toEqual({ active: 1, skipped: 3, cleared: 0 });
    const rows = await t.db.selectFrom("reply_nudges").select(["message_id", "state", "reason"]).where("mailbox_id", "=", mb).execute();
    expect(new Map(rows.map((r) => [r.message_id, [r.state, r.reason]]))).toEqual(
      new Map([
        [person, ["active", null]],
        [self, ["skipped", "self"]],
        [noReply, ["skipped", "no_reply"]],
        [auto, ["skipped", "automatic"]],
      ]),
    );
    expect(lines).toEqual([expect.objectContaining({ msg: "reply nudges", active: 1, skipped: 3, cleared: 0 })]);
    expect(JSON.stringify(lines)).not.toContain("example");
    // A second run finds nothing new and logs nothing.
    expect(await runNudges(t.db, (l) => lines.push(l))).toEqual({ active: 0, skipped: 0, cleared: 0 });
    expect(lines).toHaveLength(1);
  });

  it("the loop runs at once and stops cleanly", async () => {
    const lines: Record<string, unknown>[] = [];
    const loop = startNudges({ db: t.db, log: (l) => lines.push(l) }, { everyMs: 60_000 });
    await new Promise((r) => setTimeout(r, 200));
    await loop.stop();
    expect(lines.filter((l) => l.msg === "reply nudges failed")).toEqual([]);
  });
});
