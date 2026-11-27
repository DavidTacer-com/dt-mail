import { randomUUID } from "node:crypto";
import { sql, type Database, type Kysely, type MailAddress } from "@dt-mail/db";
import type { MailboxRef } from "../folders/store.js";
import { normalizeSubject } from "./subject.js";

/** Subject fallback window around a thread's last message (architecture §4.5). */
export const SUBJECT_WINDOW_DAYS = 30;
const CHUNK = 500;

/**
 * Per-mailbox lock for everything that changes thread membership or aggregates. Lock order: envelope mailbox lock
 * (if taken) → this lock → row locks. Take it before touching `messages` rows in the same transaction.
 */
export const lockThreads = (trx: Kysely<Database>, mailboxId: string) =>
  sql`select pg_advisory_xact_lock(hashtextextended(${`threads:${mailboxId}`}, 0))`.execute(trx);

export interface ThreadingResult {
  /** Messages given a thread. */
  threaded: number;
  /** Threads merged into another (a message linked two conversations). */
  merged: number;
}

interface Unthreaded {
  id: string;
  message_id_hdr: string | null;
  in_reply_to: string | null;
  references: string[];
  subject: string | null;
  from_addrs: MailAddress[];
  to_addrs: MailAddress[];
  cc_addrs: MailAddress[];
  received_at: Date;
}

/**
 * Gives every message of the mailbox without a thread its thread (architecture §4.5, RFC 5256-style):
 * 1. any of its Message-ID, In-Reply-To or References already known to a thread (`thread_refs`) → that thread; if they
 *    point at several threads, those are merged into the oldest (a reply that arrived before its parent, then the link);
 * 2. otherwise the same normalised subject, a thread whose messages lie within 30 days, and a shared address (a sender
 *    of the thread among the message's From/To/Cc) → that thread;
 * 3. otherwise a new thread.
 * All its ids are recorded for later arrivals. Threads never span mailboxes. Then the aggregates of every touched
 * thread (and of the threads of `touched` messages, e.g. after flag changes) are recomputed.
 * Chunks of 500 messages, oldest first, one transaction each under the per-mailbox thread lock; a chunk is resolved in
 * memory after a few bulk reads, then written with bulk statements (10k messages in seconds, not one round trip each).
 */
export async function threadMessages(
  db: Kysely<Database>,
  mailbox: MailboxRef,
  options: { touched?: readonly string[] } = {},
): Promise<ThreadingResult> {
  const result: ThreadingResult = { threaded: 0, merged: 0 };
  let touched = [...(options.touched ?? [])];
  for (;;) {
    const done = await db.transaction().execute(async (trx) => {
      await lockThreads(trx, mailbox.mailboxId);
      const batch: Unthreaded[] = await trx
        .selectFrom("messages")
        .select(["id", "message_id_hdr", "in_reply_to", "references", "subject", "from_addrs", "to_addrs", "cc_addrs", "received_at"])
        .where("tenant_id", "=", mailbox.tenantId)
        .where("mailbox_id", "=", mailbox.mailboxId)
        .where("thread_id", "is", null)
        .orderBy("received_at")
        .orderBy("id")
        .limit(CHUNK)
        .execute();
      const changed = new Set<string>(batch.length ? await threadChunk(trx, mailbox, batch, result) : []);
      if (touched.length) {
        for (const id of await threadsOf(trx, touched)) changed.add(id);
        touched = [];
      }
      await refreshThreads(trx, [...changed]);
      return batch.length < CHUNK;
    });
    if (done) return result;
  }
}

interface ThreadState {
  /** Order of creation: existing threads by created_at, new ones after them. */
  order: number;
  isNew: boolean;
  subject: string;
  first: number;
  last: number;
  senders: Set<string>;
}

const idsOf = (m: Unthreaded) => [...new Set([m.message_id_hdr, m.in_reply_to, ...m.references].filter((x): x is string => Boolean(x)))];

/** Resolves and writes one chunk; returns the ids of the threads it touched. */
async function threadChunk(trx: Kysely<Database>, mailbox: MailboxRef, batch: Unthreaded[], result: ThreadingResult): Promise<string[]> {
  const day = 86_400_000;
  const window = SUBJECT_WINDOW_DAYS * day;
  const allIds = [...new Set(batch.flatMap(idsOf))];
  const subjects = [...new Set(batch.map((m) => normalizeSubject(m.subject)).filter(Boolean))];
  const times = batch.map((m) => m.received_at.getTime());
  const minT = Math.min(...times) - window;
  const maxT = Math.max(...times) + window;

  // Bulk reads: known refs, and threads that could match by subject.
  const refMap = new Map<string, string>();
  for (let i = 0; i < allIds.length; i += 5000) {
    const rows = await trx
      .selectFrom("thread_refs")
      .select(["ref_id", "thread_id"])
      .where("mailbox_id", "=", mailbox.mailboxId)
      .where("ref_id", "in", allIds.slice(i, i + 5000))
      .execute();
    for (const r of rows) refMap.set(r.ref_id, r.thread_id);
  }
  const state = new Map<string, ThreadState>();
  const known = new Set(refMap.values());
  const subjectRows = subjects.length
    ? await trx
        .selectFrom("threads")
        .select("id")
        .where("mailbox_id", "=", mailbox.mailboxId)
        .where("subject_norm", "in", subjects)
        .where("last_message_at", ">=", new Date(minT))
        .where("first_message_at", "<=", new Date(maxT))
        .execute()
    : [];
  for (const r of subjectRows) known.add(r.id);
  if (known.size) {
    const rows = await trx
      .selectFrom("threads")
      .select(["id", "subject_norm", "first_message_at", "last_message_at", "created_at"])
      .where("id", "in", [...known])
      .orderBy("created_at")
      .orderBy("id")
      .execute();
    rows.forEach((r, i) =>
      state.set(r.id, {
        order: i,
        isNew: false,
        subject: r.subject_norm,
        first: r.first_message_at?.getTime() ?? Infinity,
        last: r.last_message_at?.getTime() ?? -Infinity,
        senders: new Set(),
      }),
    );
    const senders = await sql<{ thread_id: string; address: string }>`
      select distinct m.thread_id, lower(e.addr->>'address') as address
      from messages m, jsonb_array_elements(m.from_addrs) as e(addr)
      where m.thread_id = any(${[...known]}::uuid[])`.execute(trx);
    for (const r of senders.rows) state.get(r.thread_id)?.senders.add(r.address);
  }

  // In-memory resolution, oldest message first.
  const alias = new Map<string, string>(); // merged thread → thread it went into
  const resolve = (id: string) => {
    let x = id;
    while (alias.has(x)) x = alias.get(x)!;
    return x;
  };
  const assignment = new Map<string, string>(); // message → thread (before alias resolution)
  let order = state.size;
  for (const m of batch) {
    const ids = idsOf(m);
    const subject = normalizeSubject(m.subject);
    const at = m.received_at.getTime();
    let found = [...new Set(ids.map((r) => refMap.get(r)).filter((x): x is string => Boolean(x)).map(resolve))];
    if (!found.length && subject) {
      const addresses = new Set([...m.from_addrs, ...m.to_addrs, ...m.cc_addrs].map((a) => a.address));
      let best: string | null = null;
      for (const [id, s] of state) {
        if (alias.has(id) || s.subject !== subject || s.last < at - window || s.first > at + window) continue;
        if (![...s.senders].some((a) => addresses.has(a))) continue;
        if (!best || s.last > state.get(best)!.last) best = id;
      }
      if (best) found = [best];
    }
    let target: string;
    if (!found.length) {
      target = randomUUID();
      state.set(target, { order: order++, isNew: true, subject, first: at, last: at, senders: new Set() });
    } else {
      found.sort((a, b) => state.get(a)!.order - state.get(b)!.order);
      target = found[0]!;
      for (const other of found.slice(1)) {
        alias.set(other, target);
        const o = state.get(other)!;
        const t = state.get(target)!;
        t.first = Math.min(t.first, o.first);
        t.last = Math.max(t.last, o.last);
        for (const a of o.senders) t.senders.add(a);
        if (!t.subject) t.subject = o.subject;
        result.merged++;
      }
    }
    const t = state.get(target)!;
    t.first = Math.min(t.first, at);
    t.last = Math.max(t.last, at);
    for (const a of m.from_addrs) t.senders.add(a.address);
    if (!t.subject && subject) t.subject = subject;
    for (const r of ids) if (!refMap.has(r) || resolve(refMap.get(r)!) !== target) refMap.set(r, target);
    assignment.set(m.id, target);
    result.threaded++;
  }

  // Bulk writes.
  const live = [...state.entries()].filter(([id]) => !alias.has(id));
  const created = live.filter(([, s]) => s.isNew);
  if (created.length) {
    await trx
      .insertInto("threads")
      .values(
        created.map(([id, s]) => ({
          id,
          tenant_id: mailbox.tenantId,
          mailbox_id: mailbox.mailboxId,
          subject_norm: s.subject,
          first_message_at: new Date(s.first),
          last_message_at: new Date(s.last),
        })),
      )
      .execute();
  }
  const mergedExisting = [...alias.keys()].filter((id) => !state.get(id)!.isNew);
  for (const other of mergedExisting) {
    const into = resolve(other);
    await trx.updateTable("messages").set({ thread_id: into }).where("thread_id", "=", other).execute();
    await trx.updateTable("thread_refs").set({ thread_id: into }).where("thread_id", "=", other).execute();
  }
  if (mergedExisting.length) await trx.deleteFrom("threads").where("id", "in", mergedExisting).execute();
  const fillSubject = live.filter(([, s]) => !s.isNew && s.subject).map(([id, s]) => ({ id, s: s.subject }));
  for (const f of fillSubject) {
    await trx.updateTable("threads").set({ subject_norm: f.s }).where("id", "=", f.id).where("subject_norm", "=", "").execute();
  }
  const pairs = [...assignment].map(([message, thread]) => [message, resolve(thread)] as const);
  await sql`
    update messages m set thread_id = v.thread_id::uuid
    from (select unnest(${pairs.map((p) => p[0])}::uuid[]) as id, unnest(${pairs.map((p) => p[1])}::uuid[]) as thread_id) v
    where m.id = v.id`.execute(trx);
  const chunkIds = new Set(allIds);
  const refs = [...refMap].filter(([ref]) => chunkIds.has(ref)).map(([ref, thread]) => [ref, resolve(thread)] as const);
  for (let i = 0; i < refs.length; i += 5000) {
    const part = refs.slice(i, i + 5000);
    await trx
      .insertInto("thread_refs")
      .values(part.map(([ref_id, thread_id]) => ({ mailbox_id: mailbox.mailboxId, ref_id, tenant_id: mailbox.tenantId, thread_id })))
      .onConflict((oc) => oc.columns(["mailbox_id", "ref_id"]).doNothing())
      .execute();
  }
  return [...new Set(pairs.map((p) => p[1]))];
}

/**
 * Recomputes the list columns of the given threads from their messages and deletes threads left without messages.
 * Call with the thread lock held (`lockThreads`).
 */
export async function refreshThreads(trx: Kysely<Database>, threadIds: readonly string[]): Promise<void> {
  if (!threadIds.length) return;
  const ids = [...new Set(threadIds)];
  await sql`
    update threads t set
      message_count = agg.c,
      unread_count = agg.u,
      first_message_at = agg.f,
      last_message_at = agg.l,
      has_attachments = agg.att,
      flagged = agg.fl,
      snippet = (select m.snippet from messages m where m.thread_id = t.id and m.snippet is not null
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
             min(received_at) as f, max(received_at) as l, bool_or(has_attachments) as att, bool_or(flagged) as fl
      from messages where thread_id = any(${ids}::uuid[]) group by thread_id
    ) agg
    where t.id = agg.thread_id`.execute(trx);
  await sql`delete from threads t where t.id = any(${ids}::uuid[])
    and not exists (select 1 from messages m where m.thread_id = t.id)`.execute(trx);
}

/** Threads of the given messages (for callers that change messages and then refresh). */
export async function threadsOf(trx: Kysely<Database>, messageIds: readonly string[]): Promise<string[]> {
  if (!messageIds.length) return [];
  const rows = await trx.selectFrom("messages").select("thread_id").distinct().where("id", "in", [...messageIds]).where("thread_id", "is not", null).execute();
  return rows.map((r) => r.thread_id!);
}
