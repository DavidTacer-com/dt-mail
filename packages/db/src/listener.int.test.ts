import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseChangeNotice, recordChange, recordChanges, type ChangeNotice } from "./changes.js";
import { createTestDatabase, type TestDatabase } from "./db.test-util.js";
import { listenChanges, type ChangeListener } from "./listener.js";
import { migrateToLatest } from "./migrate.js";
import { DEFAULT_TENANT_ID } from "./schema.js";

// TASK-017: change notices over Postgres NOTIFY, sent by recordChange(s) and delivered only after commit.

let t: TestDatabase;
let listener: ChangeListener;
const notices: ChangeNotice[] = [];
const states: string[] = [];
let up!: Promise<void>;

beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
  let ready!: () => void;
  up = new Promise((r) => (ready = r));
  listener = listenChanges({
    env: t.env,
    retryDelayMs: () => 100,
    onNotice: (n) => notices.push(n),
    onState: (s) => {
      states.push(s);
      if (s === "up") ready();
    },
  });
  await up;
});
afterAll(async () => {
  await listener.close();
  await t.drop();
});

const newUser = async () => (await t.db.insertInto("users").values({ tenant_id: DEFAULT_TENANT_ID }).returning("id").executeTakeFirstOrThrow()).id;
const change = (userId: string) => ({ tenantId: DEFAULT_TENANT_ID, userId, entity: "thread", entityId: randomUUID(), op: "upsert" }) as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function noticesOf(user: string, count: number): Promise<ChangeNotice[]> {
  for (let i = 0; i < 50 && notices.filter((n) => n.userId === user).length < count; i++) await sleep(20);
  return notices.filter((n) => n.userId === user);
}

describe("change notices", () => {
  it("recordChange notifies tenant, user and the new seq", async () => {
    const user = await newUser();
    const seq = await recordChange(t.db, change(user));
    expect(await noticesOf(user, 1)).toEqual([{ tenantId: DEFAULT_TENANT_ID, userId: user, seq }]);
  });

  it("only after commit, and never for a rolled-back transaction", async () => {
    const [kept, rolled] = [await newUser(), await newUser()];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const tx = t.db.transaction().execute(async (trx) => {
      await recordChange(trx, change(kept));
      await held;
    });
    await sleep(300);
    expect(notices.filter((n) => n.userId === kept)).toEqual([]);
    release();
    await tx;
    expect(await noticesOf(kept, 1)).toHaveLength(1);

    await t.db
      .transaction()
      .execute(async (trx) => {
        await recordChange(trx, change(rolled));
        throw new Error("rollback");
      })
      .catch(() => {});
    await recordChange(t.db, change(kept)); // a later notice, so the rolled-back one had its chance to arrive
    expect(await noticesOf(kept, 2)).toHaveLength(2);
    expect(notices.filter((n) => n.userId === rolled)).toEqual([]);
  });

  it("recordChanges sends one notice per user with that user's highest seq", async () => {
    const [u1, u2] = [await newUser(), await newUser()];
    await recordChanges(t.db, [change(u1), change(u2), change(u1), ...Array.from({ length: 2500 }, () => change(u1))]);
    const top = async (u: string) =>
      (await t.db.selectFrom("changes").select((eb) => eb.fn.max("seq").as("s")).where("user_id", "=", u).executeTakeFirstOrThrow()).s;
    await recordChange(t.db, change(u2)); // marker: everything before it has arrived
    expect((await noticesOf(u2, 2)).length).toBe(2);
    expect(notices.filter((n) => n.userId === u1)).toEqual([{ tenantId: DEFAULT_TENANT_ID, userId: u1, seq: await top(u1) }]);
  });

  it("reconnects after the connection is killed and reports down, then up", async () => {
    const before = states.length;
    await sql`select pg_terminate_backend(pid) from pg_stat_activity
      where datname = current_database() and query ilike 'listen%' and pid <> pg_backend_pid()`.execute(t.db);
    for (let i = 0; i < 100 && states.slice(before).join() !== "down,up"; i++) await sleep(20);
    expect(states.slice(before)).toEqual(["down", "up"]);
    const user = await newUser();
    const seq = await recordChange(t.db, change(user));
    expect(await noticesOf(user, 1)).toEqual([{ tenantId: DEFAULT_TENANT_ID, userId: user, seq }]);
  });

  it("parseChangeNotice accepts only <uuid>:<uuid>:<digits>", () => {
    const id = randomUUID();
    expect(parseChangeNotice(`${id}:${id}:42`)).toEqual({ tenantId: id, userId: id, seq: "42" });
    for (const bad of [undefined, "", `${id}:${id}`, `${id}:${id}:-1`, `${id}:${id}:4a`, `${id}:${id}:42:x`, `x${id}:${id}:1`]) expect(parseChangeNotice(bad), String(bad)).toBeNull();
  });
});
