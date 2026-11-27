import { createHash, randomBytes } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, pgCode, type TestDatabase } from "./db.test-util.js";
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

const hash = (bytes = 32) => randomBytes(bytes);
const inOneDay = () => new Date(Date.now() + 86_400_000);
const newUser = async (tenant = DEFAULT_TENANT_ID) =>
  (await t.db.insertInto("users").values({ tenant_id: tenant }).returning("id").executeTakeFirstOrThrow()).id;

describe("tenants", () => {
  it("allows only one default tenant", async () => {
    expect(await pgCode(t.db.insertInto("tenants").values({ name: "X", slug: "x", is_default: true }).execute())).toBe(
      "23505",
    );
  });
  it("requires a lower-case primary domain", async () => {
    expect(
      await pgCode(t.db.insertInto("tenants").values({ name: "X", slug: "x1", primary_domain: "Mail.Example" }).execute()),
    ).toBe("23514");
  });
  it("checks the slug pattern and length", async () => {
    const ins = (slug: string) => t.db.insertInto("tenants").values({ name: "S", slug }).execute();
    expect(await pgCode(ins("-dt"))).toBe("23514");
    expect(await pgCode(ins("a".repeat(64)))).toBe("23514");
    await ins("b".repeat(63));
  });
});

describe("users", () => {
  it("accepts sl and en only", async () => {
    expect(await pgCode(sql`insert into users (tenant_id, locale) values (${DEFAULT_TENANT_ID}, 'de')`.execute(t.db))).toBe(
      "23514",
    );
    await t.db.insertInto("users").values({ tenant_id: DEFAULT_TENANT_ID, locale: "en" }).execute();
  });
});

describe("sessions", () => {
  it("cannot point at a user of another tenant", async () => {
    const user = await newUser();
    expect(
      await pgCode(
        t.db
          .insertInto("sessions")
          .values({ tenant_id: otherTenant, user_id: user, token_hash: hash(), expires_at: inOneDay() })
          .execute(),
      ),
    ).toBe("23503");
  });
  it("stores exactly 32-byte token hashes", async () => {
    const user = await newUser();
    const ins = (token_hash: Buffer) =>
      t.db.insertInto("sessions").values({ tenant_id: DEFAULT_TENANT_ID, user_id: user, token_hash, expires_at: inOneDay() }).execute();
    expect(await pgCode(ins(hash(31)))).toBe("23514");
    expect(await pgCode(ins(hash(33)))).toBe("23514");
    await ins(createHash("sha256").update("token").digest());
  });
  it("must expire after it was created", async () => {
    const user = await newUser();
    const now = new Date();
    expect(
      await pgCode(
        t.db
          .insertInto("sessions")
          .values({ tenant_id: DEFAULT_TENANT_ID, user_id: user, token_hash: hash(), created_at: now, expires_at: now })
          .execute(),
      ),
    ).toBe("23514");
  });
});

describe("deleting a user", () => {
  it("deletes its sessions, keeps its audit entries without user, leaves other users alone", async () => {
    const a = await newUser();
    const b = await newUser();
    for (const user of [a, b]) {
      await t.db.insertInto("sessions").values({ tenant_id: DEFAULT_TENANT_ID, user_id: user, token_hash: hash(), expires_at: inOneDay() }).execute();
      await t.db.insertInto("audit_log").values({ tenant_id: DEFAULT_TENANT_ID, user_id: user, action: "session.created", target: `user:${user}` }).execute();
    }
    await t.db.deleteFrom("users").where("id", "=", a).execute();

    expect(await t.db.selectFrom("sessions").select("user_id").where("user_id", "in", [a, b]).execute()).toEqual([{ user_id: b }]);
    const audit = await t.db.selectFrom("audit_log").select(["user_id", "target"]).where("target", "in", [`user:${a}`, `user:${b}`]).orderBy("id").execute();
    expect(audit).toEqual([
      { user_id: null, target: `user:${a}` },
      { user_id: b, target: `user:${b}` },
    ]);
  });
  it("rejects an audit action outside the dotted pattern", async () => {
    const ins = (action: string) => t.db.insertInto("audit_log").values({ tenant_id: DEFAULT_TENANT_ID, action }).execute();
    expect(await pgCode(ins("Login"))).toBe("23514");
    expect(await pgCode(ins("session-created"))).toBe("23514");
    expect(await pgCode(ins("session"))).toBe("23514");
    await ins("session.created");
  });
});
