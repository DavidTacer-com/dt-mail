import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, migrateToLatest, THREAD_AGGREGATE_VERSION } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rebuildThreadAggregates } from "./aggregates.js";

// TASK-018f backfill (ADR-063): threads whose sort time and snippet were taken from a draft before the fix are
// recomputed in resumable batches; threads without a draft only get the version. Synthetic rows only.

let t: TestDatabase;
const logs: Record<string, unknown>[] = [];
const deps = () => ({ db: t.db, log: (e: Record<string, unknown>) => logs.push(e) });
const day = 86_400_000;
const base = Date.UTC(2026, 10, 1);

beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

/** A thread stored as the old rules left it: sort time and snippet of its newest message, drafts included. */
async function oldThread(mailboxId: string, msgs: { at: number; draft?: boolean; snippet: string }[]): Promise<string> {
  const newest = [...msgs].sort((a, b) => b.at - a.at)[0]!;
  const th = await t.db
    .insertInto("threads")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, last_message_at: new Date(base + newest.at * day), snippet: newest.snippet, message_count: msgs.length })
    .returning("id")
    .executeTakeFirstOrThrow();
  for (const m of msgs) {
    await t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, identity_key: `m:${randomUUID()}`, received_at: new Date(base + m.at * day), size: 1, draft: m.draft ?? false, snippet: m.snippet, thread_id: th.id })
      .execute();
  }
  return th.id;
}

const row = (id: string) => t.db.selectFrom("threads").select(["last_message_at", "snippet", "last_draft_at", "aggregate_version"]).where("id", "=", id).executeTakeFirstOrThrow();
const threadChanges = (ids: string[]) => t.db.selectFrom("changes").select("entity_id").where("entity", "=", "thread").where("entity_id", "in", ids).execute();

describe("rebuildThreadAggregates", () => {
  it("recomputes threads a draft had bumped, in batches, records only real changes, and is done after one pass", async () => {
    const mailboxId = await createTestMailbox(t.db);
    const bumped = await oldThread(mailboxId, [{ at: 1, snippet: "Pozdravljeni" }, { at: 9, draft: true, snippet: "Dne 1. nov. je Bor napisal:" }]);
    const plain = await oldThread(mailboxId, [{ at: 2, snippet: "Račun" }]);
    const onlyDraft = await oldThread(mailboxId, [{ at: 5, draft: true, snippet: "Osnutek" }]);
    const ids = [bumped, plain, onlyDraft];

    let total = 0;
    for (let i = 0; i < 3; i++) total += (await rebuildThreadAggregates(deps(), mailboxId, { limit: 1 })).scanned;
    expect(total).toBe(3); // one thread per batch: resumable from the rows themselves
    expect(await rebuildThreadAggregates(deps(), mailboxId, { limit: 1 })).toEqual({ scanned: 0, changed: 0 });

    expect(await row(bumped)).toEqual({ last_message_at: new Date(base + 1 * day), snippet: "Pozdravljeni", last_draft_at: new Date(base + 9 * day), aggregate_version: THREAD_AGGREGATE_VERSION });
    expect(await row(plain)).toMatchObject({ last_message_at: new Date(base + 2 * day), snippet: "Račun", last_draft_at: null, aggregate_version: THREAD_AGGREGATE_VERSION });
    expect(await row(onlyDraft)).toMatchObject({ last_message_at: new Date(base + 5 * day), snippet: "Osnutek", last_draft_at: new Date(base + 5 * day) });
    // Only the thread whose list columns changed is told to the clients.
    expect((await threadChanges(ids)).map((c) => c.entity_id)).toEqual([bumped]);
    expect(JSON.stringify(logs)).not.toContain("Pozdravljeni"); // counts only, never snippet text
  });

  it("another mailbox's threads are left for that mailbox's own run", async () => {
    const a = await createTestMailbox(t.db);
    const b = await createTestMailbox(t.db);
    const other = await oldThread(b, [{ at: 1, snippet: "x" }, { at: 3, draft: true, snippet: "y" }]);
    await rebuildThreadAggregates(deps(), a);
    expect(await row(other)).toMatchObject({ snippet: "y", aggregate_version: 0 });
    expect((await rebuildThreadAggregates(deps(), b)).changed).toBe(1);
    expect(await row(other)).toMatchObject({ snippet: "x", aggregate_version: THREAD_AGGREGATE_VERSION });
  });
});
