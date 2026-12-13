import { sql, type Kysely, type RawBuilder } from "kysely";
import { recordChanges, type ChangeInput } from "./changes.js";
import type { Database, MailAddress, ReplyNudgeReason } from "./schema.js";

// Reply reminders (TASK-064, ADR-082). The worker's pass (`apps/worker/src/nudges`) reads the candidates here, judges
// each once (`nudgeSkipReason` of @dt-mail/core) and stores the verdict; the api lists the active rows and dismisses them.
//
// A candidate is the newest non-draft message of a conversation that:
// - is the user's own: it has a location in a Sent folder of its mailbox (the main one or a further one, ADR-075);
// - is between `nudge_days` and `nudge_days + NUDGE_GRACE_DAYS` days old (the window keeps the pass bounded and still
//   catches up after a worker outage of up to two days; older mail is never nudged, also not when the feature starts);
// - belongs to an active user with reminders on and an active mailbox;
// - is in a conversation with no non-draft message in Trash or Spam;
// - has no `reply_nudges` row yet (once per message).
// The pass walks `threads_mailbox_list` per mailbox (a range of `last_message_at`) and is capped at `batch` rows.

/** Mail older than its due time by more than this is never nudged (worker outage catch-up). */
export const NUDGE_GRACE_DAYS = 2;
/** An active reminder nobody acted on goes after this many days. */
export const NUDGE_KEEP_DAYS = 14;
/** Candidates judged per pass. */
export const NUDGE_BATCH = 500;

export interface NudgeCandidateRow {
  message_id: string;
  tenant_id: string;
  user_id: string;
  mailbox_id: string;
  thread_id: string;
  received_at: Date;
  subject: string | null;
  to_addrs: MailAddress[];
  cc_addrs: MailAddress[];
  bcc_addrs: MailAddress[];
  /** Senders of the newest earlier non-draft message of the conversation, null when the user started it. */
  answered_from: MailAddress[] | null;
}

/**
 * True when the conversation of message `m` no longer waits for an answer: a newer non-draft message came, or one of its
 * non-draft messages is in Trash or Spam. `m` is an alias of `messages` with `id`, `thread_id`, `mailbox_id` and
 * `received_at`.
 */
export function nudgeGone(m: string): RawBuilder<boolean> {
  const a = sql.ref(m);
  return sql<boolean>`(
    exists (select 1 from messages o where o.thread_id = ${a}.thread_id and o.mailbox_id = ${a}.mailbox_id and not o.draft
      and (o.received_at, o.id) > (${a}.received_at, ${a}.id))
    or exists (select 1 from messages o join message_locations l on l.message_id = o.id join folders f on f.id = l.folder_id
      where o.thread_id = ${a}.thread_id and o.mailbox_id = ${a}.mailbox_id and not o.draft and f.special_use in ('trash', 'junk')))`;
}

/** Messages to judge now, oldest due first (see the module comment). */
export async function nudgeCandidates(db: Kysely<Database>, batch = NUDGE_BATCH): Promise<NudgeCandidateRow[]> {
  const rows = await sql<NudgeCandidateRow>`
    select m.id as message_id, m.tenant_id, mb.user_id, m.mailbox_id, m.thread_id, m.received_at, m.subject,
      m.to_addrs, m.cc_addrs, m.bcc_addrs,
      (select p.from_addrs from messages p
        where p.thread_id = t.id and p.mailbox_id = t.mailbox_id and not p.draft and p.id <> m.id
        order by p.received_at desc, p.id desc limit 1) as answered_from
    from users u
    join mailboxes mb on mb.tenant_id = u.tenant_id and mb.user_id = u.id and mb.status = 'active'
    join threads t on t.tenant_id = mb.tenant_id and t.mailbox_id = mb.id
      and t.last_message_at <= now() - make_interval(days => u.nudge_days)
      and t.last_message_at > now() - make_interval(days => u.nudge_days + ${NUDGE_GRACE_DAYS})
    cross join lateral (
      select x.id, x.tenant_id, x.mailbox_id, x.thread_id, x.received_at, x.subject, x.to_addrs, x.cc_addrs, x.bcc_addrs
      from messages x where x.thread_id = t.id and x.mailbox_id = t.mailbox_id and not x.draft
      order by x.received_at desc, x.id desc limit 1) m
    where u.status = 'active' and u.nudge_days > 0
      and exists (select 1 from message_locations l join folders f on f.id = l.folder_id
        where l.message_id = m.id and f.mailbox_id = m.mailbox_id and f.special_use = 'sent' and f.missing_since is null)
      and not ${nudgeGone("m")}
      and not exists (select 1 from reply_nudges n where n.message_id = m.id)
    order by t.last_message_at, m.id
    limit ${batch}`.execute(db);
  return rows.rows;
}

export interface NudgeVerdict {
  candidate: NudgeCandidateRow;
  /** null: shown. */
  reason: ReplyNudgeReason | null;
}

/**
 * Stores the verdicts (a row per message; a message judged meanwhile by another worker keeps its row) and records a
 * thread change for every new active reminder, so open clients refetch. Returns how many became active and skipped.
 */
export async function storeNudgeVerdicts(db: Kysely<Database>, verdicts: readonly NudgeVerdict[]): Promise<{ active: number; skipped: number }> {
  if (!verdicts.length) return { active: 0, skipped: 0 };
  return db.transaction().execute(async (trx) => {
    const inserted = await trx
      .insertInto("reply_nudges")
      .values(
        verdicts.map(({ candidate: c, reason }) => ({
          tenant_id: c.tenant_id,
          user_id: c.user_id,
          mailbox_id: c.mailbox_id,
          message_id: c.message_id,
          state: reason ? ("skipped" as const) : ("active" as const),
          reason,
          sent_at: c.received_at,
          due_at: sql<Date>`now()`,
        })),
      )
      .onConflict((oc) => oc.column("message_id").doNothing())
      .returning(["message_id", "state"])
      .execute();
    const activeIds = new Set(inserted.filter((r) => r.state === "active").map((r) => r.message_id));
    const changes: ChangeInput[] = verdicts
      .filter((v) => activeIds.has(v.candidate.message_id))
      .map(({ candidate: c }) => ({ tenantId: c.tenant_id, userId: c.user_id, entity: "thread", entityId: c.thread_id, op: "upsert" }));
    await recordChanges(trx, changes);
    return { active: activeIds.size, skipped: inserted.length - activeIds.size };
  });
}

/**
 * Clears active reminders that no longer wait for an answer (`nudgeGone`), whose message lost its conversation, whose
 * user turned reminders off, or older than `NUDGE_KEEP_DAYS`. Records a thread change for each (open clients refetch).
 * The api's list applies the same checks, so this only keeps the active set small. Returns how many were cleared.
 */
export async function clearStaleNudges(db: Kysely<Database>, batch = 1000): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const rows = await sql<{ id: string; tenant_id: string; user_id: string; thread_id: string | null }>`
      update reply_nudges n set state = 'cleared', updated_at = now()
      from messages m, users u
      where n.id in (
        select n2.id from reply_nudges n2
        join users u2 on u2.id = n2.user_id
        join messages m2 on m2.id = n2.message_id
        where n2.state = 'active' and (
          u2.nudge_days = 0 or n2.due_at < now() - make_interval(days => ${NUDGE_KEEP_DAYS})
          or m2.thread_id is null or ${nudgeGone("m2")})
        order by n2.id limit ${batch}
        for update of n2 skip locked)
      and m.id = n.message_id and u.id = n.user_id
      returning n.id, n.tenant_id, n.user_id, m.thread_id`.execute(trx);
    await recordChanges(
      trx,
      rows.rows.filter((r) => r.thread_id).map((r) => ({ tenantId: r.tenant_id, userId: r.user_id, entity: "thread" as const, entityId: r.thread_id!, op: "upsert" as const })),
    );
    return rows.rows.length;
  });
}

/**
 * Dismisses the user's active reminders of these conversations (the user closed one, or archived, deleted, marked as
 * spam or moved the conversation), or of all their conversations (`threadIds` null: reminders turned off). Records a
 * thread change for each. Returns the threads whose reminder went.
 */
export async function dismissNudges(
  db: Kysely<Database>,
  who: { tenantId: string; userId: string },
  where: { threadIds: readonly string[] } | { nudgeId: string } | "all",
  state: "dismissed" | "cleared" = "dismissed",
): Promise<string[]> {
  if (typeof where === "object" && "threadIds" in where && !where.threadIds.length) return [];
  if (!db.isTransaction) return db.transaction().execute((trx) => dismissNudges(trx, who, where, state));
  const filter =
    where === "all" ? sql`true` : "threadIds" in where ? sql`m.thread_id = any(${[...where.threadIds]}::uuid[])` : sql`n.id = ${where.nudgeId}::uuid`;
  const rows = await sql<{ thread_id: string | null }>`
    update reply_nudges n set state = ${state}, updated_at = now()
    from messages m
    where m.id = n.message_id and n.tenant_id = ${who.tenantId} and n.user_id = ${who.userId} and n.state = 'active' and ${filter}
    returning m.thread_id`.execute(db);
  const threadIds = [...new Set(rows.rows.map((r) => r.thread_id).filter((t): t is string => !!t))];
  await recordChanges(
    db,
    threadIds.map((id) => ({ tenantId: who.tenantId, userId: who.userId, entity: "thread" as const, entityId: id, op: "upsert" as const })),
  );
  return threadIds;
}
