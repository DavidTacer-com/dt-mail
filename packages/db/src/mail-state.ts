import { sql, type Kysely } from "kysely";
import { recordChanges, type ChangeInput } from "./changes.js";
import type { Database } from "./schema.js";

// Shared mail-state helpers (moved from the worker in TASK-013-1): the API's actions and the sync engine change the same
// rows, so they recompute derived flags and thread aggregates, take the per-mailbox thread lock and write change
// records the same way. Lock order everywhere: envelope mailbox lock → folder lock → thread lock → rows → change lock.

export interface MailboxRef {
  tenantId: string;
  mailboxId: string;
}

/**
 * Per-mailbox lock for everything that changes thread membership or aggregates. Lock order: envelope mailbox lock
 * (if taken) → this lock → row locks. Take it before touching `messages` rows in the same transaction.
 */
export const lockThreads = (trx: Kysely<Database>, mailboxId: string) =>
  sql`select pg_advisory_xact_lock(hashtextextended(${`threads:${mailboxId}`}, 0))`.execute(trx);

/**
 * Mailbox-wide lock between writers of locations (shared: envelope batches of any folder) and removers of locations
 * (exclusive: UIDVALIDITY reset, folder purge). Without it a removal could delete a message as "orphaned" while a
 * concurrent batch of another folder was giving it a new location (found in review round 1: the NOT EXISTS check
 * runs on the remover's snapshot). Lock order: mailbox lock before folder lock.
 */
export const lockMailboxShared = (trx: Kysely<Database>, mailboxId: string) =>
  sql`select pg_advisory_xact_lock_shared(hashtextextended(${`envelopes-mailbox:${mailboxId}`}, 0))`.execute(trx);
export const lockMailboxExclusive = (trx: Kysely<Database>, mailboxId: string) =>
  sql`select pg_advisory_xact_lock(hashtextextended(${`envelopes-mailbox:${mailboxId}`}, 0))`.execute(trx);

/** Messages per orphan-delete statement (see deleteOrphanMessages). */
const ORPHAN_CHUNK = 2000;

/**
 * Deletes the messages of the mailbox that no longer have any location (their folder was purged or reset, or they were
 * expunged); their ids. `candidates` limits the check to those messages (an expunge of one message must not scan the
 * whole mailbox).
 */
export async function deleteOrphanMessages(trx: Kysely<Database>, mailbox: MailboxRef, candidates?: readonly string[]): Promise<string[]> {
  if (candidates && !candidates.length) return [];
  const run = async (ids?: readonly string[]) => {
    let q = trx
      .deleteFrom("messages")
      .where("tenant_id", "=", mailbox.tenantId)
      .where("mailbox_id", "=", mailbox.mailboxId);
    if (ids) q = q.where(sql<boolean>`id = any(${[...ids]}::uuid[])`);
    const rows = await q
      .where(({ not, exists, selectFrom }) =>
        not(exists(selectFrom("message_locations").select("uid").whereRef("message_locations.message_id", "=", "messages.id"))),
      )
      .returning("id")
      .execute();
    return rows.map((r) => r.id);
  };
  if (!candidates) return run();
  // Every deleted message fires six foreign-key checks (locations, bodies, attachments, two draft links, pending moves): 70 000 in one
  // statement took 4.3 s idle and passed the 10 s statement timeout under load (TASK-012-1). Chunks keep each statement
  // short; the transaction stays one.
  const out: string[] = [];
  for (let i = 0; i < candidates.length; i += ORPHAN_CHUNK) out.push(...(await run(candidates.slice(i, i + ORPHAN_CHUNK))));
  return out;
}

/**
 * `messages.seen` = seen in every location; flagged / answered = in any; draft = in every location (a sent message
 * whose earlier version is still in Drafts under the same Message-ID is not a draft).
 */
export async function refreshDerivedFlags(trx: Kysely<Database>, messageIds: readonly string[]): Promise<string[]> {
  if (!messageIds.length) return [];
  // In chunks: a purge or reset of a folder whose messages also live elsewhere refreshes all of them (review round 1).
  if (messageIds.length > FLAG_CHUNK) {
    const out: string[] = [];
    for (let i = 0; i < messageIds.length; i += FLAG_CHUNK) out.push(...(await refreshDerivedFlags(trx, messageIds.slice(i, i + FLAG_CHUNK))));
    return out;
  }
  const rows = await sql<{ id: string }>`
    update messages m set
      seen = agg.seen, flagged = agg.flagged, answered = agg.answered, draft = agg.draft, updated_at = now()
    from (
      select message_id, bool_and(seen) as seen, bool_or(flagged) as flagged,
             bool_or(answered) as answered, bool_and(draft) as draft
      from message_locations where message_id = any(${messageIds}::uuid[]) group by message_id
    ) agg
    where m.id = agg.message_id
      and (m.seen, m.flagged, m.answered, m.draft) is distinct from (agg.seen, agg.flagged, agg.answered, agg.draft)
    returning m.id`.execute(trx);
  return rows.rows.map((r) => r.id);
}

/** Threads refreshed or deleted per statement (`refreshThreads`). */
const THREAD_CHUNK = 500;
/** Messages whose derived flags are recomputed per statement (`refreshDerivedFlags`). */
const FLAG_CHUNK = 5000;

/**
 * Rules version of the thread list columns (`threads.aggregate_version`). 1 (ADR-063): drafts never set the sort time or
 * the snippet. Raise it when the rules change; the worker recomputes older rows in batches (`rebuildThreadAggregates`).
 */
export const THREAD_AGGREGATE_VERSION = 1;

/** Threads whose list columns were recomputed, and threads deleted because no message was left. */
export interface ThreadRefresh {
  upserted: string[];
  deleted: string[];
}

/**
 * Recomputes the list columns of the given threads from their messages and deletes threads left without messages.
 * Call with the thread lock held (`lockThreads`). The caller records the returned ids as change records
 * (`recordMailChanges`, last in its transaction).
 */
export async function refreshThreads(trx: Kysely<Database>, mailbox: MailboxRef, threadIds: readonly string[]): Promise<ThreadRefresh> {
  if (!threadIds.length) return { upserted: [], deleted: [] };
  const ids = [...new Set(threadIds)];
  // Emptied threads first: a purge or reset that empties every thread then runs no aggregate update at all (TASK-012-1
  // flake: the update over 70 threads whose 70 000 messages were just deleted took 0.4 s, all of it JIT compilation).
  // In chunks too: each deleted thread fires the `messages.thread_id` and `thread_refs` key actions (review round 1: a purge
  // of single-message threads deletes as many threads as messages).
  const deleted: string[] = [];
  for (let i = 0; i < ids.length; i += THREAD_CHUNK) {
    const r = await sql<{ id: string }>`delete from threads t where t.id = any(${ids.slice(i, i + THREAD_CHUNK)}::uuid[]) and t.mailbox_id = ${mailbox.mailboxId}
      and not exists (select 1 from messages m where m.thread_id = t.id) returning t.id`.execute(trx);
    deleted.push(...r.rows.map((x) => x.id));
  }
  const gone = new Set(deleted);
  const rest = ids.filter((id) => !gone.has(id));
  const upserted: string[] = [];
  if (!rest.length) return { upserted, deleted };
  // The planner estimates this statement from table statistics, which still count rows deleted earlier in the same
  // transaction, and the per-thread subqueries (participants over jsonb_array_elements) make the estimate large: above
  // jit_above_cost Postgres compiles it with LLVM first — pure CPU, 0.4 s idle, seconds under load, for a statement that
  // touches a few rows. JIT stays off for it (restored afterwards; the caller's transaction is otherwise unchanged), and
  // the threads go in chunks so one statement stays short however many threads a step touches.
  const previous = (await sql<{ jit: string }>`select current_setting('jit') as jit`.execute(trx)).rows[0]!.jit;
  await sql`select set_config('jit', 'off', true)`.execute(trx);
  for (let i = 0; i < rest.length; i += THREAD_CHUNK) {
    const chunk = rest.slice(i, i + THREAD_CHUNK);
    const updated = await sql<{ id: string }>`
      update threads t set
        message_count = agg.c,
        unread_count = agg.u,
        first_message_at = agg.f,
        last_message_at = agg.l,
        last_draft_at = agg.d,
        aggregate_version = ${THREAD_AGGREGATE_VERSION},
        has_attachments = agg.att,
        flagged = agg.fl,
        -- Drafts never take over the list (ADR-063): the newest non-draft message's snippet; a thread with only drafts
        -- shows its newest draft's.
        snippet = (select m.snippet from messages m where m.thread_id = t.id and m.snippet is not null
                     and (not m.draft or agg.nd = 0)
                   order by m.received_at desc, m.id limit 1),
        participants = coalesce((
          select jsonb_agg(p.addr order by p.last desc) from (
            select addr, last from (
              select distinct on (lower(e.addr->>'address')) e.addr as addr, m.received_at as last
              from messages m, jsonb_array_elements(m.from_addrs) as e(addr)
              where m.thread_id = t.id
              order by lower(e.addr->>'address'), m.received_at desc
            ) d order by last desc limit 10
          ) p), '[]'::jsonb),
        updated_at = now()
      from (
        select thread_id, count(*)::int as c, (count(*) filter (where not seen))::int as u,
               min(received_at) as f,
               -- The sort time follows the newest message that is not a draft (a sent reply bumps, a saved draft does not).
               coalesce(max(received_at) filter (where not draft), max(received_at)) as l,
               max(received_at) filter (where draft) as d, (count(*) filter (where not draft))::int as nd,
               bool_or(has_attachments) as att, bool_or(flagged) as fl
        from messages where thread_id = any(${chunk}::uuid[]) group by thread_id
      ) agg
      where t.id = agg.thread_id and t.mailbox_id = ${mailbox.mailboxId}
      returning t.id`.execute(trx);
    upserted.push(...updated.rows.map((r) => r.id));
  }
  await sql`select set_config('jit', ${previous}, true)`.execute(trx);
  return { upserted, deleted };
}

/** Threads of the given messages (for callers that change messages and then refresh). One array parameter. */
export async function threadsOf(trx: Kysely<Database>, mailbox: MailboxRef, messageIds: readonly string[]): Promise<string[]> {
  if (!messageIds.length) return [];
  const rows = await sql<{ thread_id: string }>`
    select distinct thread_id from messages
    where mailbox_id = ${mailbox.mailboxId} and id = any(${[...messageIds]}::uuid[]) and thread_id is not null`.execute(trx);
  return rows.rows.map((r) => r.thread_id);
}

/** What a sync step changed, by entity id (`GET /api/v1/sync` change records, ADR-013). */
export interface MailChanges {
  messageUpserts?: readonly string[];
  messageDeletes?: readonly string[];
  threadUpserts?: readonly string[];
  threadDeletes?: readonly string[];
  labelUpserts?: readonly string[];
  labelDeletes?: readonly string[];
}

/**
 * Records the change records of one sync step for the mailbox's user, inside the step's transaction (same commit as the
 * data change). Call it last: it takes the per-user change lock, which is held until commit (lock order: envelope
 * mailbox lock → folder lock → thread lock → rows → per-user change lock). Deletes go after upserts, so an entity that
 * is both upserted and deleted in one step ends deleted.
 */
export async function recordMailChanges(trx: Kysely<Database>, mailbox: MailboxRef, changes: MailChanges): Promise<void> {
  const entries: [ChangeInput["entity"], ChangeInput["op"], readonly string[] | undefined][] = [
    ["label", "upsert", changes.labelUpserts],
    ["thread", "upsert", changes.threadUpserts],
    ["message", "upsert", changes.messageUpserts],
    ["message", "delete", changes.messageDeletes],
    ["thread", "delete", changes.threadDeletes],
    ["label", "delete", changes.labelDeletes],
  ];
  if (!entries.some(([, , ids]) => ids?.length)) return;
  const owner = await trx
    .selectFrom("mailboxes")
    .select("user_id")
    .where("id", "=", mailbox.mailboxId)
    .where("tenant_id", "=", mailbox.tenantId)
    .executeTakeFirst();
  if (!owner) return; // mailbox deleted meanwhile: its rows go with it (cascade), nobody to tell
  const records: ChangeInput[] = [];
  for (const [entity, op, ids] of entries) {
    for (const entityId of new Set(ids ?? [])) records.push({ tenantId: mailbox.tenantId, userId: owner.user_id, entity, entityId, op });
  }
  await recordChanges(trx, records);
}

export type WritableFlag = "\\Seen" | "\\Flagged";

/** Removes these pending flag rows in one statement (a revert of a "mark all as read" covers thousands, TASK-045). */
export async function deletePending(trx: Kysely<Database>, rows: readonly { folderId: string; uid: string; flag: WritableFlag }[]): Promise<void> {
  if (!rows.length) return;
  await sql`delete from pending_flag_ops p
    using unnest(${rows.map((r) => r.folderId)}::uuid[], ${rows.map((r) => r.uid)}::bigint[], ${rows.map((r) => r.flag)}::text[]) as v(folder_id, uid, flag)
    where p.folder_id = v.folder_id and p.uid = v.uid and p.flag = v.flag`.execute(trx);
}

/** One flag of one location set to a value (`uid` as a decimal string, as pg returns bigint). */
export interface FlagChange {
  folderId: string;
  uid: string;
  flag: WritableFlag;
  value: boolean;
}

const COLUMN: Record<WritableFlag, "seen" | "flagged"> = { "\\Seen": "seen", "\\Flagged": "flagged" };

/**
 * A user's flag change (TASK-013-1, ADR-031), applied locally in the caller's transaction: the locations' flags, a
 * `pending_flag_ops` row per changed flag (the worker writes it to IMAP; the sync leaves it alone until then; the first
 * `previous` is kept when the flag changes again before the write-back), derived message flags, thread aggregates and
 * change records. Only locations whose flag differs change. Returns the changes made with their previous values, and
 * the messages and threads touched. Takes the thread lock of every mailbox involved, in id order.
 * `pending: false` (the worker's revert): no pending row, and an existing one for that flag is removed.
 */
export async function applyLocalFlagChanges(
  trx: Kysely<Database>,
  tenantId: string,
  changes: readonly FlagChange[],
  options: { pending?: boolean } = {},
): Promise<{ applied: (FlagChange & { previous: boolean; mailboxId: string; messageId: string })[]; messageIds: string[]; threadIds: string[] }> {
  const pending = options.pending ?? true;
  if (!changes.length) return { applied: [], messageIds: [], threadIds: [] };
  const folders = [...new Set(changes.map((c) => c.folderId))];
  const mailboxes = await trx.selectFrom("folders").select(["id", "mailbox_id"]).where("tenant_id", "=", tenantId).where("id", "in", folders).execute();
  const mailboxOf = new Map(mailboxes.map((f) => [f.id, f.mailbox_id]));
  for (const mb of [...new Set(mailboxes.map((f) => f.mailbox_id))].sort()) await lockThreads(trx, mb);
  const applied: (FlagChange & { previous: boolean; mailboxId: string; messageId: string })[] = [];
  for (const flag of ["\\Seen", "\\Flagged"] as const) {
    const col = COLUMN[flag];
    const part = changes.filter((c) => c.flag === flag && mailboxOf.has(c.folderId));
    if (!part.length) continue;
    const rows = await sql<{ folder_id: string; uid: string; message_id: string; previous: boolean; value: boolean }>`
      with v as (
        select unnest(${part.map((c) => c.folderId)}::uuid[]) as folder_id, unnest(${part.map((c) => c.uid)}::bigint[]) as uid,
               unnest(${part.map((c) => c.value)}::boolean[]) as value
      ), old as (
        select l.folder_id, l.uid, l.message_id, l.${sql.ref(col)} as previous, v.value
        from message_locations l join v on v.folder_id = l.folder_id and v.uid = l.uid
        where l.tenant_id = ${tenantId} and l.${sql.ref(col)} is distinct from v.value
        for update of l
      ), upd as (
        update message_locations l set ${sql.ref(col)} = old.value, updated_at = now()
        from old where l.folder_id = old.folder_id and l.uid = old.uid
        returning l.folder_id
      )
      select old.folder_id, old.uid::text as uid, old.message_id, old.previous, old.value from old`.execute(trx);
    for (const r of rows.rows) {
      applied.push({ folderId: r.folder_id, uid: r.uid, flag, value: r.value, previous: r.previous, mailboxId: mailboxOf.get(r.folder_id)!, messageId: r.message_id });
    }
  }
  if (!applied.length) return { applied, messageIds: [], threadIds: [] };
  if (pending) {
    await sql`
      insert into pending_flag_ops (folder_id, uid, flag, tenant_id, mailbox_id, message_id, value, previous)
      select * from unnest(${applied.map((a) => a.folderId)}::uuid[], ${applied.map((a) => a.uid)}::bigint[], ${applied.map((a) => a.flag)}::text[],
        ${applied.map(() => tenantId)}::uuid[], ${applied.map((a) => a.mailboxId)}::uuid[], ${applied.map((a) => a.messageId)}::uuid[],
        ${applied.map((a) => a.value)}::boolean[], ${applied.map((a) => a.previous)}::boolean[])
      on conflict (folder_id, uid, flag) do update set value = excluded.value, created_at = now()`.execute(trx);
  } else {
    await deletePending(trx, applied);
  }
  const messageIds = [...new Set(applied.map((a) => a.messageId))];
  await refreshDerivedFlags(trx, messageIds);
  const threadIds: string[] = [];
  const records: [MailboxRef, MailChanges][] = [];
  for (const mb of [...new Set(applied.map((a) => a.mailboxId))].sort()) {
    const ref = { tenantId, mailboxId: mb };
    const mine = [...new Set(applied.filter((a) => a.mailboxId === mb).map((a) => a.messageId))];
    const refreshed = await refreshThreads(trx, ref, await threadsOf(trx, ref, mine));
    threadIds.push(...refreshed.upserted);
    records.push([ref, { messageUpserts: mine, threadUpserts: refreshed.upserted, threadDeletes: refreshed.deleted }]);
  }
  // Last: the per-user change lock comes after every row this transaction touches.
  for (const [ref, changes] of records) await recordMailChanges(trx, ref, changes);
  return { applied, messageIds, threadIds };
}
