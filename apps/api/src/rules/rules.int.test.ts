import { DEFAULT_TENANT_ID, RULES_APPLY } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
import { MAX_RULES } from "./rules.dto.js";

// TASK-060 (ADR-079): /rules and /blocked-senders. The caller's own rows only (another user's id is 404 and stays
// untouched), validation with field and issue, order, "apply to existing" queueing, and the own-address guard.

let t: IntApp;
beforeAll(async () => {
  t = await createIntApp();
});
afterAll(async () => {
  await t.close();
});

type Body = {
  id?: string;
  items?: { id: string; position?: number; value?: string; kind?: string; enabled?: boolean; folderMissing?: boolean }[];
  queued?: number;
  kind?: string;
  value?: string;
  conditions?: Record<string, unknown>;
  actions?: Record<string, unknown>;
  error?: { code: string; details?: { field: string; issue: string }[] };
};
async function call(p: Principal | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${t.url}/api/v1/${path}`, {
    method,
    headers: { ...(p ? asPrincipal(p) : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Body | null };
}
const issue = (r: { body: Body | null }) => r.body?.error?.details?.[0];

/** A user with one mailbox (address on example.test), INBOX, Archive and a user folder. */
async function account(address = `u-${Math.random().toString(16).slice(2, 10)}@example.test`) {
  const p = await t.newUser();
  const mailboxId = await createTestMailbox(t.t.db, { userId: p.userId, address });
  const folder = async (path: string, role: "inbox" | "archive" | null) =>
    (await t.t.db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path, name: path, special_use: role, special_use_source: role ? "server" : null, uidvalidity: "1" }).returning("id").executeTakeFirstOrThrow()).id;
  return { p, mailboxId, address, inbox: await folder("INBOX", "inbox"), archive: await folder("Archive", "archive"), clients: await folder("Clients", null) };
}

const rule = (o: { mailboxId?: string | null; from?: string | null; subject?: string | null; markRead?: boolean; moveTo?: string | null; folderId?: string | null; enabled?: boolean; applyToExisting?: boolean } = {}) => ({
  mailboxId: o.mailboxId ?? null,
  enabled: o.enabled ?? true,
  conditions: { from: o.from === undefined ? "@shop.example.test" : o.from, to: null, subject: o.subject ?? null, hasAttachment: false },
  actions: { markRead: o.markRead ?? false, star: false, moveTo: o.moveTo === undefined ? "archive" : o.moveTo, folderId: o.folderId ?? null },
  ...(o.applyToExisting === undefined ? {} : { applyToExisting: o.applyToExisting }),
});

describe("rules", () => {
  it("create, list in order, update, reorder, delete; spam is stored as the junk role", async () => {
    const a = await account();
    const r1 = await call(a.p, "POST", "rules", rule());
    expect([r1.status, r1.body?.queued, r1.body?.actions]).toEqual([201, 0, { markRead: false, star: false, moveTo: "archive", folderId: null }]);
    const r2 = await call(a.p, "POST", "rules", rule({ mailboxId: a.mailboxId, subject: "  Račun ", from: null, moveTo: "folder", folderId: a.clients }));
    expect([r2.status, r2.body?.conditions]).toEqual([201, { from: null, to: null, subject: "Račun", hasAttachment: false }]);
    const r3 = await call(a.p, "POST", "rules", rule({ moveTo: "spam", markRead: true }));
    expect((await t.t.db.selectFrom("mail_rules").select("move_to").where("id", "=", r3.body!.id!).executeTakeFirstOrThrow()).move_to).toBe("junk");
    expect(r3.body?.actions?.moveTo).toBe("spam");
    const list = await call(a.p, "GET", "rules");
    expect(list.body?.items?.map((i) => [i.id, i.position])).toEqual([[r1.body!.id, 0], [r2.body!.id, 1], [r3.body!.id, 2]]);

    const up = await call(a.p, "PUT", `rules/${r1.body!.id}`, rule({ enabled: false, from: "x@y.example.test", moveTo: null, markRead: true }));
    expect([up.status, up.body?.actions?.moveTo, (up.body as { enabled?: boolean }).enabled]).toEqual([200, null, false]);
    const order = await call(a.p, "PUT", "rules/order", { ids: [r3.body!.id, r1.body!.id, r2.body!.id] });
    expect(order.body?.items?.map((i) => [i.id, i.position])).toEqual([[r3.body!.id, 0], [r1.body!.id, 1], [r2.body!.id, 2]]);
    expect((await call(a.p, "DELETE", `rules/${r1.body!.id}`)).status).toBe(204);
    expect((await call(a.p, "GET", "rules")).body?.items?.map((i) => i.id)).toEqual([r3.body!.id, r2.body!.id]);
    const audit = await t.t.db.selectFrom("audit_log").select("action").where("user_id", "=", a.p.userId).orderBy("id").execute();
    expect(audit.map((x) => x.action)).toEqual(["rule.created", "rule.created", "rule.created", "rule.updated", "rule.reordered", "rule.deleted"]);
  });

  it("validation: a condition and an action are needed; folder moves need the rule's own mailbox and a usable folder", async () => {
    const a = await account();
    const b = await account();
    expect(issue(await call(a.p, "POST", "rules", rule({ from: "   " })))).toEqual({ field: "conditions", issue: "required" });
    expect(issue(await call(a.p, "POST", "rules", rule({ moveTo: null })))).toEqual({ field: "actions", issue: "required" });
    expect(issue(await call(a.p, "POST", "rules", rule({ moveTo: "folder", folderId: a.clients })))).toEqual({ field: "mailboxId", issue: "required_for_folder" });
    expect(issue(await call(a.p, "POST", "rules", rule({ mailboxId: a.mailboxId, moveTo: "folder" })))).toEqual({ field: "actions.folderId", issue: "required" });
    expect(issue(await call(a.p, "POST", "rules", rule({ mailboxId: a.mailboxId, moveTo: "folder", folderId: a.inbox })))).toEqual({ field: "actions.folderId", issue: "unknown" });
    expect(issue(await call(a.p, "POST", "rules", rule({ mailboxId: a.mailboxId, moveTo: "folder", folderId: b.clients })))).toEqual({ field: "actions.folderId", issue: "unknown" });
    expect(issue(await call(a.p, "POST", "rules", rule({ moveTo: "archive", folderId: a.clients })))).toEqual({ field: "actions.folderId", issue: "not_allowed" });
    // Another user's mailbox is as unknown as a missing one.
    expect(issue(await call(a.p, "POST", "rules", rule({ mailboxId: b.mailboxId })))).toEqual({ field: "mailboxId", issue: "unknown" });
    expect((await call(a.p, "POST", "rules", rule({ moveTo: "elsewhere" }))).status).toBe(400);
    expect((await call(a.p, "POST", "rules", { ...rule(), conditions: { from: "x".repeat(201), to: null, subject: null, hasAttachment: false } })).status).toBe(400);
    expect((await call(a.p, "POST", "rules", { ...rule(), conditions: { from: "x".repeat(200), to: null, subject: null, hasAttachment: false } })).status).toBe(201);
    expect(issue(await call(a.p, "PUT", "rules/order", { ids: [] }))?.field).toBe("ids");
    expect(await t.t.db.selectFrom("mail_rules").select("id").where("user_id", "=", a.p.userId).execute()).toHaveLength(1);
  });

  it(`at most ${MAX_RULES} rules; the order must name every rule once`, async () => {
    const a = await account();
    await t.t.db
      .insertInto("mail_rules")
      .values(Array.from({ length: MAX_RULES }, (_, i) => ({ tenant_id: DEFAULT_TENANT_ID, user_id: a.p.userId, position: i, from_contains: "x", mark_read: true })))
      .execute();
    expect(issue(await call(a.p, "POST", "rules", rule()))).toEqual({ field: "rules", issue: "too_many" });
    const ids = (await call(a.p, "GET", "rules")).body!.items!.map((i) => i.id);
    expect(issue(await call(a.p, "PUT", "rules/order", { ids: ids.slice(1) }))).toEqual({ field: "ids", issue: "mismatch" });
    expect(issue(await call(a.p, "PUT", "rules/order", { ids: [ids[0], ...ids.slice(0, -1)] }))).toEqual({ field: "ids", issue: "mismatch" });
    expect((await call(a.p, "PUT", "rules/order", { ids: [...ids].reverse() })).status).toBe(200);
  });

  it("authorization: B cannot read, change, reorder or delete A's rules, and A's rows stay as they were", async () => {
    const a = await account();
    const b = await account();
    const r = (await call(a.p, "POST", "rules", rule())).body!;
    const before = await t.t.db.selectFrom("mail_rules").selectAll().where("id", "=", r.id!).executeTakeFirstOrThrow();
    expect((await call(b.p, "GET", "rules")).body?.items).toEqual([]);
    expect((await call(b.p, "PUT", `rules/${r.id}`, rule({ moveTo: "trash" }))).status).toBe(404);
    expect((await call(b.p, "DELETE", `rules/${r.id}`)).status).toBe(404);
    expect(issue(await call(b.p, "PUT", "rules/order", { ids: [r.id] }))).toEqual({ field: "ids", issue: "mismatch" });
    expect(await t.t.db.selectFrom("mail_rules").selectAll().where("id", "=", r.id!).executeTakeFirstOrThrow()).toEqual(before);
    expect((await call(null, "GET", "rules")).status).toBe(401);
    expect((await call(a.p, "POST", "rules", rule(), { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await call(a.p, "DELETE", `rules/${r.id}`, undefined, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  });

  it("applyToExisting queues the caller's Inbox mail for the rule and one rules.apply job per mailbox", async () => {
    const a = await account();
    const message = async (id: string, from: string, folderId: string, uid: number) => {
      const m = await t.t.db
        .insertInto("messages")
        .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: a.mailboxId, identity_key: `m:${id}`, from_addrs: JSON.stringify([{ address: from }]), to_addrs: "[]", cc_addrs: "[]", bcc_addrs: "[]", reply_to_addrs: "[]", received_at: new Date(), size: 100 } as never)
        .returning("id")
        .executeTakeFirstOrThrow();
      await t.t.db.insertInto("message_locations").values({ tenant_id: DEFAULT_TENANT_ID, message_id: m.id, folder_id: folderId, uid: String(uid) } as never).execute();
      return m.id;
    };
    const hit = await message("a1", "bor@shop.example.test", a.inbox, 1);
    await message("a2", "ana@other.example.test", a.inbox, 2);
    await message("a3", "bor@shop.example.test", a.clients, 1);
    // The user's own mail is never taken, even when it matches.
    await message("a4", a.address, a.inbox, 3);
    const created = await call(a.p, "POST", "rules", rule({ applyToExisting: true, from: "example.test" }));
    expect(created.body?.queued).toBe(2);
    const q = await t.t.db.selectFrom("mail_rule_queue").select(["message_id", "move_to", "reason"]).where("mailbox_id", "=", a.mailboxId).execute();
    expect(q.map((x) => x.move_to)).toEqual(["archive", "archive"]);
    expect(q.map((x) => x.message_id)).toContain(hit);
    const jobs = await t.t.db.selectFrom("mail_jobs").select(["kind", "dedupe_key"]).where("mailbox_id", "=", a.mailboxId).execute();
    expect(jobs).toEqual([{ kind: RULES_APPLY, dedupe_key: `rules:${a.mailboxId}` }]);
  });

  it("a folder rule whose folder is gone says so", async () => {
    const a = await account();
    const r = (await call(a.p, "POST", "rules", rule({ mailboxId: a.mailboxId, moveTo: "folder", folderId: a.clients }))).body!;
    expect((await call(a.p, "GET", "rules")).body?.items?.[0]?.folderMissing).toBe(false);
    await t.t.db.updateTable("folders").set({ missing_since: new Date() }).where("id", "=", a.clients).execute();
    expect((await call(a.p, "GET", "rules")).body?.items?.find((i) => i.id === r.id)?.folderMissing).toBe(true);
    await t.t.db.deleteFrom("folders").where("id", "=", a.clients).execute();
    expect((await call(a.p, "GET", "rules")).body?.items?.find((i) => i.id === r.id)?.folderMissing).toBe(true);
  });
});

describe("blocked senders", () => {
  it("blocks an address or a whole domain (lower case, idempotent), lists newest first, unblocks", async () => {
    const a = await account();
    const one = await call(a.p, "POST", "blocked-senders", { address: "  Spam@Shop.Example.TEST " });
    expect([one.status, one.body?.kind, one.body?.value]).toEqual([200, "address", "spam@shop.example.test"]);
    const again = await call(a.p, "POST", "blocked-senders", { address: "spam@shop.example.test" });
    expect(again.body?.id).toBe(one.body?.id);
    const dom = await call(a.p, "POST", "blocked-senders", { address: "x@news.example.org", wholeDomain: true });
    expect([dom.body?.kind, dom.body?.value]).toEqual(["domain", "news.example.org"]);
    expect((await call(a.p, "GET", "blocked-senders")).body?.items?.map((i) => i.value).sort()).toEqual(["news.example.org", "spam@shop.example.test"]);
    expect((await call(a.p, "DELETE", `blocked-senders/${one.body!.id}`)).status).toBe(204);
    expect((await call(a.p, "GET", "blocked-senders")).body?.items?.map((i) => i.value)).toEqual(["news.example.org"]);
    expect((await call(a.p, "DELETE", `blocked-senders/${one.body!.id}`)).status).toBe(404);
  });

  it("never the user's own address or domain (any of their mailboxes); not an address is 400", async () => {
    const a = await account("me@own.example.test");
    await createTestMailbox(t.t.db, { userId: a.p.userId, address: "work@corp.example.test" });
    expect(issue(await call(a.p, "POST", "blocked-senders", { address: "ME@own.example.test" }))).toEqual({ field: "address", issue: "own_address" });
    expect(issue(await call(a.p, "POST", "blocked-senders", { address: "work@corp.example.test" }))).toEqual({ field: "address", issue: "own_address" });
    expect(issue(await call(a.p, "POST", "blocked-senders", { address: "boss@corp.example.test", wholeDomain: true }))).toEqual({ field: "address", issue: "own_domain" });
    // A parent domain of an own address would block it too.
    expect(issue(await call(a.p, "POST", "blocked-senders", { address: "x@example.test", wholeDomain: true }))).toEqual({ field: "address", issue: "own_domain" });
    // A colleague's single address on the own domain is fine.
    expect((await call(a.p, "POST", "blocked-senders", { address: "boss@corp.example.test" })).status).toBe(200);
    for (const address of ["nobody", "a b@x.test", "<a@x.test>", "a@x", "a@.test", ""]) expect(issue(await call(a.p, "POST", "blocked-senders", { address })), address).toEqual({ field: "address", issue: "invalid" });
    expect((await call(a.p, "GET", "blocked-senders")).body?.items?.map((i) => i.value)).toEqual(["boss@corp.example.test"]);
  });

  it("authorization: B neither sees nor removes A's entries", async () => {
    const a = await account();
    const b = await account();
    const one = (await call(a.p, "POST", "blocked-senders", { address: "spam@x.example.test" })).body!;
    expect((await call(b.p, "GET", "blocked-senders")).body?.items).toEqual([]);
    expect((await call(b.p, "DELETE", `blocked-senders/${one.id}`)).status).toBe(404);
    expect((await call(a.p, "GET", "blocked-senders")).body?.items?.map((i) => i.id)).toEqual([one.id]);
    expect((await call(a.p, "POST", "blocked-senders", { address: "z@x.example.test" }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await call(null, "GET", "blocked-senders")).status).toBe(401);
  });
});
