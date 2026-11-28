import { randomUUID } from "node:crypto";
import { recordChange } from "@dt-mail/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { encodeCursor } from "../common/cursor.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

type SyncBody = { changes: { seq: string; entity: string; entityId: string; op: string; at: string }[]; cursor: string; hasMore: boolean };

let t: IntApp;
let alice: Principal;
let bob: Principal;
let otherTenantUser: Principal;
const aliceIds: string[] = [];
const bobIds: string[] = [];
const COUNT = 5;

beforeAll(async () => {
  t = await createIntApp();
  alice = await t.newUser();
  bob = await t.newUser();
  const { id: tenant } = await t.t.db.insertInto("tenants").values({ name: "Other", slug: "other" }).returning("id").executeTakeFirstOrThrow();
  otherTenantUser = await t.newUser(tenant);
  // Interleaved, so user filtering and seq order are both visible.
  for (let i = 0; i < COUNT; i++) {
    for (const [who, ids] of [
      [alice, aliceIds],
      [bob, bobIds],
    ] as const) {
      const entityId = randomUUID();
      ids.push(entityId);
      await recordChange(t.t.db, { ...who, entity: i % 2 ? "message" : "thread", entityId, op: "upsert" });
    }
  }
  await recordChange(t.t.db, { ...otherTenantUser, entity: "thread", entityId: randomUUID(), op: "delete" });
});
afterAll(async () => {
  await t.close();
});

async function sync(as: Principal, qs = "") {
  const res = await fetch(`${t.url}/api/v1/sync${qs}`, { headers: asPrincipal(as) });
  return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as SyncBody & { error?: { code: string; details?: unknown } } };
}

describe("GET /api/v1/sync", () => {
  it("returns only the caller's changes, in seq order, from the start without a cursor", async () => {
    const res = await sync(alice);
    expect(res.status).toBe(200);
    expect(res.cache).toBe("no-store");
    expect(res.body.changes.map((c) => c.entityId)).toEqual(aliceIds);
    for (const id of bobIds) expect(res.body.changes.map((c) => c.entityId)).not.toContain(id);
    const seqs = res.body.changes.map((c) => BigInt(c.seq));
    expect([...seqs].sort((a, b) => (a < b ? -1 : 1))).toEqual(seqs);
    expect(res.body.changes[0]).toMatchObject({ entity: "thread", op: "upsert" });
    expect(Number.isNaN(Date.parse(res.body.changes[0]!.at))).toBe(false);
    expect(res.body.hasMore).toBe(false);
  });

  it("hasMore and the next cursor are exact at the limit (count - 1, count, count + 1)", async () => {
    const below = await sync(alice, `?limit=${COUNT - 1}`);
    expect(below.body.changes).toHaveLength(COUNT - 1);
    expect(below.body.hasMore).toBe(true);
    const rest = await sync(alice, `?limit=${COUNT}&cursor=${below.body.cursor}`);
    expect(rest.body.changes.map((c) => c.entityId)).toEqual(aliceIds.slice(COUNT - 1));
    expect(rest.body.hasMore).toBe(false);

    const exact = await sync(alice, `?limit=${COUNT}`);
    expect(exact.body.changes).toHaveLength(COUNT);
    expect(exact.body.hasMore).toBe(false);
    const above = await sync(alice, `?limit=${COUNT + 1}`);
    expect(above.body.changes).toHaveLength(COUNT);
    expect(above.body.hasMore).toBe(false);
    expect(above.body.cursor).toBe(exact.body.cursor);

    // Nothing new: empty page, same cursor.
    const after = await sync(alice, `?cursor=${exact.body.cursor}`);
    expect(after.body).toEqual({ changes: [], cursor: exact.body.cursor, hasMore: false });
  });

  it("a new change appears after the cursor", async () => {
    const { body } = await sync(alice);
    const entityId = randomUUID();
    await recordChange(t.t.db, { ...alice, entity: "label", entityId, op: "delete" });
    const next = await sync(alice, `?cursor=${body.cursor}`);
    expect(next.body.changes.map((c) => [c.entityId, c.entity, c.op])).toEqual([[entityId, "label", "delete"]]);
    aliceIds.push(entityId);
  });

  it("another user's cursor only moves within the caller's own changes", async () => {
    const aliceFirst = await sync(alice, "?limit=1");
    const asBob = await sync(bob, `?cursor=${aliceFirst.body.cursor}`);
    const firstSeq = BigInt(aliceFirst.body.changes[0]!.seq);
    expect(asBob.body.changes.map((c) => c.entityId)).toEqual(bobIds);
    for (const c of asBob.body.changes) expect(BigInt(c.seq)).toBeGreaterThan(firstSeq);
  });

  it("a user of another tenant sees only its own change; a forged principal of another tenant sees nothing", async () => {
    expect((await sync(otherTenantUser)).body.changes.map((c) => c.op)).toEqual(["delete"]);
    const forged = { tenantId: otherTenantUser.tenantId, userId: alice.userId };
    expect((await sync(forged)).body.changes).toEqual([]);
  });

  it("limit 1 and 500 are accepted, 0 and 501 rejected; invalid cursors are 400", async () => {
    expect((await sync(alice, "?limit=1")).body.changes).toHaveLength(1);
    expect((await sync(alice, "?limit=500")).status).toBe(200);
    for (const qs of ["?limit=0", "?limit=501"]) {
      const res = await sync(alice, qs);
      expect(res.status, qs).toBe(400);
      expect(res.body.error).toMatchObject({ code: "validation_failed", details: [{ field: "limit" }] });
    }
    for (const cursor of ["garbage!", encodeCursor({ seq: 1 }), encodeCursor({ id: "1" }), encodeCursor({ seq: "9999999999999999999" }), Buffer.from('{"v":2,"seq":"1"}').toString("base64url")]) {
      const res = await sync(alice, `?cursor=${encodeURIComponent(cursor)}`);
      expect(res.status, cursor).toBe(400);
      expect(res.body.error).toMatchObject({ code: "validation_failed", details: [{ field: "cursor", issue: "invalid" }] });
    }
  });

  it("answers 401 without a principal", async () => {
    const res = await fetch(`${t.url}/api/v1/sync`);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "unauthenticated" } });
  });
});
