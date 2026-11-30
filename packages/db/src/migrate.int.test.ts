import { sql, type Kysely } from "kysely";
import type { Migration } from "kysely/migration";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { columnsOf, createTestDatabase, createTestMailbox, type TestDatabase } from "./db.test-util.js";
import { MigrationError, migrateDown, migrateToLatest, migrationStatus } from "./migrate.js";
import { migrations } from "./migrations/index.js";
import { DEFAULT_TENANT_ID, expectedColumns } from "./schema.js";

// Derived from the registry, so a new migration (any stream, ADR-023) does not need edits here.
const ALL = Object.keys(migrations);
const up = (names: string[]) => names.map((name) => ({ name, direction: "Up", status: "Success" }));

const KYSELY_TABLES = { kysely_migration: ["name", "timestamp"], kysely_migration_lock: ["id", "is_locked"] };

let t: TestDatabase;
beforeEach(async () => {
  t = await createTestDatabase();
});
afterEach(async () => {
  await t.drop();
});

describe("migrations on a clean database", () => {
  it("latest creates exactly the expected schema and the default tenant", async () => {
    expect(await migrateToLatest(t.db)).toEqual(up(ALL));
    expect(await columnsOf(t.db)).toEqual({ ...expectedColumns, ...KYSELY_TABLES });
    const tenants = await t.db.selectFrom("tenants").selectAll().execute();
    expect(tenants).toHaveLength(1);
    expect(tenants[0]).toMatchObject({ id: DEFAULT_TENANT_ID, slug: "dt", is_default: true, status: "active" });
  });

  it("latest a second time runs nothing and keeps the data", async () => {
    await migrateToLatest(t.db);
    await t.db.insertInto("users").values({ tenant_id: DEFAULT_TENANT_ID }).execute();
    expect(await migrateToLatest(t.db)).toEqual([]);
    expect(await t.db.selectFrom("users").select("id").execute()).toHaveLength(1);
  });

  it("down removes every application table; latest again rebuilds the same schema", async () => {
    await migrateToLatest(t.db);
    const first = await columnsOf(t.db);
    for (const name of [...ALL].reverse()) {
      expect(await migrateDown(t.db)).toEqual([{ name, direction: "Down", status: "Success" }]);
    }
    expect(await columnsOf(t.db)).toEqual(KYSELY_TABLES);
    expect((await migrationStatus(t.db)).map((m) => m.executedAt)).toEqual(ALL.map(() => null));
    await migrateToLatest(t.db);
    expect(await columnsOf(t.db)).toEqual(first);
  });

  it("0031 makes every current primary a sign-in identity and nothing else (TASK-036 backfill)", async () => {
    const before = Object.fromEntries(Object.entries(migrations).filter(([name]) => name < "0031"));
    await migrateToLatest(t.db, before);
    const primary = await createTestMailbox(t.db);
    const user = (await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", primary).executeTakeFirstOrThrow()).user_id;
    const further = await createTestMailbox(t.db, { userId: user });
    await sql`update mailboxes set is_primary = true where id = ${primary}`.execute(t.db);
    await sql`update users set primary_mailbox_id = ${primary} where id = ${user}`.execute(t.db);
    await migrateToLatest(t.db);
    const rows = await t.db.selectFrom("mailboxes").select(["id", "sign_in"]).where("user_id", "=", user).execute();
    expect(Object.fromEntries(rows.map((r) => [r.id, r.sign_in]))).toEqual({ [primary]: true, [further]: false });
  });

  it("two concurrent runs apply each migration once", async () => {
    const other = (await import("./client.js")).createDb({ env: t.env, max: 1 });
    try {
      const runs = await Promise.all([migrateToLatest(t.db), migrateToLatest(other)]);
      expect(runs.flat().map((r) => r.name)).toEqual(ALL);
      const recorded = await sql<{ name: string }>`select name from kysely_migration order by name`.execute(t.db);
      expect(recorded.rows).toEqual(ALL.map((name) => ({ name })));
    } finally {
      await other.destroy();
    }
  });

  it("an older release on a newer schema runs nothing (rollback)", async () => {
    const newer = { ...migrations, "9998_newer": { async up(db: Kysely<unknown>) { await sql`create table newer (id int)`.execute(db); } } };
    await migrateToLatest(t.db, newer);
    expect(await migrateToLatest(t.db)).toEqual([]);
    expect(Object.keys(await columnsOf(t.db))).toContain("newer");
  });

  it("unknown applied migrations with known ones pending is an error", async () => {
    await migrateToLatest(t.db, { ...migrations, "9002_other": { async up() {} } });
    const pending = { ...migrations, "9001_never_applied": { async up() {} } };
    await expect(migrateToLatest(t.db, pending)).rejects.toThrow(/unknown to this code \(9002_other\) and pending ones \(9001_never_applied\)/);
  });

  it("a failing migration is rolled back completely", async () => {
    await migrateToLatest(t.db);
    const broken: Migration = {
      async up(db: Kysely<unknown>) {
        await sql`create table half_done (id int)`.execute(db);
        await sql`select 1 / 0`.execute(db);
      },
    };
    const list = { ...migrations, "9999_broken": broken };
    const error = await migrateToLatest(t.db, list).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MigrationError);
    expect((error as MigrationError).message).toMatch(/9999_broken failed: division by zero/);
    expect((error as MigrationError).results.map((r) => r.status)).not.toContain("Success");
    expect(Object.keys(await columnsOf(t.db))).not.toContain("half_done");
    expect((await migrationStatus(t.db, list)).map((m) => [m.name, m.executedAt !== null])).toEqual([
      ...ALL.map((name) => [name, true]),
      ["9999_broken", false],
    ]);
  });
});
