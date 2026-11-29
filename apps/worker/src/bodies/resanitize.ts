import { LOCAL_UID_BASE, sql, type Database, type Kysely } from "@dt-mail/db";
import { BODY_VERSION } from "@dt-mail/mail-html";
import type { ImapFlow } from "imapflow";
import { describeError } from "../folders/sync.js";
import { connectMailbox } from "../imap/connect.js";
import type { MailboxAccount, MailboxDirectory } from "../mailbox/account.js";
import type { Log } from "../worker.js";
import { fetchBody } from "./fetch.js";
import { replaceSanitizedBody } from "./store.js";
import { classifyBodyError } from "./sync.js";

/**
 * Stored bodies made with older sanitiser rules are re-fetched and re-sanitised (TASK-016e, ADR-040). Gentle on the
 * server: at most `RESANITIZE_BATCH` messages per batch over one connection, folders opened read-only, newest mail first
 * (what the reader opens), and the runner starts a batch at most every `RESANITIZE_GAP_MS` per mailbox.
 */
export const RESANITIZE_BATCH = 25;
export const RESANITIZE_GAP_MS = 60_000;
/** A message whose re-fetch failed transiently this often keeps its stored body (brought to the current version). */
export const MAX_RESANITIZE_ATTEMPTS = 3;
/** Rows without HTML (nothing the sanitiser made) brought to the current version per batch, database only. */
const TEXT_ONLY_BATCH = 500;

export interface ResanitizeDeps {
  db: Kysely<Database>;
  directory: MailboxDirectory;
  log: Log;
  connect?: (account: MailboxAccount) => Promise<ImapFlow>;
}

export interface ResanitizeResult {
  /** Rows brought to the current version without IMAP: no HTML, no server copy left, or attempts used up. */
  settled: number;
  /** Bodies re-fetched and re-sanitised (`changed` of them differ and produced change records). */
  refetched: number;
  changed: number;
  /** The message was gone or could not be read any more: its stored body is kept and the row brought up to date. */
  kept: number;
  /** Transient failures; tried again in a later batch (up to MAX_RESANITIZE_ATTEMPTS). */
  retried: number;
  /** Rows still below the current version after this batch (0: the mailbox is done). */
  remaining: number;
}

interface Candidate {
  id: string;
  from_addrs: { name: string }[];
  uid: string;
  folder_id: string;
  path: string;
  uidvalidity: string | null;
}

/**
 * One batch for a mailbox. Database-only first: fetched rows below `BODY_VERSION` without stored HTML, without any
 * location on the server, or with their attempts used up keep what they have and are brought up to date. Then up to
 * `limit` HTML bodies, newest first, are fetched again (bodies only, never attachment parts, ADR-011), sanitised with the
 * current rules and stored by `replaceSanitizedBody` (attachments untouched). A message that is gone, has no structure
 * or cannot be decoded keeps its stored body; a transient failure counts an attempt; a lost connection ends the batch.
 * Resumable: progress lives in the rows. Logs counts and error kinds only, never mail text.
 */
export async function resanitizeBodies(deps: ResanitizeDeps, mailboxId: string, options: { limit?: number } = {}): Promise<ResanitizeResult> {
  const started = Date.now();
  const result: ResanitizeResult = { settled: 0, refetched: 0, changed: 0, kept: 0, retried: 0, remaining: 0 };
  try {
    const account = await deps.directory.get(mailboxId);
    const below = deps.db
      .selectFrom("messages as m")
      .where("m.tenant_id", "=", account.tenantId)
      .where("m.mailbox_id", "=", account.mailboxId)
      .where("m.body_state", "=", "fetched")
      .where("m.body_version", "<", BODY_VERSION);
    // A copy on the server the body can be fetched from (not a placeholder of a pending move, TASK-013-2).
    const located = sql<boolean>`exists (select 1 from message_locations l join folders f on f.id = l.folder_id
      where l.message_id = m.id and f.missing_since is null and f.selectable and l.uid < ${String(LOCAL_UID_BASE)}::bigint)`;

    // 1. Nothing to fetch for these: keep the stored body, bring the version up.
    const settle = await deps.db
      .updateTable("messages")
      .set({ body_version: BODY_VERSION, body_attempts: 0 })
      .where(
        "id",
        "in",
        below
          .leftJoin("message_bodies as b", "b.message_id", "m.id")
          .select("m.id")
          .where((eb) => eb.or([eb("b.html_body", "is", null), eb("m.body_attempts", ">=", MAX_RESANITIZE_ATTEMPTS), eb.not(located)]))
          .limit(TEXT_ONLY_BATCH),
      )
      .where("body_version", "<", BODY_VERSION)
      .executeTakeFirst();
    result.settled = Number(settle.numUpdatedRows);

    // 2. HTML bodies, newest first, one location each (INBOX preferred), as the body sync picks them.
    const candidates: Candidate[] = await below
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
      .select(["m.id", "m.from_addrs", "loc.uid", "loc.folder_id", "loc.path", "loc.uidvalidity"])
      .orderBy("m.received_at", "desc")
      .orderBy("m.id")
      .limit(options.limit ?? RESANITIZE_BATCH)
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
            for (const item of items) {
              try {
                const body = await fetchBody(client, Number(item.uid), item.from_addrs[0]?.name);
                result.refetched++;
                if (await replaceSanitizedBody(deps.db, account, item.id, body)) result.changed++;
              } catch (error) {
                const { kind, transient } = classifyBodyError(error);
                if (!client.usable) throw error;
                if (transient) {
                  result.retried++;
                  await deps.db
                    .updateTable("messages")
                    .set((eb) => ({ body_attempts: eb("body_attempts", "+", 1) }))
                    .where("id", "=", item.id)
                    .where("body_state", "=", "fetched")
                    .execute();
                } else {
                  // Gone, no structure, undecodable: the stored body stays as it is.
                  result.kept++;
                  await deps.db
                    .updateTable("messages")
                    .set({ body_version: BODY_VERSION, body_attempts: 0 })
                    .where("id", "=", item.id)
                    .where("body_state", "=", "fetched")
                    .where("body_version", "<", BODY_VERSION)
                    .execute();
                  deps.log({ msg: "body kept", mailboxId, kind });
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
    }

    const left = await below.select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirst();
    result.remaining = Number(left?.n ?? 0);
    if (result.settled || candidates.length) deps.log({ msg: "bodies resanitized", mailboxId, ...result, ms: Date.now() - started });
    return result;
  } catch (error) {
    deps.log({ msg: "body resanitize failed", mailboxId, error: describeError(error), ...result, ms: Date.now() - started });
    throw error;
  }
}
