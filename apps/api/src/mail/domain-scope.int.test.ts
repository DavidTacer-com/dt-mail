import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, type FolderSpecialUse } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

process.env.DT_VAULT_KEYS_FILE = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;

// The domain scope (TASK-035-2, ADR-049): `domain=` on GET /threads, GET /search and POST /views/trash/empty covers only
// the caller's own mailboxes in that domain. Synthetic mail only; bob has a mailbox in alice's domain on purpose.

let t: IntApp;
let alice: Principal;
let bob: Principal;
const M = { a1: "", a2: "", a3: "", b1: "", b2: "" };
const F: Record<string, string> = {};
const T: Record<string, string> = {};
const day = 86_400_000;
const base = Date.UTC(2026, 9, 1);
let uid = 1;

type Body = Record<string, unknown> & { error?: { code: string; details?: { field: string; issue: string }[] } };

async function call(as: Principal, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${t.url}/api/v1${path}`, {
    method: init.method ?? "GET",
    headers: { ...asPrincipal(as), ...(init.body ? { "content-type": "application/json" } : {}) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as Body };
}
const ids = (body: Body) => (body.items as { id: string }[]).map((i) => i.id);

async function principalOf(mailboxId: string): Promise<Principal> {
  const row = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  return { tenantId: DEFAULT_TENANT_ID, userId: row.user_id };
}

async function folder(mailboxId: string, path: string, role: FolderSpecialUse): Promise<string> {
  const row = await t.t.db
    .insertInto("folders")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path, name: path, special_use: role, special_use_source: "server", uidvalidity: 1 })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

/** A one-message thread in `folderId`, `at` days after the base date. */
async function thread(mailboxId: string, folderId: string, at: number, seen = true): Promise<string> {
  const th = await t.t.db
    .insertInto("threads")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, first_message_at: new Date(base + at * day), last_message_at: new Date(base + at * day), message_count: 1, unread_count: seen ? 0 : 1, flagged: false, has_attachments: false, snippet: null })
    .returning("id")
    .executeTakeFirstOrThrow();
  const m = await t.t.db
    .insertInto("messages")
    .values({
      tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, identity_key: `m:${randomUUID()}`, subject: "Plan",
      from_addrs: JSON.stringify([{ name: "Ana", address: "ana@example.test" }]), to_addrs: JSON.stringify([]), reply_to_addrs: JSON.stringify([]),
      received_at: new Date(base + at * day), sent_at: new Date(base + at * day), size: 10, seen, draft: false, flagged: false, snippet: null, body_state: "pending", thread_id: th.id,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await t.t.db.insertInto("message_locations").values({ folder_id: folderId, uid: uid++, tenant_id: DEFAULT_TENANT_ID, message_id: m.id, flagged: false, draft: false, seen }).execute();
  return th.id;
}

beforeAll(async () => {
  t = await createIntApp();
  M.a1 = await createTestMailbox(t.t.db, { address: "info@alfa.test" });
  alice = await principalOf(M.a1);
  // The same domain in another case: one group (domains compare lower case).
  M.a2 = await createTestMailbox(t.t.db, { address: "Prodaja@ALFA.test", userId: alice.userId });
  M.a3 = await createTestMailbox(t.t.db, { address: "alice@beta.test", userId: alice.userId });
  // Bob: a mailbox in alice's domain, and one in a domain alice has none in.
  M.b1 = await createTestMailbox(t.t.db, { address: "bob@alfa.test" });
  bob = await principalOf(M.b1);
  M.b2 = await createTestMailbox(t.t.db, { address: "bob@gamma.test", userId: bob.userId });
  for (const k of ["a1", "a2", "a3", "b1", "b2"] as const) {
    F[`${k}Inbox`] = await folder(M[k], "INBOX", "inbox");
    F[`${k}Trash`] = await folder(M[k], "Trash", "trash");
  }
  T.a1old = await thread(M.a1, F.a1Inbox!, 1);
  T.a2 = await thread(M.a2, F.a2Inbox!, 2, false);
  T.a1new = await thread(M.a1, F.a1Inbox!, 3);
  T.a3 = await thread(M.a3, F.a3Inbox!, 4, false);
  T.b1 = await thread(M.b1, F.b1Inbox!, 5, false); // newest of all: would lead every page if it leaked
  T.b2 = await thread(M.b2, F.b2Inbox!, 6);
  T.a1trash = await thread(M.a1, F.a1Trash!, 7);
  T.a3trash = await thread(M.a3, F.a3Trash!, 8);
  T.b1trash = await thread(M.b1, F.b1Trash!, 9);
});
afterAll(async () => {
  await t?.close();
});

describe("GET /api/v1/threads?domain=", () => {
  it("lists the caller's mailboxes in the domain (any case), newest first; never bob's mailbox there", async () => {
    for (const domain of ["alfa.test", "ALFA.Test"]) {
      const res = await call(alice, `/threads?view=inbox&domain=${encodeURIComponent(domain)}`);
      expect(res.status).toBe(200);
      expect(ids(res.body)).toEqual([T.a1new, T.a2, T.a1old]);
    }
    expect(ids((await call(alice, "/threads?view=inbox&domain=beta.test")).body)).toEqual([T.a3]);
    // Bob in the same domain sees only his own.
    expect(ids((await call(bob, "/threads?view=inbox&domain=alfa.test")).body)).toEqual([T.b1]);
    // Views and the unread filter apply inside the group.
    expect(ids((await call(alice, "/threads?view=inbox&unread=true&domain=alfa.test")).body)).toEqual([T.a2]);
    expect(ids((await call(alice, "/threads?view=trash&domain=alfa.test")).body)).toEqual([T.a1trash]);
  });

  it("a keyset walk with limit 1 returns the group's threads once each, in order", async () => {
    const walked: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const res: { body: Body } = await call(alice, `/threads?view=inbox&domain=alfa.test&limit=1${cursor ? `&cursor=${cursor}` : ""}`);
      walked.push(...ids(res.body));
      cursor = res.body.nextCursor as string | null;
      if (!cursor) break;
    }
    expect(walked).toEqual([T.a1new, T.a2, T.a1old]);
  });

  it("a domain the caller has no mailbox in is 404, also where another user has mailboxes; nothing of theirs leaks", async () => {
    for (const domain of ["gamma.test", "nowhere.test"]) {
      const res = await call(alice, `/threads?view=inbox&domain=${domain}`);
      expect(res.status).toBe(404);
      expect(res.body.error?.code).toBe("not_found");
      expect(JSON.stringify(res.body)).not.toContain(T.b2);
    }
    // A partial or suffix match is not the domain.
    expect((await call(alice, "/threads?view=inbox&domain=lfa.test")).status).toBe(404);
    expect((await call(alice, "/threads?view=inbox&domain=test")).status).toBe(404);
  });

  it("validation: with mailboxId 400; empty, with @, a space or a slash, or too long 400", async () => {
    const both = await call(alice, `/threads?domain=alfa.test&mailboxId=${M.a1}`);
    expect(both.status).toBe(400);
    expect(both.body.error?.details).toEqual([{ field: "domain", issue: "not_allowed" }]);
    for (const bad of ["", "info@alfa.test", "alfa test", "alfa.test/x", `${"a".repeat(250)}.test`]) {
      expect((await call(alice, `/threads?domain=${encodeURIComponent(bad)}`)).status, bad).toBe(400);
    }
  });
});

describe("GET /api/v1/search?domain=", () => {
  it("searches only the caller's mailboxes in the domain; another user's domain is 404", async () => {
    const res = await call(alice, `/search?q=${encodeURIComponent("in:inbox")}&domain=alfa.test`);
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual([T.a1new, T.a2, T.a1old]);
    expect(ids((await call(alice, `/search?q=${encodeURIComponent("is:unread")}&domain=beta.test`)).body)).toEqual([T.a3]);
    expect((await call(alice, `/search?q=plan&domain=gamma.test`)).status).toBe(404);
    expect((await call(alice, `/search?q=plan&domain=alfa.test&mailboxId=${M.a1}`)).status).toBe(400);
  });
});

describe("POST /api/v1/views/trash/empty { domain }", () => {
  it("empties only the caller's Trash in the domain; bob's Trash in the same domain and alice's other domain stay", async () => {
    expect((await call(alice, "/views/trash/empty", { method: "POST", body: { domain: "gamma.test" } })).status).toBe(404);
    expect((await call(alice, "/views/trash/empty", { method: "POST", body: { domain: "alfa.test", mailboxId: M.a1 } })).status).toBe(400);
    const res = await call(alice, "/views/trash/empty", { method: "POST", body: { domain: "alfa.test" } });
    expect(res.status).toBe(200);
    expect(res.body.removed).toBe(1);
    expect(ids((await call(alice, "/threads?view=trash")).body)).toEqual([T.a3trash]);
    expect(ids((await call(bob, "/threads?view=trash")).body)).toEqual([T.b1trash]);
  });
});
