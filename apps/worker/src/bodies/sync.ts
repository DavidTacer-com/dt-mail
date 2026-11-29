import { LOCAL_UID_BASE, sql, type Database, type Kysely } from "@dt-mail/db";
import type { ImapFlow } from "imapflow";
import { describeError } from "../folders/sync.js";
import { connectMailbox } from "../imap/connect.js";
import type { MailboxAccount, MailboxDirectory } from "../mailbox/account.js";
import type { Log } from "../worker.js";
import { BodyGoneError, fetchBody, NoStructureError } from "./fetch.js";
import { countBodyAttempt, markBodyFailed, markBodyRetry, storeBody } from "./store.js";

/** Bodies of mail received in the last 90 days are fetched eagerly; older ones on open / by back-fill (ADR-011). */
export const EAGER_BODY_DAYS = 90;
export const DEFAULT_BODY_LIMIT = 500;
/** A message whose fetch failed transiently (or killed the connection) this often is given up (`failed`). */
export const MAX_BODY_ATTEMPTS = 3;

export interface BodySyncDeps {
  db: Kysely<Database>;
  directory: MailboxDirectory;
  log: Log;
  connect?: (account: MailboxAccount) => Promise<ImapFlow>;
}

export interface BodySyncOptions {
  /** Messages per run (newest first); the caller runs again while `fetched + failed` equals the limit. */
  limit?: number;
  days?: number;
  now?: Date;
  /** Fetch these messages regardless of age (lazy fetch on open). */
  messageIds?: readonly string[];
}

export interface BodySyncResult {
  fetched: number;
  failed: number;
  /** Transient failures; those messages stay pending and are retried (up to MAX_BODY_ATTEMPTS). */
  retried: number;
  /** Folders skipped: UIDVALIDITY changed since the envelope sync (reset there first), or not selectable any more. */
  skippedFolders: number;
}

interface Pending {
  id: string;
  from_addrs: { name: string }[];
  uid: string;
  folder_id: string;
  path: string;
  uidvalidity: string | null;
}

/**
 * Classifies a per-message failure (kind only, never server or mail text). Permanent: the message is gone, has no
 * structure, cannot be decoded, or the database refuses its data (SQLSTATE class 22/23/54). Transient: anything the
 * server or the database may answer differently next time (IMAP NO/BAD such as UNAVAILABLE, serialization failure,
 * statement timeout, connection loss).
 */
export function classifyBodyError(error: unknown): { kind: string; transient: boolean } {
  if (error instanceof BodyGoneError) return { kind: "gone", transient: false };
  if (error instanceof NoStructureError) return { kind: "structure", transient: false };
  const e = (error ?? {}) as { code?: unknown; responseStatus?: unknown; serverResponseCode?: unknown };
  if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) {
    return { kind: `db:${e.code}`, transient: !/^(22|23|54)/.test(e.code) };
  }
  if (e.responseStatus === "NO" || e.responseStatus === "BAD") {
    const rc = typeof e.serverResponseCode === "string" ? e.serverResponseCode.slice(0, 40) : String(e.responseStatus);
    return { kind: `imap:${rc}`, transient: true };
  }
  if (typeof e.code === "string" && /^(E[A-Z]+|NoConnection|ETIMEOUT)$/.test(e.code)) return { kind: `conn:${e.code}`, transient: true };
  return { kind: `parse:${error instanceof Error ? error.name : "unknown"}`, transient: false };
}

/**
 * Fetches pending bodies of a mailbox: by default the newest `limit` messages received in the last 90 days; with
 * `messageIds`, exactly those (any age). One location per message (INBOX preferred), folders opened read-only.
 * A message whose body cannot be fetched or decoded is marked `failed` with a short kind and does not stop the run.
 */
export async function syncBodies(deps: BodySyncDeps, mailboxId: string, options: BodySyncOptions = {}): Promise<BodySyncResult> {
  const started = Date.now();
  const result: BodySyncResult = { fetched: 0, failed: 0, retried: 0, skippedFolders: 0 };
  try {
    const account = await deps.directory.get(mailboxId);
    const since = new Date((options.now ?? new Date()).getTime() - (options.days ?? EAGER_BODY_DAYS) * 86_400_000);
    let q = deps.db
      .selectFrom("messages as m")
      .innerJoinLateral(
        (eb) =>
          eb
            .selectFrom("message_locations as l")
            .innerJoin("folders as f", "f.id", "l.folder_id")
            .select(["l.uid", "l.folder_id", "f.path", "f.uidvalidity"])
            .whereRef("l.message_id", "=", "m.id")
            .where("f.missing_since", "is", null)
            .where("f.selectable", "=", true)
            // Not a placeholder of a move that is not on the server yet (TASK-013-2).
            .where("l.uid", "<", String(LOCAL_UID_BASE))
            .orderBy(sql`(f.special_use = 'inbox')`, (ob) => ob.desc().nullsLast())
            .orderBy("f.path")
            .limit(1)
            .as("loc"),
        (join) => join.onTrue(),
      )
      .select(["m.id", "m.from_addrs", "loc.uid", "loc.folder_id", "loc.path", "loc.uidvalidity"])
      .where("m.tenant_id", "=", account.tenantId)
      .where("m.mailbox_id", "=", account.mailboxId);
    q = options.messageIds
      ? q.where("m.id", "in", options.messageIds.length ? [...options.messageIds] : ["00000000-0000-0000-0000-000000000000"])
      : q
          .where("m.body_state", "=", "pending")
          .where("m.body_attempts", "<", MAX_BODY_ATTEMPTS)
          // Eager window, plus any age when a client asked for the body (lazy fetch, TASK-031): those first.
          .where((eb) => eb.or([eb("m.received_at", ">=", since), eb("m.body_requested_at", "is not", null)]));
    const pending: Pending[] = await q
      .orderBy(sql`(m.body_requested_at is not null)`, "desc")
      .orderBy("m.received_at", "desc")
      .limit(options.limit ?? DEFAULT_BODY_LIMIT)
      .execute();
    if (!pending.length) {
      deps.log({ msg: "bodies synced", mailboxId, ...result, ms: Date.now() - started });
      return result;
    }

    const byFolder = new Map<string, Pending[]>();
    for (const p of pending) byFolder.set(p.folder_id, [...(byFolder.get(p.folder_id) ?? []), p]);

    const client = await (deps.connect ?? connectMailbox)(account);
    try {
      for (const items of byFolder.values()) {
        const first = items[0]!;
        let lock;
        try {
          lock = await client.getMailboxLock(first.path, { readOnly: true });
        } catch (error) {
          // Deleted or renamed on the server since the last folder discovery: skip; discovery marks it missing.
          if (!client.usable) throw error;
          result.skippedFolders++;
          continue;
        }
        try {
          if (client.mailbox && first.uidvalidity !== null && client.mailbox.uidValidity.toString() !== first.uidvalidity) {
            result.skippedFolders++;
            continue;
          }
          for (const item of items) {
            // Counted before the fetch: if this message kills the connection, the next runs stop after
            // MAX_BODY_ATTEMPTS instead of dying on it forever.
            await countBodyAttempt(deps.db, account, item.id);
            try {
              const body = await fetchBody(client, Number(item.uid), item.from_addrs[0]?.name);
              if (await storeBody(deps.db, account, item.id, body)) result.fetched++;
            } catch (error) {
              const { kind, transient } = classifyBodyError(error);
              if (!client.usable) {
                await markBodyRetry(deps.db, account, item.id, "conn:closed", MAX_BODY_ATTEMPTS).catch(() => undefined);
                throw error;
              }
              if (transient) {
                result.retried++;
                await markBodyRetry(deps.db, account, item.id, kind, MAX_BODY_ATTEMPTS);
              } else {
                result.failed++;
                await markBodyFailed(deps.db, account, item.id, kind);
              }
            }
          }
        } finally {
          lock.release();
        }
      }
    } finally {
      await client.logout().catch(() => client.close());
    }
    deps.log({ msg: "bodies synced", mailboxId, ...result, ms: Date.now() - started });
    return result;
  } catch (error) {
    deps.log({ msg: "body sync failed", mailboxId, error: describeError(error), ...result, ms: Date.now() - started });
    throw error;
  }
}
