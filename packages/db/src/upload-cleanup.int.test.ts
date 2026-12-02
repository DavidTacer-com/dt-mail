import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "./db.test-util.js";
import { migrateToLatest } from "./migrate.js";
import { DEFAULT_TENANT_ID } from "./schema.js";
import { ORPHAN_UPLOAD_GRACE_MS, purgeOrphanUploads } from "./upload-cleanup.js";

// TASK-044 (ADR-066): orphan uploads against real Postgres. Referenced uploads survive (live draft, draft deleted within
// the grace period, draft with a scheduled or sending outbox row), orphans older than the grace period go and leave the
// user's quota sum, young ones stay, other users are untouched, a second run removes nothing, and a draft save that
// holds the upload rows (as `checkRefs` does with FOR KEY SHARE) is never raced: either the cleanup skips the row, or
// the save finds it gone. Synthetic rows only.

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const T = DEFAULT_TENANT_ID;
const HOUR = 3_600_000;
const OLD = `${(ORPHAN_UPLOAD_GRACE_MS + HOUR) / 1000} seconds`;
const RECENT = `${(ORPHAN_UPLOAD_GRACE_MS - HOUR) / 1000} seconds`;

async function user(): Promise<{ userId: string; mailbox: string }> {
  const mailbox = await createTestMailbox(t.db);
  const { user_id } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailbox).executeTakeFirstOrThrow();
  return { userId: user_id, mailbox };
}

/** An upload of `size` bytes made `age` ago (an interval). */
async function upload(userId: string, age: string | null, size = 1000): Promise<string> {
  const row = await t.db
    .insertInto("uploads")
    .values({ tenant_id: T, user_id: userId, filename: "file.bin", mime: "application/octet-stream", size, content: Buffer.alloc(size) })
    .returning("id")
    .executeTakeFirstOrThrow();
  if (age) await sql`update uploads set created_at = now() - ${age}::interval where id = ${row.id}`.execute(t.db);
  return row.id;
}

/** A draft listing `ids`; `deletedAgo`: soft-deleted that long ago (discarded or sent). */
async function draft(u: { userId: string; mailbox: string }, ids: string[], deletedAgo: string | null = null): Promise<string> {
  const row = await t.db.insertInto("drafts").values({ tenant_id: T, user_id: u.userId, mailbox_id: u.mailbox, attachment_ids: ids }).returning("id").executeTakeFirstOrThrow();
  if (deletedAgo) await sql`update drafts set deleted_at = now() - ${deletedAgo}::interval where id = ${row.id}`.execute(t.db);
  return row.id;
}

const exists = async (ids: string[]) => new Set((await t.db.selectFrom("uploads").select("id").where("id", "in", ids).execute()).map((r) => r.id));
const quota = async (userId: string) => Number((await t.db.selectFrom("uploads").select(sql<string>`coalesce(sum(size), 0)`.as("n")).where("user_id", "=", userId).executeTakeFirstOrThrow()).n);
/** Runs the cleanup until a pass removes nothing (the batch may hold other tests' rows); returns what went for `userId`. */
async function cleanup(userId: string): Promise<{ uploads: number; bytes: number }> {
  const total = { uploads: 0, bytes: 0 };
  for (;;) {
    const r = await purgeOrphanUploads(t.db);
    for (const x of r.removed) {
      if (x.userId !== userId) continue;
      total.uploads += x.uploads;
      total.bytes += x.bytes;
    }
    if (!r.removed.length) return total;
  }
}

describe("orphan upload cleanup", () => {
  it("removes only unreferenced uploads older than the grace period; the quota drops by their size; a second run removes nothing", async () => {
    const a = await user();
    const live = await upload(a.userId, OLD, 100); // listed by a live draft
    const discardedRecently = await upload(a.userId, OLD, 200); // listed by a draft discarded 23 h ago
    const discardedLong = await upload(a.userId, OLD, 300); // listed only by a draft discarded 25 h ago
    const sending = await upload(a.userId, OLD, 400); // listed by a deleted draft whose send is still scheduled
    const orphan = await upload(a.userId, OLD, 500); // listed by nothing
    const young = await upload(a.userId, RECENT, 600); // listed by nothing, but made 23 h ago
    const pending = await t.db // a forward copy never filled, of a discarded forward
      .insertInto("uploads")
      .values({ tenant_id: T, user_id: a.userId, filename: "copy.pdf", mime: "application/pdf", size: 700, content: null, state: "pending" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await sql`update uploads set created_at = now() - ${OLD}::interval where id = ${pending.id}`.execute(t.db);

    await draft(a, [live]);
    await draft(a, [discardedRecently, live], RECENT);
    await draft(a, [discardedLong], OLD);
    const frozen = await draft(a, [sending], OLD);
    await t.db.insertInto("outbox").values({ tenant_id: T, user_id: a.userId, mailbox_id: a.mailbox, draft_id: frozen, recipients: 1, send_at: new Date() }).execute();
    await draft(a, [pending.id], OLD);

    // Another user's orphan and another user's referenced upload: only the orphan goes, and only under that user.
    const b = await user();
    const bOrphan = await upload(b.userId, OLD, 50);
    const bLive = await upload(b.userId, OLD, 60);
    await draft(b, [bLive]);

    expect(await quota(a.userId)).toBe(2800);
    expect(await cleanup(a.userId)).toEqual({ uploads: 3, bytes: 300 + 500 + 700 });
    expect(await exists([live, discardedRecently, discardedLong, sending, orphan, young, pending.id])).toEqual(new Set([live, discardedRecently, sending, young]));
    expect(await quota(a.userId)).toBe(100 + 200 + 400 + 600);
    expect(await exists([bOrphan, bLive])).toEqual(new Set([bLive]));

    // Idempotent: nothing more goes, the referenced ones stay.
    expect(await cleanup(a.userId)).toEqual({ uploads: 0, bytes: 0 });
    expect(await exists([live, discardedRecently, sending, young])).toEqual(new Set([live, discardedRecently, sending, young]));

    // The send finishes: the outbox row is `sent`, the draft deleted 25 h ago, so its upload is an orphan now.
    await t.db.updateTable("outbox").set({ state: "sent", sent_at: new Date() }).where("draft_id", "=", frozen).execute();
    expect(await cleanup(a.userId)).toEqual({ uploads: 1, bytes: 400 });
    expect(await exists([sending])).toEqual(new Set());
  });

  it("a scheduled send keeps the uploads of its draft even when the draft row is marked deleted", async () => {
    const a = await user();
    const id = await upload(a.userId, OLD);
    const d = await draft(a, [id], OLD);
    await t.db.insertInto("outbox").values({ tenant_id: T, user_id: a.userId, mailbox_id: a.mailbox, draft_id: d, recipients: 1, state: "sending", send_at: new Date() }).execute();
    await cleanup(a.userId);
    expect(await exists([id])).toEqual(new Set([id]));
  });

  it("a draft save holding the upload row (FOR KEY SHARE) is skipped, and keeps the upload once it commits", async () => {
    const a = await user();
    const id = await upload(a.userId, OLD, 10);
    const d = await draft(a, []);
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    let commit!: () => void;
    const mayCommit = new Promise<void>((r) => (commit = r));
    // What DraftsService.update does: read the uploads FOR KEY SHARE, then write attachment_ids, in one transaction.
    const save = t.db.transaction().execute(async (trx) => {
      const found = await trx.selectFrom("uploads").select("id").where("id", "in", [id]).forKeyShare().execute();
      expect(found).toHaveLength(1);
      locked();
      await mayCommit;
      await trx.updateTable("drafts").set({ attachment_ids: [id] }).where("id", "=", d).execute();
    });
    await isLocked;
    const during = await purgeOrphanUploads(t.db);
    expect(during.removed.find((r) => r.userId === a.userId)).toBeUndefined();
    expect(during.skipped).toBeGreaterThanOrEqual(1);
    commit();
    await save;
    expect(await cleanup(a.userId)).toEqual({ uploads: 0, bytes: 0 });
    expect(await exists([id])).toEqual(new Set([id]));
  });

  it("a draft save that reaches the row while the cleanup holds it finds it deleted, never lists a deleted upload", async () => {
    const a = await user();
    const id = await upload(a.userId, OLD, 10);
    const d = await draft(a, []);
    let save: Promise<number> | undefined;
    const r = await purgeOrphanUploads(t.db, {
      afterLock: async (ids) => {
        if (!ids.includes(id)) return;
        // The save starts now and waits on the row lock (as checkRefs does); it then writes only what it found.
        save = t.db.transaction().execute(async (trx) => {
          const found = await trx.selectFrom("uploads").select("id").where("id", "in", [id]).forKeyShare().execute();
          if (found.length) await trx.updateTable("drafts").set({ attachment_ids: [id] }).where("id", "=", d).execute();
          return found.length;
        });
        for (let i = 0; ; i++) {
          const waiting = await sql<{ n: string }>`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(t.db);
          if (Number(waiting.rows[0]!.n) > 0) break;
          if (i > 200) throw new Error("the save never waited on the row lock");
          await new Promise((res) => setTimeout(res, 10));
        }
      },
    });
    expect(save).toBeDefined();
    expect(r.removed.find((x) => x.userId === a.userId)).toEqual({ tenantId: T, userId: a.userId, uploads: 1, bytes: 10 });
    expect(await save).toBe(0);
    expect(await exists([id])).toEqual(new Set());
    const row = await t.db.selectFrom("drafts").select("attachment_ids").where("id", "=", d).executeTakeFirstOrThrow();
    expect(row.attachment_ids).toEqual([]);
  });

  it("two cleanups at once remove each orphan once", async () => {
    const a = await user();
    const ids = await Promise.all([1, 2, 3, 4, 5].map((n) => upload(a.userId, OLD, n)));
    const [x, y] = await Promise.all([purgeOrphanUploads(t.db), purgeOrphanUploads(t.db)]);
    const mine = [...x.removed, ...y.removed].filter((r) => r.userId === a.userId);
    expect(mine.reduce((n, r) => n + r.uploads, 0)).toBe(5);
    expect(mine.reduce((n, r) => n + r.bytes, 0)).toBe(15);
    expect(await exists(ids)).toEqual(new Set());
  });

  it("finds the drafts listing an upload through the GIN index", async () => {
    await sql`analyze drafts`.execute(t.db);
    const plan = await t.db.transaction().execute(async (trx) => {
      await sql`set local enable_seqscan = off`.execute(trx);
      return sql<{ "QUERY PLAN": string }>`explain select 1 from drafts where attachment_ids && ${[randomUUID()]}::uuid[]`.execute(trx);
    });
    expect(plan.rows.map((r) => r["QUERY PLAN"]).join("\n")).toContain("drafts_attachment_ids");
  });
});
