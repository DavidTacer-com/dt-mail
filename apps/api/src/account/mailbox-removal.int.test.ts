import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, purgeMailboxData } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

// DELETE /api/v1/mailboxes/:id (TASK-023-2, ADR-046): the mailbox is gone from every endpoint at once, its credential
// and lease are deleted in the same transaction, the primary cannot be removed, and nobody else's mailbox changes. The
// row purge itself is `mailbox-purge.int.test.ts` (db) and the worker loop `maintenance/purge.int.test.ts`.

let t: IntApp;
const T = DEFAULT_TENANT_ID;

async function call(as: Principal | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${t.url}/api/v1${path}`, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(as ? asPrincipal(as) : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

const userOf = async (mb: string) => (await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mb).executeTakeFirstOrThrow()).user_id;

/** A user with a primary mailbox and a further one, each with an Inbox holding one thread. */
async function account() {
  const primary = await createTestMailbox(t.t.db);
  const user = await userOf(primary);
  await t.t.db.updateTable("mailboxes").set({ is_primary: true }).where("id", "=", primary).execute();
  await t.t.db.updateTable("users").set({ primary_mailbox_id: primary }).where("id", "=", user).execute();
  const further = await createTestMailbox(t.t.db, { userId: user });
  for (const mb of [primary, further]) {
    const f = await t.t.db.insertInto("folders").values({ tenant_id: T, mailbox_id: mb, path: "INBOX", name: "INBOX", special_use: "inbox", special_use_source: "server", uidvalidity: 1 }).returning("id").executeTakeFirstOrThrow();
    const th = await t.t.db.insertInto("threads").values({ tenant_id: T, mailbox_id: mb, last_message_at: new Date(), message_count: 1 }).returning("id").executeTakeFirstOrThrow();
    const m = await t.t.db.insertInto("messages").values({ tenant_id: T, mailbox_id: mb, identity_key: `m:${randomUUID()}`, received_at: new Date(), size: 1, thread_id: th.id }).returning("id").executeTakeFirstOrThrow();
    await t.t.db.insertInto("message_locations").values({ folder_id: f.id, uid: 1, tenant_id: T, message_id: m.id }).execute();
    await t.t.db.insertInto("mailbox_leases").values({ mailbox_id: mb, tenant_id: T, owner: "worker-x", expires_at: new Date(Date.now() + 60_000) }).execute();
  }
  return { p: { tenantId: T, userId: user } as Principal, primary, further };
}

const row = (id: string) => t.t.db.selectFrom("mailboxes").select(["status", "credential_id"]).where("id", "=", id).executeTakeFirst();
const credentialOf = async (id: string) => (await row(id))?.credential_id ?? null;
const ids = (items: unknown) => (items as { id: string }[]).map((i) => i.id);

beforeAll(async () => {
  t = await createIntApp();
});
afterAll(async () => {
  await t?.close();
});

describe("DELETE /api/v1/mailboxes/:id", () => {
  it("hides a further mailbox at once, deletes its credential and lease, records the change; the worker purge then removes the rest", async () => {
    const a = await account();
    const credential = (await credentialOf(a.further))!;
    const res = await call(a.p, "DELETE", `/mailboxes/${a.further}`);
    expect(res.status).toBe(204);
    expect(await row(a.further)).toEqual({ status: "removing", credential_id: null });
    expect(await t.t.db.selectFrom("credentials").select("id").where("id", "=", credential).execute()).toEqual([]);
    expect(await t.t.db.selectFrom("mailbox_leases").select("mailbox_id").where("mailbox_id", "=", a.further).execute()).toEqual([]);
    // The primary's lease is untouched.
    expect(await t.t.db.selectFrom("mailbox_leases").select("mailbox_id").where("mailbox_id", "=", a.primary).execute()).toHaveLength(1);
    // Gone from every endpoint.
    expect(ids((await call(a.p, "GET", "/mailboxes")).body.items)).toEqual([a.primary]);
    expect(((await call(a.p, "GET", "/me")).body.mailboxes as { id: string }[]).map((m) => m.id)).toEqual([a.primary]);
    expect((await call(a.p, "GET", `/folders?mailboxId=${a.further}`)).status).toBe(404);
    expect((await call(a.p, "GET", `/threads?view=inbox&mailboxId=${a.further}`)).status).toBe(404);
    expect((await call(a.p, "GET", `/search?q=synthetic&mailboxId=${a.further}`)).status).toBe(404);
    const unified = await call(a.p, "GET", "/threads?view=inbox");
    expect((unified.body.items as { mailboxId: string }[]).every((i) => i.mailboxId === a.primary)).toBe(true);
    expect(((await call(a.p, "GET", "/identities")).body.items as { mailboxId: string }[]).map((i) => i.mailboxId)).toEqual([a.primary]);
    expect((await call(a.p, "PATCH", `/mailboxes/${a.further}`, { displayName: "x" })).status).toBe(404);
    expect((await call(a.p, "DELETE", `/mailboxes/${a.further}`)).status).toBe(404);
    const changes = await t.t.db.selectFrom("changes").select(["entity", "op"]).where("entity_id", "=", a.further).execute();
    expect(changes).toContainEqual({ entity: "mailbox", op: "delete" });
    const audit = await t.t.db.selectFrom("audit_log").select("action").where("target", "=", `mailbox:${a.further}`).execute();
    expect(audit).toContainEqual({ action: "mailbox.removed" });

    await purgeMailboxData(t.t.db, a.further);
    expect(await row(a.further)).toBeUndefined();
    expect(await t.t.db.selectFrom("messages").select("id").where("mailbox_id", "=", a.further).execute()).toEqual([]);
    expect(await t.t.db.selectFrom("messages").select("id").where("mailbox_id", "=", a.primary).execute()).toHaveLength(1);
  });

  it("refuses the primary mailbox (409 primary_mailbox) and changes nothing", async () => {
    const a = await account();
    const res = await call(a.p, "DELETE", `/mailboxes/${a.primary}`);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: { code: "conflict", details: [{ field: "id", issue: "primary_mailbox" }] } });
    expect(await row(a.primary)).toMatchObject({ status: "active" });
    expect(await credentialOf(a.primary)).not.toBeNull();
  });

  it("user B cannot remove user A's mailbox (404), and A's mailbox, credential and lease are unchanged", async () => {
    const a = await account();
    const b = await account();
    const before = await credentialOf(a.further);
    expect((await call(b.p, "DELETE", `/mailboxes/${a.further}`)).status).toBe(404);
    expect(await row(a.further)).toEqual({ status: "active", credential_id: before });
    expect(await t.t.db.selectFrom("mailbox_leases").select("mailbox_id").where("mailbox_id", "=", a.further).execute()).toHaveLength(1);
    expect((await call(null, "DELETE", `/mailboxes/${a.further}`)).status).toBe(401);
    expect((await call(a.p, "DELETE", "/mailboxes/not-a-uuid")).status).toBe(400);
  });

  it("another account's row for the same address stays when one account removes it", async () => {
    const a = await account();
    const b = await account();
    const address = (await t.t.db.selectFrom("mailboxes").select("address").where("id", "=", a.further).executeTakeFirstOrThrow()).address;
    const bSame = await createTestMailbox(t.t.db, { userId: b.p.userId, address });
    expect((await call(a.p, "DELETE", `/mailboxes/${a.further}`)).status).toBe(204);
    await purgeMailboxData(t.t.db, a.further);
    expect(await row(bSame)).toMatchObject({ status: "active" });
    expect(ids((await call(b.p, "GET", "/mailboxes")).body.items)).toContain(bSame);
  });

  it("deletes the caller's stored answers of the mailbox endpoints (they name the address), not other routes or users", async () => {
    const a = await account();
    const b = await account();
    const key = (p: Principal, route: string) => ({ tenant_id: T, principal: `user:${p.userId}`, key: randomUUID(), method: "POST" as const, route, request_hash: Buffer.alloc(32) });
    await t.t.db.insertInto("idempotency_keys").values([key(a.p, "/api/v1/mailboxes"), key(a.p, "/api/v1/threads/actions"), key(b.p, "/api/v1/mailboxes")]).execute();
    expect((await call(a.p, "DELETE", `/mailboxes/${a.further}`)).status).toBe(204);
    const left = await t.t.db.selectFrom("idempotency_keys").select(["principal", "route"]).where("principal", "in", [`user:${a.p.userId}`, `user:${b.p.userId}`]).execute();
    expect(left.sort((x, y) => (x.principal + x.route).localeCompare(y.principal + y.route))).toEqual(
      [
        { principal: `user:${a.p.userId}`, route: "/api/v1/threads/actions" },
        { principal: `user:${b.p.userId}`, route: "/api/v1/mailboxes" },
      ].sort((x, y) => (x.principal + x.route).localeCompare(y.principal + y.route)),
    );
  });

  it("adding the address again while it is still being removed → 409 removing", async () => {
    const a = await account();
    const address = (await t.t.db.selectFrom("mailboxes").select("address").where("id", "=", a.further).executeTakeFirstOrThrow()).address;
    await call(a.p, "DELETE", `/mailboxes/${a.further}`);
    const res = await call(a.p, "POST", "/mailboxes", { email: address, password: "synthetic-password" });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: { details: [{ field: "email", issue: "removing" }] } });
  });
});
