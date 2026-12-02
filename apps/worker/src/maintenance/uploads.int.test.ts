import { DEFAULT_TENANT_ID, migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { purgeOrphanUploadsLogged, startMaintenance } from "./purge.js";

// TASK-044 (ADR-066): the maintenance loop removes orphan uploads and logs user ids and counts only, never a file name.
// The selection rules and the race with a draft save are tested in @dt-mail/db (upload-cleanup.int.test.ts).

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const FILENAME = "secret-plan-name.pdf";

async function orphans(n: number): Promise<{ userId: string; ids: string[] }> {
  const mb = await createTestMailbox(t.db);
  const { user_id } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mb).executeTakeFirstOrThrow();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await t.db
      .insertInto("uploads")
      .values({ tenant_id: DEFAULT_TENANT_ID, user_id, filename: FILENAME, mime: "application/pdf", size: 7, content: Buffer.alloc(7) })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids.push(r.id);
  }
  await sql`update uploads set created_at = now() - interval '25 hours' where id = any(${ids}::uuid[])`.execute(t.db);
  return { userId: user_id, ids };
}

describe("orphan uploads in the maintenance loop", () => {
  it("removes them in passes until none is left; one log line per user with ids and counts", async () => {
    const a = await orphans(5);
    const lines: Record<string, unknown>[] = [];
    // batch 2: three passes remove 2 + 2 + 1, the fourth finds none and stops.
    const n = await purgeOrphanUploadsLogged(t.db, (l) => lines.push(l), { batch: 2 });
    expect(n).toBe(5);
    expect(await t.db.selectFrom("uploads").select("id").where("user_id", "=", a.userId).execute()).toEqual([]);
    const mine = lines.filter((l) => l.userId === a.userId);
    expect(mine.map((l) => l.uploads)).toEqual([2, 2, 1]);
    for (const l of lines) expect(Object.keys(l).sort()).toEqual(["bytes", "ms", "msg", "uploads", "userId"]);
    expect(JSON.stringify(lines)).not.toContain(FILENAME);
    expect(await purgeOrphanUploadsLogged(t.db, () => {}, { batch: 2 })).toBe(0);
  });

  it("startMaintenance runs the cleanup on its first pass", async () => {
    const a = await orphans(1);
    const lines: Record<string, unknown>[] = [];
    const m = startMaintenance({ db: t.db, log: (l) => lines.push(l) }, { removedEveryMs: 50 });
    try {
      for (let i = 0; i < 100 && !lines.some((l) => l.userId === a.userId); i++) await new Promise((r) => setTimeout(r, 50));
    } finally {
      await m.stop();
    }
    expect(lines.find((l) => l.userId === a.userId)).toMatchObject({ msg: "orphan uploads removed", uploads: 1, bytes: 7 });
  });
});
