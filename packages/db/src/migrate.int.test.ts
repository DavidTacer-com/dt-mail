import { sql, type Kysely } from "kysely";
import type { Migration } from "kysely/migration";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { columnsOf, createTestDatabase, type TestDatabase } from "./db.test-util.js";
import { MigrationError, migrateDown, migrateToLatest, migrationStatus } from "./migrate.js";
import { migrations } from "./migrations/index.js";
import { DEFAULT_TENANT_ID, expectedColumns } from "./schema.js";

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
    expect(await migrateToLatest(t.db)).toEqual([{ name: "0001_baseline", direction: "Up", status: "Success" }]);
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
    expect(await migrateDown(t.db)).toEqual([{ name: "0001_baseline", direction: "Down", status: "Success" }]);
    expect(await columnsOf(t.db)).toEqual(KYSELY_TABLES);
    expect((await migrationStatus(t.db)).map((m) => m.executedAt)).toEqual([null]);
    await migrateToLatest(t.db);
    expect(await columnsOf(t.db)).toEqual(first);
  });

  it("two concurrent runs apply the baseline once", async () => {
    const other = (await import("./client.js")).createDb({ env: t.env, max: 1 });
    try {
      const runs = await Promise.all([migrateToLatest(t.db), migrateToLatest(other)]);
      expect(runs.flat().map((r) => r.name)).toEqual(["0001_baseline"]);
      const recorded = await sql<{ name: string }>`select name from kysely_migration`.execute(t.db);
      expect(recorded.rows).toEqual([{ name: "0001_baseline" }]);
    } finally {
      await other.destroy();
    }
  });

  it("an older release on a newer schema runs nothing (rollback)", async () => {
    const newer = { ...migrations, "0002_newer": { async up(db: Kysely<unknown>) { await sql`create table newer (id int)`.execute(db); } } };
    await migrateToLatest(t.db, newer);
    expect(await migrateToLatest(t.db)).toEqual([]);
    expect(Object.keys(await columnsOf(t.db))).toContain("newer");
  });

  it("unknown applied migrations with known ones pending is an error", async () => {
    await migrateToLatest(t.db, { "0001_baseline": migrations["0001_baseline"]!, "0003_other": { async up() {} } });
    const pending = { ...migrations, "0002_never_applied": { async up() {} } };
    await expect(migrateToLatest(t.db, pending)).rejects.toThrow(/unknown to this code \(0003_other\) and pending ones \(0002_never_applied\)/);
  });

  it("a failing migration is rolled back completely", async () => {
    await migrateToLatest(t.db);
    const broken: Migration = {
      async up(db: Kysely<unknown>) {
        await sql`create table half_done (id int)`.execute(db);
        await sql`select 1 / 0`.execute(db);
      },
    };
    const list = { ...migrations, "0002_broken": broken };
    const error = await migrateToLatest(t.db, list).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MigrationError);
    expect((error as MigrationError).message).toMatch(/0002_broken failed: division by zero/);
    expect((error as MigrationError).results.map((r) => r.status)).not.toContain("Success");
    expect(Object.keys(await columnsOf(t.db))).not.toContain("half_done");
    expect((await migrationStatus(t.db, list)).map((m) => [m.name, m.executedAt !== null])).toEqual([
      ["0001_baseline", true],
      ["0002_broken", false],
    ]);
  });
});
