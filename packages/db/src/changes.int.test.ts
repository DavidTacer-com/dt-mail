import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordChange } from "./changes.js";
import { createDb } from "./client.js";
import { createTestDatabase, pgCode, type TestDatabase } from "./db.test-util.js";
import { deleteExpiredIdempotencyKeys } from "./idempotency.js";
import { migrateToLatest } from "./migrate.js";
import { DEFAULT_TENANT_ID } from "./schema.js";

let t: TestDatabase;
let otherTenant: string;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
  otherTenant = (
    await t.db.insertInto("tenants").values({ name: "Other", slug: "other" }).returning("id").executeTakeFirstOrThrow()
  ).id;
});
afterAll(async () => {
  await t.drop();
});

const newUser = async (tenant = DEFAULT_TENANT_ID) =>
  (await t.db.insertInto("users").values({ tenant_id: tenant }).returning("id").executeTakeFirstOrThrow()).id;
const change = (userId: string, tenantId = DEFAULT_TENANT_ID) =>
  ({ tenantId, userId, entity: "thread", entityId: randomUUID(), op: "upsert" }) as const;

describe("changes", () => {
  it("records increasing seq values per call", async () => {
    const user = await newUser();
    const a = BigInt(await recordChange(t.db, change(user)));
    const b = BigInt(await recordChange(t.db, change(user)));
    expect(b).toBeGreaterThan(a);
  });

  it("cannot point at a user of another tenant, and checks entity and op", async () => {
    const user = await newUser();
    expect(await pgCode(recordChange(t.db, change(user, otherTenant)))).toBe("23503");
    const bad = (values: Record<string, string>) =>
      sql`insert into changes (tenant_id, user_id, entity, entity_id, op) values (${DEFAULT_TENANT_ID}, ${user},
        ${values.entity ?? "thread"}, ${randomUUID()}, ${values.op ?? "upsert"})`.execute(t.db);
    expect(await pgCode(bad({ entity: "folder" }))).toBe("23514");
    expect(await pgCode(bad({ op: "update" }))).toBe("23514");
  });

  it("are deleted with their user", async () => {
    const user = await newUser();
    await recordChange(t.db, change(user));
    await t.db.deleteFrom("users").where("id", "=", user).execute();
    expect(await t.db.selectFrom("changes").where("user_id", "=", user).select("seq").execute()).toEqual([]);
  });

  it("commit in seq order per user: a second writer waits for the open transaction of the first", async () => {
    const user = await newUser();
    const other = createDb({ env: t.env, max: 1 });
    try {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let firstSeq = "";
      let recorded!: () => void;
      const firstRecorded = new Promise<void>((r) => (recorded = r));
      const first = t.db.transaction().execute(async (trx) => {
        firstSeq = await recordChange(trx, change(user));
        recorded();
        await held;
      });
      await firstRecorded;
      let secondDone = false;
      const second = recordChange(other, change(user)).then((seq) => {
        secondDone = true;
        return seq;
      });
      await new Promise((r) => setTimeout(r, 300));
      expect(secondDone).toBe(false);
      release();
      await first;
      expect(BigInt(await second)).toBeGreaterThan(BigInt(firstSeq));
    } finally {
      await other.destroy();
    }
  });
});

describe("idempotency_keys", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    tenant_id: DEFAULT_TENANT_ID,
    principal: `user:${randomUUID()}`,
    key: "k-1",
    method: "POST" as const,
    route: "/api/v1/probe",
    request_hash: randomBytes(32),
    ...over,
  });

  it("checks key, principal, method, hash and completed rows", async () => {
    const insert = (over: Record<string, unknown>) => t.db.insertInto("idempotency_keys").values(row(over)).execute();
    await insert({ key: "x".repeat(255) });
    await insert({ key: " ~" });
    expect(await pgCode(insert({ key: "" }))).toBe("23514");
    expect(await pgCode(insert({ key: "x".repeat(256) }))).toBe("23514");
    expect(await pgCode(insert({ key: "tab\there" }))).toBe("23514");
    expect(await pgCode(insert({ principal: "someone" }))).toBe("23514");
    expect(await pgCode(insert({ method: "GET" }))).toBe("23514");
    expect(await pgCode(insert({ request_hash: randomBytes(31) }))).toBe("23514");
    expect(await pgCode(insert({ state: "completed" }))).toBe("23514");
    expect(await pgCode(insert({ state: "completed", response_status: 500 }))).toBe("23514");
  });

  it("expire after 24 hours and deleteExpiredIdempotencyKeys removes only expired rows", async () => {
    const principal = `user:${randomUUID()}`;
    await t.db.insertInto("idempotency_keys").values(row({ principal, key: "fresh" })).execute();
    await t.db
      .insertInto("idempotency_keys")
      .values(row({ principal, key: "old", created_at: new Date(Date.now() - 2 * 86_400_000), expires_at: new Date(Date.now() - 86_400_000) }))
      .execute();
    const fresh = await t.db.selectFrom("idempotency_keys").where("key", "=", "fresh").select(["created_at", "expires_at"]).executeTakeFirstOrThrow();
    expect(fresh.expires_at.getTime() - fresh.created_at.getTime()).toBe(86_400_000);
    expect(await deleteExpiredIdempotencyKeys(t.db)).toBe(1);
    const left = await t.db.selectFrom("idempotency_keys").where("principal", "=", principal).select("key").execute();
    expect(left).toEqual([{ key: "fresh" }]);
  });
});
