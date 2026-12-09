import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, type FolderSpecialUse } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

process.env.DT_VAULT_KEYS_FILE = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;

// TASK-055: the number beside "Osnutki" is the number of conversations the Osnutki list shows, for every scope, however
// the drafts came to be (DT Mail's own draft and its IMAP copy, Outlook copies, a draft in Trash, a paused mailbox).
// Synthetic rows as the sync stores them; no mail content, example.test addresses only.

let t: IntApp;
let me: Principal;
const M = { a1: "", a2: "", b1: "" };
const F: Record<string, string> = {};
const day = 86_400_000;
const base = Date.UTC(2026, 10, 1);
let uid = 1;

const get = async (as: Principal, path: string) => (await (await fetch(`${t.url}/api/v1${path}`, { headers: asPrincipal(as) })).json()) as Record<string, unknown> & { items: unknown[]; threads: number };

async function folder(mailboxId: string, path: string, role: FolderSpecialUse): Promise<string> {
  return (
    await t.t.db
      .insertInto("folders")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path, name: path, special_use: role, special_use_source: "server", uidvalidity: 1 })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
}

/** A conversation: each message in the given folders; `draft` marks the message and its locations `\Draft`. */
async function thread(mailbox: string, key: string, msgs: { at: number; in: string[]; draft?: boolean; draftId?: string }[]) {
  const th = await t.t.db
    .insertInto("threads")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailbox, last_message_at: new Date(base + Math.max(...msgs.map((m) => m.at)) * day), message_count: msgs.length })
    .returning("id")
    .executeTakeFirstOrThrow();
  for (const m of msgs) {
    const row = await t.t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailbox, identity_key: `m:${key}:${randomUUID()}`, received_at: new Date(base + m.at * day), size: 1, seen: true, draft: m.draft ?? false, draft_id: m.draftId ?? null, thread_id: th.id })
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const folderId of m.in) await t.t.db.insertInto("message_locations").values({ folder_id: folderId, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: row.id, seen: true, draft: m.draft ?? false }).execute();
  }
  return th.id;
}

/** The composer's own draft row (DT Mail's draft), linked to its IMAP copy by `messages.draft_id`. */
const draftRow = async () => (await t.t.db.insertInto("drafts").values({ tenant_id: DEFAULT_TENANT_ID, user_id: me.userId, mailbox_id: M.a1 }).returning("id").executeTakeFirstOrThrow()).id;

beforeAll(async () => {
  t = await createIntApp();
  M.a1 = await createTestMailbox(t.t.db, { address: "info@alfa.test" });
  me = { tenantId: DEFAULT_TENANT_ID, userId: (await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", M.a1).executeTakeFirstOrThrow()).user_id };
  M.a2 = await createTestMailbox(t.t.db, { address: "prodaja@alfa.test", userId: me.userId });
  M.b1 = await createTestMailbox(t.t.db, { address: "me@beta.test", userId: me.userId });
  for (const k of ["a1", "a2", "b1"] as const)
    for (const [p, role] of [["INBOX", "inbox"], ["Drafts", "drafts"], ["Trash", "trash"], ["Archive", "archive"]] as const) F[`${k}${p}`] = await folder(M[k], p, role);

  // a1: a long thread with three drafts in Drafts (DT Mail's draft and its IMAP copy are one message with one location;
  // Outlook left two more copies) is ONE conversation, though it has three Drafts locations.
  await thread(M.a1, "long", [{ at: 1, in: [F.a1INBOX!] }, { at: 2, in: [F.a1INBOX!] }, { at: 3, in: [F.a1Drafts!], draft: true, draftId: await draftRow() }, { at: 4, in: [F.a1Drafts!], draft: true }, { at: 5, in: [F.a1Drafts!], draft: true }]);
  // One message with two copies (the app's draft appended to IMAP and a second server copy): two locations, one draft.
  await thread(M.a1, "copies", [{ at: 6, in: [F.a1Drafts!, F.a1Drafts!], draft: true }]);
  // A plain new draft.
  await thread(M.a1, "plain", [{ at: 7, in: [F.a1Drafts!], draft: true }]);
  // `\Draft` copy outside Drafts (Archive): the list shows it, the old count did not.
  await thread(M.a1, "flagged", [{ at: 8, in: [F.a1Archive!], draft: true }]);
  // A draft only in Trash is not a draft (list: no).
  await thread(M.a1, "trashed", [{ at: 9, in: [F.a1Trash!], draft: true }]);
  // a2 (same domain): two conversations, one of them with a draft in Drafts and one more in the Inbox only.
  await thread(M.a2, "a2one", [{ at: 10, in: [F.a2Drafts!], draft: true }]);
  await thread(M.a2, "a2two", [{ at: 11, in: [F.a2INBOX!] }, { at: 12, in: [F.a2Drafts!], draft: true }, { at: 13, in: [F.a2Drafts!], draft: true }]);
  await thread(M.a2, "a2inbox", [{ at: 14, in: [F.a2INBOX!] }]);
  // b1: paused mailbox (sign-in failed): it is still listed, so it is still counted; and a discarded draft whose
  // location is already gone (expunge pending) is in neither.
  await t.t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", M.b1).execute();
  await thread(M.b1, "b1", [{ at: 15, in: [F.b1Drafts!], draft: true }, { at: 16, in: [F.b1Drafts!], draft: true }]);
  await thread(M.b1, "discarded", [{ at: 17, in: [F.b1INBOX!] }, { at: 18, in: [], draft: true }]);
});
afterAll(async () => {
  await t?.close();
});

const scopes: { name: string; qs: () => string; expected: number }[] = [
  { name: "mailbox a1", qs: () => `mailboxId=${M.a1}`, expected: 4 },
  { name: "mailbox a2", qs: () => `mailboxId=${M.a2}`, expected: 2 },
  { name: "mailbox b1 (paused)", qs: () => `mailboxId=${M.b1}`, expected: 1 },
  { name: "domain alfa.test", qs: () => "domain=alfa.test", expected: 6 },
  { name: "All inboxes", qs: () => "", expected: 7 },
];

describe("Osnutki count = listed conversations (TASK-055)", () => {
  for (const s of scopes)
    it(`${s.name}: GET /threads/count equals the list`, async () => {
      const listed = (await get(me, `/threads?view=drafts${s.qs() ? `&${s.qs()}` : ""}`)).items;
      const count = await get(me, `/threads/count?view=drafts${s.qs() ? `&${s.qs()}` : ""}`);
      expect(listed).toHaveLength(s.expected);
      expect(count.threads).toBe(listed.length);
    });

  it("the sidebar's All inboxes number (GET /views) is the number of conversations in the list, not of draft locations", async () => {
    const listed = (await get(me, "/threads?view=drafts")).items;
    const drafts = ((await get(me, "/views")).items as { view: string; totalCount: number }[]).find((v) => v.view === "drafts")!;
    expect(drafts.totalCount).toBe(listed.length);
  });

  it("the Drafts folder row keeps counting its locations (a real folder, not a view)", async () => {
    const folders = ((await get(me, `/folders?mailboxId=${M.a1}`)).items as { specialUse: string; totalCount: number }[]).find((f) => f.specialUse === "drafts")!;
    expect(folders.totalCount).toBe(6);
  });
});
