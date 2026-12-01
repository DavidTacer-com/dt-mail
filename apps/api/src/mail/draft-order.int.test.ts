import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, lockThreads, refreshThreads, type FolderSpecialUse } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

process.env.DT_VAULT_KEYS_FILE = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;

// TASK-018f (ADR-063): the list's sort time and snippet come from a thread's newest non-draft message; a saved draft
// never moves a thread in Prejeto, a sent reply does (Gmail). Drafts sorts by the newest draft. Rows as the sync stores
// them, aggregates by the real `refreshThreads`. Synthetic mail only.

let t: IntApp;
let me: Principal;
let mailbox = "";
const F: Record<string, string> = {};
const day = 86_400_000;
const base = Date.UTC(2026, 10, 1);
let uid = 1;

type Item = { id: string; lastMessageAt: string; snippet: string | null; draftCount: number };

async function list(view: string, extra = ""): Promise<{ items: Item[]; nextCursor: string | null }> {
  const res = await fetch(`${t.url}/api/v1/threads?view=${view}&mailboxId=${mailbox}${extra}`, { headers: asPrincipal(me) });
  expect(res.status).toBe(200);
  return (await res.json()) as { items: Item[]; nextCursor: string | null };
}

async function folder(path: string, role: FolderSpecialUse | null): Promise<string> {
  const row = await t.t.db
    .insertInto("folders")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailbox, path, name: path, special_use: role, special_use_source: role ? "server" : null, uidvalidity: 1 })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

/** One message in `folderId` (a draft: \Draft there too), then the thread's aggregates as the sync recomputes them. */
async function message(threadId: string | null, at: number, folderId: string, o: { draft?: boolean; snippet: string }): Promise<{ threadId: string; id: string }> {
  return t.t.db.transaction().execute(async (trx) => {
    const tid =
      threadId ??
      (await trx.insertInto("threads").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailbox, last_message_at: new Date(base + at * day) }).returning("id").executeTakeFirstOrThrow()).id;
    const row = await trx
      .insertInto("messages")
      .values({
        tenant_id: DEFAULT_TENANT_ID,
        mailbox_id: mailbox,
        identity_key: `m:${randomUUID()}`,
        subject: "Termin",
        from_addrs: JSON.stringify([{ name: "Bor", address: "bor@example.test" }]),
        to_addrs: JSON.stringify([]),
        reply_to_addrs: JSON.stringify([]),
        received_at: new Date(base + at * day),
        size: 10,
        seen: true,
        draft: o.draft ?? false,
        snippet: o.snippet,
        thread_id: tid,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx.insertInto("message_locations").values({ folder_id: folderId, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: row.id, seen: true, draft: o.draft ?? false }).execute();
    await lockThreads(trx, mailbox);
    await refreshThreads(trx, { tenantId: DEFAULT_TENANT_ID, mailboxId: mailbox }, [tid]);
    return { threadId: tid, id: row.id };
  });
}

async function remove(threadId: string, messageId: string) {
  await t.t.db.transaction().execute(async (trx) => {
    await trx.deleteFrom("message_locations").where("message_id", "=", messageId).execute();
    await trx.deleteFrom("messages").where("id", "=", messageId).execute();
    await lockThreads(trx, mailbox);
    await refreshThreads(trx, { tenantId: DEFAULT_TENANT_ID, mailboxId: mailbox }, [threadId]);
  });
}

const iso = (at: number) => new Date(base + at * day).toISOString();

beforeAll(async () => {
  t = await createIntApp();
  mailbox = await createTestMailbox(t.t.db, { address: `order-${randomUUID().slice(0, 8)}@example.test` });
  const row = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailbox).executeTakeFirstOrThrow();
  me = { tenantId: DEFAULT_TENANT_ID, userId: row.user_id };
  F.inbox = await folder("INBOX", "inbox");
  F.drafts = await folder("Drafts", "drafts");
  F.sent = await folder("Sent", "sent");
});
afterAll(async () => {
  await t.close();
});

describe("drafts and the thread list (TASK-018f)", () => {
  it("a quote-only reply draft keeps the thread's place and snippet in Prejeto; sending it bumps the thread", async () => {
    const older = await message(null, 1, F.inbox!, { snippet: "Pozdravljeni, predlagam torek." });
    const newer = await message(null, 3, F.inbox!, { snippet: "Račun za november." });
    expect((await list("inbox")).items.map((i) => i.id)).toEqual([newer.threadId, older.threadId]);

    // The docked reply autosaved with only the quote: its \Draft copy comes back from Drafts into the thread.
    const draft = await message(older.threadId, 10, F.drafts!, { draft: true, snippet: "Dne 1. nov. 2026, 15:54 je Bor napisal:" });
    const inbox = await list("inbox");
    expect(inbox.items.map((i) => i.id)).toEqual([newer.threadId, older.threadId]);
    expect(inbox.items[1]).toMatchObject({ lastMessageAt: iso(1), snippet: "Pozdravljeni, predlagam torek.", draftCount: 1 });
    // Drafts lists it by the draft's own time; the conversation still holds the draft.
    expect((await list("drafts")).items).toEqual([expect.objectContaining({ id: older.threadId, lastMessageAt: iso(10), snippet: "Pozdravljeni, predlagam torek." })]);
    const detail = (await (await fetch(`${t.url}/api/v1/threads/${older.threadId}`, { headers: asPrincipal(me) })).json()) as { messages: { id: string; draft: boolean }[] };
    expect(detail.messages.map((m) => [m.id, m.draft])).toEqual([
      [older.id, false],
      [draft.id, true],
    ]);

    // Sent: the draft goes, the Sent copy arrives. The thread is in Prejeto, so it moves up there too (Gmail).
    await remove(older.threadId, draft.id);
    await message(older.threadId, 11, F.sent!, { snippet: "Torek mi ustreza." });
    expect((await list("inbox")).items.map((i) => [i.id, i.lastMessageAt, i.snippet])).toEqual([
      [older.threadId, iso(11), "Torek mi ustreza."],
      [newer.threadId, iso(3), "Račun za november."],
    ]);
    expect((await list("sent")).items.map((i) => [i.id, i.lastMessageAt])).toEqual([[older.threadId, iso(11)]]);
    expect((await list("drafts")).items).toEqual([]);
  });

  it("a thread of drafts only is listed by its draft; Drafts pages by the draft time", async () => {
    const lone = await message(null, 20, F.drafts!, { draft: true, snippet: "Nov osnutek" });
    const replied = await message(null, 2, F.inbox!, { snippet: "Vprašanje" });
    await message(replied.threadId, 21, F.drafts!, { draft: true, snippet: "Dne … je Bor napisal:" });
    const first = await list("drafts", "&limit=1");
    expect(first.items.map((i) => [i.id, i.lastMessageAt, i.snippet])).toEqual([[replied.threadId, iso(21), "Vprašanje"]]);
    const second = await list("drafts", `&limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`);
    expect(second.items.map((i) => [i.id, i.lastMessageAt, i.snippet])).toEqual([[lone.threadId, iso(20), "Nov osnutek"]]);
    expect(second.nextCursor).toBeNull();
    // Prejeto: the replied thread stays at its received time; the lone draft is not in it.
    const inbox = (await list("inbox")).items;
    expect(inbox.find((i) => i.id === replied.threadId)?.lastMessageAt).toBe(iso(2));
    expect(inbox.some((i) => i.id === lone.threadId)).toBe(false);
  });
});
