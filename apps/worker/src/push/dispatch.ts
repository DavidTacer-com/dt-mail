import { snoozedInboxCounts, sql, type Database, type Kysely, type Locale } from "@dt-mail/db";
import { allowedEndpoint, appSendPayload, backoffMs, extraHosts, MAX_FAILURES, newMailPayloads, sendWebPush, snoozePayload, testPayload, type NewMail, type NotificationPayload, type Outcome, type SendOptions, type VapidKey } from "@dt-mail/push";
import type { Log } from "../worker.js";

/**
 * Sends queued push notifications (TASK-022-2, ADR-058). Per user: once the newest pending event is `settleMs` old (more
 * mail of the same burst would have arrived) or the oldest is `maxWaitMs` old, all pending events go out as one
 * notification ("5 novih sporočil" for several). Events are marked sent in the transaction that claims them (`for update
 * skip locked`: two workers never send the same event); sending happens after the commit. Payloads are never logged.
 */
export interface DispatchOptions {
  settleMs?: number;
  maxWaitMs?: number;
  /** Events older than this are dropped unsent (the worker was down, or no key): old news is not news. */
  staleMs?: number;
  /** Users per pass. */
  users?: number;
  send?: SendOptions;
}

const DEFAULTS: Required<Omit<DispatchOptions, "send">> = { settleMs: 3_000, maxWaitMs: 15_000, staleMs: 3600_000, users: 50 };

interface Claimed {
  tenantId: string;
  userId: string;
  locale: Locale;
  hideContent: boolean;
  mail: NewMail[];
  tests: number;
  /** Connected-app sends still waiting (ADR-076): app name and subject are read now, never stored with the event. */
  appSends: { outboxId: string; clientName: string | null; subject: string | null }[];
  /** Snoozed conversations that woke (TASK-059): each one's latest message, read now. */
  snoozes: NewMail[];
}

/** Unread messages in the user's Inboxes, as the `views` count of the api: the app badge. */
export async function unreadInbox(db: Kysely<Database>, tenantId: string, userId: string): Promise<number> {
  const r = await db
    .selectFrom("folders as f")
    .innerJoin("mailboxes as m", "m.id", "f.mailbox_id")
    .innerJoin("message_locations as l", "l.folder_id", "f.id")
    .select(sql<string>`count(*) filter (where not l.seen)`.as("unread"))
    .where("m.tenant_id", "=", tenantId)
    .where("m.user_id", "=", userId)
    .where("m.status", "<>", "removing")
    .where("f.missing_since", "is", null)
    .where("f.special_use", "=", "inbox")
    .executeTakeFirstOrThrow();
  // Snoozed mail is out of the Inbox's count until it wakes (TASK-059), as in the api's views.
  let snoozed = 0;
  for (const c of (await snoozedInboxCounts(db, tenantId, userId)).values()) snoozed += c.unread;
  return Math.max(0, Number(r.unread) - snoozed);
}

/** Claims one user's pending events, or null when they are not ready yet or another worker has them. */
async function claim(db: Kysely<Database>, tenantId: string, userId: string, o: Required<Omit<DispatchOptions, "send">>): Promise<Claimed | null> {
  return db.transaction().execute(async (trx) => {
    const events = await trx
      .selectFrom("push_events as e")
      .leftJoin("messages as msg", "msg.id", "e.message_id")
      .leftJoin("mailboxes as mb", "mb.id", "e.mailbox_id")
      .leftJoin("message_bodies as bd", "bd.message_id", "e.message_id")
      .select([
        "e.id",
        "e.kind",
        "e.created_at",
        "e.mailbox_id",
        "e.message_id",
        "mb.address",
        "mb.push_new_mail",
        "msg.thread_id",
        "msg.subject",
        "msg.snippet",
        "msg.seen",
        "msg.received_at",
        sql<boolean>`bd.message_id is null`.as("body_pending"),
        sql<string | null>`msg.from_addrs -> 0 ->> 'name'`.as("from_name"),
        sql<string | null>`msg.from_addrs -> 0 ->> 'address'`.as("from_address"),
        sql<number>`extract(epoch from (now() - e.created_at)) * 1000`.as("age_ms"),
        "e.outbox_id",
        "e.thread_id as event_thread_id",
      ])
      .where("e.tenant_id", "=", tenantId)
      .where("e.user_id", "=", userId)
      .where("e.sent_at", "is", null)
      .orderBy("e.created_at")
      .orderBy("msg.received_at")
      .forUpdate("e")
      .skipLocked()
      .execute();
    if (events.length === 0) return null;
    const ages = events.map((e) => Number(e.age_ms));
    const newest = Math.min(...ages);
    const oldest = Math.max(...ages);
    // New mail waits for its thread (assigned right after the batch) so a click opens the conversation.
    const unthreaded = events.some((e) => e.kind === "mail" && e.thread_id === null);
    // ...and for its text (the snippet exists once the body is fetched), but never longer than `maxWaitMs`.
    const unfetched = events.some((e) => e.kind === "mail" && e.body_pending && e.snippet === null);
    // Tests, app sends and snooze reminders go at once: an app's send has only its undo window, a reminder its time.
    const ready = oldest >= o.maxWaitMs || (newest >= o.settleMs && !unthreaded && !unfetched) || events.every((e) => e.kind === "test" || e.kind === "app_send" || e.kind === "snooze");
    if (!ready) return null;
    await trx.updateTable("push_events").set({ sent_at: sql`now()` }).where("id", "in", events.map((e) => e.id)).execute();
    const user = await trx.selectFrom("users").select(["locale", "push_hide_content", "status"]).where("tenant_id", "=", tenantId).where("id", "=", userId).executeTakeFirstOrThrow();
    if (user.status !== "active") return { tenantId, userId, locale: user.locale, hideContent: true, mail: [], tests: 0, appSends: [], snoozes: [] };
    const fresh = events.filter((e) => Number(e.age_ms) < o.staleMs);
    const sendIds = fresh.filter((e) => e.kind === "app_send" && e.outbox_id).map((e) => e.outbox_id!);
    // Only sends still waiting: one cancelled or already gone needs no notice.
    const appSends = sendIds.length
      ? await trx
          .selectFrom("outbox as o")
          .innerJoin("drafts as d", "d.id", "o.draft_id")
          .leftJoin("oauth_grants as g", "g.id", "o.mcp_grant_id")
          .select(["o.id", "g.client_name", "d.subject"])
          .where("o.id", "in", sendIds)
          .where("o.tenant_id", "=", tenantId)
          .where("o.user_id", "=", userId)
          .where("o.state", "=", "scheduled")
          .orderBy("o.send_at")
          .execute()
      : [];
    // A woken conversation's latest message; none when it was snoozed again meanwhile or its mailbox is switched off.
    const woken = [...new Set(fresh.filter((e) => e.kind === "snooze" && e.event_thread_id).map((e) => e.event_thread_id!))];
    const snoozes = woken.length
      ? (
          await sql<{ thread_id: string; mailbox_id: string; address: string; message_id: string; subject: string | null; snippet: string | null; from_name: string | null; from_address: string | null }>`
            select distinct on (t.id) t.id as thread_id, t.mailbox_id, mb.address, m.id as message_id, m.subject, m.snippet,
                   m.from_addrs -> 0 ->> 'name' as from_name, m.from_addrs -> 0 ->> 'address' as from_address
              from threads t
              join mailboxes mb on mb.id = t.mailbox_id and mb.tenant_id = t.tenant_id
              join messages m on m.thread_id = t.id and m.mailbox_id = t.mailbox_id and not m.draft
             where t.tenant_id = ${tenantId} and mb.user_id = ${userId} and t.id = any(${woken}::uuid[])
               and t.snoozed_until is null and mb.push_new_mail and mb.status <> 'removing'
             order by t.id, m.received_at desc, m.id desc`.execute(trx)
        ).rows
      : [];
    return {
      tenantId,
      userId,
      snoozes: snoozes.map((r) => ({ messageId: r.message_id, mailboxId: r.mailbox_id, mailboxAddress: r.address, threadId: r.thread_id, fromName: r.from_name, fromAddress: r.from_address, subject: r.subject, snippet: r.snippet })),
      locale: user.locale,
      hideContent: user.push_hide_content,
      tests: fresh.filter((e) => e.kind === "test").length,
      appSends: appSends.map((r) => ({ outboxId: r.id, clientName: r.client_name, subject: r.subject })),
      // Read meanwhile on another device, or the mailbox switched off since: no notification.
      mail: fresh
        .filter((e) => e.kind === "mail" && e.seen === false && e.push_new_mail === true && e.address)
        .map((e) => ({ messageId: e.message_id!, mailboxId: e.mailbox_id!, mailboxAddress: e.address!, threadId: e.thread_id, fromName: e.from_name, fromAddress: e.from_address, subject: e.subject, snippet: e.snippet })),
    };
  });
}

/** Sends one payload to every usable device of the user and applies each outcome to its target row. */
async function deliver(db: Kysely<Database>, key: VapidKey, c: Claimed, payload: NotificationPayload, ttl: number, send: SendOptions | undefined): Promise<Record<Outcome["kind"], number>> {
  const counts = { ok: 0, gone: 0, retry: 0, failed: 0 };
  const targets = await db
    .selectFrom("push_targets")
    .select(["id", "endpoint", "p256dh", "auth", "failure_count"])
    .where("tenant_id", "=", c.tenantId)
    .where("user_id", "=", c.userId)
    .where("kind", "=", "webpush")
    // Made with another server key: the push service would refuse it; the app subscribes again when opened.
    .where("vapid_key", "=", key.publicKey)
    .where((eb) => eb.or([eb("retry_after", "is", null), eb("retry_after", "<=", sql<Date>`now()`)]))
    .execute();
  const extra = extraHosts();
  await Promise.all(
    targets.map(async (t) => {
      // Checked again here (the api checked it on subscribe): a row that is not a push service is never called.
      if (!allowedEndpoint(t.endpoint, extra)) {
        counts.gone++;
        await db.deleteFrom("push_targets").where("id", "=", t.id).execute();
        return;
      }
      const out = await sendWebPush({ endpoint: t.endpoint, p256dh: t.p256dh!, auth: t.auth! }, payload, key, { urgency: "high", ttl, ...send });
      counts[out.kind]++;
      if (out.kind === "ok") {
        await db.updateTable("push_targets").set({ last_success_at: sql`now()`, failure_count: 0, retry_after: null, last_status: out.status }).where("id", "=", t.id).execute();
      } else if (out.kind === "gone" || t.failure_count + 1 >= MAX_FAILURES) {
        await db.deleteFrom("push_targets").where("id", "=", t.id).execute();
      } else {
        const failures = t.failure_count + 1;
        const retryAfter = out.kind === "retry" ? out.retryAfter : null;
        await db
          .updateTable("push_targets")
          .set({ failure_count: failures, retry_after: new Date(Date.now() + backoffMs(failures, retryAfter)), last_status: out.status })
          .where("id", "=", t.id)
          .execute();
      }
    }),
  );
  return counts;
}

/** One pass over users with pending events; returns how many users were notified. */
export async function dispatchPush(db: Kysely<Database>, key: VapidKey | null, log: Log, options: DispatchOptions = {}): Promise<number> {
  const o = { ...DEFAULTS, ...options };
  const users = await db
    .selectFrom("push_events")
    .select(["tenant_id", "user_id"])
    .where("sent_at", "is", null)
    .groupBy(["tenant_id", "user_id"])
    .orderBy(sql`min(created_at)`)
    .limit(o.users)
    .execute();
  let notified = 0;
  for (const u of users) {
    const c = await claim(db, u.tenant_id, u.user_id, o);
    if (!c || !key) continue; // without a key the claimed events are dropped (no device could take them)
    const started = Date.now();
    const badge = await unreadInbox(db, c.tenantId, c.userId);
    const sends: { kind: string; payload: NotificationPayload; ttl: number }[] = [];
    if (c.tests > 0) sends.push({ kind: "test", payload: testPayload(c.locale, badge), ttl: 600 });
    // Short TTL: after the undo window the notice is stale.
    for (const a of c.appSends) sends.push({ kind: "app_send", payload: appSendPayload({ locale: c.locale, hideContent: c.hideContent, clientName: a.clientName, subject: a.subject, outboxId: a.outboxId, badge }), ttl: 600 });
    // One notification per message (up to 3) plus a summary for the rest; hidden content stays one (TASK-048).
    if (c.mail.length > 0) for (const payload of newMailPayloads({ locale: c.locale, hideContent: c.hideContent, items: c.mail, badge })) sends.push({ kind: "mail", payload, ttl: 6 * 3600 });
    for (const m of c.snoozes) sends.push({ kind: "snooze", payload: snoozePayload({ locale: c.locale, hideContent: c.hideContent, mail: m, badge }), ttl: 6 * 3600 });
    for (const s of sends) {
      const counts = await deliver(db, key, c, s.payload, s.ttl, o.send);
      notified++;
      // Ids and counts only (DEVELOPMENT-RULES §17): never the payload, an endpoint or an address.
      log({ msg: "push sent", kind: s.kind, userId: c.userId, messages: s.kind === "mail" ? s.payload.count : 0, ...counts, ms: Date.now() - started });
    }
  }
  return notified;
}

/** Deletes events older than 7 days (sent or dropped); they only served dedupe and the test rate limit. */
export async function purgePushEvents(db: Kysely<Database>): Promise<number> {
  const r = await db.deleteFrom("push_events").where("created_at", "<", sql<Date>`now() - interval '7 days'`).executeTakeFirst();
  return Number(r.numDeletedRows);
}

export interface PushDispatcher {
  stop(): Promise<void>;
}

/** Runs `dispatchPush` every `everyMs`; never two passes at once; a failed pass is logged and the next runs on time. */
export function startPushDispatcher(
  deps: { db: Kysely<Database>; log: Log; key: () => VapidKey | null },
  options: DispatchOptions & { everyMs?: number } = {},
): PushDispatcher {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();
  let purgedAt = 0;
  const pass = async () => {
    try {
      await dispatchPush(deps.db, deps.key(), deps.log, options);
      if (Date.now() - purgedAt > 3600_000) {
        purgedAt = Date.now();
        await purgePushEvents(deps.db);
      }
    } catch (error) {
      deps.log({ msg: "push pass failed", errorClass: error instanceof Error ? error.name : "unknown" });
    }
    if (!stopped) timer = setTimeout(() => (current = pass()), options.everyMs ?? 2_000);
  };
  timer = setTimeout(() => (current = pass()), 0);
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}
