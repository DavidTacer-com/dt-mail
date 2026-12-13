import { LOCAL_UID_BASE, sql, type Database, type Kysely } from "@dt-mail/db";
import type { ImapFlow } from "imapflow";
import { describeError } from "../folders/sync.js";
import { connectMailbox } from "../imap/connect.js";
import type { MailboxAccount, MailboxDirectory } from "../mailbox/account.js";
import type { Log } from "../worker.js";
import { splitHeaders } from "./parse.js";
import { LIST_UNSUBSCRIBE, LIST_UNSUBSCRIBE_POST, NO_UNSUBSCRIBE, parseListUnsubscribe, type ListUnsubscribe } from "./unsubscribe.js";

/**
 * Messages stored before migration 0050 have not had List-Unsubscribe read (TASK-061, ADR-080). Bounded: only mail of
 * the last `UNSUBSCRIBE_BACKFILL_DAYS` is read from the server, newest first, `UNSUBSCRIBE_BACKFILL_BATCH` at a time
 * over one connection with folders opened read-only, and only the two header fields (one UID FETCH per folder); the
 * runner starts a batch at most every `UNSUBSCRIBE_BACKFILL_GAP_MS` per mailbox. Older rows, and rows with no copy on
 * the server, are settled without IMAP (no button for them). Progress lives in the rows, so it resumes after a restart.
 */
export const UNSUBSCRIBE_BACKFILL_DAYS = 90;
export const UNSUBSCRIBE_BACKFILL_BATCH = 500;
export const UNSUBSCRIBE_BACKFILL_GAP_MS = 60_000;
const SETTLE_BATCH = 5000;

export interface UnsubscribeBackfillDeps {
  db: Kysely<Database>;
  directory: MailboxDirectory;
  log: Log;
  connect?: (account: MailboxAccount) => Promise<ImapFlow>;
}

export interface UnsubscribeBackfillResult {
  /** Rows marked checked without IMAP (too old, or no copy on the server). */
  settled: number;
  /** Rows whose headers were read (`found` of them carry List-Unsubscribe). */
  read: number;
  found: number;
  /** Unchecked rows left after this batch (0: the mailbox is done). */
  remaining: number;
}

interface Candidate {
  id: string;
  uid: string;
  folder_id: string;
  path: string;
  uidvalidity: string | null;
}

async function store(db: Kysely<Database>, id: string, u: ListUnsubscribe): Promise<void> {
  await db
    .updateTable("messages")
    .set({ unsubscribe_url: u.url, unsubscribe_mailto: u.mailto, unsubscribe_one_click: u.oneClick, unsubscribe_checked: true })
    .where("id", "=", id)
    .where("unsubscribe_checked", "=", false)
    .execute();
}

export async function backfillUnsubscribe(deps: UnsubscribeBackfillDeps, mailboxId: string, options: { limit?: number } = {}): Promise<UnsubscribeBackfillResult> {
  const started = Date.now();
  const result: UnsubscribeBackfillResult = { settled: 0, read: 0, found: 0, remaining: 0 };
  try {
    const account = await deps.directory.get(mailboxId);
    const unchecked = deps.db
      .selectFrom("messages as m")
      .where("m.tenant_id", "=", account.tenantId)
      .where("m.mailbox_id", "=", account.mailboxId)
      .where("m.unsubscribe_checked", "=", false);
    const located = sql<boolean>`exists (select 1 from message_locations l join folders f on f.id = l.folder_id
      where l.message_id = m.id and f.missing_since is null and f.selectable and l.uid < ${String(LOCAL_UID_BASE)}::bigint)`;
    const cutoff = sql<Date>`now() - make_interval(days => ${UNSUBSCRIBE_BACKFILL_DAYS})`;

    // 1. Nothing to read for these: older than the window, or no copy on the server.
    const settle = await deps.db
      .updateTable("messages")
      .set({ unsubscribe_checked: true })
      .where(
        "id",
        "in",
        unchecked
          .select("m.id")
          .where((eb) => eb.or([eb("m.received_at", "<", cutoff), eb.not(located)]))
          .limit(SETTLE_BATCH),
      )
      .where("unsubscribe_checked", "=", false)
      .executeTakeFirst();
    result.settled = Number(settle.numUpdatedRows);

    // 2. Recent rows, newest first, one location each (INBOX preferred).
    const candidates: Candidate[] = await unchecked
      .where("m.received_at", ">=", cutoff)
      .innerJoinLateral(
        (eb) =>
          eb
            .selectFrom("message_locations as l")
            .innerJoin("folders as f", "f.id", "l.folder_id")
            .select(["l.uid", "l.folder_id", "f.path", "f.uidvalidity"])
            .whereRef("l.message_id", "=", "m.id")
            .where("f.missing_since", "is", null)
            .where("f.selectable", "=", true)
            .where("l.uid", "<", String(LOCAL_UID_BASE))
            .orderBy(sql`(f.special_use = 'inbox')`, (ob) => ob.desc().nullsLast())
            .orderBy("f.path")
            .limit(1)
            .as("loc"),
        (join) => join.onTrue(),
      )
      .select(["m.id", "loc.uid", "loc.folder_id", "loc.path", "loc.uidvalidity"])
      .orderBy("m.received_at", "desc")
      .orderBy("m.id")
      .limit(options.limit ?? UNSUBSCRIBE_BACKFILL_BATCH)
      .execute();

    if (candidates.length) {
      const byFolder = new Map<string, Candidate[]>();
      for (const c of candidates) byFolder.set(c.folder_id, [...(byFolder.get(c.folder_id) ?? []), c]);
      const client = await (deps.connect ?? connectMailbox)(account);
      try {
        for (const items of byFolder.values()) {
          const first = items[0]!;
          let lock;
          try {
            lock = await client.getMailboxLock(first.path, { readOnly: true });
          } catch (error) {
            if (!client.usable) throw error;
            continue; // gone or renamed since discovery: discovery marks it missing, then step 1 settles its rows
          }
          try {
            // UIDVALIDITY changed: the envelope sync resets the folder first; nothing here until then.
            if (client.mailbox && first.uidvalidity !== null && client.mailbox.uidValidity.toString() !== first.uidvalidity) continue;
            const byUid = new Map(items.map((c) => [c.uid, c.id]));
            const found = new Map<string, ListUnsubscribe>();
            for await (const msg of client.fetch(items.map((c) => c.uid).join(","), { uid: true, headers: [LIST_UNSUBSCRIBE, LIST_UNSUBSCRIBE_POST] }, { uid: true })) {
              const id = byUid.get(String(msg.uid));
              if (!id) continue;
              const h = splitHeaders(msg.headers?.toString("utf8") ?? "");
              found.set(id, parseListUnsubscribe(h.get(LIST_UNSUBSCRIBE) ?? [], h.get(LIST_UNSUBSCRIBE_POST) ?? []));
            }
            for (const item of items) {
              // A message gone from the server since is settled with nothing to offer.
              const u = found.get(item.id) ?? NO_UNSUBSCRIBE;
              if (u.url || u.mailto) result.found++;
              await store(deps.db, item.id, u);
              result.read++;
            }
          } finally {
            lock.release();
          }
        }
      } finally {
        await client.logout().catch(() => client.close());
      }
    }

    const left = await unchecked.select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirst();
    result.remaining = Number(left?.n ?? 0);
    if (result.settled || candidates.length) deps.log({ msg: "unsubscribe headers backfilled", mailboxId, ...result, ms: Date.now() - started });
    return result;
  } catch (error) {
    deps.log({ msg: "unsubscribe backfill failed", mailboxId, error: describeError(error), ...result, ms: Date.now() - started });
    throw error;
  }
}
